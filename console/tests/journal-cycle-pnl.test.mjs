import assert from "node:assert/strict";
import test from "node:test";
import { closedCyclePnl } from "../app/lib/journal-cycle-pnl.ts";

test("closed-cycle money remains exact by native currency and fee basis", () => {
  const closed = { status: "CLOSED", currency: "USD" };
  assert.deepEqual(closedCyclePnl([
    { ...closed, net_realized_pnl: "9007199254740993.01" },
    { ...closed, net_realized_pnl: "-9007199254740993.00", gross_realized_pnl: "10" },
    { ...closed, net_realized_pnl: null, gross_realized_pnl: "-1" },
    { ...closed, currency: "HKD", net_realized_pnl: "0" },
    { ...closed, currency: null, net_realized_pnl: "99" },
    { ...closed, status: "OPEN", net_realized_pnl: "77" },
  ]), { closed: 5, amounts: [
    { currency: "HKD", basis: "net", amount: "0", count: 1 },
    { currency: "USD", basis: "net", amount: "0.01", count: 2 },
    { currency: "USD", basis: "gross", amount: "9", count: 2 },
  ] });
  assert.deepEqual(closedCyclePnl([{ ...closed, net_realized_pnl: null }]), { closed: 1, amounts: [] });
});
