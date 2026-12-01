/**
 * Registering the push receiver and talking to it, from the extension's pages: the popup
 * and receiver-setup.html, which background.js opens. Service workers cannot register one.
 */

const RECEIVER_SCRIPT = "/src/push-receiver.js";
// The receiver's own scope, where no page of the extension is.
export const RECEIVER_SCOPE = "/src/push/";
const ACTIVATION_TIMEOUT_MS = 15000;
// How long a request may take, such as a pairing code that waits for the push service.
const REQUEST_TIMEOUT_MS = 60000;

/*
 * The receiver's registration, or null. getRegistration() would answer with the main
 * worker's, whose scope holds the receiver's, when the receiver is missing.
 */
export async function findReceiver() {
  const registrations = await navigator.serviceWorker.getRegistrations();
  return registrations.find((registration) => new URL(registration.scope).pathname === RECEIVER_SCOPE) ?? null;
}

// Resolves once registration's active worker runs the script at url.
function activation(registration, url) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("The push receiver did not start."));
    }, ACTIVATION_TIMEOUT_MS);
    const check = () => {
      if (registration.active?.scriptURL === url && registration.active.state === "activated") {
        clearTimeout(timer);
        resolve(registration);
        return;
      }
      for (const worker of [registration.installing, registration.waiting, registration.active]) {
        worker?.addEventListener("statechange", check, { once: true });
      }
    };
    registration.addEventListener("updatefound", check);
    check();
  });
}

/**
 * Registers the receiver, or refreshes it to version's script, and resolves with its
 * registration once that script runs. A refresh keeps the push subscription.
 */
export async function registerReceiver(version) {
  const script = `${RECEIVER_SCRIPT}?v=${encodeURIComponent(version)}`;
  const registration = await navigator.serviceWorker.register(script, {
    scope: RECEIVER_SCOPE,
    type: "module",
    updateViaCache: "none"
  });
  return activation(registration, new URL(script, location.origin).href);
}

/**
 * Posts request to the receiver of registration and resolves with its answer: { ok: true,
 * ... }, { ok: false, error }, or null for a request it does not know.
 */
export function askReceiver(registration, request, timeoutMs = REQUEST_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => {
      channel.port1.close();
      reject(Object.assign(new Error("The push receiver did not answer."), { name: "TimeoutError" }));
    }, timeoutMs);
    channel.port1.onmessage = (event) => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(event.data);
    };
    registration.active.postMessage(request, [channel.port2]);
  });
}
