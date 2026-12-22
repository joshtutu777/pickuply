import { execFileSync } from "node:child_process";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";

const jobId = "a1780000-0000-4000-8000-000000000001";
const customer = { phone: "5555550123", otp: "101123" };
const driver = { phone: "5555550124", otp: "101124" };
const otherDriver = { phone: "5555550125", otp: "101125" };
const admin = { phone: "5555550126", otp: "101126" };
const jpeg = Buffer.from(
  "/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCACgAPADASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFgEBAQEAAAAAAAAAAAAAAAAAAAMG/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AiwEWPAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAf/9k=",
  "base64",
);
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAPAAAACgCAIAAAC9uXYyAAAACXBIWXMAAAPoAAAD6AG1e1JrAAADQUlEQVR4nO3WgQnAAAwCwU7yM3Wcjt8xAnLgAEEf49P3EgdaweA5v4A4EKBBwIE0NAhaf4kmx30GFKBBwIE0NAhafwgmx30GFKBBwIE0NAhafwgmx30GFKBBwIE0NAhafwgmx30GFKBBwIE0NAhafwgmx30GFKBBwIE0NAhafwgmx30GFKBBwIE0NAhafwgmx30GFKBBwIE0NAhafwgmx30GFKBBwIE0NAhafwgmx30GFKBBwIE0NAhafwgmx30GFKBBwIE0NAhafwgmx30GFKBBwIE0NAhafwgmx30GFKBBwIE0NAhafwgmx30GFKBBwIE0NAhafwgmx30GFKBBwIE0NAhafwgmx30GFKBBwIE0NAhafwgmx30GFKBBwIE0NAhafwgmx30GFKBBwIE0NAhafwgmx30GFKBBwIE0NAhafwgmx30GFKBBwIE0NAhafwgmx30GFKBBwIE0NAhafwgmx30GFKBBwIE0NAhafwgmx30GFKBBwIE0NAhafwgmx30GFKBBwIE0NAhafwgmx30GFKBBwIE0NAhafwgmx30GFKBBwIE0NAhafwgmx30GFKBBwIE0NAhafwgmx30GFKBBwIE0NAhafwgmx30GFKBBwIE0NAhafwgmx30GFKBBwIE0NAhafwgmx30GFKBBwIE0NAhafwgmx30GFKBBwIE0NAhafwgmx30GFKBBwIE0NAhafwgmx30GFKBBwIE0NAhafwgmx30GFKBBwIE0NAhafwgmx30GFKBBwIE0NAhafwgmx30GFKBBwIE0NAhafwgmx30GFKBBwIE0NAhafwgmx30GFKBBwIE0NAhafwgmx30GFKBBwIE0NAhafwgmx30GFKBBwIE0NAhafwgmx30GFKBBwIE0NAhafwgmx30GFKBBwIE0NAhafwgmx30GFKBBwIE0NAhafwgmx30GFKBBwIE0NAhafwgmx30GFKBBwIE0NAhafwgmx30GFKBBwIE0NAhafwgmx30GFKBBwIE0NAhafwgmx30GFKBBwIE0NAhafwgmx30GFKBBwIE0NAhafwgmx30GFKBBwIE0NAjmHTA57jOgAA0CDqShQdD6QzA57jOgAA0CDqShQdD6QzA57jOgAA0CDqShQdD6QzA57jOgAA0CDqShQdD6QzA57jOgAA0CDqShQdD6QzA57jOgAA0CDqShQdD6QzA57jOgAA0CDqShQdD6QzA57jOgAA0CDqShQdD6QzA57jOgAA0CDqShQdD6QzA57jOgAA0CDqShQdD6QzA57jOgAA0CDqShQdD6QzA57jOgAA0CDqShQdD6QzA57jOgAA0CDqShQdD6QzA57jOgAA0CDqShQdD6QzA57jOgAA0CDqShQdD6QzA57jOgAA0CDqShQdD6QzA57jOgAA0CDqShQdD6QzA57jOgAA0CDqShQdD6QzA57jOgAA0CDqShQdD6QzA57jOgAA0CDqShQdD6QzA57jOgAA0CDqShQdD6QzA57jOgAA0CDqShQdD6Q/gBRvfL23wbQpAAAAAASUVORK5CYII=",
  "base64",
);

