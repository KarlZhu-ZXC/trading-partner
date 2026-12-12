from types import SimpleNamespace as NS
from unittest.mock import AsyncMock, Mock

import httpx
import pytest

import interfaces.console.api as api
from application.dto.valuation import ValuationSourceInput


@pytest.mark.asyncio
async def test_valuation_routes_are_explicit_closed_and_token_gated(monkeypatch):
    svc = NS(
        history=Mock(return_value={"items": []}),
        prepare=AsyncMock(return_value={"source_token": "synthetic"}),
        compare_filings=AsyncMock(return_value={"share_basis": "UNVERIFIED"}),
        compare_prices=AsyncMock(return_value={"status": "SOURCE_DISAGREEMENT"}),
        calculate=Mock(return_value={"per_share_value": "50.0000"}),
        save=Mock(return_value={"version_id": "journal_synthetic"}),
    )
    monkeypatch.setattr(
        api.app.state, "container", NS(services=NS(valuation=svc)), raising=False,
    )
    monkeypatch.setattr(api.app.state, "console_session_token", "test-session-token", raising=False)
    transport = httpx.ASGITransport(app=api.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client:
        response = await client.get("/api/research/s1/valuation")
        assert response.status_code == 200
        assert response.headers["cache-control"] == "no-store"
        svc.prepare.assert_not_called()
        compare = "/api/research/s1/valuation/compare-filings"
        comparison = {
            "period_end": "2024-01-28",
            "earlier_through": "2024-02-21",
            "later_through": "2025-02-26",
        }
        assert (await client.post(compare, json=comparison)).status_code == 403
        assert (await client.post("/api/research/s1/valuation/source", json={})).status_code == 403
        headers = {"X-Trading-Partner-Console-Token": "test-session-token"}
        invalid = await client.post(
            compare, json={**comparison, "split_ratio": "10"}, headers=headers
        )
        assert invalid.status_code == 422
        compared = await client.post(compare, json=comparison, headers=headers)
        assert compared.status_code == 200 and compared.headers["cache-control"] == "no-store"
        svc.compare_filings.assert_awaited_once()
        price_path = "/api/research/s1/valuation/compare-prices"
        sessions = {"start_session": "2021-07-19", "end_session": "2024-06-10"}
        assert (await client.post(price_path, json=sessions)).status_code == 403
        assert (await client.post(price_path, json=sessions, headers=headers)).status_code == 200
        rejected = await client.post(price_path, json=sessions | {"factor": "40"}, headers=headers)
        assert rejected.status_code == 422
        svc.compare_prices.assert_awaited_once()
        assert (
            await client.post("/api/research/s1/valuation/source", json={}, headers=headers)
        ).status_code == 200
        svc.prepare.assert_awaited_once_with("s1", ValuationSourceInput())
        invalid = await client.post("/api/research/s1/valuation/source", headers=headers,
                                    json={"period_end": "2024-01-28"})
        assert invalid.status_code == 422
        svc.prepare.assert_awaited_once()
        body = {
            "source_token": "synthetic",
            "assumptions": {
                "normalization_factor": "1",
                "normalization_step": "0.2",
                "pe_multiple": "20",
                "pe_step": "5",
                "business_model": "operating_company",
                "rationale": "Synthetic",
            },
        }
        assert (
            await client.post("/api/research/s1/valuation/calculate", json=body, headers=headers)
        ).status_code == 200
        assert (
            await client.post(
                "/api/research/s1/valuation/calculate",
                json={**body, "eps_diluted": "999"},
                headers=headers,
            )
        ).status_code == 422
        assert (
            await client.post("/api/research/s1/valuation/versions", json=body, headers=headers)
        ).status_code == 422
        svc.save.assert_not_called()
        saved = await client.post(
            "/api/research/s1/valuation/versions",
            headers=headers,
            json={
                **body,
                "confirmed": True,
                "authorization_note": "Save synthetic assumptions",
                "idempotency_key": "once",
            },
        )
        assert saved.status_code == 200
        svc.save.assert_called_once()
