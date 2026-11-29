"""Share-basis evidence for reported SEC facts."""

from dataclasses import dataclass
from datetime import date
from decimal import Decimal, localcontext


@dataclass(frozen=True, slots=True)
class ReportedSplit:
    new_shares: int
    old_shares: int
    first_possible_date: date
    last_possible_date: date


@dataclass(frozen=True, slots=True)
class FilingShareBasis:
    document_url: str
    eps_precision: int | None
    shares_precision: int | None
    split: ReportedSplit | None


def consistent_split(
    earlier: tuple[Decimal, Decimal],
    later: tuple[Decimal, Decimal],
    original: FilingShareBasis,
    restated: FilingShareBasis,
    split: ReportedSplit,
) -> bool:
    """Check overlap of the tagged reporting intervals after a proved ratio."""
    def half_unit(precision: int | None) -> Decimal:
        return Decimal(0) if precision is None else Decimal(5).scaleb(-precision - 1)

    def overlaps(
        left: Decimal, right: Decimal, left_precision: int | None, right_precision: int | None,
        left_scale: int, right_scale: int,
    ) -> bool:
        gap = abs(left * left_scale - right * right_scale)
        tolerance = (
            half_unit(left_precision) * left_scale + half_unit(right_precision) * right_scale
        )
        return gap <= tolerance

    with localcontext() as ctx:
        ctx.prec = 50
        return overlaps(
            earlier[0], later[0], original.eps_precision, restated.eps_precision,
            split.old_shares, split.new_shares,
        ) and overlaps(
            earlier[1], later[1], original.shares_precision, restated.shares_precision,
            split.new_shares, split.old_shares,
        )
