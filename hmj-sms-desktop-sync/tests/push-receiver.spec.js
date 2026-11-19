import {
  test,
  expect,
  ENDPOINT,
  PAIRING_CODE_PATTERN,
  keysMatch,
  getStorage,
  setStorage,
  shownNotifications,
  minutesAgo
} from "./fixtures.js";


/*
 * The push receiver in a real browser: how the main worker sets it up,
 * real Web Push messages, its notifications and their actions, copies
 * to the clipboard, and the pairing code from its push subscription.
 * sms-core.spec.js covers the shared message handling against fake APIs.
 */

const OTP_SMS = {
  id: "sms-1",
  sender: "BANK",
  body: "Your code is 482913",
  otp: "482913",
  deviceId: "pixel-8",
  deviceName: "Pixel 8",
  simSlot: 1,
  simName: "Jio"
};


function storedFeed(extensionPage) {
  return getStorage(extensionPage, "recent_sms_feed");
}


test.describe("incoming pushes", () => {
  test("an SMS is stored, links its phone and shows a notification with copy buttons", async ({ push, receiver, extensionPage }) => {
    const timestamp = minutesAgo(1);

    await push({ ...OTP_SMS, timestamp });

    await expect.poll(() => storedFeed(extensionPage)).toEqual([
      expect.objectContaining({
        id: "sms-1",
        sender: "BANK",
        body: "Your code is 482913",
        otp: "482913",
        timestamp,
        deviceId: "pixel-8",
        deviceName: "Pixel 8"
      })
    ]);

    expect(await getStorage(extensionPage, "connected_devices")).toEqual({
      "pixel-8": {
        id: "pixel-8",
        name: "Pixel 8",
        lastSeen: expect.any(Number)
      }
    });

    await expect.poll(() => shownNotifications(receiver)).toEqual([{
      title: "[Pixel 8] [SIM 2] New SMS from BANK",
      body: "Your code is 482913",
      actions: [
        ["copy_otp", "Copy OTP (482913)"],
        ["copy_body", "Copy Message"]
      ]
    }]);
  });


  test("notifications show the extension's icon", async ({ push, receiver, extensionId }) => {
    await push({ ...OTP_SMS, timestamp: Date.now() });

    await expect.poll(() => receiver.evaluate(async () => {
      return (await self.registration.getNotifications()).map(({ icon, badge }) => [icon, badge]);
    })).toEqual([Array(2).fill(`chrome-extension://${extensionId}/icons/icon128.png`)]);
  });


  test("a test ping from the phone confirms the link", async ({ push, receiver, extensionPage }) => {
    await push({ type: "TEST_PING", deviceName: "My Pixel 8" });

    await expect.poll(() => storedFeed(extensionPage)).toEqual([
      expect.objectContaining({
        id: expect.stringMatching(/^test_/),
        sender: "SMS Desktop Sync",
        body: "Link verified with My Pixel 8! Instant SMS alerts are active.",
        otp: null,
        deviceName: "My Pixel 8"
      })
    ]);

    // Without a device ID the phone is keyed by its name.
    expect(Object.keys(await getStorage(extensionPage, "connected_devices")))
      .toEqual(["device_my_pixel_8"]);

    await expect.poll(() => shownNotifications(receiver)).toEqual([{
      title: "[My Pixel 8] New SMS from SMS Desktop Sync",
      body: "Link verified with My Pixel 8! Instant SMS alerts are active.",
      actions: [["copy_body", "Copy Message"]]
    }]);
  });


  test("an OTP delivered more than 10 minutes late is marked expired", async ({ push, receiver, extensionPage }) => {
    await push({ ...OTP_SMS, simSlot: -1, timestamp: minutesAgo(11) });

    await expect.poll(() => shownNotifications(receiver)).toEqual([{
      title: "[EXPIRED OTP] [Pixel 8] New SMS from BANK",
      body: "(Delivered after disconnect) Your code is 482913",
      actions: [["copy_body", "Copy Message"]]
    }]);
  });


  test("two real pushes with the same id from two phones give two notifications", async ({ push, receiver, extensionPage }) => {
    const timestamp = Date.now();

    await push({ ...OTP_SMS, timestamp });
    await push({ ...OTP_SMS, deviceId: "galaxy", deviceName: "Galaxy S24", timestamp });

    await expect.poll(async () => {
      return (await receiver.evaluate(async () => {
        return (await self.registration.getNotifications()).map(({ tag }) => tag);
      })).toSorted();
    }).toEqual(["sms_galaxy_sms-1", "sms_pixel-8_sms-1"]);
    // The two pushes may be handled in either order.
    await expect.poll(async () => ((await storedFeed(extensionPage)) ?? []).map(({ key }) => key).toSorted())
      .toEqual(["galaxy:sms-1", "pixel-8:sms-1"]);
  });


  test("a new OTP closes the earlier notifications, and only codes stay on screen", async ({ push, receiver, extensionPage }) => {
    const shown = () => receiver.evaluate(async () => {
      return (await self.registration.getNotifications()).map(({ tag, requireInteraction }) => [tag, requireInteraction]);
    });

    await push({ ...OTP_SMS, id: "otp-1", timestamp: minutesAgo(2) });
    await push({ id: "text-1", sender: "MOM", body: "Call me", timestamp: minutesAgo(1) });
    await expect.poll(async () => (await shown()).length).toBe(2);

    await push({ ...OTP_SMS, id: "otp-2", timestamp: Date.now() });

    await expect.poll(shown).toEqual([
      ["sms_pixel-8_otp-2", true]
    ]);
  });


  test("a push that is not JSON is stored as the message text", async ({ push, receiver, extensionPage }) => {
    await push("Plain text from the phone");

    await expect.poll(() => storedFeed(extensionPage)).toEqual([
      expect.objectContaining({
        sender: "Unknown",
        body: "Plain text from the phone",
        deviceName: "Phone"
      })
    ]);

    expect(Object.keys(await getStorage(extensionPage, "connected_devices")))
      .toEqual(["default_device"]);
  });
});




