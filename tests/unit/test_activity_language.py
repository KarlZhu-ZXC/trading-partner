"""Additional contrast cases kept separate from the frozen model comparison set."""

import pytest

from domain.portfolio.activity_language import action_language


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("我本来打算加仓，最后还是没买", "ADD:NEGATED"),
        ("我计划加仓，挂单后撤了", "ADD:ORDER_ONLY"),
        ("今天准备加仓，结果没下单", "ADD:NEGATED"),
        ("我昨天加仓了。更正，实际没成交。", "ADD:ORDER_ONLY"),
        ("我昨天加仓了。更正，股票代码写错。", "ADD:SELF_REPORTED"),
        ("我已经加仓了，但只是在模拟盘。", "ADD:OBSERVATION"),
        ("客户今天已经减仓了。", "REDUCE:REPORTED"),
        ("我加仓了才怪。", "ADD:NEGATED"),
        ("群里都在说我加仓了，其实我没动。", "ADD:REPORTED"),
        ("如果业绩好就加仓，实际上我已经减仓了。", "ADD:CONDITIONAL REDUCE:SELF_REPORTED"),
        ("昨天我减了一半，今天接回来一点。", "REDUCE:UNCERTAIN ADD:SELF_REPORTED"),
        ("我差点就买入了。", "ADD:NEGATED"),
        ("今天差一点减仓了。", "REDUCE:NEGATED"),
        ("幸亏没有跟着加仓。", "ADD:NEGATED"),
        ("今天买入，结果一股也没买到。", "ADD:NEGATED"),
        ("今天卖出，最后一股也没卖掉。", "REDUCE:NEGATED"),
        ("今天买入，但订单被拒了。", "ADD:ORDER_ONLY"),
        ("今天买入，已成交一半，剩下的撤单了。", "ADD:SELF_REPORTED"),
        ("今天买入，后来撤掉了剩余委托。", "ADD:ORDER_ONLY"),
        ("我挂单买入，已成交一半。", "ADD:SELF_REPORTED"),
        ("昨天挂单卖出，今天仍未成交。", "REDUCE:ORDER_ONLY"),
        ("昨天没加仓只减仓了。", "ADD:NEGATED REDUCE:SELF_REPORTED"),
        ("今天没有减仓而是买入了。", "REDUCE:NEGATED ADD:SELF_REPORTED"),
        ("今天没买入也没有减仓。", "ADD:NEGATED REDUCE:NEGATED"),
        ("如果反弹就卖出，我今天已经加仓了。", "REDUCE:CONDITIONAL ADD:SELF_REPORTED"),
        ("假如价格回到前低，我今天买入。", "ADD:CONDITIONAL"),
        ("今天可以买入了。", "ADD:UNCERTAIN"),
        ("我以为已经减仓了。", "REDUCE:UNCERTAIN"),
        ("我记不清是不是已经加仓了。", "ADD:QUESTION"),
        ("今天买入是不是太早了。", "ADD:QUESTION"),
        ("今天买入会不会太激进。", "ADD:QUESTION"),
        ("群里有人说已经买入了。", "ADD:REPORTED"),
        ("公司公告今天已增持。", "ADD:REPORTED"),
        ("大股东昨天减持了。", "REDUCE:REPORTED"),
        ("我今天已经买入，等下周再看是否加仓。", "ADD:SELF_REPORTED ADD:QUESTION"),
        ("模拟盘今天加仓了，实盘还没买入。", "ADD:OBSERVATION ADD:NEGATED"),
        ("我早盘买入了，今天不再加仓。", "ADD:SELF_REPORTED ADD:NEGATED"),
        ("今天买入，最终没有卖掉。", "ADD:SELF_REPORTED"),
        ("我的卖出委托，已成交0股。", "REDUCE:ORDER_ONLY"),
        ("今天买入委托已成交0股。", "ADD:ORDER_ONLY"),
        ("今天挂单买入，已成交0.00股。", "ADD:ORDER_ONLY"),
        ("今天买入，成交量为零。", "ADD:ORDER_ONLY"),
        ("今天挂单买入，已成交0.5股。", "ADD:SELF_REPORTED"),
        ("今天挂单买入，已成交10股。", "ADD:SELF_REPORTED"),
        ("昨天买入后差点卖出了。", "ADD:SELF_REPORTED REDUCE:NEGATED"),
        ("我差点没有买入。", "ADD:UNCERTAIN"),
        ("大股东刚刚买入，我还没跟着加仓。", "ADD:REPORTED ADD:NEGATED"),
        ("我已买入，剩下的订单取消了。", "ADD:SELF_REPORTED"),
        ("我之前以为已买入，但其实没买到。", "ADD:NEGATED"),
    ],
)
def test_speaker_modality_and_local_correction(text, expected):
    assert [f"{term}:{mode}" for term, mode in action_language(text)] == expected.split()