function sql(statement: string): string {
  return execFileSync(
    "docker",
    ["exec", "-i", "supabase_db_pickuply", "psql", "-U", "postgres", "-d", "postgres", "-t", "-A", "-c", statement],
    { encoding: "utf8" },
  ).trim();
}

async function dismissCookies(page: Page) {
  const reject = page.getByRole("button", { name: "Reject optional cookies" });
  if (await reject.isVisible().catch(() => false)) await reject.click();
}

async function signIn(page: Page, person: { phone: string; otp: string }, next: string) {
  sql("delete from public.rate_limit_events where scope in ('otp-phone', 'otp-ip')");
  await page.goto(`/login?next=${encodeURIComponent(next)}`);
  await dismissCookies(page);
  await page.waitForFunction(() =>
    Object.keys(document.querySelector("#phone") ?? {}).some((key) => key.startsWith("__react")),
  );
  await page.locator("#phone").fill(person.phone);
  await page.getByRole("button", { name: "Text me a code" }).click();
  const code = page.getByLabel("6-digit code");
  await expect(code).toBeVisible();
  await code.fill(person.otp);
  await page.getByRole("button", { name: "Verify and continue" }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 20_000 });
}

async function accessToken(context: BrowserContext) {
  const cookies = await context.cookies();
  const raw = cookies
    .filter((cookie) => cookie.name.includes("auth-token"))
    .sort((left, right) => left.name.localeCompare(right.name, undefined, { numeric: true }))
    .map((cookie) => cookie.value)
    .join("");
  if (!raw) throw new Error("The local session cookie is missing.");
  const decoded = raw.startsWith("base64-")
    ? Buffer.from(raw.slice("base64-".length), "base64url").toString("utf8")
    : decodeURIComponent(raw);
  const session = JSON.parse(
    decoded.startsWith("base64-")
      ? Buffer.from(decoded.slice("base64-".length), "base64url").toString("utf8")
      : decoded,
  ) as { access_token?: string };
  if (!session.access_token) throw new Error("The local session has no access token.");
  return session.access_token;
}

async function openCustomerChat(page: Page) {
  await dismissCookies(page);
  await page.getByRole("tab", { name: "Details" }).click();
  await expect(page.getByRole("region", { name: "Messages" })).toBeVisible();
}

async function sendPhoto(page: Page) {
  const messages = page.getByRole("region", { name: "Messages" });
  await messages.getByLabel("Add a photo or PDF").setInputFiles({
    name: "chat.png",
    mimeType: "image/png",
    buffer: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64",
    ),
  });
  await expect(messages.getByRole("img", { name: "Photo sent in this conversation" }).last()).toBeVisible({
    timeout: 20_000,
  });
}

