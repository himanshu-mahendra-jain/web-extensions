/**
 * The extension's stored state, such as the message feed and the linked phones, in one
 * IndexedDB store that the popup and both service workers share. The push receiver has no
 * chrome.storage, so everything lives here. get(), set() and remove() work like
 * chrome.storage.local's; onChanged() hears every change, made in this page or worker or
 * in another one, and exclusive() runs a read-then-write change alone across all of them.
 */

const DATABASE = "hmj-sms-desktop-sync";
const STORE = "state";
const CHANNEL = "sms-store";

let opening = null;

// The database, opened once per page or worker and again after the browser closed it.
function database() {
  opening ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => {
      const db = request.result;
      db.onclose = () => {
        opening = null;
      };
      db.onversionchange = () => {
        db.close();
        opening = null;
      };
      resolve(db);
    };
    request.onerror = () => {
      opening = null;
      reject(request.error);
    };
  });
  return opening;
}

// Runs work(store) in one transaction and resolves with its result once the transaction committed.
async function transaction(mode, work) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    let result;
    Promise.resolve(work(tx.objectStore(STORE))).then((value) => {
      result = value;
    }, (err) => {
      tx.abort();
      reject(err);
    });
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error("The storage transaction was aborted."));
  });
}

function read(store, key) {
  return new Promise((resolve, reject) => {
    const request = store.get(key);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function allKeys(store) {
  return new Promise((resolve, reject) => {
    const request = store.getAllKeys();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

let channel = null;

/*
 * Tells every page and worker what changed, this one included: a BroadcastChannel delivers
 * to every other channel of its name, and onChanged() listens on a channel of its own.
 */
function announce(changes) {
  if (Object.keys(changes).length === 0) return;
  try {
    (channel ??= new BroadcastChannel(CHANNEL)).postMessage(changes);
  } catch (err) {
    console.warn("[Storage] Could not announce a change:", err);
  }
}

/**
 * The stored values of keys, a key or an array of them, or of every key for null, as an
 * object that leaves out the keys with nothing stored.
 */
export function get(keys = null) {
  return transaction("readonly", async (store) => {
    const names = keys === null ? await allKeys(store) : [].concat(keys);
    const values = await Promise.all(names.map((name) => read(store, name)));
    return Object.fromEntries(
      names.map((name, i) => [name, values[i]]).filter(([, value]) => value !== undefined)
    );
  });
}

/** Stores each of values' keys in one write, then announces the change. */
export async function set(values) {
  const changes = await transaction("readwrite", async (store) => {
    const found = {};
    for (const [name, newValue] of Object.entries(values)) {
      const oldValue = await read(store, name);
      store.put(newValue, name);
      found[name] = oldValue === undefined ? { newValue } : { oldValue, newValue };
    }
    return found;
  });
  announce(changes);
}

/** Removes keys, a key or an array of them, then announces the change. */
export async function remove(keys) {
  const changes = await transaction("readwrite", async (store) => {
    const found = {};
    for (const name of [].concat(keys)) {
      const oldValue = await read(store, name);
      if (oldValue === undefined) continue;
      store.delete(name);
      found[name] = { oldValue };
    }
    return found;
  });
  announce(changes);
}

/**
 * Calls listener(changes) after each change, with { key: { oldValue, newValue } } as
 * chrome.storage.onChanged gives it. Returns a function that stops listening.
 */
export function onChanged(listener) {
  const changes = new BroadcastChannel(CHANNEL);
  changes.onmessage = (event) => listener(event.data);
  return () => changes.close();
}

// Queues for exclusive() where Web Locks are missing, by name.
const queues = new Map();

/**
 * Runs work() once no other page or worker of the extension runs work under the same name,
 * and resolves with its result. Changes that read and then write run this way, so two
 * cannot cross and drop each other's write, even from the popup and a worker at once. Web
 * Locks need a secure context; without them, as in a test page served over http, the
 * queue covers this page only.
 */
export function exclusive(name, work) {
  if (globalThis.navigator?.locks) {
    return navigator.locks.request(`sms-store:${name}`, () => work());
  }
  // A change that failed was reported to its caller; the next one runs anyway.
  const run = (queues.get(name) ?? Promise.resolve()).catch(() => { }).then(() => work());
  queues.set(name, run);
  return run;
}
