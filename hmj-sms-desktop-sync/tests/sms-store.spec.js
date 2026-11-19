import { test, expect } from "./fixtures.js";


/*
 * src/sms-store.js in real extension pages, which share one origin
 * and so one database, BroadcastChannel and set of Web Locks.
 */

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
    await store.set({ recent_sms_feed: [{ id: 1 }], push_endpoint: null, needs_repair: false });
    const all = await store.get();
    const some = await store.get(["recent_sms_feed", "vapid_key"]);
    const one = await store.get("push_endpoint");
    await store.remove(["recent_sms_feed", "vapid_key"]);
    return { all, some, one, after: await store.get() };
  });

  expect(result.all).toEqual({ recent_sms_feed: [{ id: 1 }], push_endpoint: null, needs_repair: false });
  expect(result.some).toEqual({ recent_sms_feed: [{ id: 1 }] });
  expect(result.one).toEqual({ push_endpoint: null });
  expect(result.after).toEqual({ push_endpoint: null, needs_repair: false });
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
    await store.set({ needs_repair: true });
    await store.set({ needs_repair: false, push_endpoint: "https://push.test/1" });
    await store.remove(["push_endpoint", "vapid_key"]);
  });

  const expected = [
    { needs_repair: { newValue: true } },
    { needs_repair: { oldValue: true, newValue: false }, push_endpoint: { newValue: "https://push.test/1" } },
    { push_endpoint: { oldValue: "https://push.test/1" } }
  ];

  await expect.poll(() => listener.evaluate(() => window.heard)).toEqual(expected);
  await expect.poll(() => writer.evaluate(() => window.heard)).toEqual(expected);
});


test("read-then-write changes from two pages at once lose no write", async ({ context, extensionId }) => {
  const pages = [
    await openStorePage(context, extensionId),
    await openStorePage(context, extensionId)
  ];

  await Promise.all(pages.map((page, index) => page.evaluate(async (name) => {
    const writes = [];
    for (let i = 0; i < 25; i++) {
      writes.push(store.exclusive("feed", async () => {
        const { recent_sms_feed: feed = [] } = await store.get("recent_sms_feed");
        // Gives the other page time to cross this change, were it not alone.
        await new Promise((resolve) => setTimeout(resolve, 2));
        await store.set({ recent_sms_feed: [...feed, `${name}-${i}`] });
      }));
    }
    await Promise.all(writes);
  }, `page${index}`)));

  const feed = await pages[0].evaluate(async () => (await store.get("recent_sms_feed")).recent_sms_feed);

  expect(feed).toHaveLength(50);
  expect(new Set(feed).size).toBe(50);
});


test("a change that failed does not stop the next one under the same name", async ({ context, extensionId }) => {
  const page = await openStorePage(context, extensionId);

  const result = await page.evaluate(async () => {
    const failed = await store.exclusive("key", async () => {
      throw new Error("no key");
    }).catch((err) => err.message);
    const next = await store.exclusive("key", async () => "made");
    return { failed, next };
  });

  expect(result).toEqual({ failed: "no key", next: "made" });
});
