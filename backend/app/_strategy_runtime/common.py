from __future__ import annotations

from datetime import UTC, datetime
from decimal import Decimal
from typing import Any

from fastapi import HTTPException


def utc_now() -> datetime:
    return datetime.now(UTC)


clock = utc_now


def _now() -> datetime:
    return clock()


def _iso() -> str:
    return _now().isoformat()


def _decimal(value: Any, label: str = "数值") -> Decimal:
    try:
        result = Decimal(str(value))
    except Exception as exc:
        raise HTTPException(422, f"{label}格式无效") from exc
    if not result.is_finite():
        raise HTTPException(422, f"{label}格式无效")
    return result


def _text(value: Decimal) -> str:
    return format(value.quantize(Decimal("0.00000001")), "f")
