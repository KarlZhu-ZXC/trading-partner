"""Time-bounded owner recollections. Never infer a thesis or a plan from a trade."""

from collections import defaultdict
from datetime import date, datetime
from typing import Any

from application.services.activity_reason_service import ReasonHistory, fill_fingerprint, fill_scope
from domain.portfolio.activity_review import Operation, product_reference


def is_active(reason: dict[str, Any], today: date) -> bool:
    return (
        reason.get("lesson") == "ADOPTED"
        and reason.get("applicability") in {"INSTRUMENT", "ACCOUNT"}
        and (not reason.get("valid_through") or reason["valid_through"] >= today.isoformat())
    )


def build_memory(
    history: list[Operation],
    current: list[Operation],
    actions: list[dict[str, Any]],
    versions: ReasonHistory,
    today: date,
) -> list[dict[str, Any]]:
    if not versions:
        for op, empty_record in zip(current, actions, strict=True):
            if not op.cash_management and op.fills[0].instrument_id:
                empty_record["feedback_history"] = ()
                empty_record["lesson_active"] = False
                if not op.ambiguity:
                    empty_record["similar"] = []
        return []
    by_key = {op.key: action for op, action in zip(current, actions, strict=True)}
    groups: dict[tuple[object, ...], list[dict[str, Any]]] = defaultdict(list)
    examples: dict[tuple[object, ...], list[dict[str, Any]]] = defaultdict(list)
    available: list[tuple[datetime, tuple[object, ...], dict[str, Any]]] = []
    lookups: list[tuple[datetime, tuple[object, ...], dict[str, Any]]] = []
    for op in reversed(history):
        fill = op.fills[0]
        if op.cash_management or not fill.instrument_id:
            continue
        saved = versions.get(fill_scope(fill), ()) if versions else ()
        reason = saved[-1] if saved else {}
        if reason.get("purpose") == "WITHDRAWN":
            reason = {}
        row = by_key.get(op.key)
        if row is not None:
            row["feedback_history"] = saved
            row["lesson_active"] = is_active(reason, today)
        if op.ambiguity:
            continue
        product = product_reference(fill.instrument_id)
        nature = (
            (product.product_type, product.daily_multiple)
            if product
            else (fill.instrument_id.partition(":")[0], None)
        )
        base = (fill.instrument_id, fill.currency, nature, op.action)
        account = (fill.provider, fill.account_ref)
        role = reason.get("role") or reason.get("purpose")
        if row is not None:
            lookups.append((fill.occurred_at, (*base, account, role), row))
        if not reason or (reason.get("lesson") and not is_active(reason, today)):
            continue
        owner = None if reason.get("applicability") == "INSTRUMENT" else account
        item = {
            "review_key": row["review_key"] if row is not None else fill_fingerprint(fill),
            "version_id": reason["version_id"],
            "recorded_at": reason["recorded_at"],
            "last_fill_at": op.fills[-1].occurred_at.isoformat(),
            "adherence": reason.get("adherence"),
            "purpose": reason["purpose"],
            "role": role,
            "label": reason["label"],
            "has_sentence": reason["has_sentence"],
            "scope": reason.get("applicability", "ACCOUNT"),
            "active": is_active(reason, today),
        }
        visible = max(op.fills[-1].occurred_at, datetime.fromisoformat(reason["recorded_at"]))
        for match_role in (role, None):
            available.append((visible, (*base, owner, match_role), item))
        if item["active"]:
            groups[(*base, owner, role, reason["purpose"])].append(item)

    # An after-the-fact edit must not evict older, already visible examples.
    def last_fill(entry: dict[str, Any]) -> datetime:
        return datetime.fromisoformat(entry["last_fill_at"])

    available.sort(key=lambda event: event[0])
    offset = 0
    for cutoff, lookup, action in sorted(lookups, key=lambda request: request[0]):
        while offset < len(available) and available[offset][0] < cutoff:
            _, key, candidate = available[offset]
            offset += 1
            bucket = examples[key]
            bucket.append(candidate)
            bucket.sort(key=last_fill, reverse=True)
            del bucket[3:]
        shared = (*lookup[:-2], None, lookup[-1])
        action["similar"] = sorted(
            examples.get(lookup, []) + examples.get(shared, []),
            key=last_fill,
            reverse=True,
        )[:3]

    visible_keys = {row["review_key"] for row in actions}
    return [
        {
            "instrument_id": key[0],
            "currency": key[1],
            "action": key[3],
            "count": len(items),
            "purpose": items[-1]["label"],
            "scope": items[-1]["scope"],
            "versions": [item["version_id"] for item in reversed(items[-12:])],
        }
        for key, items in groups.items()
        if len(items) >= 2 and any(item["review_key"] in visible_keys for item in items)
    ]
