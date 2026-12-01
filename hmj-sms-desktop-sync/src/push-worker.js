/**
 * What a service worker that holds the push subscription runs: the push, notificationclick
 * and pushsubscriptionchange listeners around sms-core.js, notifications shown and closed
 * by the worker, and copies straight to the clipboard. The push receiver runs this, and so
 * does background.js, which gets pushes only when the browser refused the receiver.
 */

import { loadMessages } from "./i18n.js";
import { createBackground } from "./sms-core.js";
import * as store from "./sms-store.js";

// The browser's language, which background.js stores for the receiver's text.
export const UI_LANGUAGE_KEY = "ui_language";

// Edge names itself in its brands, and in its user agent as "Edg/".
export function browserName() {
  const brands = navigator.userAgentData?.brands ?? [];
  const edge = brands.some(({ brand }) => brand === "Microsoft Edge") || /\bEdg\//.test(navigator.userAgent);
  return edge ? "Edge" : "Chrome";
}

// The names userAgentData gives each system, as the pairing code names them.
const OS_NAMES = {
  "Chrome OS": "ChromeOS",
  Android: "Android",
  Linux: "Linux",
  macOS: "Mac",
  Windows: "Windows"
};

/*
 * The system's name in the pairing code. userAgentData names ChromeOS, which the user agent
 * calls CrOS, and Android in desktop mode, which the user agent calls Linux; the user agent
 * is the fallback, read in that order as Android's also says Linux.
 */
export function osName() {
  const platform = navigator.userAgentData?.platform;
  if (platform && Object.hasOwn(OS_NAMES, platform)) return OS_NAMES[platform];
  const agent = navigator.userAgent;
  if (agent.includes("CrOS")) return "ChromeOS";
  if (agent.includes("Android")) return "Android";
  if (agent.includes("Linux")) return "Linux";
  if (agent.includes("Mac")) return "Mac";
  if (agent.includes("Win")) return "Windows";
  return "Desktop";
}

// Closes the worker's notifications for which pick(tag, data) is true.
async function closeWorkerNotifications(pick) {
  for (const notification of await self.registration.getNotifications()) {
    if (pick(notification.tag, notification.data)) {
      notification.close();
    }
  }
}

// Reads the text in the browser's language where the worker has no i18n API.
async function loadText() {
  try {
    const stored = await store.get(UI_LANGUAGE_KEY);
    await loadMessages(stored[UI_LANGUAGE_KEY] ?? navigator.language);
  } catch (err) {
    console.warn("[i18n] Could not read the stored language:", err);
    await loadMessages();
  }
}

/**
 * Starts the worker's push handling, with:
 * - canNotify(): resolves false when the browser turned the extension's notifications off
 * - openPopup(): opens the popup, or the popup page where it cannot
 *
 * Call it when the worker script starts, as it adds the listeners. Returns the background
 * from createBackground() and ready(), which resolves once the text can be read.
 */
export function startPushWorker({ canNotify, openPopup }) {
  const background = createBackground({
    name: browserName(),
    os: osName(),
    pushManager: () => self.registration?.pushManager ?? null,
    canNotify,
    showNotification: (title, options) => self.registration.showNotification(title, options),
    closeNotifications: closeWorkerNotifications,
    // Chrome and Edge 157 let an extension's service worker with clipboardWrite copy.
    copyText: (text) => navigator.clipboard.writeText(text),
    openPopup
  });

  const ready = () => loadText();

  // A push from a phone; showNotification() satisfies the browser's rule that each one shows something.
  self.addEventListener("push", (event) => {
    let data = null;
    if (event.data) {
      try {
        data = event.data.json();
      } catch (_) {
        data = { body: event.data.text() };
      }
    }
    event.waitUntil(ready().then(() => background.handleIncoming(data)));
  });

  // A click on a notification or one of its buttons copies, or opens the popup from a notice.
  self.addEventListener("notificationclick", (event) => {
    event.notification.close();
    const data = event.notification.data;
    if (!data) return;
    event.waitUntil(ready().then(() => background.notificationClicked(data, event.action)));
  });

  /*
   * The browser ended or replaced the push subscription. Chrome may never say so; the check
   * also runs at browser startup, when the popup opens and before each pairing code.
   */
  self.addEventListener("pushsubscriptionchange", (event) => {
    event.waitUntil(ready().then(() => background.checkSubscriptionLater()));
  });

  return { background, ready };
}
