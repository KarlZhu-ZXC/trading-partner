"""Offline checks for anonymous workflow samples and proposed evidence extensions.

Read one bounded JSON document from stdin. Never connect, write records or print input values.
"""

from __future__ import annotations

import json
import statistics
import sys
from collections import Counter
from decimal import Decimal, localcontext
from typing import Annotated, Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, ValidationError, field_validator

Reference = Annotated[str, Field(pattern=r"^[A-Za-z0-9_-]{1,96}$")]
Currency = Annotated[str, Field(pattern=r"^[A-Z]{3}$")]
Amount = Annotated[Decimal, Field(gt=0, max_digits=38, decimal_places=18, allow_inf_nan=False)]
Duration = Annotated[int, Field(strict=True, ge=0)]


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class Observation(Input):
    task: Literal["note", "fill", "followup"]
    active_ms: Duration
    waiting_ms: Duration
    extra_pages: Duration
    wrong_selection: bool = Field(strict=True)
    recovered: bool | None = Field(default=None, strict=True)


class Leg(Input):
    account: Reference
    receipt: Reference
    link: Reference | None = None
    at: AwareDatetime
    observed: AwareDatetime
    currency: Currency
    amount: Amount

    @field_validator("amount", mode="before")
    @classmethod
    def exact_amount(cls, value):
        if not isinstance(value, str):
            raise ValueError("Expected decimal text")
        return value


class Conversion(Input):
    receipt: Reference
    source: Currency
    target: Currency
    at: AwareDatetime
    observed: AwareDatetime
    target_per_source: Amount

    @field_validator("target_per_source", mode="before")
    @classmethod
    def exact_rate(cls, value):
        if not isinstance(value, str):
            raise ValueError("Expected decimal text")
        return value


class Transfer(Input):
    debit: Leg
    credit: Leg
    exchange: Conversion | None = None
    # Intersection of the two verified valuation windows.
    start: AwareDatetime
    end: AwareDatetime
    cutoff: AwareDatetime

    def check(self) -> str:
        a, b, fx = self.debit, self.credit, self.exchange
        if not a.link or a.link != b.link or a.receipt == b.receipt or a.account == b.account:
            return "UNVERIFIED_LINK"
        if not self.start < self.end <= self.cutoff or not all(
            self.start < leg.at <= self.end and leg.at <= leg.observed <= self.cutoff
            for leg in (a, b)
        ):
            return "UNVERIFIED_WINDOW"
        if a.currency == b.currency:
            if fx:
                return "UNEXPECTED_FX"
            rate = Decimal(1)
        elif not fx or (
            (fx.source, fx.target) != (a.currency, b.currency)
            or fx.receipt in (a.receipt, b.receipt)
            or not self.start < fx.at <= min(a.at, b.at)
            or not fx.at <= fx.observed <= min(a.at, b.at)
        ):
            return "UNVERIFIED_FX"
        else:
            rate = fx.target_per_source
        with localcontext(prec=90):
            return "BALANCED" if a.amount * rate == b.amount else "UNEXPLAINED_DIFFERENCE"


class Gap(Input):
    category: Literal["cn_fill", "corporate_action", "valuation", "calibration"]
    sample: Reference
    licensed: bool = Field(strict=True)
    independently_checked: bool = Field(strict=True)
    replayed_correction: bool = Field(strict=True)


class Evidence(Input):
    observations: list[Observation] = Field(default_factory=list, max_length=5000)
    transfers: list[Transfer] = Field(default_factory=list, max_length=5000)
    gaps: list[Gap] = Field(default_factory=list, max_length=5000)

    def report(self) -> dict:
        workflows = {}
        for task in ("note", "fill", "followup"):
            items = [o for o in self.observations if o.task == task]
            trials = [o for o in items if o.recovered is not None]
            workflows[task] = None if not items else {
                "samples": len(items),
                "median_active_ms": statistics.median(o.active_ms for o in items),
                "median_wait_ms": statistics.median(o.waiting_ms for o in items),
                "extra_pages": sum(o.extra_pages for o in items),
                "wrong_selection": sum(o.wrong_selection for o in items),
                "recovery_trials": len(trials),
                "recoveries": sum(o.recovered is True for o in trials) if trials else None,
            }
        receipts = Counter(
            r for t in self.transfers for r in (t.debit.receipt, t.credit.receipt)
        )
        links = Counter(t.debit.link for t in self.transfers if t.debit.link)
        transfer_checks = Counter(
            "REUSED_EVIDENCE" if (
                receipts[t.debit.receipt] > 1 or receipts[t.credit.receipt] > 1
                or links[t.debit.link] > 1
            ) else t.check() for t in self.transfers
        )
        gaps = []
        for category in sorted({g.category for g in self.gaps}):
            group = [g for g in self.gaps if g.category == category]
            count = len({g.sample for g in group})
            complete = all(g.licensed and g.independently_checked and g.replayed_correction
                           for g in group)
            gaps.append({"category": category, "distinct_samples": count,
                         "review_candidate": count > 1 and complete})
        return {
            "workflows": workflows, "transfer_checks": dict(transfer_checks),
            "combined_return": None, "source_gaps": sorted(
                gaps, key=lambda g: -int(g["distinct_samples"])),
            "execution_effect": False,
        }


if __name__ == "__main__":
    try:
        payload = sys.stdin.buffer.read(2_000_001)
        if len(payload) > 2_000_000:
            raise ValueError
        evidence = Evidence.model_validate_json(payload)
    except (ValidationError, ValueError):
        raise SystemExit("Invalid evidence input") from None
    print(json.dumps(evidence.report(), sort_keys=True))
