import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { estimate } from "./mc2_host.mjs";

function usage() {
  const row = () => ({ requests: 0, outBytes: 0, functionGBms: 0 });
  return {
    teamUsedMilliCredits: 0, otherProjectedMilliCredits: 0, productionDeploys: 0,
    visits: row(), updates: row(), restores: row(), retries: row(), previews: row(), bots: row(),
  };
}

test("campaign illustration and separate team, retry, bot and preview usage", () => {
  const input = usage();
  input.productionDeploys = 4;
  input.visits.outBytes = 3_000_000_000;
  input.updates.requests = 50_000;
  input.restores.functionGBms = 7_200_000;
  assert.deepEqual(estimate(input), {
    action: "review-usage", projectedMilliCreditsCeiling: "150000", remainingMilliCreditsFloor: "150000",
  });
  input.teamUsedMilliCredits = 5000;
  input.otherProjectedMilliCredits = 10000;
  input.retries.functionGBms = 3_600_000;
  input.previews.outBytes = 2_000_000_000;
  input.bots.requests = 50_000;
  assert.equal(estimate(input).action, "freeze-acquisition");
  assert.equal(estimate(input).projectedMilliCreditsCeiling, "225000");
});

test("rounding for display never moves the decision across a threshold", () => {
  let prior = "monitor";
  for (const [credits, action] of [
    [150, "review-usage"], [225, "freeze-acquisition"],
    [270, "suspend-new-checkout"], [300, "plan-for-team-pause"],
  ]) {
    const input = usage();
    input.teamUsedMilliCredits = credits * 1000 - 1;
    input.visits.outBytes = 49999;
    assert.equal(estimate(input).action, prior);
    input.visits.outBytes++;
    assert.equal(estimate(input).action, action);
    prior = action;
  }
  const input = usage();
  input.productionDeploys = 21;
  assert.equal(estimate(input).remainingMilliCreditsFloor, "0");
});

test("reject partial forecasts, unsupported services and invalid counts", () => {
  for (const value of [null, undefined, -1, 1.5, "0", Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    const input = usage();
    input.retries.requests = value;
    assert.throws(() => estimate(input));
  }
  assert.throws(() => estimate({ ...usage(), serverHours: 2 }));
  assert.throws(() => estimate({ ...usage(), bots: null }));
  assert.throws(() => estimate({ ...usage(), otherProjectedMilliCredits: undefined }));
});

test("CLI fails closed for missing data and distinguishes forecast action from launch approval", () => {
  const script = fileURLToPath(new URL("./mc2_host.mjs", import.meta.url));
  const check = input => spawnSync(process.execPath, [script], { input, encoding: "utf8" });
  assert.equal(check("not JSON").status, 1);
  assert.equal(check("{}").status, 1);
  const low = check(JSON.stringify(usage()));
  assert.equal(low.status, 0);
  assert.equal(JSON.parse(low.stdout).commercialLaunch, "hold");
  const review = check(JSON.stringify({ ...usage(), teamUsedMilliCredits: 150000 }));
  assert.equal(review.status, 2);
  assert.equal(JSON.parse(review.stdout).action, "review-usage");
});
