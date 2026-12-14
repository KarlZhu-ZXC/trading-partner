"""Small, deterministic review queue. A prompt never asserts intent."""

import hashlib
import json
from collections import Counter, defaultdict
from typing import Any

from domain.portfolio.activity_review import Operation, product_reference


def rank_questions(
    operations: list[Operation],
    actions: list[dict[str, Any]],
    hints: list[dict[str, str]],
) -> list[dict[str, Any]]:
    notes = {q["review_key"]: q["question"] for q in hints}
    groups = defaultdict(list)
    themes = defaultdict(list)
    for op, row in zip(operations, actions, strict=True):
        first = op.fills[0]
        if op.cash_management or not first.instrument_id:
            continue
        key = (first.provider, first.account_ref, first.currency)
        groups[(*key, first.instrument_id)].append((op, row))
        ref = product_reference(first.instrument_id)
        if ref and row["side"] == "buy":
            themes[key, ref.theme].append((ref.daily_multiple, row))
    opposing = {
        row["review_key"]: theme
        for (_, theme), items in themes.items()
        if len({multiple > 0 for multiple, _ in items}) > 1
        for _, row in items
    }
    selected: dict[tuple[object, ...], tuple[tuple[Any, ...], dict[str, Any]]] = {}
    for scope, items in groups.items():
        counts = Counter(op.action for op, _ in items)
        for op, row in items:
            if row.get("reason") and row["reason"]["purpose"] != "WITHDRAWN":
                continue
            key = row["review_key"]
            repeated = counts[op.action]
            target = scope[-1]
            if op.action == "REENTER":
                code, importance = "REENTRY", 5
                prompt = "对照上次退出理由，区分新信号、原判断重试和对冲。"
            elif key in opposing:
                code, importance, target = "OPPOSING_PRODUCTS", 4, opposing[key]
                prompt = "按当前产品资料，同一账户买过方向相反的工具。核对基准和持有期限。"
            elif op.action == "OPEN" and repeated >= 2:
                code, importance = "REPEATED_OPEN", 3
                prompt = f"观察到 {repeated} 次开仓。每次重新参与时新增了什么依据？"
            elif key in notes:
                code, importance, prompt = "REVISIT_NOTE", 2, notes[key]
            elif op.action in {"ADD", "REDUCE"} and repeated >= 2:
                code, importance = "SCALE_PATH", 2
                prompt = f"本期出现 {repeated} 次同类调整。每次触发条件有何区别？"
            elif reminder := (row.get("previous_reason") or {}).get("reminder"):
                code, importance = "PRIOR_REASON", 1
                prompt = "上次同向记录为「" + row["previous_reason"]["label"] + "」。" + reminder
            else:
                continue
            if code == "REENTRY":
                exit_reason = next(
                    (
                        link.get("reason_at_fill")
                        for link in row["prior_actions"]
                        if link["action"] == "CLOSE"
                    ),
                    None,
                )
                if (
                    exit_reason
                    and not exit_reason.get("revised")
                    and not exit_reason.get("inactive")
                ):
                    prompt = (
                        "上次退出记录为「"
                        + exit_reason["label"]
                        + "」。本次重新参与的依据有什么变化？"
                    )
            confidence = "CUE" if code == "REVISIT_NOTE" else "LEDGER"
            rank = (
                importance,
                not op.ambiguity,
                confidence == "LEDGER",
                min(repeated, 5),
                op.fills[-1].occurred_at,
                key,
            )
            slot = (*scope[:-1], target)
            if slot not in selected or selected[slot][0] < rank:
                selected[slot] = (
                    rank,
                    {
                        "code": code,
                        "scope": target,
                        "question": prompt,
                        "review_key": key,
                        "basis": confidence,
                        "observations": repeated,
                    },
                )
    ranked = [item for _, item in sorted(selected.values(), key=lambda pair: pair[0], reverse=True)]
    # Only the first three are shown. Reopen when a source revision changes,
    # even when the question text and first fill are identical.
    targets = {q["review_key"]: q for q in ranked[:3]}
    for row in actions:
        if (question := targets.get(row["review_key"])) is None:
            continue
        evidence = [
            question["code"], question["scope"], question["question"], row["review_key"],
            row.get("last_fill_at"), row.get("quantity"), row.get("fill_count"),
            (row.get("reason") or {}).get("version_id"),
            (row.get("previous_reason") or {}).get("version_id"),
            (row.get("prior_note") or {}).get("note_revision_id"),
            [(link["review_key"], (link.get("reason_at_fill") or {}).get("version_id"),
              link.get("latest_recorded_at")) for link in row.get("prior_actions", ())],
        ]
        question["evidence_version"] = hashlib.sha256(json.dumps(evidence).encode()).hexdigest()
    return ranked
