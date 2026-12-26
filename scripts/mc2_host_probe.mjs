// Run in a disposable copy only. See docs/campaign/MC2_HOSTING.md.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const script = fileURLToPath(import.meta.url);
const requireWeb = createRequire(resolve("package.json"));
const handlerName = "___netlify-server-handler";
const base = "http://127.0.0.1:32871";
const db = "mc2-test.db";

async function routes(mode) {
  // Only a local subprocess may write synthetic data. No remote blobs or fallback.
  assert.match(process.env.HOME, /\/mc2-host-[a-zA-Z0-9]+$/);
  assert.equal(process.env.TURSO_DATABASE_URL, mode === "outage" ? undefined :
    pathToFileURL(resolve(process.env.HOME, mode === "unwritable" ? "missing/" + db : db)).href);
  assert.equal(process.env.TURSO_AUTH_TOKEN, undefined);
  globalThis.netlifyBlobsContext = Buffer.from(JSON.stringify({
    deployID: "local", siteID: "fixture", token: "fixture", apiURL: "http://127.0.0.1:1",
  })).toString("base64");
  globalThis.fetch = () => { throw new Error("No network from handler"); };
  const handler = (await import(pathToFileURL(resolve(handlerName + ".mjs")))).default;
  const fixture = {
    vault_id: "synthetic-host-check",
    auth_token: Buffer.alloc(32, 1).toString("base64"),
    nonce_b64: Buffer.alloc(12).toString("base64"),
    ciphertext_b64: Buffer.alloc(30).toString("base64"),
    kdf_salt_b64: Buffer.alloc(16).toString("base64"),
  };
  const vault = "/api/vault/" + fixture.vault_id;
  const headers = { authorization: "Bearer " + fixture.auth_token };
  async function call(path, expected, options = {}) {
    const response = await handler(new Request(base + path, options), {
      account: {}, site: {}, deploy: {}, requestId: "local", waitUntil() {},
    });
    assert.equal(response.status, expected, path);
    assert.equal(response.headers.has("set-cookie"), false);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    const body = await response.text();
    console.log(path, expected, Buffer.byteLength(body), "body bytes", response.headers.get("cache-control"));
    return JSON.parse(body);
  }
  if (mode === "unwritable") {
    assert.equal((await call(vault, 500, { headers })).error, "INTERNAL_ERROR");
    return;
  }
  if (mode === "outage") {
    const failure = await call(vault, 503, { headers });
    assert.equal(failure.error, "STORAGE_UNAVAILABLE");
    return;
  }
  if (mode === "restart") {
    assert.equal((await call(vault, 200, { headers })).revision, 2);
    return;
  }
  const write = (method, data) => ({
    method, headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(data),
  });
  await call("/api/vault", 400, write("POST", {}));
  await call(vault + "/metadata", 404);
  await call("/api/vault", 201, write("POST", fixture));
  assert.equal((await call(vault + "/metadata", 200)).revision, 1);
  assert.equal((await call(vault, 200, { headers })).ciphertext_b64, fixture.ciphertext_b64);
  const update = write("PUT", { ...fixture, expected_revision: 1 });
  await call(vault, 200, update);
  await call(vault, 409, update);
  await call(vault, 401, { headers: { cookie: "session=fake" } });
  // Exercise the existing per-instance limiter using a disposable missing record.
  const missing = vault + "-absent";
  for (let i = 0; i < 10; i++) await call(missing, 401, { headers });
  await call(missing, 429, { headers });
  await call(vault, 200, { headers });
  // Direct local request, deliberately outside the provider ingress.
  const max = write("POST", {
    ...fixture, vault_id: "synthetic-max", ciphertext_b64: Buffer.alloc(8 * 1024 * 1024).toString("base64"),
  });
  console.log("Max JSON request bytes", Buffer.byteLength(max.body));
  await call("/api/vault", 201, max);
}

