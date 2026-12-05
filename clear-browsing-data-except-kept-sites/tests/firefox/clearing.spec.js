import path from "node:path";

import { test, expect } from "../../../test-support/firefox-desktop.js";


test.use({
  extensionPath: path.resolve(__dirname, "../..")
});


/*
 * The Firefox package in desktop Firefox, where history can be cleared
 * by site, unlike in Firefox for Android (tests/android/clearing.spec.js).
 */

test("a kept site that clears its history keeps its cookies, and the closest kept site decides", async ({ firefox }) => {
  const result = await firefox.inBackground(`
    await browser.storage.local.set({
      keptSites: ["example.test", "mail.example.test", "reddit.test"],
      historyClearedSites: ["mail.example.test", "reddit.test"]
    });

    for (const url of [
      "https://example.test/",
      "https://www.example.test/",
      "https://mail.example.test/inbox",
      "https://reddit.test/r/all",
      "https://other.test/"
    ]) {
      await browser.history.addUrl({ url });
    }

    for (const domain of ["reddit.test", "other.test"]) {
      await browser.cookies.set({ url: "https://" + domain + "/", name: "session", value: "1", domain });
    }

    const { clearUnkeptData } = await import(browser.runtime.getURL("src/cleaner.js"));
    const cleared = await clearUnkeptData();

    return {
      cookiesSkipped: cleared.cookiesSkipped,
      history: (await browser.history.search({ text: "", startTime: 0 }))
        .map((item) => item.url)
        .filter((url) => url.startsWith("https://"))
        .sort(),
      cookies: (await browser.cookies.getAll({})).map((cookie) => cookie.domain).sort()
    };
  `);

  expect(result).toEqual({
    cookiesSkipped: false,
    history: ["https://example.test/", "https://www.example.test/"],
    cookies: [".reddit.test"]
  });
});
