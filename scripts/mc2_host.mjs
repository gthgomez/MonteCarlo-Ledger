// Netlify credit-based Free, Functions only. See docs/campaign/MC2_HOSTING.md.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// Integer units keep the exact 50%, 75%, 90% and 100% boundaries.
const units = 450_000_000n; // lcm(1e9 / 20, 10000 / 2, 3600000 / 10)
const cap = 300n * units;
const traffic = ["requests", "outBytes", "functionGBms"];

function checkKeys(value, expected) {
  if (!value || Object.keys(value).sort().join("|") !== [...expected].sort().join("|")) {
    throw new Error(`Expected exactly ${expected.join(", ")}`);
  }
}

function count(value) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error("Expected nonnegative safe integer");
  return BigInt(value);
}

export function estimate(input) {
  const groups = ["visits", "updates", "restores", "retries", "previews", "bots"];
  checkKeys(input, ["teamUsedMilliCredits", "otherProjectedMilliCredits", "productionDeploys", ...groups]);
  const used = count(input.teamUsedMilliCredits) * (units / 1000n);
  let total = used + count(input.otherProjectedMilliCredits) * (units / 1000n)
    + count(input.productionDeploys) * 15n * units;
  for (const group of groups) {
    const row = input[group];
    checkKeys(row, traffic);
    total += count(row.requests) * (units / 5000n)
      + count(row.outBytes) * (units / 50_000_000n)
      + count(row.functionGBms) * (units / 360_000n);
  }
  const action = total >= cap ? "plan-for-team-pause"
    : total >= 270n * units ? "suspend-new-checkout"
    : total >= 225n * units ? "freeze-acquisition"
    : total >= 150n * units ? "review-usage" : "monitor";
  return {
    action,
    projectedMilliCreditsCeiling: String((total * 1000n + units - 1n) / units),
    remainingMilliCreditsFloor: String((total < cap ? cap - total : 0n) * 1000n / units),
  };
}

// The CLI never grants launch clearance. Local measurements cannot prove team state.
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const result = estimate(JSON.parse(readFileSync(0, "utf8")));
    console.log(JSON.stringify({ ...result, commercialLaunch: "hold" }));
    if (result.action !== "monitor") process.exitCode = 2;
  } catch (error) {
    console.error("Hold. Invalid or incomplete usage input.", error.message);
    process.exitCode = 1;
  }
}
