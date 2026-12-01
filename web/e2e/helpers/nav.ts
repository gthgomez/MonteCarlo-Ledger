import { expect, type Locator, type Page } from "@playwright/test";

const MENU_SECTIONS = new Set(["Budget", "Plan", "Advanced"]);

export async function isCompactViewport(page: Page): Promise<boolean> {
  await expect(page.locator("header.workspace-toolbar")).toBeVisible();
  return page.getByRole("button", { name: "Workspace menu" }).isVisible();
}

export async function openWorkspaceMenuIfCompact(page: Page): Promise<boolean> {
  if (!(await isCompactViewport(page))) return false;
  const menuButton = page.getByRole("button", { name: "Workspace menu" });
  const dialog = page.getByRole("dialog", { name: "Workspace menu" });
  if (!(await dialog.isVisible())) {
    await menuButton.click();
    await expect(dialog).toBeVisible();
  }
  return true;
}

export async function closeWorkspaceMenuIfOpen(page: Page): Promise<void> {
  const dialog = page.getByRole("dialog", { name: "Workspace menu" });
  if (await dialog.isVisible()) {
    await dialog.getByRole("button", { name: "Close workspace menu" }).click();
    await expect(dialog).toBeHidden();
  }
}

export async function sectionTrigger(page: Page, name: string): Promise<Locator> {
  if (MENU_SECTIONS.has(name) && (await openWorkspaceMenuIfCompact(page))) {
    return page.getByRole("dialog", { name: "Workspace menu" }).getByRole("button", { name, exact: true });
  }
  return page.getByRole("button", { name, exact: true });
}

export async function openSection(page: Page, name: string): Promise<void> {
  const button = await sectionTrigger(page, name);
  await button.click();
}

export async function tapSection(page: Page, name: string): Promise<void> {
  const button = await sectionTrigger(page, name);
  await button.tap();
}

export async function expectSectionActive(page: Page, name: string): Promise<void> {
  const openedMenu = MENU_SECTIONS.has(name) && (await openWorkspaceMenuIfCompact(page));
  const button = openedMenu
    ? page.getByRole("dialog", { name: "Workspace menu" }).getByRole("button", { name, exact: true })
    : page.getByRole("button", { name, exact: true });
  await expect(button).toHaveAttribute("aria-current", "page");
  if (openedMenu) {
    await closeWorkspaceMenuIfOpen(page);
  }
}

export async function cloudVaultTrigger(page: Page, labelPattern: RegExp = /^Cloud Vault/): Promise<Locator> {
  if (await openWorkspaceMenuIfCompact(page)) {
    return page.getByRole("dialog", { name: "Workspace menu" }).getByRole("button", { name: labelPattern });
  }
  return page.getByRole("button", { name: labelPattern });
}

export async function openCloudVault(page: Page, labelPattern: RegExp = /^Cloud Vault/): Promise<void> {
  const button = await cloudVaultTrigger(page, labelPattern);
  await button.click();
}
