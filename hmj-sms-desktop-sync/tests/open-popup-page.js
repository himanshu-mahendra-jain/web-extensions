import { openExtensionPage } from "../../test-support/visual.js";


/*
 * Runs in the page before its scripts. The popup calls browser.*, which
 * the shared fake in test-support/visual.js names chrome, and asks the
 * browser whether notifications are on, which that fake has no API for:
 * they are when permissionLevel is "granted".
 */
function aliasBrowserNamespace(permissionLevel) {
  Object.defineProperty(window, "browser", {
    configurable: true,
    get() {
      const api = window.chrome;

      if (api && !api.notifications) {
        api.notifications = { getPermissionLevel: async () => permissionLevel };
      }

      return api;
    }
  });
}


/*
 * Opens the popup as an ordinary web page through openExtensionPage(),
 * with storage in the store, the IndexedDB database the popup reads.
 * push_mode "main" sends the popup's requests through
 * runtime.sendMessage(), which the fake answers from state.responses,
 * since the page's http origin can have no push receiver to ask.
 * permissionLevel "denied" turns notifications off.
 */
export async function openPopupPage(page, extensionPath, { storage = {}, permissionLevel = "granted", ...state } = {}) {
  await page.addInitScript(aliasBrowserNamespace, permissionLevel);
  await openExtensionPage(page, extensionPath, "src/popup.html", state);

  await page.evaluate(async (values) => {
    const store = await import("/src/sms-store.js");

    await store.set(values);
  }, { ...storage, push_mode: "main" });

  // The store keeps the values through the reload; the popup draws from them as it opens.
  await page.reload();
}