test.describe("setting up the receiver", () => {
  test("the main worker registers it at its own scope, with the version in its script URL", async ({ receiver, extensionPage, extensionId }) => {
    const version = await extensionPage.evaluate(() => chrome.runtime.getManifest().version);

    expect(receiver.url()).toBe(`chrome-extension://${extensionId}/src/push-receiver.js?v=${version}`);
    expect(await extensionPage.evaluate(async () => {
      return (await navigator.serviceWorker.getRegistrations()).map(({ scope }) => new URL(scope).pathname).toSorted();
    })).toEqual(["/", "/src/push/"]);
  });


  test("the receiver has no extension API but what a web page's worker has", async ({ receiver }) => {
    expect(await receiver.evaluate(() => ({
      browser: typeof globalThis.browser,
      storage: typeof globalThis.chrome?.storage,
      i18n: typeof globalThis.chrome?.i18n,
      clipboard: typeof navigator.clipboard?.writeText,
      locks: typeof navigator.locks?.request,
      permission: Notification.permission
    }))).toEqual({
      browser: "undefined",
      storage: "undefined",
      i18n: "undefined",
      clipboard: "function",
      locks: "function",
      permission: "granted"
    });
  });


  test("the receiver holds the subscription, not the main worker", async ({ serviceWorker, receiver, fakeSubscription, extensionPage }) => {
    await fakeSubscription();

    // What the setup page asks once the receiver is registered.
    expect(await extensionPage.evaluate(() => window.ask({ type: "PREPARE" }))).toEqual({ ok: true, endpoint: ENDPOINT });

    expect(await getStorage(extensionPage, "push_endpoint")).toBe(ENDPOINT);
    expect(await receiver.evaluate(async () => (await self.registration.pushManager.getSubscription())?.endpoint)).toBe(ENDPOINT);
    expect(await serviceWorker.evaluate(async () => self.registration.pushManager.getSubscription())).toBeNull();
  });


  test("the setup page closes even when the receiver cannot subscribe", async ({ serviceWorker, receiver }) => {
    void receiver;
    // Headless Chromium has no push service, so the setup page waits out its 30-second limit.
    test.setTimeout(90000);

    await expect.poll(() => serviceWorker.evaluate(async () => {
      return (await browser.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] })).length;
    }), { timeout: 60000 }).toBe(0);
  });
});


