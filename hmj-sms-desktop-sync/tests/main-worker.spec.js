import { expect } from "@playwright/test";

import { test, openHarness } from "./fake-push-worker.js";


/*
 * background.js, the main worker, against the fake service worker and
 * extension APIs in fake-push-worker.js: setting up the push receiver,
 * falling back to holding the subscription itself, moving an earlier
 * version's storage and answering the popup while it holds the
 * subscription.
 */

const PIXEL = { id: "pixel", name: "Pixel 8", lastSeen: 1 };

const MAIN_ENDPOINT = "https://push.test/main";

// A stored VAPID key, as the page served over http has no crypto.subtle to make one.
const KEY = { vapid_key: { publicKey: "BPublicKeyAB", privateKey: "privateKey" } };


function stored(page) {
  return page.evaluate(() => window.fake.storage());
}


function setStorage(page, items) {
  return page.evaluate(async (values) => (await import("/src/sms-store.js")).set(values), items);
}


function fake(page, name) {
  return page.evaluate((key) => window.fake[key], name);
}


// Gives the main worker a PushManager that subscribes at MAIN_ENDPOINT.
function mainCanSubscribe(page) {
  return page.evaluate((endpoint) => window.fake.subscribeAt(endpoint), MAIN_ENDPOINT);
}


// What the receiver's setup page answers.
function setupAnswers(page, answer) {
  return page.evaluate((value) => {
    window.fake.setup = value;
  }, answer);
}


// Runs onInstalled with reason, or onStartup without, and waits until the worker set up the pushes.
function start(page, reason) {
  return page.evaluate((why) => {
    return why ? window.fake.fire("onInstalled", { reason: why }) : window.fake.fire("onStartup");
  }, reason);
}


const REFUSED = { ok: false, stage: "register", error: "Registration refused", receiverLeft: false };


test.describe("setting up the push receiver", () => {
  test.beforeEach(async ({ page }) => {
    await openHarness(page, { worker: "main", storage: KEY });
    await mainCanSubscribe(page);
  });


  for (const reason of ["install", "update"]) {
    test(`on ${reason}, the offscreen page registers the receiver, which holds the subscription`, async ({ page }) => {
      await start(page, reason);

      expect((await fake(page, "offscreen"))[0]).toEqual({ url: "src/receiver-setup.html", reasons: ["WORKERS"], open: false });
      expect(await fake(page, "sentMessages")).toContainEqual({ type: "SET_UP_RECEIVER", version: "1.1.0" });
      expect(await stored(page)).toMatchObject({ push_mode: "receiver", ui_language: "en-US" });
      expect(await page.evaluate(() => window.fake.pushManager.getSubscription())).toBeNull();
    });
  }


  test("at startup it is set up again, and the page is closed after each setup", async ({ page }) => {
    await start(page, "install");
    await start(page);

    expect((await fake(page, "offscreen")).map(({ open }) => open)).toEqual([false, false]);
  });


  test("a page left open by a stopped worker is closed before the setup opens its own", async ({ page }) => {
    await page.evaluate(() => {
      window.fake.offscreen.push({ url: "src/receiver-setup.html", reasons: ["WORKERS"], open: true });
    });

    await start(page);

    expect(await stored(page)).toMatchObject({ push_mode: "receiver" });
    expect((await fake(page, "offscreen")).every(({ open }) => !open)).toBe(true);
  });


  test("each start backs up the address and the phones, and restores nothing over a store that has them", async ({ page }) => {
    await page.evaluate(() => {
      window.fake.local.store_backup = { push_endpoint: "https://push.test/older", connected_devices: {} };
    });
    await setStorage(page, { push_endpoint: "https://push.test/receiver", connected_devices: { pixel: PIXEL }, needs_repair: false });

    await start(page);

    expect((await stored(page)).push_endpoint).toBe("https://push.test/receiver");
    expect((await fake(page, "local")).store_backup).toEqual({
      push_endpoint: "https://push.test/receiver",
      connected_devices: { pixel: PIXEL },
      needs_repair: false
    });
  });


  test("old messages are removed at install and at startup", async ({ page }) => {
    for (const reason of ["update", undefined]) {
      await setStorage(page, {
        recent_sms_feed: [
          { id: "new", sender: "BANK", body: "Today", timestamp: Date.now() - 5 * 60 * 1000 },
          { id: "old", sender: "BANK", body: "Yesterday", timestamp: Date.now() - 25 * 60 * 60 * 1000 }
        ]
      });

      await start(page, reason);

      await expect.poll(async () => (await stored(page)).recent_sms_feed.map(({ id }) => id)).toEqual(["new"]);
    }
  });
});