async function measure(executablePath) {
  const { chromium, expect } = requireWeb("@playwright/test");
  const browser = await chromium.launch({ executablePath });
  try {
    console.log("Chromium", browser.version());
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    let pending = [];
    page.on("requestfinished", request => pending.push(request.sizes()));
    async function tally(label) {
      await page.waitForLoadState("networkidle");
      const sizes = await Promise.all(pending);
      pending = [];
      console.log(label, sizes.length, "finished requests",
        sizes.reduce((sum, row) => sum + row.responseBodySize + row.responseHeadersSize, 0), "bytes");
    }
    const button = name => page.getByRole("button", { name, exact: true });
    const response = await page.goto(base);
    assert.equal(response.status(), 200);
    assert.equal(await response.headerValue("set-cookie"), null);
    await expect(button("Enter my own numbers")).toBeVisible();
    await tally("Cold visit");
    await button("Plan").click();
    const worker = page.waitForEvent("worker");
    await button("Compare start dates").click();
    await expect(page.getByRole("heading", { name: /^Start 20/ })).toHaveCount(3);
    const workerPath = new URL((await worker).url()).pathname;
    assert.ok(existsSync(".netlify/static" + workerPath));
    await tally("Worker " + workerPath);
    await button("Home").click();
    await button("Enter my own numbers").click();
    await page.getByLabel("Money you have now ($)").fill("500");
    await page.getByLabel("A regular bill").fill("Test bill");
    await page.getByLabel("Bill amount ($)").fill("300");
    await page.getByLabel("Due day").fill("15");
    await button("Save and show my plan").click();
    await expect(button("Record a purchase")).toBeVisible();
    await tally("Setup");
    await page.reload();
    await button("Record a purchase").click();
    await page.getByLabel("Amount ($)", { exact: true }).fill("12.34");
    await button("Record this").click();
    await expect(page.getByRole("status").filter({ hasText: /Recorded \$12\.34/ })).toBeVisible();
    await tally("Warm reopen and purchase");
    await page.getByRole("button", { name: /^Cloud Vault/ }).click();
    await button("Local JSON Backup").click();
    await page.getByLabel("Web backup password").fill("invented local test");
    const download = page.waitForEvent("download");
    await button("Download encrypted Web backup").click();
    const path = await (await download).path();
    const before = await page.evaluate(() => localStorage.getItem("montecarlo_ledger_state_v2"));
    assert.match(before, /1234/);
    await tally("Export");
    await page.getByLabel("Web backup password").fill("invented local test");
    await page.context().setOffline(true);
    page.once("dialog", dialog => dialog.accept());
    await page.locator('dialog input[type="file"]').setInputFiles(path);
    await expect(page.getByText("Successfully imported ledger backup file!")).toBeVisible();
    await tally("Offline restore in open tab");
    const cold = await browser.newPage();
    await cold.context().setOffline(true);
    await assert.rejects(cold.goto(base), /ERR_INTERNET_DISCONNECTED/);
    await cold.close();
    await page.context().setOffline(false);
    await page.reload();
    await button("Home").click();
    await expect(button("Record a purchase")).toBeVisible();
    await expect(page.getByRole("heading", {name:"Money available now", exact:true})
      .locator("..").locator("p").first()).toHaveText("$487.66");
    await tally("Restore reopen");
    for (const path of ["/design", "/manifest.webmanifest", "/app-icon-192.png", "/app-icon-512.png"]) {
      assert.equal((await page.request.get(base + path)).status(), 200, path);
    }
    assert.deepEqual(await page.context().cookies(), []);

    const demo = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const traffic = [];
    demo.on("requestfinished", request => traffic.push(request.sizes()));
    assert.equal((await demo.goto(base + "/payday")).status(), 200);
    await demo.getByRole("button", { name: "Try the example" }).click();
    const results = demo.getByRole("region", { name: "Example results" });
    await expect(results.getByText("$50.00", { exact: true })).toHaveCount(2);
    await expect(results.getByText("$130.00", { exact: true })).toBeVisible();
    await demo.getByRole("checkbox", { name: /books/ }).check();
    await expect(results.getByText("$85.00", { exact: true })).toBeVisible();
    await expect(results.getByText("$15.00 below cushion", { exact: true })).toBeVisible();
    await demo.waitForLoadState("networkidle");
    assert.equal(await demo.evaluate(() => localStorage.length), 0);
    assert.equal(await demo.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    const bytes = (await Promise.all(traffic)).reduce((n, row) =>
      n + row.responseBodySize + row.responseHeadersSize, 0);
    console.log("Cold /payday and books example", traffic.length, "finished requests", bytes, "bytes");
  } finally {
    await browser.close();
  }
}

async function run() {
  const scratch = mkdtempSync(resolve(tmpdir(), "mc2-host-"));
  try {
    const env = { PATH: process.env.PATH, HOME: scratch, NEXT_TELEMETRY_DISABLED: "1" };
    const cwd = resolve(".netlify/functions-internal", handlerName);
    const local = { ...env, TURSO_DATABASE_URL: pathToFileURL(resolve(scratch, db)).href };
    const unwritable = { ...env, TURSO_DATABASE_URL: pathToFileURL(resolve(scratch, "missing", db)).href };
    for (const [mode, childEnv] of Object.entries({ vault: local, outage: env, unwritable, restart: local })) {
      execFileSync(process.execPath, [script, mode], { cwd, env: childEnv, stdio: "inherit" });
    }
    const standalone = resolve(scratch, "web");
    cpSync(".next/standalone", standalone, { recursive: true, verbatimSymlinks: true });
    cpSync(".netlify/static", resolve(standalone, "public"), { recursive: true });
    cpSync(".netlify/static/_next/static", resolve(standalone, ".next/static"), { recursive: true });
    const server = spawn(process.execPath, ["server.js"], {
      cwd: standalone, env: { ...env, HOSTNAME: "127.0.0.1", PORT: new URL(base).port },
      stdio: ["ignore", "pipe", "inherit"],
    });
    try {
      const ready = await Promise.race([
        once(server.stdout, "data"), once(server, "exit").then(() => { throw Error("Server failed"); }),
      ]);
      assert.ok(ready);
      await requireWeb("@playwright/test").expect.poll(async () =>
        fetch(base).then(r => r.status).catch(() => 0), { timeout: 15000 }).toBe(200);
      assert.equal(server.exitCode, null);
      await measure(process.argv[2]);
    } finally {
      if (server.exitCode === null && server.signalCode === null) {
        server.kill();
        await once(server, "exit");
      }
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (["vault", "outage", "unwritable", "restart"].includes(process.argv[2])) await routes(process.argv[2]);
else await run();
