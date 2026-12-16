"""Local reading cues for owner-authored text. Never establish a fill or its motive."""

import re

TERMS = {
    "ADD": r"接回来|加仓|增持|补仓|买入|建仓|开仓",
    "REDUCE": r"减了(?=一半|半仓)|减仓|减持|清仓|卖出|出掉|止盈|止损",
    "HEDGE": r"对冲|套保",
}
_ACTION = re.compile("|".join(f"(?P<{key}>{pattern})" for key, pattern in TERMS.items()))
# Include full multiline quotations. An unmatched opener keeps the rest unattributed.
_QUOTE = re.compile(
    r"(^[ \t]*>[^\n]*|“[^”]*(?:”|\Z)|「[^」]*(?:」|\Z)|『[^』]*(?:』|\Z)|"
    r'"[^"]*(?:"|\Z)|‘[^’]*(?:’|\Z)|＂[^＂]*(?:＂|\Z))',
    re.MULTILINE,
)
_SENTENCE = re.compile(r"[^。；;！!？?\n]+[？?]?")
_CLAUSE = re.compile(
    r"[，,]|但是|不过|然而|(?<!不)但|并且|并(?=已|准备|计划|考虑|打算|没有|未)"
    r"|而是|(?<=[仓入出持])只(?=减仓|加仓|买入|卖出|清仓)"
    r"|(?<=后)(?=今天|昨天|我|准备|计划|考虑)"
)
_SPEAKER = re.compile(
    r"转述|客户|群里.{0,8}说|有人|(?<!其)他们?|她们?|朋友|别人|主力|机构|外资|基金经理|分析师|券商|研报|建议|原文|引用|"
    r"公司公告|上市公司|大股东|控股股东|董监高|管理层|听说|据说|表示|声称|说[：:]|"
    r"(?<!我)说(?=已|今天|昨天|上周|昨晚|刚|准备|打算|计划)|[“”「」『』]"
)
_OWNER = re.compile(r"^(?:而|可是|其实|至于)?(?:我(?:自己)?|本人)")
_IF = re.compile(
    r"如果|若|假[如设使]|要是|倘|一旦|才会|除非|否则|即使|等到|届时|(?:后|时)再|"
    r"可能|或许|大概|不排除|(?:跌破|突破).{0,12}(?:再|才|则|就|后)"
)
_QUESTION = re.compile(
    r"是否|是不是|会不会|能不能|能否|要不要|该不该|需不需要|可不可以|如何|怎么办|吗$|[?？]"
)
_PLAN = re.compile(r"考虑|打算|计划|准备|想要|希望|拟|将|预计|倾向|目标是|决定|明天|下周")
_NEGATIVE = re.compile(r"不(?!过|仅|但)|没|未|无意|避免|禁止|别|放弃|取消|拒绝|暂停|无需|并非|暂缓")
_NEAR_MISS = re.compile(r"差一?点(?:儿)?|险些|几乎就")
_TENTATIVE = re.compile(r"以为|似乎|好像|本应|应该|(?<!不)可以|早知道|假装|记不清")
_ORDER = re.compile(
    r"挂了?单|委托|下了?单|限价单|市价单|订单|撤单|撤销|没(?:有)?成交|未成交|待成交"
)
_ZERO_FILL = re.compile(r"成交(?:数量|量)?(?:为|是|了)?(?:零|0+(?:[.]0+)?)(?![0-9.])股?")
_EXECUTED = re.compile(r"(?:已|已经|全部|部分|成功)成交(?!量)")
_WATCH = re.compile(r"观察|复盘|回顾|研究|分析|查看|关注|留意|跟踪|讨论|看了|看到|等待|模拟|看见")
_NOUN = re.compile(
    r"的?(?:信号|区域|条件|点位|机会|位置|时机|记录|原因|理由|逻辑|依据|策略|价位|区间|指标|位|点|线|风险|想法)"
)
_MET = re.compile(r"达成|满足|成立|触发|具备")
_DONE = re.compile(
    r"(?:已(?:经)?|刚刚?|实际|执行|完成|今天|昨日|昨天|昨晚|今日|早上|上周|刚才)"
    r"(?:才|又|再|先|已|经|部分|分批|逢低|主动){0,6}$"
)
_PAST = re.compile(
    r"^(?:我|本人)?(?:实际上|实际|事实上)?(?:我|本人)?(?:昨天|昨日|昨晚|上周|刚刚|已经|实际已|(?:今天|今日)(?:已|刚))"
)
_CORRECTION = r"^(?:后来|最终|最后|随后|结果|其实|实际上|但)?"
_CANCELLED = re.compile(
    _CORRECTION + r"(?:还是|决定)?(?:忍住了?|不动了?|(?:没(?:有)?|未能?)(?:下单|操作|出手))$"
    r"|" + _CORRECTION + r"(?:取消|放弃|作罢|(?:没(?:有)?|未能?)执行)"
)
_NO_FILL = re.compile(
    _CORRECTION + r"(?:还是)?(?:一股[也都])?(?:没(?:有)?|未能?)([买卖])(?:到|掉|成|了)?$"
)
_ORDER_UPDATE = re.compile(
    _CORRECTION + r"(?:挂单|委托|订单)?(?:尚|还|仍|并|最终)?"
    r"(?:没(?:有)?成交|未成交|撤单|已撤单|已撤销|待成交|被拒|拒单|撤掉.{0,8}(?:单|委托))"
)
_FILLED_UPDATE = re.compile(
    _CORRECTION + r"(?:只有?)?(?:已(?:经)?|全部|部分|成功)成交了?"
    r"(?:一半|[一二三四五六七八九十两]+股|[0-9]+(?:[.][0-9]+)?股)?$"
)
_FAILED = re.compile(
    r"^(?:失败|未遂|不成功|未执行|未能执行|(?:的)?(?:计划|想法)(?:已|被)?(?:取消|放弃))"
)
_OTHER_SUBJECT = re.compile(r"^(?:老|小)[\u4e00-\u9fff]{1,2}(?=昨天|今天|上周|已经|刚|已|昨晚)")


