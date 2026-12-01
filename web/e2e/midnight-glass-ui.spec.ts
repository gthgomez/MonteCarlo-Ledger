import { expect, test } from "@playwright/test";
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
});
