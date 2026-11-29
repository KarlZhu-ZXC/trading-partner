import assert from "node:assert/strict";
import test from "node:test";
import { budgetFunding, matchesBudgetResult, observedBuyDetails, validateBudgetRows } from "../app/lib/portfolio-budget.ts";
const row = (changes = {}) => ({ instrument_id: "equity:US:BUD", price: "100", quantity: "5", market: "US", ...changes });
const account = { snapshot_id: "snapshot_budget", account_ref: "synthetic", provider: "schwab", environment: "real", currency: "USD" };
test("working-order details belong to the selected snapshot and its own buy inputs", () => {
  const instrument_id = row().instrument_id;
  const order = { snapshot_id: account.snapshot_id, provider_order_id: "example", instrument_id, status: "partial",
    quantity: "4", filled_quantity: "1", remaining_quantity: "3", limit_price: null, price_currency: "USD", submitted_at: null };
  const result = { account, inputs: [row()], observed_open_buy_instruments: [instrument_id], observed_open_buy_count: 1, observed_open_buy_orders: [order] };
  assert.deepEqual(observedBuyDetails(result), [order]);
  const unknown = { ...order, filled_quantity: null, remaining_quantity: null };
  assert.deepEqual(observedBuyDetails({ ...result, observed_open_buy_orders: [unknown] }), [unknown]);
  for (const change of [{ snapshot_id: "other" }, { instrument_id: "equity:US:OTHER" }, { remaining_quantity: null }]) {
    assert.deepEqual(observedBuyDetails({ ...result, observed_open_buy_orders: [{ ...order, ...change }] }), []);
  }
  assert.deepEqual(observedBuyDetails({ ...result, inputs: [] }), []);
  assert.deepEqual(observedBuyDetails({ account, inputs: [row()] }), []);
  assert.deepEqual(observedBuyDetails({ ...result, observed_open_buy_count: 2, observed_open_buy_orders: [order, order] }), []);
});
test("exact positive decimals, ordinary US whole shares and bounded inputs", () => {
  assert.deepEqual(validateBudgetRows([row()]), [{}]);
  assert.deepEqual(validateBudgetRows([row({ price: "9999999999999999.123456789012", quantity: "5.000" })]), [{}]);
  for (const price of ["", "0", "-1", "1e1000", "10000000000000000", "0.0000000000001"]) assert.ok(validateBudgetRows([row({ price })])[0].price);
  assert.ok(validateBudgetRows([row({ quantity: "5.000000000001" })])[0].quantity);
  assert.deepEqual(validateBudgetRows([row({ market: "A_SHARE", quantity: "1.5" })]), [{}]);
  assert.ok(validateBudgetRows([row({ instrument_id: "" })])[0].instrument_id);
});
test("duplicate assets require one exact price without binary float collapse", () => {
  assert.deepEqual(validateBudgetRows([row({ price: "100.000" }), row({ price: "0100" })]), [{}, {}]);
  const errors = validateBudgetRows([row({ price: "9999999999999999.000000000001" }), row({ price: "9999999999999999.000000000002" })]);
  assert.ok(errors.every(error => error.price));
});
test("response binding preserves exact account environment and inputs", () => {
  const inputs = [row()];
  const result = { account, inputs: [{ instrument_id: inputs[0].instrument_id, price: "1E+2", quantity: "5.0" }], execution_effect: false };
  assert.equal(matchesBudgetResult(result, account, inputs), true);
  for (const key of ["snapshot_id", "provider", "environment", "account_ref", "currency"]) assert.equal(matchesBudgetResult({ ...result, account: { ...account, [key]: "other" } }, account, inputs), false);
  assert.equal(matchesBudgetResult({ ...result, inputs: [row({ quantity: "5.000000000001" })] }, account, inputs), false);
  assert.equal(matchesBudgetResult({ ...result, inputs: [] }, account, inputs), false);
  assert.equal(matchesBudgetResult({ ...result, execution_effect: true }, account, inputs), false);
  assert.match(budgetFunding("UNKNOWN"), /未知/);
  assert.match(budgetFunding("WITHIN_BOOK_CASH"), /不代表可执行/);
});
