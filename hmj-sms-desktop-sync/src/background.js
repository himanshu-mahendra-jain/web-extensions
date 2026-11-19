/**
 * The extension's main service worker. Chrome deletes this worker's push subscription on
 * every update of the extension, so the phones send to the push receiver instead
 * (push-receiver.js). This worker sets the receiver up, through an offscreen page, when the
 * extension is installed or updated and when the browser starts. Should the browser refuse
 * the receiver, this worker holds the subscription itself, as before the receiver, and
 * answers the popup's requests.
 */

import { startPushWorker } from "./push-worker.js";
import { extensionUrl } from "./sms-core.js";
import { backUpStore, restoreLostStore } from "./store-backup.js";
import * as store from "./sms-store.js";

// Which worker holds the push subscription: "receiver", or "main" for this one.
export const PUSH_MODE_KEY = "push_mode";
const SETUP_PAGE = "src/receiver-setup.html";
const SETUP_TIMEOUT_MS = 60000;
const POPUP_PAGE = "src/popup.html";
// What versions before the receiver kept in chrome.storage.local, and the store keeps now.
const MOVED_KEYS = [
  "recent_sms_feed",
  "connected_devices",
  "unlinked_devices",
  "vapid_key",
  "push_endpoint",
  "needs_repair"
];

async function canNotify() {
  try {
    return await browser.notifications.getPermissionLevel() === "granted";
  } catch (err) {
    console.warn("[WebPush] Notification permission check error:", err);
  }
  // A check that failed must not silence every message.
  return true;
}

/*
 * Opens the toolbar popup, where Unlink All is, or the popup page in a window of its own
 * when the browser has no window to open it in.
 */
async function openPopup() {
  try {
    await browser.action.openPopup();
    return;
  } catch (err) {
    console.warn("[SMS Notification] Could not open the toolbar popup, opening a window:", err);
  }
  await browser.windows.create({
    url: extensionUrl(POPUP_PAGE),
    type: "popup",
    width: 420,
    height: 600
  });
}

export const { background } = startPushWorker({ canNotify, openPopup });

/*
 * Moves what an earlier version kept in chrome.storage.local into the store, which the
 * receiver can read. The messages notifications showed were in session storage, which
 * clicks no longer need.
 */
async function moveStorage() {
  const old = await browser.storage.local.get(MOVED_KEYS);
  if (Object.keys(old).length === 0) return;
  await store.set(old);
  await browser.storage.local.remove(MOVED_KEYS);
  await browser.storage.session.remove("notifications");
}

// Moved once per start of this worker, before anything reads the store.
let moved = null;
function storageMoved() {
  moved ??= moveStorage().catch((err) => {
    moved = null;
    console.error("[Storage] Could not move the stored state:", err);
  });
  return moved;
}

/*
 * Registers or refreshes the receiver and has it subscribe, through the offscreen page,
 * as a service worker cannot register one. Resolves with the page's answer, see
 * receiver-setup.js, or stage "setup" when the page could not run.
 */
async function setUpReceiver() {
  // A page left open by a worker that stopped halfway would refuse a second one.
  await browser.offscreen.closeDocument().catch(() => { });
  try {
    await browser.offscreen.createDocument({
      url: SETUP_PAGE,
      reasons: ["WORKERS"],
      justification: "Registers the service worker that receives the phones' messages"
    });
  } catch (err) {
    return { ok: false, stage: "setup", error: err.message, name: err.name };
  }
  try {
    const answer = browser.runtime.sendMessage({
      type: "SET_UP_RECEIVER",
      version: browser.runtime.getManifest().version
    });
    const timeout = new Promise((resolve) => {
      setTimeout(() => resolve({ ok: false, stage: "prepare", error: "No answer", name: "TimeoutError" }), SETUP_TIMEOUT_MS);
    });
    return await Promise.race([answer, timeout]) ?? { ok: false, stage: "setup", error: "No answer" };
  } catch (err) {
    return { ok: false, stage: "setup", error: err.message, name: err.name };
  } finally {
    await browser.offscreen.closeDocument().catch((err) => {
      console.warn("[WebPush] Could not close the setup page:", err);
    });
  }
}

// Ends this worker's own subscription, which nothing sends to once the receiver holds one.
async function endOwnSubscription() {
  const subscription = await self.registration.pushManager.getSubscription();
  await subscription?.unsubscribe();
}

/*
 * Has the receiver hold the push subscription, or this worker when the browser refuses to
 * register the receiver and none is left from before. Anything else that goes wrong, such
 * as no push service while offline, leaves the mode as it was: the receiver tries again at
 * the next start and whenever the popup opens. Moving the subscription changes the address
 * the phones send to, and sms-core.js then asks them to pair again; so a move back to the
 * receiver waits until it costs nothing: an update, which ends this worker's subscription
 * anyway, or no linked phone.
 */
export function setUpPushes(reason) {
  return store.exclusive("push_setup", async () => {
    const { [PUSH_MODE_KEY]: mode, connected_devices: devices } = await store.get([PUSH_MODE_KEY, "connected_devices"]);
    const linked = Object.keys(devices ?? {}).length > 0;

    if (mode !== "main" || reason === "update" || !linked) {
      const setup = await setUpReceiver();
      if (setup.ok) {
        await store.set({ [PUSH_MODE_KEY]: "receiver" });
        if (mode === "main") await endOwnSubscription();
        return;
      }
      console.warn("[WebPush] Could not set up the push receiver:", setup);
      if (setup.stage !== "register" || setup.receiverLeft) {
        if (mode === "main") await background.preparePairingCode();
        return;
      }
    }

    await store.set({ [PUSH_MODE_KEY]: "main" });
    await background.preparePairingCode();
  });
}

/*
 * What runs when the extension is installed or updated and when the browser starts: the
 * stored state is moved once, a store the browser cleared gets its backup back, old
 * messages go, and the push subscription is set up. When that cuts the phones off, the
 * worker holding the subscription notes it, whenever its subscribe() settles, and a notice
 * says each phone must pair again; see sms-core.js.
 */
async function start(reason) {
  await storageMoved();
  try {
    if (await restoreLostStore()) {
      console.warn("[Storage] The store was cleared; restored its backup.");
    }
  } catch (err) {
    console.warn("[Storage] Could not check the store's backup:", err);
  }
  await store.set({ ui_language: browser.i18n.getUILanguage() });
  background.pruneOldSmsLater();
  try {
    await setUpPushes(reason);
  } catch (err) {
    console.warn("[WebPush] Could not set up the push subscription:", err);
  }
  await backUpStore().catch((err) => console.warn("[Storage] Could not back up the store:", err));
}

function startLater(reason) {
  return start(reason).catch((err) => console.error("[WebPush] Could not start:", err));
}

browser.runtime.onInstalled.addListener((details) => startLater(details.reason));
browser.runtime.onStartup.addListener(() => startLater("startup"));
storageMoved();

/*
 * Whether a runtime message came from one of this extension's own pages. No other
 * extension or web page can message it (there is no externally_connectable), so this only
 * guards against that changing.
 */
function fromOwnPage(sender) {
  return sender?.id === browser.runtime.id &&
    typeof sender.url === "string" &&
    sender.url.startsWith(extensionUrl(""));
}

/*
 * The popup's requests while this worker holds the subscription. Returns true to answer
 * through sendResponse later; a listener that returns a promise needs Chrome 148, rolling
 * out gradually.
 */
browser.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (!fromOwnPage(sender) || !background.handlesRequest(request)) return;
  storageMoved()
    .then(() => background.handleRequest(request))
    .then(sendResponse);
  return true;
});
