import assert from "node:assert/strict";
import test from "node:test";
import { closedCyclePnl, cyclePnlPresentation } from "../app/lib/journal-cycle-pnl.ts";

test("cycle money requires a native currency and preserves exact amounts", () => {
  const net = { currency: "USD", net_realized_pnl: "9007199254740993.01" };
  assert.equal(cyclePnlPresentation(net).value, "$9,007,199,254,740,993.01");
  assert.equal(cyclePnlPresentation({ ...net, currency: null }).value, "Unavailable");
  assert.equal(cyclePnlPresentation({ ...net, net_realized_pnl: " " }).value, "Unavailable");
  assert.equal(cyclePnlPresentation({ ...net, net_realized_pnl: "0" }).value, "$0.00");
  assert.equal(cyclePnlPresentation({ currency: "EUR", gross_realized_pnl: "-2" }).tone, "negative");
});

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
