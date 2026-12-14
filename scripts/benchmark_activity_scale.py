"""Exercise 100k synthetic fills and a decade of native-currency valuations, offline."""

import argparse
import hashlib
import json
import statistics
import time
from datetime import UTC, datetime, timedelta
from decimal import Decimal

from fastapi.encoders import jsonable_encoder
from sqlalchemy import create_engine, insert
from sqlalchemy.engine import Engine

from application.services.account_transaction_coordinator import AccountTransactionCoordinator
from application.services.activity_review_service import ActivityReviewService
from application.services.performance_calculator import PerformanceCalculator
from application.services.trade_cycle_calculator import TradeCycleCalculator
from domain.common.enums import VendorId
from domain.portfolio.enums import AccountActivityCoverageStatus, AccountEnvironment
from domain.portfolio.models import AccountSnapshot
from infrastructure.persistence.account_snapshot_repository import (
    SqlAlchemyAccountSnapshotRepository,
)
from infrastructure.persistence.account_transaction_repository import (
    SqlAlchemyAccountTransactionRepository,
)
from infrastructure.persistence.metadata import Base
from infrastructure.persistence.orm import AccountTransactionRow
from infrastructure.system.id_generator import Uuid7IdGenerator
from infrastructure.system.redactor import DefaultSecretRedactor

START = datetime(2016, 1, 1, tzinfo=UTC)
END = START.replace(year=2026)
SCOPES = (
    ("USD", "equity:US:SYNM"), ("CNY", "equity:A_SHARE:600000.SH"),
    ("KRW", "equity:KR:005930"), ("USD", "etf:US:SYNX"),
)
COUNT = 100_000


class _Clock:
    def now(self) -> datetime:
        return END


def _seed(engine: Engine) -> None:
    with engine.begin() as db:
        for offset in range(0, COUNT, 1000):
            rows = []
            for i in range(offset, offset + 1000):
                scope = (i // 10) % len(SCOPES)
                currency, instrument = SCOPES[scope]
                rows.append({
                    "provider": "schwab", "provider_transaction_id": f"synthetic_{i:06d}",
                    "account_ref": f"sample_{scope}", "instrument_id": instrument,
                    "kind": "trade", "side": "buy" if i % 10 < 5 else "sell",
                    "quantity": "1.125", "price": str(100 + i % 10), "fees": "0.01",
                    "currency": currency, "source_type": "SYNTHETIC",
                    "occurred_at": (START + (END - START) * i / COUNT).isoformat(),
                    "mapping_version": "synthetic_v1",
                })
            db.execute(insert(AccountTransactionRow), rows)


def measure(engine: Engine) -> dict[str, object]:
    Base.metadata.create_all(engine)
    _seed(engine)
    ledger = SqlAlchemyAccountTransactionRepository(engine)
    snapshots = SqlAlchemyAccountSnapshotRepository(engine)
    clock = _Clock()
    coordinator = AccountTransactionCoordinator(
        {}, ledger, snapshots, clock, Uuid7IdGenerator(), DefaultSecretRedactor(),
    )
    review = ActivityReviewService(ledger, coordinator, snapshots, clock)
    reports = []
    timings = []
    for _ in range(3):
        begin = time.perf_counter()
        result = review.read(days=30, detail=True)
        payload = json.dumps(jsonable_encoder(result), sort_keys=True, separators=(",", ":"))
        timings.append(round((time.perf_counter() - begin) * 1000, 2))
        reports.append(hashlib.sha256(payload.encode()).hexdigest())
    assert len(set(reports)) == 1 and result["current"]["action_count"] > 0
    assert not result["verified_net_cycles"] and "CYCLES_UNAVAILABLE" not in result["warning_codes"]

    rows = ledger.list(providers=(), start=None, end=END, limit=None)
    assert len(rows) == COUNT
    calculator = TradeCycleCalculator()
    coverage = AccountActivityCoverageStatus.INCOMPLETE
    calculator.calculate(
        transactions=rows[10:], as_of=END, limit=None, coverage_status=coverage, incremental=True,
    )
    begin = time.perf_counter()
    appended = calculator.calculate(
        transactions=rows, as_of=END, limit=None, coverage_status=coverage, incremental=True,
    )
    append_ms = round((time.perf_counter() - begin) * 1000, 2)
    begin = time.perf_counter()
    cold = calculator.calculate(
        transactions=rows, as_of=END, limit=None, coverage_status=coverage,
    )
    full_ms = round((time.perf_counter() - begin) * 1000, 2)
    assert cold == appended and len(cold.cycles) == COUNT // 10

    valuations = tuple(
        AccountSnapshot(
            f"day_{i}_{j}", f"sample_{j}", VendorId.SCHWAB, AccountEnvironment.REAL,
            currency, instant, instant, Decimal(1000), None, Decimal(10000 + i), None,
            (), (), False, (),
        )
        for i in range((END - START).days + 1)
        for instant in (START + timedelta(days=i),)
        for j, (currency, _) in enumerate(SCOPES)
    )
    begin = time.perf_counter()
    series = PerformanceCalculator().calculate_all(snapshots=valuations)
    series_ms = round((time.perf_counter() - begin) * 1000, 2)
    assert len(series) == len(SCOPES)
    assert sum(len(s.points) for s in series) == len(valuations)
    assert all(s.twr is not None and s.twr > 0 for s in series)
    return {
        "transactions": len(rows), "closed_cycles": len(cold.cycles),
        "accounts": len(series), "currencies": sorted({s.currency for s in series}),
        "valuation_rows": len(valuations), "series_ms": series_ms,
        "review_ms": timings, "review_sha256": reports[0],
        "cycle_full_ms": full_ms, "cycle_last_ten_ms": append_ms,
    }


def fresh():
    engine = create_engine("sqlite+pysqlite:///:memory:")
    try:
        return measure(engine)
    finally:
        engine.dispose()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--runs", type=int, choices=range(1, 21), default=1)
    args = parser.parse_args()
    samples = [fresh() for _ in range(args.runs)]
    if len({r["review_sha256"] for r in samples}) != 1:
        raise RuntimeError("Changed review content across runs")
    if len(samples) == 1:
        print(json.dumps(samples[0], sort_keys=True))
    else:
        times = [item["review_ms"] for item in samples]
        print(json.dumps({
            "cold_median_ms": statistics.median(ms[0] for ms in times),
            "warm_median_ms": statistics.median(t for ms in times for t in ms[1:]),
            "samples": samples,
        }, sort_keys=True))
