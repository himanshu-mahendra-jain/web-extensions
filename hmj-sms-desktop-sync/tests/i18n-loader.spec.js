import fs from "node:fs";
import path from "node:path";

import { test as plain, expect } from "@playwright/test";

import { ORIGIN, installFakeI18n, routeExtensionFiles } from "../../test-support/harness.js";
import { test } from "./fixtures.js";


/*
 * The push receiver has no i18n API, so i18n.js reads _locales/ itself
 * there. These check that it picks the folders the browser picks and
 * fills every message as the browser does.
 */

const EXTENSION_PATH = path.resolve(__dirname, "..");
const LOCALES = fs.readdirSync(path.join(EXTENSION_PATH, "_locales")).sort();
const SUBSTITUTIONS = ["Pixel 8", "3", "$5 off"];

function messagesOf(folder) {
  const file = path.join(EXTENSION_PATH, "_locales", folder, "messages.json");
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
}

// The language tag a browser in that language reports, such as pt-BR for pt_BR.
function languageTag(folder) {
  return folder.replace(/_/g, "-");
}

// A page with the extension's files and no extension API, as the push receiver has none.
async function openPlainPage(page) {
  await routeExtensionFiles(page, EXTENSION_PATH);
  await page.goto(`${ORIGIN}/`);
  await page.evaluate(async () => {
    window.i18n = await import("/src/i18n.js");
  });
}


plain("the folders read for a language are the browser's, most specific first", async ({ page }) => {
  await openPlainPage(page);

  const folders = await page.evaluate(() => {
    return Object.fromEntries(["pt-BR", "es-419", "en-US", "en", "nb", "no", "iw", "zh-Hant-TW", "zh-CN", "fil", "de_DE", "", undefined]
      .map((tag) => [String(tag), i18n.localeFolders(tag)]));
  });

  expect(folders).toEqual({
    "pt-BR": ["pt_BR", "pt", "en"],
    "es-419": ["es_419", "es", "en"],
    "en-US": ["en_US", "en"],
    en: ["en"],
    nb: ["no", "en"],
    no: ["no", "en"],
    iw: ["he", "en"],
    "zh-Hant-TW": ["zh_TW", "zh", "en"],
    "zh-CN": ["zh_CN", "zh", "en"],
    fil: ["fil", "en"],
    de_DE: ["de_DE", "de", "en"],
    "": ["en"],
    undefined: ["en"]
  });
});


for (const folder of LOCALES) {
  plain(`every message in ${folder} reads as the browser would show it`, async ({ page }) => {
    await openPlainPage(page);

    // What the browser shows: the language's message, else its base language's, else English's.
    const [base] = folder.split("_");
    const merged = { ...messagesOf("en"), ...messagesOf(base), ...messagesOf(folder) };
    const names = Object.keys(merged);

    const result = await page.evaluate(async ({ tag, names, substitutions }) => {
      await i18n.loadMessages(tag);
      return {
        language: i18n.uiLanguage(),
        direction: i18n.t("@@bidi_dir"),
        texts: names.map((name) => i18n.t(name, ...substitutions))
      };
    }, { tag: languageTag(folder), names, substitutions: SUBSTITUTIONS });

    await page.evaluate(installFakeI18n, { messages: merged });
    const expected = await page.evaluate(({ names, substitutions }) => {
      return names.map((name) => window.fakeI18n.getMessage(name, substitutions));
    }, { names, substitutions: SUBSTITUTIONS });

    expect(result.language).toBe(languageTag(folder));
    expect(result.direction).toBe(["ar", "fa", "he"].includes(base) ? "rtl" : "ltr");
    expect(result.texts).toEqual(expected);
  });
}


plain("a language without a folder reads English", async ({ page }) => {
  await openPlainPage(page);

  const text = await page.evaluate(async () => {
    await i18n.loadMessages("xx-YY");
    return i18n.t("pairingChanged");
  });

  expect(text).toBe(messagesOf("en").pairingChanged.message);
});


test("filling a message matches the browser's i18n API for every English message", async ({ context, extensionId }) => {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/manifest.json`);

  const messages = messagesOf("en");
  const mismatches = await page.evaluate(async ({ messages, substitutions }) => {
    const { fillMessage } = await import("/src/i18n.js");
    return Object.entries(messages)
      .map(([name, entry]) => [name, fillMessage(entry, substitutions), chrome.i18n.getMessage(name, substitutions)])
      .filter(([, filled, shown]) => filled !== shown);
  }, { messages, substitutions: SUBSTITUTIONS });

  expect(mismatches).toEqual([]);
});
