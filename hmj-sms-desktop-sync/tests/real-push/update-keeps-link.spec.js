import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";

import { test, expect, chromium } from "@playwright/test";

import { FakePhone } from "./fake-phone.js";


/*
 * Real pushes through the browser's push service, from a fake phone,
 * across real extension updates: the test that the phones stay linked
 * when the extension updates. It needs the network and a browser with a
 * window, as headless Chromium has no push service, so it runs only
 * with REAL_PUSH=1, under Xvfb with Wayland unset:
 *
 *   env -u WAYLAND_DISPLAY REAL_PUSH=1 xvfb-run -a npx playwright test \
 *     hmj-sms-desktop-sync/tests/real-push
 *
 * REAL_PUSH_CHANNEL picks an installed browser, such as chrome-beta or
 * msedge-beta, and REAL_PUSH_EXECUTABLE a browser by its path; without
 * either, Playwright's Chromium runs.
 *
 * Each build gets the same generated key, so the browser takes each one
 * loaded after the first as an update of the same extension, as it does
 * an update from the store.
 */

test.skip(!process.env.REAL_PUSH, "Set REAL_PUSH=1 to send real pushes; see the comment at the top.");

const EXTENSION_PATH = path.resolve(__dirname, "../..");
// The last version before the push receiver, whose updates cut the phones off.
const OLD_TAG = "hmj-sms-desktop-sync-v1.0.2";
const EXTENSION_FILES = ["manifest.json", "icons", "_locales", "options", "src"];
// How long a push may take through the push service; the first, while the browser checks in, can take a while.
const PUSH_TIMEOUT_MS = 120000;


