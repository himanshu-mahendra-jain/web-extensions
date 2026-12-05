import path from "node:path";

import {
  test,
  expect,
  openExtensionPage
} from "../../test-support/visual.js";

import { SITE_ORIGINS } from "../src/site-utils.js";


/*
 * Baseline screenshots of the settings page in Chromium and Firefox,
 * drawn from stored settings through the fake extension APIs in
 * test-support/visual.js.
 */
const EXTENSION_PATH = path.resolve(__dirname, "..");

const KEPT_SITES = ["github.com", "mail.example.com", "localhost"];

const LAST_CLEAR = {
  time: Date.UTC(2026, 0, 15, 9, 30),
  historyRemoved: 128,
  historySkipped: false,
  cookiesRemoved: 42,
  cookiesSkipped: false,
  siteDataCleared: true,
  failed: false
};


function openSettings(page, { storage = {}, siteAccess = true, direction } = {}) {
  return openExtensionPage(page, EXTENSION_PATH, "options/options.html", {
    storage,
    direction,
    origins: siteAccess ? SITE_ORIGINS : [],
    // In Firefox, which does not offer Clear Leftovers, the page gets moz-extension: URLs.
    namespaces: ["history", "browsingData"]
  });
}


for (const browserName of ["chromium", "firefox"]) {
  test.describe(browserName, () => {
    test.use({ engine: browserName });


    test("with no kept sites and nothing cleared yet", async ({ page }) => {
      await openSettings(page);

      await expect(page.locator("#empty-state")).toBeVisible();
      await expect(page.locator("#clearing-off")).toBeVisible();
      await expect(page.locator("#last-clear")).toHaveText("Nothing has been cleared yet.");

      await expect(page).toHaveScreenshot(`empty-${browserName}.png`, { fullPage: true });
    });


    test("warning before clearing is turned on", async ({ page }) => {
      await openSettings(page);

      await page.getByRole("button", { name: "Turn On Clearing" }).click();
      await expect(page.getByRole("dialog")).toBeVisible();

      await expect(page).toHaveScreenshot(`turn-on-warning-${browserName}.png`);
    });


    test("with kept sites and the last clear", async ({ page }) => {
      await openSettings(page, {
        storage: { keptSites: KEPT_SITES, lastClear: LAST_CLEAR, clearOnStartup: true }
      });

      await expect(page.locator("#site-list li")).toHaveCount(3);
      await expect(page.locator("#last-clear")).toContainText("128 history entries");

      await expect(page).toHaveScreenshot(`kept-sites-${browserName}.png`, { fullPage: true });
    });


    test.describe("in a narrow window", () => {
      // The page fixture sets the viewport itself, so test.use({ viewport }) has no effect.
      test.beforeEach(({ page }) => page.setViewportSize({ width: 390, height: 844 }));


      test("with history choices, a subdomain that differs and a long domain", async ({ page }) => {
        await openSettings(page, {
          storage: {
            keptSites: [
              "example.com",
              "mail.example.com",
              "reddit.com",
              "accounts.very-long-subdomain-label-for-sign-in.example-organisation.co.uk"
            ],
            historyClearedSites: ["mail.example.com", "reddit.com"],
            clearOnStartup: true
          }
        });

        await expect(page.locator("#site-list li")).toHaveCount(4);
        await expect(page.getByText("History cleared here, kept for the rest of example.com")).toBeVisible();
        expect(await page.evaluate(() => window.innerWidth)).toBe(390);

        await expect(page.locator("#site-list")).toHaveScreenshot(`history-choices-narrow-${browserName}.png`);
      });
    });


    test("with site access off", async ({ page }) => {
      await openSettings(page, {
        storage: { keptSites: KEPT_SITES, clearOnStartup: true },
        siteAccess: false
      });

      await expect(page.locator("#access-warning")).toBeVisible();
      await expect(page.locator("#site-list li")).toHaveCount(3);

      await expect(page).toHaveScreenshot(`site-access-off-${browserName}.png`, { fullPage: true });
    });


    test("after a clear that failed", async ({ page }) => {
      await openSettings(page, {
        storage: { keptSites: KEPT_SITES, lastClear: { ...LAST_CLEAR, failed: true }, clearOnStartup: true }
      });

      await expect(page.locator("#last-clear")).toHaveClass(/error/);
      await expect(page.locator("#site-list li")).toHaveCount(3);

      await expect(page).toHaveScreenshot(`clear-failed-${browserName}.png`, { fullPage: true });
    });


    test("laid out right to left, as Arabic, Hebrew and Persian are", async ({ page }) => {
      await openSettings(page, {
        storage: { keptSites: KEPT_SITES, lastClear: LAST_CLEAR },
        siteAccess: false,
        direction: "rtl"
      });

      await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
      await expect(page.locator("#access-warning")).toBeVisible();
      await expect(page.locator("#clearing-off")).toBeVisible();

      await expect(page).toHaveScreenshot(`rtl-${browserName}.png`, { fullPage: true });
    });


    test.describe("in dark mode", () => {
      test.use({ colorScheme: "dark" });


      test("with no kept sites and nothing cleared yet", async ({ page }) => {
        await openSettings(page);

        await expect(page.locator("#clearing-off")).toBeVisible();

        await expect(page).toHaveScreenshot(`empty-dark-${browserName}.png`, { fullPage: true });
      });


      test("warning before clearing is turned on", async ({ page }) => {
        await openSettings(page, { storage: { keptSites: KEPT_SITES } });

        await page.getByRole("button", { name: "Turn On Clearing" }).click();
        await expect(page.getByRole("dialog")).toBeVisible();

        await expect(page).toHaveScreenshot(`turn-on-warning-dark-${browserName}.png`);
      });


      test("with kept sites and the last clear", async ({ page }) => {
        await openSettings(page, {
          storage: { keptSites: KEPT_SITES, lastClear: LAST_CLEAR, clearOnStartup: true }
        });

        await expect(page.locator("#site-list li")).toHaveCount(3);
        await expect(page.locator("#last-clear")).toContainText("128 history entries");

        await expect(page).toHaveScreenshot(`kept-sites-dark-${browserName}.png`, { fullPage: true });
      });
    });
  });
}
