import { expect, test } from "@playwright/test";
import { openSection } from "./helpers/nav";

test("planning lab requires the demo build and retains only explicit snapshots", async ({ page }) => {
  await page.goto("/");
  await openSection(page, "Plan");
  const panel = page.getByRole("heading", { name: /Planning lab/ });
  if (process.env.NEXT_PUBLIC_PLANNING_LAB !== "demo") {
    await expect(page.getByText("How this changes the plan")).toBeVisible();
    await expect(panel).toHaveCount(0);
    return;
  }
  await expect(panel).toBeVisible();
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("Compare start dates").click();
  await expect(page.getByRole("heading", { name: /^Start 20/ })).toHaveCount(3);
  const other = await page.context().newPage();
  await other.goto("/");
  await other.evaluate(() => new Promise<void>(locked => {
    void navigator.locks.request("montecarlo_demo_planning_v1", () => new Promise<void>(() => locked()));
  }));
  await button("Save demo comparison").click();
  await expect(page.getByText(/Could not save. Check for changes/)).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("montecarlo_demo_planning_v1"))).toBeNull();
  await other.close();
  await button("Save demo comparison").click();
  await expect(page.getByText(/^Purchase · 20/)).toBeVisible();
  await button("Clear preview").click();
  await page.getByText(/^Purchase · 20/).click();
  await page.getByLabel("Snapshot name").fill("Laptop");
  await button("Rename").click();
  await expect(page.getByText(/^Laptop · 20/)).toBeVisible();
  await page.reload();
  await openSection(page, "Plan");
  await expect(page.getByText(/Older plan/)).toHaveCount(0);
  await page.getByText(/^Laptop · 20/).click();
  await button("Clone").click();
  await expect(page.getByText(/^Copy Laptop · 20/)).toBeVisible();
  await page.locator("summary").filter({ hasText: "Weekly review" }).click();
  await button("Enable and save this review").click();
  await expect(page.getByText("No changes.", { exact: true })).toBeVisible();
  await button("Turn off and erase last review").click();
  await expect(page.getByText("No changes.", { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
});