test.describe("requests from the extension's pages", () => {
  let ask;

  test.beforeEach(async ({ extensionPage, fakeSubscription }) => {
    await fakeSubscription();

    ask = (request) => extensionPage.evaluate((value) => window.ask(value), request);
  });


  test("GET_PAIRING_CODE builds a v2 code with a VAPID key pair the phone accepts", async ({ receiver, extensionPage }) => {
    const response = await ask({ type: "GET_PAIRING_CODE" });

    expect(response.ok).toBe(true);
    expect(response.code).toMatch(PAIRING_CODE_PATTERN);
    expect(response.code.length).toBeLessThanOrEqual(2048);

    const [, endpoint, , , publicKey, privateKey] = response.code.split("|");

    expect(endpoint).toBe(ENDPOINT);
    expect(await keysMatch(receiver, publicKey, privateKey)).toBe(true);

    // The subscription is made with that public key, and the pair is kept.
    expect(await receiver.evaluate(async () => {
      const subscription = await self.registration.pushManager.getSubscription();
      const key = new Uint8Array(subscription.options.applicationServerKey);
      return btoa(String.fromCharCode(...key)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    })).toBe(publicKey);
    expect(await getStorage(extensionPage, "vapid_key")).toEqual({ publicKey, privateKey });
  });


  test("every phone gets the same code until all are unlinked", async ({ receiver }) => {
    const first = await ask({ type: "GET_PAIRING_CODE" });
    const again = await ask({ type: "GET_PAIRING_CODE" });

    expect(again.code).toBe(first.code);
    expect(await receiver.evaluate(() => self.pushSubscriptions)).toEqual({ made: 1, ended: 0 });
  });


  test("two pages asking for the first code at once get the same key", async ({ context, extensionId, extensionPage }) => {
    // The key made at install is gone, so both requests would make one.
    await extensionPage.evaluate(() => window.store.remove("vapid_key"));

    const other = await context.newPage();
    await other.goto(`chrome-extension://${extensionId}/manifest.json`);

    const [one, two] = await Promise.all([
      ask({ type: "GET_PAIRING_CODE" }),
      other.evaluate(async () => {
        const { askReceiver, findReceiver } = await import("/src/push-receiver-registration.js");
        return askReceiver(await findReceiver(), { type: "GET_PAIRING_CODE" });
      })
    ]);

    expect(one.code).toBe(two.code);
  });


  test("two requests at once, while the browser is still subscribing, get the one address that works", async ({ receiver }) => {
    /*
     * As Chrome does while it first checks in with its push service: a subscribe() made while
     * another is pending gets an endpoint of its own, and only the last one gets pushes.
     */
    await receiver.evaluate(() => {
      let current = null;
      let made = 0;

      PushManager.prototype.getSubscription = async () => current;
      PushManager.prototype.subscribe = async ({ applicationServerKey }) => {
        const endpoint = `https://push.test/${++made}`;

        await new Promise((resolve) => setTimeout(resolve, 500));
        current = {
          endpoint,
          options: { userVisibleOnly: true, applicationServerKey: new Uint8Array(applicationServerKey).buffer },
          toJSON: () => ({ endpoint, keys: { p256dh: "test-p256dh", auth: "test-auth" } }),
          unsubscribe: async () => true
        };
        return current;
      };
    });

    const codes = await Promise.all([ask({ type: "GET_PAIRING_CODE" }), ask({ type: "GET_PAIRING_CODE" })]);
    const live = await receiver.evaluate(async () => (await self.registration.pushManager.getSubscription()).endpoint);

    expect(codes.map(({ code }) => code.split("|")[1])).toEqual([live, live]);
  });


  test("a subscription made with another key is ended first", async ({ receiver, extensionPage }) => {
    // As if the stored key were lost: a subscription with another key exists, but no key.
    await receiver.evaluate(async () => {
      const pushManager = self.registration.pushManager;
      await (await pushManager.getSubscription())?.unsubscribe();

      const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]);
      const key = await crypto.subtle.exportKey("raw", pair.publicKey);
      await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      self.pushSubscriptions.ended = 0;
    });
    await extensionPage.evaluate(() => window.store.remove("vapid_key"));

    const response = await ask({ type: "GET_PAIRING_CODE" });
    const [, endpoint, , , publicKey] = response.code.split("|");

    expect(response.code).toMatch(PAIRING_CODE_PATTERN);
    expect(await receiver.evaluate(() => self.pushSubscriptions.ended)).toBe(1);
    expect(await receiver.evaluate(async () => {
      return (await self.registration.pushManager.getSubscription()).endpoint;
    })).toBe(endpoint);
    expect((await getStorage(extensionPage, "vapid_key")).publicKey).toBe(publicKey);
  });


  test("UNLINK_ALL ends the subscription, makes a new key and code, and clears the messages", async ({ receiver, extensionPage }) => {
    const before = (await ask({ type: "GET_PAIRING_CODE" })).code.split("|");

    await setStorage(extensionPage, {
      connected_devices: { pixel: { id: "pixel", name: "Pixel 8", lastSeen: Date.now() } },
      unlinked_devices: { galaxy: { name: "Galaxy S24", unlinkedAt: Date.now(), ignored: 2 } },
      recent_sms_feed: [{ id: 1, sender: "BANK", body: "Hi", timestamp: Date.now() }]
    });

    expect(await ask({ type: "UNLINK_ALL" })).toEqual({ ok: true });

    const after = (await ask({ type: "GET_PAIRING_CODE" })).code.split("|");

    // A new push address with a new key pair; the old address is gone.
    expect(after[1]).toBe(`${ENDPOINT}-2`);
    expect(after[4]).not.toBe(before[4]);
    expect(after[5]).not.toBe(before[5]);
    expect(await keysMatch(receiver, after[4], after[5])).toBe(true);
    expect(await receiver.evaluate(() => self.pushSubscriptions)).toEqual({ made: 2, ended: 1 });

    // No phone is linked or ignored any more, and the messages are gone.
    expect(await getStorage(extensionPage, "connected_devices")).toEqual({});
    expect(await getStorage(extensionPage, "unlinked_devices")).toEqual({});
    expect(await getStorage(extensionPage, "recent_sms_feed")).toEqual([]);
    // Nothing was lost behind the user's back, so nothing asks to pair again.
    expect(await getStorage(extensionPage, "needs_repair")).toBe(false);
    expect(await getStorage(extensionPage, "push_endpoint")).toBe(`${ENDPOINT}-2`);
  });


  test("a subscription ended behind the extension's back asks to pair again, until a phone does", async ({ push, receiver, extensionPage }) => {
    await ask({ type: "GET_PAIRING_CODE" });
    expect(await getStorage(extensionPage, "push_endpoint")).toBe(ENDPOINT);

    await setStorage(extensionPage, {
      connected_devices: { pixel: { id: "pixel", name: "Pixel 8", lastSeen: Date.now() } },
      unlinked_devices: { galaxy: { name: "Galaxy S24", unlinkedAt: Date.now(), ignored: 2 } }
    });

    // As the browser ends an unused subscription, then says so, if it does.
    await receiver.evaluate(async () => {
      await (await self.registration.pushManager.getSubscription()).unsubscribe();
      self.dispatchEvent(new ExtendableEvent("pushsubscriptionchange"));
    });

    await expect.poll(() => getStorage(extensionPage, "needs_repair")).toBe(true);
    expect(await getStorage(extensionPage, "connected_devices")).toEqual({});
    expect(await getStorage(extensionPage, "unlinked_devices")).toEqual({});
    expect(await getStorage(extensionPage, "push_endpoint")).toBeNull();
    // One notification says so, as the popup may not be opened for a while.
    await expect.poll(() => shownNotifications(receiver)).toEqual([{
      title: "SMS Desktop Sync",
      body: "Your pairing changed. Scan the QR code again on each phone.",
      actions: []
    }]);

    // The next code holds a new subscription; the request stays until a phone pairs again.
    const code = (await ask({ type: "GET_PAIRING_CODE" })).code;

    expect(code.split("|")[1]).toBe(`${ENDPOINT}-2`);
    expect(await getStorage(extensionPage, "push_endpoint")).toBe(`${ENDPOINT}-2`);
    expect(await getStorage(extensionPage, "needs_repair")).toBe(true);

    await push({ type: "TEST_PING", deviceId: "pixel-8", deviceName: "Pixel 8" });

    await expect.poll(() => getStorage(extensionPage, "needs_repair")).toBe(false);
    expect(Object.keys(await getStorage(extensionPage, "connected_devices"))).toEqual(["pixel-8"]);
    expect((await shownNotifications(receiver)).filter(({ title }) => title === "SMS Desktop Sync")).toHaveLength(1);
  });


  test("a pairing code notices a subscription that ended before it subscribes again", async ({ receiver, extensionPage }) => {
    await ask({ type: "GET_PAIRING_CODE" });
    await setStorage(extensionPage, {
      connected_devices: { pixel: { id: "pixel", name: "Pixel 8", lastSeen: Date.now() } }
    });
    await receiver.evaluate(async () => {
      await (await self.registration.pushManager.getSubscription()).unsubscribe();
    });

    const code = (await ask({ type: "GET_PAIRING_CODE" })).code;

    expect(code.split("|")[1]).toBe(`${ENDPOINT}-2`);
    expect(await getStorage(extensionPage, "needs_repair")).toBe(true);
    expect(await getStorage(extensionPage, "connected_devices")).toEqual({});
  });
});


