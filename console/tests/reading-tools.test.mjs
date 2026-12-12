import { test } from "node:test";
import assert from "node:assert/strict";
import { comparePassages } from "../app/lib/note-comparison.ts";
import { holdingWeight } from "../app/lib/portfolio-holdings.ts";

const old = { revision: "r1", note: "n", version: 1, author: "本人", speaker: "USER", date: "", block: 0, text: "等待新订单。\n存量稳定。" };
const current = { ...old, revision: "r2", version: 2, text: "等待续单。\n存量稳定。" };

test("reading compares only exact owner passages and reconstructs both texts", () => {
  const result = comparePassages(current, old);
  assert.equal(result.before.map(s => s.text).join(""), old.text);
  assert.equal(result.after.map(s => s.text).join(""), current.text);
  assert.equal(result.before.filter(s => s.changed).map(s => s.text).join(""), "新订");
  assert.equal(result.after.filter(s => s.changed).map(s => s.text).join(""), "续");
  for (const changed of [{ note: "other" }, { speaker: "QUOTE" }, { block: 1 }, { author: "other" }, { revision: "r1" }, { date: "2026-11-12" }]) {
    assert.equal(comparePassages(old, { ...current, ...changed }), null);
  }
  assert.equal(comparePassages({ ...old, text: "。".repeat(5000) }, { ...current, text: "。".repeat(5000) }), null);
});

test("allocation is absolute same-currency market value over positive verified account NAV", () => {
  const asOf = "2026-10-20T11:00:00Z";
  const account = { account_as_of: asOf, base_currency: "USD", net_assets: "10000" };
  const position = { currency: "USD", side: "long", market_value: "100.499999999999999999", market_price_at: asOf };
  assert.equal(holdingWeight(account, position), "1.00");
  assert.equal(holdingWeight(account, { ...position, side: "short", market_value: "-100.50" }), "1.01");
  assert.equal(holdingWeight(account, { ...position, market_value: "0" }), "0.00");
  for (const changed of [{ currency: "CNY" }, { market_value: null }, { market_value: "-5" }, { market_price_at: "2026-10-20T11:00:00.000001Z" }]) {
    assert.equal(holdingWeight(account, { ...position, ...changed }), null);
  }
  for (const changed of [{ net_assets: null }, { net_assets: "0" }, { warning_codes: ["MOOMOO_FUNDS_REPORT_CURRENCY_UNVERIFIED"] }]) {
    assert.equal(holdingWeight({ ...account, ...changed }, position), null);
  }
});