def _mode(clause: str, before: str, after: str, *, conditional: bool) -> str:
    if re.search(r"才怪|的说法(?:是)?错的", after):
        return "NEGATED"
    if re.search(r"模拟盘|模拟交易|非实盘|不是实盘", clause):
        return "OBSERVATION"
    if conditional:
        return "CONDITIONAL"
    if _QUESTION.search(clause):
        return "QUESTION"
    if _FAILED.match(after):
        return "NEGATED"
    if _NOUN.match(after):
        if "条件" in after and _MET.search(clause) and not _NEGATIVE.search(clause):
            return "CONDITION_MET"
        return "OBSERVATION"
    if _WATCH.search(before):
        return "OBSERVATION"
    if _NEAR_MISS.search(before):
        return "UNCERTAIN" if _NEGATIVE.search(before) else "NEGATED"
    if _TENTATIVE.search(before) or _OTHER_SUBJECT.search(before):
        return "UNCERTAIN"
    if _ZERO_FILL.search(clause):
        return "ORDER_ONLY"
    if _ORDER.search(clause) or after.startswith("单"):
        if _EXECUTED.search(clause) and not _NEGATIVE.search(clause) and not _PLAN.search(before):
            return "SELF_REPORTED"
        return "ORDER_ONLY"
    if _NEGATIVE.search(before):
        return "NEGATED"
    if _PLAN.search(before) or after.startswith("计划"):
        return "INTENT"
    if _DONE.search(before) or after.startswith(("了", "完毕", "完成", "成功", "过")):
        return "SELF_REPORTED"
    return "UNCERTAIN"


def _followup(clause: str, term: str, mode: str) -> str:
    """Only an adjacent, verbless correction can qualify the preceding action."""
    if _QUESTION.search(clause):
        return mode
    if re.fullmatch(
        r"(?:但|其实)?(?:只|仅)?(?:是|是在|在)?(?:模拟盘|模拟交易|非实盘|不是实盘)", clause
    ):
        return "OBSERVATION"
    if mode in {"INTENT", "SELF_REPORTED", "UNCERTAIN"}:
        if re.fullmatch(
            r"(?:实际|最后|其实|最终)?(?:只|只是|仅)?(?:挂了?单|委托)(?:后撤了?|已撤销)?", clause
        ):
            return "ORDER_ONLY"
        if _ORDER_UPDATE.search(clause) or _ZERO_FILL.search(clause):
            return "ORDER_ONLY"
        if (miss := _NO_FILL.fullmatch(clause)) and (
            (miss[1] == "买" and term == "ADD") or (miss[1] == "卖" and term == "REDUCE")
        ):
            return "NEGATED"
    if mode == "ORDER_ONLY" and _FILLED_UPDATE.fullmatch(clause) and not _ZERO_FILL.search(clause):
        return "SELF_REPORTED"
    if mode in {"INTENT", "UNCERTAIN"} and _CANCELLED.search(clause):
        return "NEGATED"
    return mode


def action_language(text: str) -> list[tuple[str, str]]:
    """Separate quotation, speaker and conditional scope before attributing each verb."""
    cues: list[tuple[str, str]] = []
    for index, span in enumerate(_QUOTE.split(text)):
        if index % 2:
            cues.extend((verb.lastgroup or "", "QUOTED") for verb in _ACTION.finditer(span))
            continue
        previous_single = False
        for sentence in _SENTENCE.findall(span):
            # A correction applies only to an unambiguous action in the previous sentence.
            if previous_single and re.fullmatch(
                r"\s*(?:更正|纠正|说错了)[：:,， ]*(?:刚才那笔|实际|其实)?"
                r"(?:没(?:有)?成交|未成交|是模拟盘|不是实盘)\s*",
                sentence,
            ):
                term, prior = cues[-1]
                if prior in {"SELF_REPORTED", "INTENT", "UNCERTAIN"}:
                    cues[-1] = term, "OBSERVATION" if "盘" in sentence else "ORDER_ONLY"
            previous_single = len(_ACTION.findall(sentence)) == 1
            reported = conditional = adjacent = False
            for part in _CLAUSE.split(sentence):
                clause = part.strip()
                if not clause:
                    continue
                if _OWNER.search(clause):
                    reported = False
                reported = reported or bool(_SPEAKER.search(clause))
                if _IF.search(clause):
                    conditional = True
                elif _PAST.search(clause):
                    conditional = False
                if not _ACTION.search(clause):
                    if adjacent and not reported and not conditional:
                        term, prior = cues[-1]
                        cues[-1] = term, _followup(clause, term, prior)
                    adjacent = False
                    continue
                adjacent = True
                # Bound work per verb even for a very long unpunctuated note.
                for verb in _ACTION.finditer(clause):
                    nearby = clause[max(0, verb.start() - 64) : verb.end() + 32]
                    mode = (
                        "REPORTED"
                        if reported
                        else _mode(
                            nearby,
                            clause[max(0, verb.start() - 64) : verb.start()],
                            clause[verb.end() : verb.end() + 32],
                            conditional=conditional,
                        )
                    )
                    cues.append((verb.lastgroup or "", mode))
    return cues
