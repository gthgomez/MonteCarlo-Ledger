import test from "node:test";
import assert from "node:assert/strict";
import { exercise, initial, permitted, type Action, type Exercise } from "../billing/exercise";
import { AccountSession } from "../billing/access";

const run = (start: Exercise, ...actions: Action[]) => actions.reduce(exercise, start);
const paid = run(initial, "signIn", "consent", "submit", "return", "verify");

test("consent is specific to price, redirects do not grant rights, abandonment and failure keep Free", () => {
  const annual = run(initial, "signIn", "consent", "year", "submit");
  assert.equal(annual.checkout, "idle");
  const pending = run(annual, "consent", "submit");
  assert.equal(pending.checkout, "pending");
  assert.equal(run(pending, "submit", "verify"), pending);
  const returned = run(pending, "return");
  assert.equal(permitted(returned, "weeklyReview"), false);
  for (const action of ["abandon", "decline", "signOut"] as const) {
    assert.equal(run(returned, action, "verify").receipt, null);
  }
  assert.equal(run(returned, "verify").receipt?.until, Date.UTC(2031, 0, 1));
});

test("renewal changes apply at term end, cancel leaves prepaid access, downgrade keeps saved results", () => {
  assert.equal(paid.receipt?.until, Date.UTC(2030, 1, 1));
  const switched = run(paid, "year", "consent", "submit");
  assert.equal(switched.receipt?.interval, "month");
  const renewed = run(switched, "renew");
  assert.equal(renewed.receipt?.interval, "year");
  assert.equal(renewed.receipt?.until, Date.UTC(2031, 1, 1));
  const canceled = run(renewed, "cancel", "signOut");
  assert.equal(permitted(canceled, "weeklyReview"), false);
  const restored = run(canceled, "signIn");
  assert.equal(permitted(restored, "weeklyReview"), true);
  assert.equal(run(restored, "renew"), restored);
  for (const result of [run(restored, "expire"), run(paid, "refund"), run(paid, "failRenewal")]) {
    assert.equal(permitted(result, "weeklyReview"), false);
    assert.ok(permitted(result, "readSaved") && permitted(result, "export"));
  }
});

test("an empty authoritative restore does not reset the session revision", async () => {
  const session = new AccountSession(() => 0);
  session.signIn("sample");
  await session.restore(async () => paid.receipt);
  assert.ok(session.can("weeklyReview"));
  await session.restore(async () => null);
  await session.restore(async () => paid.receipt);
  assert.equal(session.can("weeklyReview"), false);
  await session.restore(async () => run(paid, "renew").receipt);
  assert.ok(session.can("weeklyReview"));
});
