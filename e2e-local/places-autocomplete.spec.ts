import { expect, test, type Page } from "@playwright/test";

async function reachWhere(page: Page) {
  await page.goto("/request?service=delivery");
  await page.getByLabel("What needs a ride?").fill("Oak dresser from Marketplace");
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Where and when?" })).toBeVisible();
}

test("street search waits for three characters and one pause, then still allows a typed address", async ({ page }) => {
  const suggestCalls: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/places/suggest")) suggestCalls.push(request.url());
  });

  await reachWhere(page);
  const search = page.getByLabel("Search pickup address");
  await search.pressSequentially("19", { delay: 40 });
  await page.waitForTimeout(700);
  expect(suggestCalls).toHaveLength(0);

  await search.pressSequentially("85 Chattahoochee", { delay: 40 });
  await expect.poll(() => suggestCalls.length, { timeout: 5_000 }).toBeGreaterThan(0);
  await page.waitForTimeout(700);
  expect(suggestCalls.length).toBeLessThan(4);
  expect(suggestCalls.length).toBeGreaterThan(0);

  await page.getByLabel("Pickup street address").fill("1985 Chattahoochee Drive");
  await page.getByLabel("Pickup city").fill("Duluth");
  await page.getByLabel("Pickup ZIP").fill("30097");
  await page.getByRole("button", { name: "Use this address anyway" }).click();
  await expect(page.getByLabel("Pickup street address")).toHaveValue("1985 Chattahoochee Drive");
  await expect(page.getByLabel("Pickup ZIP")).toHaveValue("30097");
});