// A manifest key and the extension ID the browser derives from it.
function extensionKey() {
  const { publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const der = publicKey.export({ type: "spki", format: "der" });
  const id = [...crypto.createHash("sha256").update(der).digest("hex").slice(0, 32)]
    .map((digit) => String.fromCharCode("a".charCodeAt(0) + parseInt(digit, 16)))
    .join("");

  return { key: der.toString("base64"), id };
}


// Copies the extension's files from source to target, with key and version in its manifest.
function writeBuild(source, target, { key, version }) {
  fs.mkdirSync(target, { recursive: true });

  for (const name of EXTENSION_FILES) {
    if (fs.existsSync(path.join(source, name))) {
      fs.cpSync(path.join(source, name), path.join(target, name), { recursive: true });
    }
  }

  const manifestPath = path.join(target, "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));

  fs.writeFileSync(manifestPath, JSON.stringify({ ...manifest, key, ...(version ? { version } : {}) }, null, 2));

  return target;
}


// The extension as tagged OLD_TAG.
function oldSources(directory) {
  // From the repository's root, as git archive in a subdirectory archives only that directory.
  const archive = execFileSync("git", ["archive", "--format=tar", `${OLD_TAG}:hmj-sms-desktop-sync`], {
    cwd: path.dirname(EXTENSION_PATH),
    maxBuffer: 64 * 1024 * 1024
  });

  fs.mkdirSync(directory, { recursive: true });
  execFileSync("tar", ["-x", "-f", "-", "-C", directory], { input: archive });

  return directory;
}


function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();

    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}


/*
 * Starts the browser on profile with a window, extensions allowed and a debugging port,
 * through which load() installs or updates an unpacked build. extension is a build for
 * the browser to load as it starts, as it does an installed extension.
 */
async function startBrowser(profile, extension) {
  const port = await freePort();
  const context = await chromium.launchPersistentContext(profile, {
    headless: false,
    channel: process.env.REAL_PUSH_CHANNEL || undefined,
    executablePath: process.env.REAL_PUSH_EXECUTABLE || undefined,
    ignoreDefaultArgs: ["--disable-extensions", "--disable-component-extensions-with-background-pages"],
    args: [
      "--ozone-platform=x11",
      "--enable-unsafe-extension-debugging",
      `--remote-debugging-port=${port}`,
      ...(extension ? [`--load-extension=${extension}`] : [])
    ]
  });
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const cdp = await browser.newBrowserCDPSession();

  return {
    context,
    load: async (directory) => (await cdp.send("Extensions.loadUnpacked", { path: directory })).id,
    close: async () => {
      await browser.close().catch(() => { });
      await context.close();
    }
  };
}


// Records what the page copies, before its scripts run.
function recordClipboard() {
  window.copiedTexts = [];

  const writeText = navigator.clipboard.writeText.bind(navigator.clipboard);
  navigator.clipboard.writeText = async (text) => {
    window.copiedTexts.push(text);
    return writeText(text).catch(() => { });
  };
}


async function openPopup(context, id) {
  const page = await context.newPage();

  await page.addInitScript(recordClipboard);
  await page.goto(`chrome-extension://${id}/src/popup.html`);

  return page;
}


// The pairing code that Copy Code in the popup copies.
async function pairingCode(context, id) {
  const popup = await openPopup(context, id);

  await popup.locator("#btnCopyPairingCode").click();
  await expect.poll(() => popup.evaluate(() => window.copiedTexts.length), { timeout: PUSH_TIMEOUT_MS }).toBe(1);

  const [code] = await popup.evaluate(() => window.copiedTexts);

  await popup.close();

  return code;
}


/*
 * Stops every service worker, so the push has to start one as it would on a phone's
 * message hours later.
 */
async function stopWorkers(context) {
  const page = await context.newPage();
  const session = await context.newCDPSession(page);

  await session.send("ServiceWorker.enable");
  await session.send("ServiceWorker.stopAllWorkers");
  await page.close();
}


// Sends a text from phone, then waits until the popup lists it.
async function sendAndExpectText(context, id, phone, message) {
  await stopWorkers(context);
  await phone.sendSms(message);

  const popup = await openPopup(context, id);

  await expect(popup.locator(".card", { hasText: message.body })).toBeVisible({ timeout: PUSH_TIMEOUT_MS });
  await popup.close();
}


/*
 * The endpoint of the subscription at scope, "/" for the main worker's or "/src/push/" for
 * the receiver's: a pairing code must hold it, or the phone is paired to an address that
 * gets nothing.
 */
async function liveEndpoint(context, id, scope) {
  const page = await context.newPage();

  await page.goto(`chrome-extension://${id}/manifest.json`);

  const endpoint = await page.evaluate(async (path) => {
    const registrations = await navigator.serviceWorker.getRegistrations();
    const registration = registrations.find(({ scope: url }) => new URL(url).pathname === path);

    return (await registration?.pushManager.getSubscription())?.endpoint ?? null;
  }, scope);

  await page.close();

  return endpoint;
}


// An extension page with the store, which versions with the push receiver keep their state in.
async function storePage(context, id) {
  const page = await context.newPage();

  await page.goto(`chrome-extension://${id}/manifest.json`);
  await page.evaluate(async () => {
    window.store = await import("/src/sms-store.js");
    window.receiver = async () => {
      const registrations = await navigator.serviceWorker.getRegistrations();
      const registration = registrations.find(({ scope }) => new URL(scope).pathname === "/src/push/");

      return registration && {
        script: registration.active?.scriptURL ?? null,
        endpoint: (await registration.pushManager.getSubscription())?.endpoint ?? null,
        notices: (await registration.getNotifications()).length
      };
    };
  });

  return page;
}


function stored(page, keys) {
  return page.evaluate((names) => window.store.get(names), keys);
}


// The pairing_changed notices the push receiver shows.
async function pairingNotices(context, id) {
  const page = await context.newPage();

  await page.goto(`chrome-extension://${id}/manifest.json`);

  const count = await page.evaluate(async () => {
    const { findReceiver } = await import("/src/push-receiver-registration.js");

    return (await (await findReceiver()).getNotifications({ tag: "pairing_changed" })).length;
  });

  await page.close();

  return count;
}


// The push receiver's running worker, which Playwright can evaluate in.
async function receiverWorker(context, id) {
  const page = await storePage(context, id);

  // A request starts the worker if it was stopped.
  await page.evaluate(async () => {
    const { askReceiver, findReceiver } = await import("/src/push-receiver-registration.js");

    return askReceiver(await findReceiver(), { type: "GET_STATUS" });
  });
  await page.close();

  const runs = (worker) => worker.url().startsWith(`chrome-extension://${id}/src/push-receiver.js`);

  return context.serviceWorkers().findLast(runs) ??
    context.waitForEvent("serviceworker", { predicate: runs, timeout: 15000 });
}


test("the phones stay linked through updates and restarts after one last pairing", async () => {
  test.setTimeout(10 * 60 * 1000);

  const { key, id } = extensionKey();
  const workingVersion = JSON.parse(fs.readFileSync(path.join(EXTENSION_PATH, "manifest.json"), "utf8")).version;
  // Both later than the old version, whatever the working tree's version is.
  const firstVersion = `${workingVersion}.1`;
  const secondVersion = `${workingVersion}.2`;

  const oldBuild = writeBuild(oldSources(test.info().outputPath("old-sources")), test.info().outputPath("old"), { key });
  const firstBuild = writeBuild(EXTENSION_PATH, test.info().outputPath("first"), { key, version: firstVersion });
  const secondBuild = writeBuild(EXTENSION_PATH, test.info().outputPath("second"), { key, version: secondVersion });

  const profile = test.info().outputPath("profile");
  const phone = new FakePhone({ id: "real-push-phone", name: "Test Phone" });

  let browser = await startBrowser(profile);

  try {
    await test.step("the old version pairs and receives a text", async () => {
      expect(await browser.load(oldBuild)).toBe(id);

      /*
       * The old version subscribes at install, and a popup asking for the code before that
       * settles would subscribe again: the browser then gives each call its own endpoint,
       * and only the last one gets pushes.
       */
      const page = await browser.context.newPage();
      await page.goto(`chrome-extension://${id}/manifest.json`);
      await expect.poll(() => page.evaluate(async () => {
        const registration = await navigator.serviceWorker.getRegistration("/");
        return Boolean(await registration?.pushManager.getSubscription());
      }), { timeout: PUSH_TIMEOUT_MS }).toBe(true);
      await page.close();

      const code = await pairingCode(browser.context, id);
      expect(code.split("|")[1]).toBe(await liveEndpoint(browser.context, id, "/"));
      await phone.pair(code);

      const popup = await openPopup(browser.context, id);
      await expect(popup.locator("#syncStatusBadge")).toHaveText("Linked", { timeout: PUSH_TIMEOUT_MS });
      await popup.close();

      await sendAndExpectText(browser.context, id, phone, { id: "old-1", sender: "BANK", body: "Before the update" });
    });

    const oldEndpoint = phone.pairing.endpoint;
    let endpoint;

    await test.step("the update to the receiver asks once to pair again, and the phone pairs", async () => {
      expect(await browser.load(firstBuild)).toBe(id);

      const page = await storePage(browser.context, id);

      await expect.poll(() => stored(page, ["push_mode", "needs_repair"]), { timeout: PUSH_TIMEOUT_MS })
        .toEqual({ push_mode: "receiver", needs_repair: true });

      const popup = await openPopup(browser.context, id);
      await expect(popup.locator("#repairBanner")).toBeVisible();
      // The messages moved from the old storage.
      await expect(popup.locator(".card", { hasText: "Before the update" })).toBeVisible();
      await popup.close();

      expect(await pairingNotices(browser.context, id)).toBe(1);

      const code = await pairingCode(browser.context, id);
      expect(code.split("|")[1]).toBe(await liveEndpoint(browser.context, id, "/src/push/"));
      await phone.pair(code);
      endpoint = phone.pairing.endpoint;

      expect(endpoint).not.toBe(oldEndpoint);
      await expect.poll(() => stored(page, ["needs_repair"]), { timeout: PUSH_TIMEOUT_MS }).toEqual({ needs_repair: false });
      expect(await page.evaluate(() => window.receiver())).toMatchObject({
        script: `chrome-extension://${id}/src/push-receiver.js?v=${firstVersion}`,
        endpoint
      });
      await page.close();

      await sendAndExpectText(browser.context, id, phone, { id: "first-1", sender: "BANK", body: "After the first update" });
    });

    await test.step("the next update keeps the link, and the new script receives", async () => {
      expect(await browser.load(secondBuild)).toBe(id);

      const page = await storePage(browser.context, id);

      await expect.poll(async () => (await page.evaluate(() => window.receiver()))?.script, { timeout: PUSH_TIMEOUT_MS })
        .toBe(`chrome-extension://${id}/src/push-receiver.js?v=${secondVersion}`);
      expect(await page.evaluate(() => window.receiver())).toMatchObject({ endpoint });
      expect(await stored(page, ["push_mode", "needs_repair", "push_endpoint"])).toEqual({
        push_mode: "receiver",
        needs_repair: false,
        push_endpoint: endpoint
      });
      await page.close();

      const popup = await openPopup(browser.context, id);
      await expect(popup.locator("#syncStatusBadge")).toHaveText("Linked");
      await expect(popup.locator("#repairBanner")).toBeHidden();
      await popup.close();

      await sendAndExpectText(browser.context, id, phone, { id: "second-1", sender: "BANK", body: "After the second update" });
    });

    await test.step("a browser restart keeps the link", async () => {
      await browser.close();
      browser = await startBrowser(profile, secondBuild);

      // Branded Chrome ignores --load-extension; loading the same build again is then a reload.
      const background = (worker) => worker.url() === `chrome-extension://${id}/src/background.js`;
      const back = browser.context.serviceWorkers().some(background) ||
        await browser.context.waitForEvent("serviceworker", { predicate: background, timeout: 20000 }).then(() => true, () => false);

      if (!back) {
        test.info().annotations.push({ type: "note", description: "The extension was loaded again after the restart." });
        expect(await browser.load(secondBuild)).toBe(id);
      }

      const page = await storePage(browser.context, id);
      await expect.poll(async () => (await page.evaluate(() => window.receiver()))?.endpoint, { timeout: PUSH_TIMEOUT_MS })
        .toBe(endpoint);
      expect(await stored(page, ["needs_repair"])).toEqual({ needs_repair: false });
      await page.close();

      await sendAndExpectText(browser.context, id, phone, { id: "restart-1", sender: "BANK", body: "After the restart" });
    });

    await test.step("a click on the notification copies the OTP", async () => {
      /*
       * The browser grants no clipboard reads to an extension's pages, so a local page reads
       * the clipboard, as a page with the clipboard-read permission may.
       */
      const server = http.createServer((request, response) => {
        response.writeHead(200, { "Content-Type": "text/html" });
        response.end("<!doctype html><title>Clipboard</title>");
      });
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      const origin = `http://127.0.0.1:${server.address().port}`;

      try {
        await browser.context.grantPermissions(["clipboard-read", "clipboard-write"], { origin });

        const reader = await browser.context.newPage();
        await reader.goto(origin);
        await reader.bringToFront();
        await reader.evaluate(() => navigator.clipboard.writeText("before the click"));

        await stopWorkers(browser.context);
        await phone.sendSms({ id: "otp-1", sender: "BANK", body: "Your code is 482913", otp: "482913" });

        const tag = `sms_${phone.id}_otp-1`;
        const page = await storePage(browser.context, id);
        await expect.poll(() => page.evaluate(async (wanted) => {
          const { findReceiver } = await import("/src/push-receiver-registration.js");

          return (await (await findReceiver()).getNotifications({ tag: wanted })).length;
        }, tag), { timeout: PUSH_TIMEOUT_MS }).toBe(1);
        await page.close();

        // A test cannot click a notification on screen, so the receiver gets the click event a click sends.
        const receiver = await receiverWorker(browser.context, id);
        await receiver.evaluate(async (wanted) => {
          const [notification] = await self.registration.getNotifications({ tag: wanted });

          self.dispatchEvent(new NotificationEvent("notificationclick", { notification, action: "copy_otp" }));
        }, tag);

        await reader.bringToFront();
        await expect.poll(() => reader.evaluate(() => navigator.clipboard.readText()), { timeout: 15000 }).toBe("482913");
      } finally {
        server.close();
      }
    });
  } finally {
    await browser.close();
  }
});