test("customer and assigned driver can share conversation photos", async ({ browser }) => {
  test.setTimeout(360_000);
  sql(`
    update public.message_threads
    set closes_at = null
    where job_id = '${jobId}';
  `);
  const threadId = sql(`select id from public.message_threads where job_id = '${jobId}'`);
  sql(`
    delete from public.message_attachments where thread_id = '${threadId}';
    delete from public.messages where thread_id = '${threadId}';
  `);
  expect(threadId).toMatch(/^[0-9a-f-]{36}$/i);

  const customerSession = await browser.newContext();
  const driverSession = await browser.newContext();
  const otherSession = await browser.newContext();
  const adminSession = await browser.newContext();
  const customerPage = await customerSession.newPage();
  const driverPage = await driverSession.newPage();
  const otherPage = await otherSession.newPage();
  const adminPage = await adminSession.newPage();

  try {
    await signIn(customerPage, customer, `/jobs/${jobId}`);
    await openCustomerChat(customerPage);
    await sendPhoto(customerPage);
    await customerPage.getByRole("button", { name: "View JPEG image" }).click({ timeout: 10_000 });
    await expect(customerPage.getByRole("dialog")).toBeVisible();
    await customerPage.getByRole("button", { name: "Close" }).click();

    await signIn(driverPage, driver, `/driver/jobs/${jobId}`);
    const driverMessages = driverPage.getByRole("region", { name: "Messages" });
    await expect(driverMessages.getByRole("img", { name: "Photo sent in this conversation" })).toBeVisible({
      timeout: 20_000,
    });
    await sendPhoto(driverPage);

    await expect(customerPage.getByRole("img", { name: "Photo sent in this conversation" })).toHaveCount(2, {
      timeout: 20_000,
    });

    await customerPage.reload();
    await openCustomerChat(customerPage);
    await expect(customerPage.getByRole("img", { name: "Photo sent in this conversation" })).toHaveCount(2);
    await driverPage.reload();
    await expect(driverPage.getByRole("img", { name: "Photo sent in this conversation" })).toHaveCount(2);

    await customerPage.getByRole("button", { name: "Sign out" }).click();
    await customerPage.waitForURL((url) => url.pathname === "/" || url.pathname === "/login", { timeout: 20_000 });
    await signIn(customerPage, customer, `/jobs/${jobId}`);
    await openCustomerChat(customerPage);
    await expect(customerPage.getByRole("img", { name: "Photo sent in this conversation" })).toHaveCount(2);

    await customerPage.goto(`/account/messages?thread=${threadId}`);
    await expect(customerPage.getByRole("img", { name: "Photo sent in this conversation" })).toHaveCount(2);
    await driverPage.goto(`/driver/messages?thread=${threadId}`);
    await expect(driverPage.getByRole("img", { name: "Photo sent in this conversation" })).toHaveCount(2);

    const liveUrl = await driverPage.getByRole("img", { name: "Photo sent in this conversation" }).first().getAttribute("src");
    expect(liveUrl).toBeTruthy();
    const liveResponse = await fetch(liveUrl ?? "");
    expect(liveResponse.ok).toBe(true);

    const storagePath = sql(`
      select storage_path from public.message_attachments
      where thread_id = '${threadId}'
      order by created_at
      limit 1
    `);
    const driverToken = await accessToken(driverSession);
    const signed = await fetch(
      `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/sign/message-files/${storagePath}`,
      {
        method: "POST",
        headers: {
          apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "",
          Authorization: `Bearer ${driverToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ expiresIn: 1 }),
      },
    );
    expect(signed.ok).toBe(true);
    const signedBody = (await signed.json()) as { signedURL?: string; signedUrl?: string };
    const shortPath = signedBody.signedURL ?? signedBody.signedUrl ?? "";
    expect(shortPath.length).toBeGreaterThan(0);
    const shortUrl = shortPath.startsWith("http")
      ? shortPath
      : `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1${shortPath}`;
    await new Promise((resolve) => setTimeout(resolve, 2000));
    const expired = await fetch(shortUrl);
    expect(expired.ok).toBe(false);

    await driverPage.reload();
    const refreshedUrl = await driverPage.getByRole("img", { name: "Photo sent in this conversation" }).first().getAttribute("src");
    expect(refreshedUrl).toBeTruthy();
    expect((await fetch(refreshedUrl ?? "")).ok).toBe(true);

    await signIn(otherPage, otherDriver, `/driver/jobs/${jobId}`);
    await expect(otherPage.getByRole("img", { name: "Photo sent in this conversation" })).toHaveCount(0);
    const otherToken = await accessToken(otherSession);
    const blockedList = await fetch(
      `${process.env.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/message_attachments?thread_id=eq.${threadId}&select=id`,
      {
        headers: {
          apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "",
          Authorization: `Bearer ${otherToken}`,
        },
      },
    );
    expect(blockedList.ok).toBe(true);
    expect(await blockedList.json()).toEqual([]);
    const blockedSign = await fetch(
      `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/sign/message-files/${storagePath}`,
      {
        method: "POST",
        headers: {
          apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "",
          Authorization: `Bearer ${otherToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ expiresIn: 60 }),
      },
    );
    expect(blockedSign.ok).toBe(false);
    const blockedApi = await otherPage.request.get(`/api/messages/${threadId}`);
    expect(blockedApi.ok()).toBe(true);
    expect(await blockedApi.json()).toEqual({ messages: [], attachments: [] });

    await signIn(adminPage, admin, `/admin/messages/${threadId}`);
    await expect(adminPage.getByRole("img", { name: "Photo sent in this conversation" }).first()).toBeVisible();

    sql(`update public.message_threads set closes_at = now() where id = '${threadId}'`);
    await customerPage.goto(`/jobs/${jobId}`);
    await openCustomerChat(customerPage);
    await expect(customerPage.getByRole("img", { name: "Photo sent in this conversation" })).toHaveCount(2);
    await expect(customerPage.getByText("This conversation is closed.")).toBeVisible();
  } finally {
    await customerSession.close();
    await driverSession.close();
    await otherSession.close();
    await adminSession.close();
    sql(`update public.message_threads set closes_at = null where job_id = '${jobId}'`);
  }
});