test.describe("when the browser refuses the receiver", () => {
  test.beforeEach(async ({ page }) => {
    await openHarness(page, { worker: "main", setup: REFUSED, storage: KEY });
    await mainCanSubscribe(page);
  });


  test("the main worker holds the subscription and answers the popup", async ({ page }) => {
    await start(page, "install");

    expect(await stored(page)).toMatchObject({ push_mode: "main", push_endpoint: MAIN_ENDPOINT });

    const code = await page.evaluate(() => window.fake.message({ type: "GET_PAIRING_CODE" }));

    expect(code.ok).toBe(true);
    expect(code.code.split("|")[1]).toBe(MAIN_ENDPOINT);
  });


  test("the main worker's own listeners show a phone's message, and a click copies its OTP", async ({ page }) => {
    await start(page, "install");

    await page.evaluate(() => window.fake.dispatch("push", {
      data: {
        json: () => ({
          id: "sms-1",
          sender: "BANK",
          body: "Your code is 482913",
          otp: "482913",
          deviceId: "pixel-8",
          deviceName: "Pixel 8",
          timestamp: Date.now()
        })
      }
    }));

    expect((await stored(page)).recent_sms_feed.map(({ id }) => id)).toEqual(["sms-1"]);

    await page.evaluate(() => window.fake.click("sms_pixel-8_sms-1"));

    expect(await fake(page, "copiedTexts")).toEqual(["482913"]);
  });


  test("a store the browser cleared gets its backup back, so the phones are asked to pair again", async ({ page }) => {
    // The browser cleared the store and the subscription, but not chrome.storage.local.
    await page.evaluate((phone) => {
      window.fake.local.store_backup = {
        push_endpoint: "https://push.test/cleared",
        connected_devices: { pixel: phone },
        needs_repair: false
      };
    }, PIXEL);

    await start(page);

    expect(await stored(page)).toMatchObject({ push_endpoint: MAIN_ENDPOINT, needs_repair: true, connected_devices: {} });
    expect((await fake(page, "notifications")).filter(({ tag }) => tag === "pairing_changed")).toHaveLength(1);
    expect((await fake(page, "local")).store_backup).toEqual({
      push_endpoint: MAIN_ENDPOINT,
      connected_devices: {},
      needs_repair: true
    });
  });


  test("linked phones are asked once to pair again, by the popup and one notification", async ({ page }) => {
    await setStorage(page, { push_mode: "receiver", push_endpoint: "https://push.test/receiver", connected_devices: { pixel: PIXEL } });

    await start(page, "update");
    await start(page);

    expect(await stored(page)).toMatchObject({ push_mode: "main", push_endpoint: MAIN_ENDPOINT, needs_repair: true, connected_devices: {} });

    const notices = (await fake(page, "notifications")).filter(({ tag }) => tag === "pairing_changed");

    expect(notices).toEqual([expect.objectContaining({
      title: "SMS Desktop Sync",
      body: "Your pairing changed. Scan the QR code again on each phone.",
      data: { notice: "pairing_changed" },
      requireInteraction: true
    })]);
  });


  test("a receiver left from before keeps the subscription, running its last script", async ({ page }) => {
    await setupAnswers(page, { ...REFUSED, receiverLeft: true });
    await setStorage(page, { push_mode: "receiver", push_endpoint: "https://push.test/receiver", connected_devices: { pixel: PIXEL } });

    await start(page, "update");

    expect(await stored(page)).toMatchObject({ push_mode: "receiver", push_endpoint: "https://push.test/receiver", connected_devices: { pixel: PIXEL } });
    expect(await page.evaluate(() => window.fake.pushManager.getSubscription())).toBeNull();
  });


  test("with linked phones, the receiver is tried again only at the next update", async ({ page }) => {
    await start(page, "install");
    await setStorage(page, { connected_devices: { pixel: PIXEL } });
    await setupAnswers(page, { ok: true, endpoint: "https://push.test/receiver" });

    const setups = async () => (await fake(page, "sentMessages")).filter(({ type }) => type === "SET_UP_RECEIVER").length;

    await start(page);
    expect(await setups()).toBe(1);
    expect(await stored(page)).toMatchObject({ push_mode: "main" });

    // An update ended the main worker's subscription anyway, so moving back costs nothing.
    await start(page, "update");
    expect(await setups()).toBe(2);
    expect(await stored(page)).toMatchObject({ push_mode: "receiver" });
    expect(await fake(page, "ended")).toBe(1);
  });


  test("without linked phones, the receiver is tried again at each start", async ({ page }) => {
    await start(page, "install");
    await setupAnswers(page, { ok: true, endpoint: "https://push.test/receiver" });

    await start(page);

    expect(await stored(page)).toMatchObject({ push_mode: "receiver" });
  });
});


