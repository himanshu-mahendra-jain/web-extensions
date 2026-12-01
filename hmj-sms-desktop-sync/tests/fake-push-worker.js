import path from "node:path";

import { test as base } from "@playwright/test";

import { openFakeHarness } from "../../test-support/fake-chrome.js";


const EXTENSION_PATH = path.resolve(__dirname, "..");


// The workers' scripts, which run sms-core.js through push-worker.js.
const ENTRIES = {
  receiver: "/src/push-receiver.js",
  main: "/src/background.js"
};


// test.use({ permissionLevel: "denied" }) turns notifications off.
export const test = base.extend({
  permissionLevel: ["granted", { option: true }]
});


/*
 * Opens a page where a worker's script, push-worker.js and sms-core.js
 * run unchanged against a fake service worker; see installFakeWorker().
 * A real browser cannot hand a test its notifications or click them.
 * options.worker picks the script: "receiver", the default, or "main"
 * for background.js, which also gets the fake extension APIs of
 * installFakeExtensionApi(). The store is the page's own IndexedDB,
 * holding options.storage. The script's createBackground() result is
 * window.background, and its module window.worker.
 */
export async function openHarness(page, options = {}) {
  const worker = options.worker ?? "receiver";

  await openFakeHarness(page, EXTENSION_PATH, installFakeWorker, options);

  if (worker === "main") {
    await page.evaluate(installFakeExtensionApi, options);
  }

  await page.evaluate(async ({ entry, storage }) => {
    const store = await import("/src/sms-store.js");

    await store.set(storage);
    store.onChanged((changes) => window.fake.writes.push(Object.keys(changes)));
    window.fake.entry = entry;
    window.worker = await import(entry);
    window.background = window.worker.background;
  }, { entry: ENTRIES[worker], storage: options.storage ?? {} });
}


/*
 * Stops the worker and starts it again, as the browser does with an
 * idle worker, by importing a fresh copy of the entry script: nothing
 * it kept in memory is left, and its listeners are replaced.
 */
export async function restartBackground(page) {
  await page.evaluate(async () => {
    window.fake.stop();
    window.worker = await import(`${window.fake.entry}?restart=${Date.now()}`);
    window.background = window.worker.background;
  });
}


/*
 * Runs in the page. Gives it what a service worker has, recording what
 * the scripts did on window.fake: notifications shown (as
 * showNotification got them) and closed, the keys of each store write,
 * text copied and windows opened. The worker's event listeners are kept
 * in fake.listeners instead of on the page, and fake.click() dispatches
 * notificationclick as the browser does.
 */
function installFakeWorker({ permissionLevel = "granted" }) {
  const { expose, i18n } = window.fakeKit;

  const fake = {
    notifications: [],
    closed: [],
    writes: [],
    copiedTexts: [],
    windows: [],
    listeners: {},
    // The notifications on screen, by tag, as getNotifications() answers.
    open: new Map(),
    pushManager: null
  };

  window.fake = fake;

  // The receiver has no extension API but i18n, which this page fakes; i18n.js then uses it.
  expose({ i18n }, false);

  const addEventListener = window.addEventListener.bind(window);

  window.addEventListener = (type, listener, options) => {
    if (["push", "notificationclick", "pushsubscriptionchange", "message", "install"].includes(type)) {
      (fake.listeners[type] ??= []).push(listener);
      return;
    }

    addEventListener(type, listener, options);
  };

  const notification = (title, options) => ({
    title,
    tag: options.tag,
    data: options.data,
    close: () => {
      if (fake.open.get(options.tag)?.title === title) {
        fake.open.delete(options.tag);
      }

      fake.closed.push(options.tag);
    }
  });

  window.registration = {
    showNotification: async (title, options) => {
      fake.notifications.push({ title, ...structuredClone(options) });
      fake.open.set(options.tag, notification(title, options));
    },

    getNotifications: async () => [...fake.open.values()],

    get pushManager() {
      return fake.pushManager;
    }
  };

  // Notification needs a secure context, which this page served over http is not.
  window.Notification ??= function Notification() {};

  Object.defineProperty(Notification, "permission", {
    get: () => permissionLevel,
    configurable: true
  });

  Object.defineProperty(navigator, "clipboard", {
    value: {
      writeText: async (text) => {
        fake.copiedTexts.push(text);
      }
    },
    configurable: true
  });

  window.clients = {
    openWindow: async (url) => {
      fake.windows.push(url);
    }
  };

  // Dispatches a worker event to the listeners and resolves once what they wait for settled.
  fake.dispatch = async (type, properties) => {
    const waits = [];
    const event = { ...properties, waitUntil: (promise) => waits.push(promise) };

    for (const listener of fake.listeners[type] ?? []) {
      listener(event);
    }

    await Promise.all(waits);
  };

  // A click on the notification shown with tag, or on its button for action.
  fake.click = (tag, action = "") => {
    const shown = fake.open.get(tag);

    if (!shown) {
      throw new Error(`No notification is open with tag ${tag}.`);
    }

    return fake.dispatch("notificationclick", { notification: shown, action });
  };

  fake.storage = async () => (await import("/src/sms-store.js")).get();

  /*
   * A PushManager like Chrome's: one subscription at a time, at
   * endpoint, which subscribe() makes and returns again; fake.ended
   * counts the ones ended.
   */
  fake.subscribeAt = (endpoint) => {
    let current = null;

    fake.ended = 0;
    fake.pushManager = {
      getSubscription: async () => current,
      subscribe: async ({ applicationServerKey }) => {
        current ??= {
          endpoint,
          options: { applicationServerKey: new Uint8Array(applicationServerKey).buffer },
          toJSON: () => ({ endpoint, keys: { p256dh: "test-p256dh", auth: "test-auth" } }),
          unsubscribe: async () => {
            current = null;
            fake.ended++;
            return true;
          }
        };
        return current;
      }
    };
  };

  // Forgets the worker's listeners, as when the browser stops it; the store and notifications stay.
  fake.stop = () => {
    fake.listeners = {};
  };
}


