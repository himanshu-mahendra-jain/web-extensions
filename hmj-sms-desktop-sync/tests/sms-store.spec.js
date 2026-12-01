import { test, expect } from "./fixtures.js";


/*
 * src/sms-store.js in real extension pages, which share one origin
 * and so one database, BroadcastChannel and set of Web Locks. The
 * extension's workers write to the same database as it starts, so the
 * tests use keys of their own, which start with "test_".
 */

// The changes heard to the tests' own keys.
function ownChanges(heard) {
  return heard
    .map((changes) => Object.fromEntries(Object.entries(changes).filter(([key]) => key.startsWith("test_"))))
    .filter((changes) => Object.keys(changes).length > 0);
}

// What the store holds under the tests' own keys.
function ownValues(values) {
  return Object.fromEntries(Object.entries(values).filter(([key]) => key.startsWith("test_")));
}

async function openStorePage(context, extensionId) {
  const page = await context.newPage();

  await page.goto(`chrome-extension://${extensionId}/manifest.json`);
  await page.evaluate(async () => {
    window.store = await import("/src/sms-store.js");
  });

  return page;
}


test("get, set and remove work like chrome.storage.local", async ({ context, extensionId }) => {
  const page = await openStorePage(context, extensionId);

  const result = await page.evaluate(async () => {
    await store.set({ test_feed: [{ id: 1 }], test_endpoint: null, test_flag: false });
    const all = await store.get();
    const some = await store.get(["test_feed", "test_missing"]);
    const one = await store.get("test_endpoint");
    await store.remove(["test_feed", "test_missing"]);
    return { all, some, one, after: await store.get() };
  });

  // get() with no keys gives every key, so here the extension's too.
  result.all = ownValues(result.all);
  result.after = ownValues(result.after);

  expect(result.all).toEqual({ test_feed: [{ id: 1 }], test_endpoint: null, test_flag: false });
  expect(result.some).toEqual({ test_feed: [{ id: 1 }] });
  expect(result.one).toEqual({ test_endpoint: null });
  expect(result.after).toEqual({ test_endpoint: null, test_flag: false });
});


test("every page hears each change with the old and new values, the writing page too", async ({ context, extensionId }) => {
  const writer = await openStorePage(context, extensionId);
  const listener = await openStorePage(context, extensionId);

  for (const page of [writer, listener]) {
    await page.evaluate(() => {
      window.heard = [];
      store.onChanged((changes) => window.heard.push(changes));
    });
  }

  await writer.evaluate(async () => {
    await store.set({ test_flag: true });
    await store.set({ test_flag: false, test_endpoint: "https://push.test/1" });
    await store.remove(["test_endpoint", "test_missing"]);
  });

  const expected = [
    { test_flag: { newValue: true } },
    { test_flag: { oldValue: true, newValue: false }, test_endpoint: { newValue: "https://push.test/1" } },
    { test_endpoint: { oldValue: "https://push.test/1" } }
  ];

  await expect.poll(async () => ownChanges(await listener.evaluate(() => window.heard))).toEqual(expected);
  await expect.poll(async () => ownChanges(await writer.evaluate(() => window.heard))).toEqual(expected);
});


test("read-then-write changes from two pages at once lose no write", async ({ context, extensionId }) => {
  const pages = [
    await openStorePage(context, extensionId),
    await openStorePage(context, extensionId)
  ];

  await Promise.all(pages.map((page, index) => page.evaluate(async (name) => {
    const writes = [];
    for (let i = 0; i < 25; i++) {
      writes.push(store.exclusive("test_feed", async () => {
        const { test_feed: feed = [] } = await store.get("test_feed");
        // Gives the other page time to cross this change, were it not alone.
        await new Promise((resolve) => setTimeout(resolve, 2));
        await store.set({ test_feed: [...feed, `${name}-${i}`] });
      }));
    }
    await Promise.all(writes);
  }, `page${index}`)));

  const feed = await pages[0].evaluate(async () => (await store.get("test_feed")).test_feed);

  expect(feed).toHaveLength(50);
  expect(new Set(feed).size).toBe(50);
});


test("a change that failed does not stop the next one under the same name", async ({ context, extensionId }) => {
  const page = await openStorePage(context, extensionId);

  const result = await page.evaluate(async () => {
    const failed = await store.exclusive("test_key", async () => {
      throw new Error("no key");
    }).catch((err) => err.message);
    const next = await store.exclusive("test_key", async () => "made");
    return { failed, next };
  });

  expect(result).toEqual({ failed: "no key", next: "made" });
});
