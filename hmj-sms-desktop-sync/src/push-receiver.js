/**
 * The push receiver: the service worker that holds the push subscription the phones send
 * to. The extension registers it itself, at its own scope, as Chrome deletes the main
 * worker's push subscription on every update of the extension but leaves this one's. Its
 * script URL carries the extension's version, so each update refreshes it to the new code
 * with the same subscription. It answers the popup's requests, which pages post to it.
 *
 * Chrome's deleting of the main worker's subscription is reported at
 * https://issues.chromium.org/issues/587592984; once that is fixed, this worker may not be needed.
 */

import { extensionUrl } from "./sms-core.js";
import { startPushWorker } from "./push-worker.js";

// A refreshed script takes over at once; no page is in the receiver's scope to keep the last one.
self.addEventListener("install", () => self.skipWaiting());

export const { background, ready } = startPushWorker({
  // Without the extension APIs, Notification.permission is what says notifications are off.
  canNotify: async () => Notification.permission !== "denied",
  // Without the action API, the popup page opens in a tab.
  openPopup: () => self.clients.openWindow(extensionUrl("src/popup.html"))
});

// A page's request, answered on the port it sent; see askReceiver().
self.addEventListener("message", (event) => {
  const [port] = event.ports;
  if (!port || event.origin !== self.location.origin) return;
  event.waitUntil(ready()
    .then(() => background.handleRequest(event.data))
    .then((reply) => port.postMessage(reply)));
});