test.describe("an unlinked phone", () => {
  test.beforeEach(async ({ extensionPage }) => {
    await setStorage(extensionPage, {
      unlinked_devices: { "pixel-8": { name: "Pixel 8", unlinkedAt: Date.now(), ignored: 0 } }
    });
  });


  test("its messages are counted in one quiet notice, never stored", async ({ push, receiver, extensionPage }) => {
    await push({ ...OTP_SMS, timestamp: Date.now() });

    await expect.poll(() => shownNotifications(receiver)).toEqual([{
      title: "Pixel 8 is unlinked",
      body: "1 message ignored. Unlink this computer in the SMS app on that phone to stop them, or click here to unlink all phones.",
      actions: []
    }]);

    await push({ ...OTP_SMS, id: "sms-2", timestamp: Date.now() });

    // The same notice, replaced without a sound.
    await expect.poll(async () => (await shownNotifications(receiver)).map(({ body }) => body)).toEqual([
      "2 messages ignored. Unlink this computer in the SMS app on that phone to stop them, or click here to unlink all phones."
    ]);
    expect(await receiver.evaluate(async () => {
      return (await self.registration.getNotifications()).map(({ tag, silent }) => [tag, silent]);
    })).toEqual([["unlinked_pixel-8", true]]);

    expect(await getStorage(extensionPage, "recent_sms_feed")).toBeUndefined();
    expect(await getStorage(extensionPage, "connected_devices")).toBeUndefined();
    expect((await getStorage(extensionPage, "unlinked_devices"))["pixel-8"].ignored).toBe(2);
  });


  test("a click on the notice opens the popup page in a tab", async ({ push, receiver, extensionId }) => {
    await push({ ...OTP_SMS, timestamp: Date.now() });
    await expect.poll(async () => (await shownNotifications(receiver)).length).toBe(1);

    /*
     * Only a real click lets a worker open a window, and a test cannot click a notification,
     * so this records what the click asks to open.
     */
    await receiver.evaluate(async () => {
      self.opened = [];
      Clients.prototype.openWindow = async (url) => {
        self.opened.push(url);
        return null;
      };

      const [notification] = await self.registration.getNotifications();

      self.dispatchEvent(new NotificationEvent("notificationclick", { notification, action: "" }));
    });

    await expect.poll(() => receiver.evaluate(() => self.opened))
      .toEqual([`chrome-extension://${extensionId}/src/popup.html`]);
    expect(await shownNotifications(receiver)).toEqual([]);
  });


  test("a test ping links it again", async ({ push, extensionPage }) => {
    await push({ type: "TEST_PING", deviceId: "pixel-8", deviceName: "Pixel 8" });

    await expect.poll(() => getStorage(extensionPage, "unlinked_devices")).toEqual({});
    expect(Object.keys(await getStorage(extensionPage, "connected_devices"))).toEqual(["pixel-8"]);

    await push({ ...OTP_SMS, timestamp: Date.now() });

    await expect.poll(async () => (await getStorage(extensionPage, "recent_sms_feed")).map(({ id }) => id))
      .toEqual(["sms-1", expect.stringMatching(/^test_/)]);
  });
});