test.describe("when the receiver cannot subscribe or the setup page cannot run", () => {
  for (const [what, answer] of [
    ["the receiver cannot subscribe", { ok: false, stage: "prepare", error: "Registration failed - push service error" }],
    ["the setup page does not answer", undefined]
  ]) {
    test(`the receiver stays, when ${what}`, async ({ page }) => {
      await openHarness(page, { worker: "main", setup: answer, storage: KEY });
      await mainCanSubscribe(page);
      await setStorage(page, { push_mode: "receiver", push_endpoint: "https://push.test/receiver", connected_devices: { pixel: PIXEL } });

      await start(page, "update");

      expect(await stored(page)).toMatchObject({ push_mode: "receiver", push_endpoint: "https://push.test/receiver", connected_devices: { pixel: PIXEL } });
      expect(await page.evaluate(() => window.fake.pushManager.getSubscription())).toBeNull();
      expect((await fake(page, "notifications")).filter(({ tag }) => tag === "pairing_changed")).toEqual([]);
    });
  }
});


test.describe("updating from a version before the receiver", () => {
  const OLD_STORAGE = {
    recent_sms_feed: [{ id: "sms-1", key: "pixel:sms-1", sender: "BANK", body: "Hi", timestamp: Date.now() }],
    connected_devices: { pixel: PIXEL },
    unlinked_devices: {},
    vapid_key: { publicKey: "public", privateKey: "private" },
    push_endpoint: "https://push.test/old-main",
    needs_repair: false
  };


  // The receiver that notes the new address shows the notice; see push-receiver.spec.js.
  test("moves the stored state into the store once, where the receiver notes the new address", async ({ page }) => {
    await openHarness(page, { worker: "main", oldStorage: OLD_STORAGE });

    // What the receiver does when it subscribes: its address is new, so the phones lost this browser.
    await page.evaluate(() => {
      window.fake.onSetup = async () => {
        const store = await import("/src/sms-store.js");
        await store.set({ push_endpoint: "https://push.test/receiver", needs_repair: true, connected_devices: {}, unlinked_devices: {} });
      };
    });

    await start(page, "update");

    // Only the backup is left in chrome.storage.local.
    expect(Object.keys(await fake(page, "local"))).toEqual(["store_backup"]);
    expect(await fake(page, "session")).toEqual({});
    expect(await stored(page)).toMatchObject({
      recent_sms_feed: OLD_STORAGE.recent_sms_feed,
      vapid_key: OLD_STORAGE.vapid_key,
      push_mode: "receiver",
      push_endpoint: "https://push.test/receiver",
      needs_repair: true,
      connected_devices: {}
    });

    // A second start finds nothing to move.
    await start(page);

    expect((await stored(page)).recent_sms_feed).toEqual(OLD_STORAGE.recent_sms_feed);
  });


  test("a request from the popup waits until the state has moved", async ({ page }) => {
    await openHarness(page, { worker: "main", oldStorage: OLD_STORAGE });
    await setStorage(page, { push_mode: "main" });

    expect(await page.evaluate(() => window.fake.message({ type: "CLEAR_FEED" }))).toEqual({ ok: true });

    expect((await stored(page)).recent_sms_feed).toEqual([]);
    expect((await stored(page)).connected_devices).toEqual({ pixel: PIXEL });
  });
});


