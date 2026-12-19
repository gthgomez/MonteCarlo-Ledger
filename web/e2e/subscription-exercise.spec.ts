import { test, expect } from "@playwright/test";
import { openSection } from "./helpers/nav";

test("subscription exercise is absent by default and isolated in demo builds", async ({ page }) => {
  await page.goto("/");
  await openSection(page, "Advanced");
  const title = page.getByRole("heading", { name: "Subscription practice" });
  if (process.env.NEXT_PUBLIC_BILLING_LAB !== "demo") {
    await expect(title).toHaveCount(0);
    return;
  }
  await expect(title).toBeVisible();
  const local = () => page.evaluate(() => JSON.stringify(localStorage));
  const prior = await local();
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("Sign in to sample account").click();
  await page.getByRole("radio", { name: /39\.99/ }).check();
  await expect(button("Start sample checkout")).toBeDisabled();
  await page.getByLabel("I agree to the sample price and automatic renewal.").check();
  await button("Start sample checkout").click();
  await button("Simulate checkout return").click();
  await expect(page.getByText(/Free · Returned from checkout/)).toBeVisible();
  await button("Simulate verified payment").click();
  await expect(page.getByText(/Annual plan · active · Renews 2031-01-01/)).toBeVisible();
  await button("Cancel sample renewal").click();
  await expect(page.getByText(/Annual plan · canceling · Ends 2031-01-01/)).toBeVisible();
  await button("Advance to end date").click();
  await expect(page.getByText(/Free · Prepaid access ended/)).toBeVisible();
  expect(await local()).toEqual(prior);
});
