import { test } from "node:test";
import assert from "node:assert/strict";
import { activityDigest } from "../app/lib/activity-receipt.ts";

test("activity recovery matches original Python request digests including escaped Unicode and field order", async () => {
  const args = ["activity-" + "a".repeat(36), "b".repeat(64), "TACTICAL", null];
  assert.equal(await activityDigest(...args, {}), "21948b30aa3ecaf7929e9ff6b422f01bb83a6f387d9c431be38b41905f002ede");
  const details = { sentence: "示例\t“甲”😄\x7f", process: "MIXED", role: "CORE" };
  const digest = await activityDigest(...args, details);
  assert.equal(digest, "636120e65a9557154057c10b89daa936c8098ce79a3c191dc51de3477d62d23f");
  assert.notEqual(await activityDigest(...args, { ...details, sentence: "示例" }), digest);
  assert.notEqual(await activityDigest(args[0], args[1], args[2], "journal_prior", details), digest);
});