test.describe("runtime messages", () => {
  test.beforeEach(async ({ page }) => {
    await openHarness(page, { worker: "main" });
    await setStorage(page, { recent_sms_feed: [{ id: 1, sender: "BANK", body: "Hi", timestamp: Date.now() }] });
  });


  test("a message without a known type gets no answer", async ({ page }) => {
    const answers = await page.evaluate(() => {
      const sender = { id: browser.runtime.id, url: browser.runtime.getURL("src/popup.html") };

      return [null, undefined, "CLEAR_FEED", {}, { type: "toString" }, { type: "SET_UP_RECEIVER" }].map((request) => {
        return window.fake.onMessage.list.map((listener) => listener(request, sender, () => {}));
      });
    });

    expect(answers).toEqual(Array(6).fill([undefined]));
  });


  test("a message from another extension or a web page gets no answer", async ({ page }) => {
    const answers = await page.evaluate(() => {
      return [
        { id: "other-extension", url: "chrome-extension://other-extension/page.html" },
        // This extension's ID with a page that is not its own, as a content script would have.
        { id: browser.runtime.id, url: "https://example.test/" },
        { id: browser.runtime.id },
        {}
      ].map((sender) => {
        return window.fake.onMessage.list.map((listener) => listener({ type: "CLEAR_FEED" }, sender, () => {}));
      });
    });

    expect(answers).toEqual(Array(4).fill([undefined]));
    expect((await stored(page)).recent_sms_feed).toHaveLength(1);

    // The extension's own pages are answered.
    expect(await page.evaluate(() => window.fake.message({ type: "CLEAR_FEED" }))).toEqual({ ok: true });
    expect((await stored(page)).recent_sms_feed).toEqual([]);
  });
});


test.describe("a notice the main worker showed", () => {
  test.beforeEach(async ({ page }) => {
    await openHarness(page, { worker: "main" });
    await page.evaluate(() => window.background.showPairingChangedNotice());
  });


  test("opens the toolbar popup when clicked", async ({ page }) => {
    await page.evaluate(() => window.fake.click("pairing_changed"));

    expect(await fake(page, "popupsOpened")).toBe(1);
    expect(await fake(page, "windows")).toEqual([]);
    expect(await fake(page, "copiedTexts")).toEqual([]);
  });


  test("opens the popup in a window when the browser has none to open it in", async ({ page }) => {
    await page.evaluate(() => {
      window.fake.openPopupFails = true;
      return window.fake.click("pairing_changed");
    });

    expect(await fake(page, "popupsOpened")).toBe(0);
    expect(await fake(page, "windows")).toEqual([{
      url: "http://extension.test/src/popup.html",
      type: "popup",
      width: 420,
      height: 600
    }]);
  });
});


test("with notifications turned off in the browser, the main worker shows none", async ({ page }) => {
  await openHarness(page, { worker: "main", permissionLevel: "denied" });

  await page.evaluate(() => window.background.showPairingChangedNotice());
  await page.evaluate(() => window.background.handleIncoming({ id: "sms-1", sender: "BANK", body: "Hi", timestamp: Date.now() }));

  expect(await fake(page, "notifications")).toEqual([]);
  expect((await stored(page)).recent_sms_feed).toHaveLength(1);
});
