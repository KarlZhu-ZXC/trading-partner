"""Page the same verified fill-cycle facts for bounded conversation transports."""

import hashlib
import json
import re
from collections.abc import Callable
from typing import Annotated, Any

from pydantic import Field

from application.dto.investment_process import FillCycleReviewDTO
from domain.common.errors import DataContractError

_CURSOR_PATTERN = r"^fc1\.[0-9a-f]{64}\.[1-9][0-9]{0,9}$"
FillCycleCursor = Annotated[str, Field(max_length=79, pattern=_CURSOR_PATTERN)]
FillCyclePageSize = Annotated[int, Field(strict=True, ge=1, le=20)]


def _cursor(digest: str, offset: int) -> str:
    return f"fc1.{digest}.{offset}"


def fill_cycle_page(
    review: FillCycleReviewDTO, cursor: str | None, page_size: int
) -> dict[str, Any]:
    anchor, source = review.anchor, review.transaction
    if (source.provider, source.account_ref, source.provider_transaction_id) != (
        anchor.provider,
        anchor.account_ref,
        anchor.provider_transaction_id,
    ) or any(
        (f.provider, f.account_ref, f.instrument_id, f.currency)
        != (source.provider, source.account_ref, source.instrument_id, source.currency)
        for f in review.fills
    ):
        raise DataContractError("The saved evidence does not match the selected fill")
    # read_at moves on a repeat read. Every source value, effective membership,
    # coverage receipt and computed metric still participates in the receipt.
    facts = review.model_dump(mode="json", exclude={"read_at"})
    if review.coverage_gap is None:
        facts.pop("coverage_gap")
    if review.fee_coverage_gap is None:
        facts.pop("fee_coverage_gap")
    if review.coverage_diagnosis is None:
        facts.pop("coverage_diagnosis")
    if not review.basis_checkpoint_ids:
        facts.pop("basis_checkpoint_ids")
    digest = hashlib.sha256(
        json.dumps(facts, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()
    ).hexdigest()
    members = facts.pop("activity_ids")
    recorded = facts.pop("fills")
    fills = {f["provider_transaction_id"]: f for f in recorded}
    member_ids = set(members)
    if (
        len(fills) != len(recorded)
        or len(members) != len(member_ids)
        or not fills.keys() <= member_ids
        or (review.cycle_id is not None and source.provider_transaction_id not in member_ids)
        or (review.cycle_id is None and members)
    ):
        raise DataContractError("The saved cycle membership could not be verified")
    receipts = facts.pop("receipts")
    total = len(members) + len(receipts)
    offset = 0
    if cursor is not None:
        if not re.fullmatch(_CURSOR_PATTERN, cursor):
            raise DataContractError("Invalid fill-cycle cursor")
        _, previous, number = cursor.split(".")
        offset = int(number)
        if previous != digest or offset >= total:
            raise DataContractError(
                "The saved evidence or selected fill changed. Read the first page again.",
                details={"code": "FILL_CYCLE_CURSOR_STALE"},
            )
    stop = min(offset + page_size, total)
    evidence = []
    for i in range(offset, stop):
        if i < len(members):
            ref = members[i]
            evidence.append(
                {"kind": "MEMBER_FILL", "provider_transaction_id": ref, "fill": fills.get(ref)}
            )
        else:
            evidence.append({"kind": "ACTIVITY_COVERAGE", "receipt": receipts[i - len(members)]})
    return {
        **facts,
        "basis": "NET_RECORDED_TRADING_PNL_OVER_MAXIMUM_DEPLOYED_CAPITAL",
        "evidence_version": digest,
        "member_count": len(members),
        "verified_fill_count": len(fills),
        "receipt_count": len(receipts),
        "evidence_count": total,
        "offset": offset,
        "evidence": evidence,
        "has_more": stop < total,
        "next_cursor": _cursor(digest, stop) if stop < total else None,
    }


def fit_fill_cycle_page(
    envelope: dict[str, Any], *, intact: bool, fits: Callable[[Any], bool]
) -> dict[str, Any]:
    """Never advance past evidence that the caller did not actually receive."""
    data = envelope.get("data")
    if intact and isinstance(data, dict) and isinstance(data.get("evidence"), list):
        if fits(envelope):
            return envelope
        evidence = data["evidence"]
        while len(evidence) > 1:
            evidence.pop()
            data["next_cursor"] = _cursor(data["evidence_version"], data["offset"] + len(evidence))
            data["has_more"] = True
            if fits(envelope):
                return envelope
    # One indivisible financial record or its summary exceeded the transport.
    # Do not emit a shortened amount, an implied zero, or a continuation.
    envelope.update(
        ok=False,
        degraded=True,
        data=None,
        sources=[],
        warnings=[],
        errors=[
            {
                "code": "FILL_CYCLE_EVIDENCE_UNAVAILABLE",
                "message": (
                    "The evidence page could not be delivered intact. Use a larger result "
                    "budget or inspect the saved fill in Console."
                ),
                "retryable": False,
                "details": {},
            }
        ],
    )
    return envelope if fits(envelope) else {"_truncated": True}
