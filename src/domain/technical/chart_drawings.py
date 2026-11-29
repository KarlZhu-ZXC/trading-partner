"""Bounded user-authored chart geometry; never technical or execution facts."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal, InvalidOperation

from domain.common.errors import InputValidationError
from domain.common.time import require_aware_datetime

DRAWING_POINTS = {
    "segment": (2, 2),
    "horizontalStraightLine": (1, 1),
    "priceChannelLine": (3, 3),
    "parallelStraightLine": (3, 3),
    "fibonacciLine": (2, 2),
    "brush": (2, 500),
    "simpleAnnotation": (1, 1),
}


@dataclass(frozen=True)
class DrawingPoint:
    timestamp: datetime
    value: str

    def __post_init__(self) -> None:
        require_aware_datetime(self.timestamp, field_name="timestamp")
        try:
            price = Decimal(self.value)
            exponent = price.as_tuple().exponent
            valid = (
                isinstance(self.value, str)
                and len(self.value) <= 48
                and price.is_finite()
                and abs(price) <= Decimal("1e18")
                and isinstance(exponent, int)
                and exponent >= -12
            )
        except (InvalidOperation, TypeError):
            valid = False
        if not valid:
            raise InputValidationError("Drawing anchors require bounded decimal strings.")


@dataclass(frozen=True)
class UserDrawing:
    tool: str
    points: tuple[DrawingPoint, ...]
    annotation: str = ""

    def __post_init__(self) -> None:
        bounds = DRAWING_POINTS.get(self.tool)
        if bounds is None or not bounds[0] <= len(self.points) <= bounds[1]:
            raise InputValidationError("Drawing tool or completed anchor count is invalid.")
        if (
            len(self.annotation) > 500
            or any(ord(char) < 32 for char in self.annotation)
            or any(char in self.annotation for char in "<>")
            or (self.tool != "simpleAnnotation" and self.annotation)
            or (self.tool == "simpleAnnotation" and not self.annotation.strip())
        ):
            raise InputValidationError("Annotations require 1–500 plain-text characters.")


def validate_drawing_canvas(
    drawings: tuple[UserDrawing, ...],
    *,
    timestamps: frozenset[datetime],
    cutoff: datetime | None,
    cutoff_allowed: bool,
) -> None:
    if len(drawings) > 100 or sum(len(item.points) for item in drawings) > 4000:
        raise InputValidationError("A version supports at most 100 drawings and 4000 anchors.")
    if cutoff is not None:
        require_aware_datetime(cutoff, field_name="cutoff")
        if not cutoff_allowed or not timestamps or not min(timestamps) <= cutoff <= max(timestamps):
            raise InputValidationError("Historical cutoff is unavailable or outside this snapshot.")
    for drawing in drawings:
        for point in drawing.points:
            if point.timestamp not in timestamps or (cutoff and point.timestamp > cutoff):
                raise InputValidationError("Every anchor must belong to a visible source bar.")