/*
 * Runs in the page, after installFakeWorker(). The extension APIs the
 * main worker uses, as browser and as chrome, recording on window.fake:
 * offscreen documents created and closed, runtime messages the worker
 * sent, toolbar popups and windows opened. options:
 * - oldStorage: what chrome.storage.local holds, as a version before
 *   the receiver left it
 * - setup: how the receiver's setup page answers SET_UP_RECEIVER;
 *   fake.setup can replace it, and fake.onSetup(message) runs first
 * - permissionLevel: what notifications.getPermissionLevel() answers
 */
function installFakeExtensionApi({ oldStorage = {}, setup = { ok: true, endpoint: "https://push.test/receiver" }, permissionLevel = "granted" }) {
  const { listeners, clone, storageArea, message, i18n } = window.fakeKit;
  const fake = window.fake;

  Object.assign(fake, {
    offscreen: [],
    sentMessages: [],
    setup,
    onSetup: async () => {},
    session: { notifications: { sms_1: { otp: "482913" } } },
    local: clone(oldStorage),
    popupsOpened: 0,
    openPopupFails: false,
    onMessage: listeners(),
    onInstalled: listeners(),
    onStartup: listeners()
  });

  const api = {
    runtime: {
      id: "test@extension",
      getURL: (file) => `http://extension.test/${file}`,
      getManifest: () => ({ version: "1.1.0" }),
      onInstalled: fake.onInstalled,
      onStartup: fake.onStartup,
      onMessage: fake.onMessage,
      sendMessage: async (request) => {
        fake.sentMessages.push(request);

        if (request?.type === "SET_UP_RECEIVER") {
          await fake.onSetup(request);
          return clone(fake.setup);
        }

        return undefined;
      }
    },

    storage: {
      local: storageArea(fake.local),
      session: storageArea(fake.session)
    },

    offscreen: {
      createDocument: async ({ url, reasons }) => {
        if (fake.offscreen.some((document) => document.open)) {
          throw new Error("Only a single offscreen document may be created.");
        }

        fake.offscreen.push({ url, reasons, open: true });
      },
      closeDocument: async () => {
        const open = fake.offscreen.find((document) => document.open);

        if (!open) {
          throw new Error("No current offscreen document.");
        }

        open.open = false;
      }
    },

    notifications: {
      getPermissionLevel: async () => permissionLevel
    },

    action: {
      openPopup: async () => {
        if (fake.openPopupFails) {
          throw new Error("Could not find an active browser window.");
        }

        fake.popupsOpened++;
      }
    },

    windows: {
      create: async (details) => {
        fake.windows.push(details);
      }
    },

    i18n: { ...i18n, getUILanguage: () => "en-US" }
  };

  window.browser = api;
  window.chrome = api;

  // Sends a runtime message to the worker and resolves with the reply.
  fake.message = (request, sender) => message(fake.onMessage, request, sender);

  // Runs the listeners of onInstalled or onStartup, as the browser does, and waits for what they return.
  fake.fire = (event, details) => Promise.all(fake[event].list.map((listener) => listener(details)));
}