test("clicking a notification copies its OTP or text straight from the receiver", async ({ push, receiver }) => {
  // Records each copy and how the browser's clipboard answered it.
  await receiver.evaluate(() => {
    const writeText = Clipboard.prototype.writeText;

    self.copies = [];

    Clipboard.prototype.writeText = async function (text) {
      try {
        await writeText.call(this, text);
        self.copies.push([text, "copied"]);
      } catch (err) {
        self.copies.push([text, err.name]);
        throw err;
      }
    };
  });

  /*
   * Each OTP is older than the one before, as when it arrives late, so none closes another.
   * Each waits for the one before to show, as a newer OTP handled second would close it.
   */
  const messages = [
    ...["otp-1", "otp-2", "otp-3"].map((id, index) => ({ ...OTP_SMS, id, timestamp: minutesAgo(index + 1) })),
    { id: "text-1", sender: "MOM", body: "Call me", timestamp: Date.now() }
  ];

  for (const [index, message] of messages.entries()) {
    await push(message);
    await expect.poll(async () => (await shownNotifications(receiver)).length).toBe(index + 1);
  }

  // [notification, button ("" is the notification itself), copied text]
  const clicks = [
    ["sms_pixel-8_otp-1", "copy_otp", "482913"],
    ["sms_pixel-8_otp-2", "copy_body", "Your code is 482913"],
    ["sms_pixel-8_otp-3", "", "482913"],
    ["sms_default_device_text-1", "", "Call me"]
  ];

  for (const [tag, action] of clicks) {
    await receiver.evaluate(async ([notificationTag, notificationAction]) => {
      const [notification] = await self.registration.getNotifications({ tag: notificationTag });

      self.dispatchEvent(new NotificationEvent("notificationclick", {
        notification,
        action: notificationAction
      }));
    }, [tag, action]);
  }

  // The browser lets the receiver write the clipboard, with no page open.
  await expect.poll(() => receiver.evaluate(() => self.copies))
    .toEqual(clicks.map(([, , text]) => [text, "copied"]));

  // Clicked notifications are closed.
  await expect.poll(() => shownNotifications(receiver)).toEqual([]);
});


test("a notification the browser cannot show still stores the message", async ({ push, receiver, extensionPage }) => {
  await receiver.evaluate(() => {
    self.registration.showNotification = async () => {
      throw new TypeError("Notifications are unavailable.");
    };
  });

  await push({ ...OTP_SMS, timestamp: Date.now() });

  await expect.poll(async () => ((await storedFeed(extensionPage)) ?? []).map(({ id }) => id)).toEqual(["sms-1"]);
});
