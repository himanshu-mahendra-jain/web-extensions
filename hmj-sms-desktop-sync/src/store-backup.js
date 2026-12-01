/**
 * A copy, in chrome.storage.local, of what the extension needs to notice that the phones
 * lost this browser: the push address they were given, the linked phones and whether they
 * were asked to pair again. The store lives in IndexedDB, which the browser may clear when
 * the disk runs low, together with the push receiver and its subscription. Without this
 * copy, nothing would remember that phones were linked, and they would be cut off without
 * a word. chrome.storage.local is not cleared that way. The receiver has no access to it,
 * so the main worker and the popup keep the copy, which may lag a little behind the store.
 */

import * as store from "./sms-store.js";

const BACKUP_KEY = "store_backup";
export const BACKED_UP_KEYS = ["push_endpoint", "connected_devices", "needs_repair"];

// Copies the backed-up keys from the store to chrome.storage.local.
export async function backUpStore() {
  const values = await store.get(BACKED_UP_KEYS);
  await browser.storage.local.set({ [BACKUP_KEY]: values });
}

/*
 * Puts the copy back when the store has lost it: no push address noted, but the copy has
 * one. The receiver then finds its subscription new, or gone, and asks the phones to pair
 * again. Resolves true when it restored the copy.
 */
export async function restoreLostStore() {
  const { [BACKUP_KEY]: backup } = await browser.storage.local.get(BACKUP_KEY);
  if (!backup?.push_endpoint) return false;
  const current = await store.get("push_endpoint");
  if (Object.hasOwn(current, "push_endpoint")) return false;
  await store.set(backup);
  return true;
}
