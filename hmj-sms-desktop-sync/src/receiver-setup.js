/**
 * The offscreen page background.js opens to set up the push receiver, which a service
 * worker cannot register: it registers or refreshes the receiver, asks it to prepare its
 * push subscription and answers with how that went. Offscreen pages have only part of the
 * runtime API, so background.js sends the version.
 */

import { askReceiver, findReceiver, registerReceiver } from "./push-receiver-registration.js";

// How long the receiver may take to subscribe, before background.js hears it did not.
const PREPARE_TIMEOUT_MS = 30000;

/*
 * { ok: true, endpoint } once the receiver is subscribed, else { ok: false, stage, error,
 * name }: stage "register" when the browser refused the receiver, with receiverLeft true
 * when one from before still runs, and "prepare" when the receiver could not subscribe.
 */
async function setUp(version) {
  let registration;
  try {
    registration = await registerReceiver(version);
  } catch (err) {
    const left = await findReceiver().catch(() => null);
    return { ok: false, stage: "register", error: err.message, name: err.name, receiverLeft: Boolean(left?.active) };
  }
  try {
    const reply = await askReceiver(registration, { type: "PREPARE" }, PREPARE_TIMEOUT_MS);
    return reply?.ok ? reply : { stage: "prepare", ...reply, ok: false };
  } catch (err) {
    return { ok: false, stage: "prepare", error: err.message, name: err.name };
  }
}

browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== "SET_UP_RECEIVER" || sender.id !== browser.runtime.id) return;
  setUp(message.version).then(sendResponse);
  return true;
});
