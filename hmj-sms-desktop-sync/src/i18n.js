/**
 * The extension's text in the browser's language, from _locales/<language>/messages.json,
 * for the popup and both service workers. Pages and the main worker ask the browser's i18n
 * API. The push receiver has none, so it calls loadMessages() first and then reads the same
 * files itself, picking the language the way the browser does. A language without a
 * messages.json, or a message missing from it, falls back to English (the manifest's
 * default_locale).
 */

const DEFAULT_LOCALE = "en";
const RTL_LANGUAGES = ["ar", "fa", "he", "ur"];

// The browser's i18n API, which the push receiver does not have.
function native() {
  return globalThis.browser?.i18n ?? globalThis.chrome?.i18n ?? null;
}

// What loadMessages() read: the language and its messages, English filled in below them.
let loaded = null;

/**
 * The _locales folders to read for a language tag such as "pt-BR", most specific first:
 * pt_BR, then pt, then en. Chrome names Norwegian Bokmål "nb" but reads it from no, and
 * calls Hebrew "iw" in older versions.
 */
export function localeFolders(language) {
  const [, ...rest] = String(language || DEFAULT_LOCALE).replace(/_/g, "-").split("-");
  const primary = primaryLanguage(language);
  const region = rest.find((part) => /^([A-Za-z]{2}|\d{3})$/.test(part));
  const folders = [];
  if (region) folders.push(`${primary}_${region.toUpperCase()}`);
  folders.push(primary);
  if (!folders.includes(DEFAULT_LOCALE)) folders.push(DEFAULT_LOCALE);
  return folders;
}

// The folder of a language tag's language alone, such as pt for "pt-BR".
function primaryLanguage(language) {
  const base = String(language || DEFAULT_LOCALE).split(/[-_]/)[0].toLowerCase();
  return { nb: "no", iw: "he" }[base] ?? base;
}

async function readMessages(folder) {
  try {
    const response = await fetch(`/_locales/${folder}/messages.json`);
    return response.ok ? await response.json() : {};
  } catch (_) {
    return {};
  }
}

/**
 * Reads the messages for language, for a context without the browser's i18n API. Call it
 * before t(), plural() and the others there; elsewhere it does nothing.
 */
export async function loadMessages(language = globalThis.navigator?.language) {
  if (native()) return;
  if (loaded?.language === language) return;
  const folders = localeFolders(language);
  const found = await Promise.all(folders.map(readMessages));
  loaded = { language: language || DEFAULT_LOCALE, messages: Object.assign({}, ...found.reverse()) };
}

/**
 * entry filled in as the browser fills a message: $NAME$ placeholders take their content,
 * $1 to $9 the substitutions, and $$ is a dollar sign.
 */
export function fillMessage(entry, substitutions = []) {
  if (!entry) return "";
  const values = [].concat(substitutions).map(String);
  const placeholders = Object.fromEntries(
    Object.entries(entry.placeholders ?? {}).map(([key, { content }]) => [key.toLowerCase(), content])
  );
  return entry.message
    .replace(/\$([\w@]+)\$/g, (match, key) => placeholders[key.toLowerCase()] ?? match)
    .replace(/\$(\$|[1-9])/g, (match, which) => (which === "$" ? "$" : values[which - 1] ?? ""));
}

// The browser's language, such as "en-US", for plurals, numbers and lists.
export function uiLanguage() {
  return native()?.getUILanguage() ?? loaded?.language ?? DEFAULT_LOCALE;
}

/** The message called name, with substitutions for its $1 to $9 (placeholders name them). */
export function t(name, ...substitutions) {
  const api = native();
  if (api) return api.getMessage(name, substitutions.map(String));
  if (name === "@@ui_locale") return uiLanguage().replace(/-/g, "_");
  if (name === "@@bidi_dir") {
    return RTL_LANGUAGES.includes(primaryLanguage(uiLanguage())) ? "rtl" : "ltr";
  }
  return fillMessage(loaded?.messages[name], substitutions);
}

/**
 * A message that counts: name_one, name_few, name_other and so on, picked by the
 * language's plural rules for count, with name_other as the fallback. The count, written
 * as the language writes numbers, is $1; further substitutions follow it.
 */
export function plural(name, count, ...substitutions) {
  const category = new Intl.PluralRules(uiLanguage()).select(count);
  const number = new Intl.NumberFormat(uiLanguage()).format(count);
  return t(`${name}_${category}`, number, ...substitutions) || t(`${name}_other`, number, ...substitutions);
}

/** Names as a list, such as "Pixel 8, Galaxy S24". */
export function listOf(names) {
  return new Intl.ListFormat(uiLanguage(), { type: "unit", style: "short" }).format(names);
}

/** Names joined by "and", such as "Pixel 8 and Galaxy S24". */
export function andList(names) {
  return new Intl.ListFormat(uiLanguage(), { type: "conjunction" }).format(names);
}

/**
 * Puts the messages into a page: data-i18n names the message for an element's text,
 * data-i18n-title and data-i18n-aria-label the ones for those attributes. The page keeps
 * its English text in the HTML, so it reads the same before this runs.
 */
export function localizePage(root = document) {
  for (const element of root.querySelectorAll("[data-i18n]")) {
    element.textContent = t(element.dataset.i18n);
  }
  for (const element of root.querySelectorAll("[data-i18n-title]")) {
    element.title = t(element.dataset.i18nTitle);
  }
  for (const element of root.querySelectorAll("[data-i18n-aria-label]")) {
    element.setAttribute("aria-label", t(element.dataset.i18nAriaLabel));
  }
  document.documentElement.lang = uiLanguage();
  document.documentElement.dir = t("@@bidi_dir") || "ltr";
}
