import { expect, test } from "@playwright/test";
import { DEFAULT_ASSUMPTIONS } from "../src/lib/assumptions";
import { ASSUMPTIONS_STORAGE_KEY } from "../src/lib/assumptions-persistence";
import { LEDGER_STORAGE_KEY } from "../src/lib/persistence";
import { closeWorkspaceMenuIfOpen, openSection } from "./helpers/nav";

test.describe("Midnight Glass UI fidelity", () => {
  test("desktop home and design showcase render clean surfaces, provisional brand, and theme parity", async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "Desktop layout and sidebar rail check.");
    await page.emulateMedia({ colorScheme: "dark" });
    await page.setViewportSize({ width: 1536, height: 864 });

    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const failedAssets: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));
    page.on("response", (res) => {
      if (res.status() >= 400 && !res.url().includes("/api/vault")) {
        failedAssets.push(`${res.status()} ${res.url()}`);
      }
    });

    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1, name: "Home" })).toBeVisible();
    await expect(page.locator("svg.lucide-leaf")).toHaveCount(0);
    await expect(page.locator("aside.workspace-rail")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Projected cash flow (next 90 days)" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "What needs attention" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "What these numbers mean" })).toBeVisible();

    const brokenImages = await page.evaluate(() =>
      Array.from(document.images)
        .filter((img) => !img.complete || img.naturalWidth === 0)
        .map((img) => img.src),
    );
    expect(brokenImages).toEqual([]);

    const overflowDark = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflowDark).toBeLessThanOrEqual(1);

    await page.getByRole("button", { name: "Use light theme" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    const lightOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(lightOverflow).toBeLessThanOrEqual(1);

    await page.goto("/design");
    await expect(page.getByRole("heading", { level: 1, name: "Midnight Glass Design Reference" })).toBeVisible();
    await expect(page.getByText(/Brand identity \(provisional geometric M\)/)).toBeVisible();
    await expect(page.locator("svg.lucide-leaf")).toHaveCount(0);

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(failedAssets).toEqual([]);
  });

  test("mobile shell routes cleanly through dock and Workspace menu across secondary views", async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== "mobile", "Compact mobile navigation check.");
    await page.goto("/");
    await expect(page.getByRole("navigation", { name: "Primary sections" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Workspace menu" })).toBeVisible();

    for (const section of ["Budget", "Plan", "Advanced", "Home"]) {
      await openSection(page, section);
      await expect(page.getByRole("heading", { level: 1, name: section, exact: true })).toBeVisible();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, `${section} mobile overflow`).toBeLessThanOrEqual(1);
    }

    await page.getByRole("button", { name: "Workspace menu" }).click();
    const menu = page.getByRole("dialog", { name: "Workspace menu" });
    await expect(menu.getByRole("button", { name: /Cloud Vault/ })).toBeVisible();
    await closeWorkspaceMenuIfOpen(page);
  });

  test("exact-schedule shortfall takes badge precedence and 1-day plan has one distinct date tick", async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "Desktop layout badge & short-plan chart check.");
    await page.clock.setFixedTime(new Date("2026-12-01T12:00:00Z"));
    await page.addInitScript(
      ({ ledgerKey, assumptionsKey, baseAssumptions }) => {
        localStorage.setItem(
          ledgerKey,
          JSON.stringify({
            version: "2.2",
            current_balance_cents: 10_000,
            incomes: [],
            payments: [
              { id: "due-today", name: "Power bill", amount_cents: 11_000, recurrence: "One-time", due_date: "2026-12-01" },
            ],
            transactions: [{ id: 1, type: "Adjustment", amount_cents: 10_000, date: "2026-12-01" }],
            bill_occurrences: [],
            liabilities: [],
          }),
        );
        localStorage.setItem(
          assumptionsKey,
          JSON.stringify({
            schemaVersion: 1,
            values: {
              ...baseAssumptions,
              horizonDays: 1,
              expenseVariationMin: -50,
              expenseVariationMax: -50,
              surpriseProbabilityPpm: 0,
              reserveCents: 0,
            },
          }),
        );
      },
      {
        ledgerKey: LEDGER_STORAGE_KEY,
        assumptionsKey: ASSUMPTIONS_STORAGE_KEY,
        baseAssumptions: DEFAULT_ASSUMPTIONS,
      },
    );

    await page.goto("/");
    await expect(page.getByText("Exact schedule shortfall", { exact: true })).toBeVisible();
    await expect(page.getByText("Within your plan")).toHaveCount(0);

    // 1-day plan must render strictly one date tick on the X-axis, not 6 stacked duplicates.
    const chartSvg = page.getByRole("slider", { name: "Inspect the exact schedule by scheduled event" }).locator("svg");
    const dec1Ticks = await chartSvg.locator("text").filter({ hasText: /^Dec 1$/ }).count();
    expect(dec1Ticks).toBe(1);
  });

  test("chart transaction callouts preserve exact cents without rounding $0.25 to $0", async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "Desktop callout check.");
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.clock.setFixedTime(new Date("2026-12-01T12:00:00Z"));
    await page.addInitScript(
      ({ ledgerKey }) => {
        localStorage.setItem(
          ledgerKey,
          JSON.stringify({
            version: "2.2",
            current_balance_cents: 10_000,
            incomes: [],
            payments: [
              { id: "tiny-fee", name: "Tiny fee", amount_cents: 25, recurrence: "One-time", due_date: "2027-01-05" },
            ],
            transactions: [{ id: 1, type: "Adjustment", amount_cents: 10_000, date: "2026-12-01" }],
            bill_occurrences: [],
            liabilities: [],
          }),
        );
      },
      { ledgerKey: LEDGER_STORAGE_KEY },
    );

    await page.goto("/");
    const chartSvg = page.getByRole("slider", { name: "Inspect the exact schedule by scheduled event" }).locator("svg");
    await expect(chartSvg.getByText(/-\$0\.25 Tiny/)).toBeVisible();
    await expect(chartSvg.getByText(/^\$0 Tiny/)).toHaveCount(0);
  });

  test("priority alerts show full copy and mobile chart renders separated, readable axis labels", async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== "mobile", "Mobile wrapping & label readability check.");
    await page.goto("/");
    const chartSvg = page.getByRole("slider", { name: "Inspect the exact schedule by scheduled event" }).locator("svg");
    const yLabels = await chartSvg.evaluate((svg) =>
      Array.from(svg.querySelectorAll('text[text-anchor="end"]'))
        .filter((el) => el.getClientRects().length > 0 && el.textContent !== "Zero")
        .map((el) => {
          const r = el.getBoundingClientRect();
          return { text: el.textContent, top: r.top, bottom: r.bottom, height: r.height };
        }),
    );
    expect(yLabels.length).toBeGreaterThanOrEqual(2);
    for (let i = 0; i < yLabels.length; i += 1) {
      expect(yLabels[i].height, `Y label "${yLabels[i].text}" rendered too small`).toBeGreaterThanOrEqual(9);
      for (let j = i + 1; j < yLabels.length; j += 1) {
        const overlapsY = yLabels[i].top < yLabels[j].bottom - 1 && yLabels[j].top < yLabels[i].bottom - 1;
        expect(overlapsY, `Y labels collided: ${yLabels[i].text} vs ${yLabels[j].text}`).toBe(false);
      }
    }

    // Priority alert explanations must not be line-clamped on mobile or 360px @ 200% text.
    await expect(page.getByText(/Recording it as paid is a separate step\./i).first()).toBeVisible();
    await expect(page.getByText(/Change the debt there, not in Bills\./i).first()).toBeVisible();
    await page.setViewportSize({ width: 360, height: 800 });
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "200%";
    });
    const detailChecks = await page.evaluate(() =>
      Array.from(document.querySelectorAll(".home-attention-item p.text-muted")).map((el) => ({
        lineClamp: getComputedStyle(el).webkitLineClamp,
        clipped: el.scrollHeight > el.clientHeight + 2,
      })),
    );
    expect(detailChecks.length).toBe(2);
    for (const c of detailChecks) {
      expect(c.lineClamp).not.toBe("2");
      expect(c.clipped).toBe(false);
    }
  });

  test("prefers-reduced-transparency renders Cloud Vault and edit drawers opaque without backdrop blur", async ({
    page,
    context,
  }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "Desktop reduced-transparency dialog check.");
    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-transparency", value: "reduce" }],
    });

    await page.goto("/");
    await page.getByRole("button", { name: /^Cloud Vault/ }).click();
    const vaultStyle = await page.locator('dialog[aria-labelledby="sync-title"]').evaluate((el) => {
      const s = getComputedStyle(el);
      return { bg: s.backgroundColor, bgImg: s.backgroundImage, blur: s.backdropFilter };
    });
    expect(vaultStyle.bgImg).toBe("none");
    expect(vaultStyle.blur).toBe("none");
    await page.getByRole("button", { name: "Close synchronization" }).click();

    await page.getByRole("button", { name: "Bills", exact: true }).click();
    await page.getByRole("button", { name: /^Edit / }).first().click();
    const billDrawerStyle = await page.locator('dialog[aria-labelledby="bill-editor-title"] form').evaluate((el) => {
      const s = getComputedStyle(el);
      return { bg: s.backgroundColor, bgImg: s.backgroundImage, blur: s.backdropFilter };
    });
    expect(billDrawerStyle.bgImg).toBe("none");
    expect(billDrawerStyle.blur).toBe("none");
    await page.getByRole("button", { name: "Cancel", exact: true }).click();

    await page.getByRole("button", { name: "Money", exact: true }).click();
    await page.getByRole("button", { name: /^Edit / }).first().click();
    const txDrawerStyle = await page.locator("#transaction-edit-dialog > div").evaluate((el) => {
      const s = getComputedStyle(el);
      return { bg: s.backgroundColor, bgImg: s.backgroundImage, blur: s.backdropFilter };
    });
    expect(txDrawerStyle.bgImg).toBe("none");
    expect(txDrawerStyle.blur).toBe("none");
  });

  test("mobile Workspace menu styles active item and restores visible focus after crossing to desktop", async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== "mobile", "Cross-breakpoint mobile menu check.");
    await page.goto("/#plan");
    await expect(page.getByRole("heading", { level: 1, name: "Plan" })).toBeVisible();

    await page.getByRole("button", { name: "Workspace menu" }).click();
    const menu = page.getByRole("dialog", { name: "Workspace menu" });
    const planBtn = menu.getByRole("button", { name: "Plan", exact: true });
    const budgetBtn = menu.getByRole("button", { name: "Budget", exact: true });
    await expect(planBtn).toHaveAttribute("aria-current", "page");

    const [planBg, budgetBg] = await Promise.all([
      planBtn.evaluate((el) => getComputedStyle(el).backgroundImage),
      budgetBtn.evaluate((el) => getComputedStyle(el).backgroundImage),
    ]);
    expect(planBg).not.toBe("none");
    expect(budgetBg).toBe("none");

    // Cross desktop breakpoint while menu is open, then press Escape: focus must not strand on body.
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    const activeTag = await page.evaluate(() => document.activeElement?.tagName ?? "");
    expect(activeTag).not.toBe("BODY");
    expect(activeTag).toBe("BUTTON");
  });
});
