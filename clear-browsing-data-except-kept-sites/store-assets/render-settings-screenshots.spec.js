/*
 * Draws the store screenshot of the settings page for Chrome, Edge and
 * Firefox, 1280x800: the real settings page, rendered from stored
 * settings through the fake extension APIs the visual tests use, in a
 * drawing of each browser's window, with a headline and callouts.
 *
 *   npx playwright test -c clear-browsing-data-except-kept-sites/store-assets
 *
 * writes <browser>/<browser>-store-screenshot-settings.png next to this
 * file. It goes through Playwright's test runner, which finds the
 * globally installed Playwright, but runs only when this folder is
 * named: the extension's tests are the files under tests/. Fonts come
 * from the machine: the window and callouts use Inter, the page Arial.
 */
import fs from "node:fs";
import path from "node:path";

import { test } from "@playwright/test";

import { openExtensionPage } from "../../test-support/visual.js";
import { SITE_ORIGINS } from "../src/site-utils.js";


const ASSETS = __dirname;
const EXTENSION_PATH = path.resolve(ASSETS, "..");

const WIDTH = 1280;
const HEIGHT = 800;

// The window's page area, below its tab strip and toolbar.
const FRAME = { left: 90, top: 150, width: 1100 };
const PAGE_TOP = 246;

const STORAGE = {
  keptSites: ["github.com", "google.com", "reddit.com"],
  historyClearedSites: ["google.com", "reddit.com"],
  clearOnStartup: true,
  lastClear: {
    time: Date.UTC(2026, 0, 15, 9, 30),
    historyRemoved: 128,
    historySkipped: false,
    cookiesRemoved: 42,
    cookiesSkipped: false,
    siteDataCleared: true,
    failed: false
  }
};

const CALLOUTS = [
  {
    label: "Kept sites",
    title: "Their subdomains stay too, so you stay signed in.",
    text: "Import or export the list as a text file."
  },
  {
    label: "History, your call",
    title: "Clear a kept site's history and stay signed in.",
    text: "Uncheck Keep history next to the site."
  },
  {
    label: "Off until you say so",
    title: "Nothing is deleted until you turn clearing on.",
    text: "Or press Clear Now to clear right away."
  }
];

const BROWSERS = {
  chrome: {
    colorScheme: "light",
    page: "#ffffff",
    tabStrip: "#dde3ee",
    tab: "#ffffff",
    tabText: "#1f2430",
    toolbar: "#ffffff",
    toolbarLine: "#ededed",
    address: "#eef1f6",
    addressBorder: "#eef1f6",
    addressRadius: "18px",
    addressText: "#1f2430",
    addressPath: "#7d8391",
    divider: "#d4d4d8",
    icon: "#4b5260",
    iconOff: "#adb0b6",
    plus: "#6b7280",
    floatingTab: false
  },
  edge: {
    colorScheme: "light",
    page: "#f9fafb",
    tabStrip: "#e9ebef",
    tab: "#f9fafb",
    tabText: "#1f2430",
    toolbar: "#f9fafb",
    toolbarLine: "#e7e8e9",
    address: "#ffffff",
    addressBorder: "#d5d9e0",
    addressRadius: "8px",
    addressText: "#1f2430",
    addressPath: "#7f8592",
    divider: "#e4e4e7",
    icon: "#4b5260",
    iconOff: "#aaadb4",
    plus: "#6b7280",
    floatingTab: false
  },
  firefox: {
    colorScheme: "dark",
    page: "#18181b",
    tabStrip: "#1c1b22",
    tab: "#42414d",
    tabText: "#fbfbfe",
    toolbar: "#2b2a33",
    toolbarLine: "#37363f",
    address: "#1c1b22",
    addressBorder: "#1c1b22",
    addressRadius: "6px",
    addressText: "#fbfbfe",
    addressPath: "#8d8d96",
    divider: "#3f3f46",
    icon: "#e2e1ea",
    iconOff: "#7d7c85",
    plus: "#a1a1aa",
    floatingTab: true
  }
};


function dataUrl(buffer) {
  return `data:image/png;base64,${buffer.toString("base64")}`;
}


// The settings page as it draws itself, without its title row, cut to the window.
async function renderSettingsPage(browser, colors) {
  const page = await browser.newPage({
    viewport: { width: FRAME.width, height: HEIGHT - PAGE_TOP },
    colorScheme: colors.colorScheme,
    locale: "en-US",
    timezoneId: "UTC"
  });

  await openExtensionPage(page, EXTENSION_PATH, "options/options.html", {
    storage: STORAGE,
    origins: SITE_ORIGINS,
    namespaces: ["history", "browsingData"],
    firefox: false
  });

  await page.locator("#site-list li").nth(STORAGE.keptSites.length - 1).waitFor();

  await page.addStyleTag({
    content: `
      body { background: ${colors.page}; }
      header { display: none; }
      main { max-width: 680px; margin: 0; padding: 18px 40px 0; }
    `
  });

  const image = await page.screenshot();

  await page.close();

  return image;
}


const ARROW_LEFT = '<path d="M19 12H5m6-6-6 6 6 6"/>';
const ARROW_RIGHT = '<path d="M5 12h14m-6-6 6 6-6 6"/>';
const RELOAD = '<path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7"/>';
const EXTENSION_SITE = '<path d="M9 3h6v5H9zM6 10h12v11H6z"/>';

function icon(paths, color) {
  return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
}


function composeHtml(colors, image) {
  const extensionIcon = dataUrl(fs.readFileSync(path.join(EXTENSION_PATH, "icons", "icon32.png")));

  // Stacked evenly down the window's right side, the middle one beside the checkboxes.
  const callouts = CALLOUTS.map((callout, index) => `
    <div class="callout" style="top: ${268 + index * 168}px">
      <p class="label">${callout.label}</p>
      <p class="title">${callout.title}</p>
      <p class="text">${callout.text}</p>
    </div>`).join("");

  return `<!DOCTYPE html>
<html>
<head>
<style>
  * { box-sizing: border-box; margin: 0; }

  body {
    width: ${WIDTH}px;
    height: ${HEIGHT}px;
    overflow: hidden;
    position: relative;
    font-family: Inter, sans-serif;
    background:
      radial-gradient(ellipse 620px 260px at 640px 0, #4b1f95 0%, rgba(75, 31, 149, 0) 100%),
      radial-gradient(ellipse 520px 420px at 1280px 800px, #33067a 0%, rgba(51, 6, 122, 0) 100%),
      radial-gradient(ellipse 520px 420px at 0 800px, #250a5e 0%, rgba(37, 10, 94, 0) 100%),
      #160537;
  }

  h1 {
    position: absolute;
    top: 40px;
    width: 100%;
    text-align: center;
    font-family: "Inter Display", Inter, sans-serif;
    font-weight: 800;
    font-size: 60px;
    letter-spacing: -2.4px;
    color: #ffffff;
  }

  h1 span { color: #c2aaf5; }

  .window {
    position: absolute;
    left: ${FRAME.left}px;
    top: ${FRAME.top}px;
    width: ${FRAME.width}px;
    height: ${HEIGHT - FRAME.top + 20}px;
    border-radius: 12px;
    overflow: hidden;
    background: ${colors.page};
    box-shadow: 0 30px 80px rgba(0, 0, 0, 0.45);
  }

  .tabs {
    height: 44px;
    background: ${colors.tabStrip};
    position: relative;
  }

  .dot {
    position: absolute;
    top: 16px;
    width: 12px;
    height: 12px;
    border-radius: 50%;
  }

  .tab {
    position: absolute;
    left: 86px;
    width: 250px;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 0 14px;
    background: ${colors.tab};
    color: ${colors.tabText};
    font-size: 14.5px;
    ${colors.floatingTab
      ? "top: 6px; height: 32px; border-radius: 6px;"
      : "top: 8px; height: 36px; border-radius: 10px 10px 0 0;"}
  }

  .tab img { width: 16px; height: 16px; border-radius: 3px; }
  .tab .close { margin-left: auto; color: ${colors.plus}; font-size: 15px; }

  .plus {
    position: absolute;
    left: 352px;
    top: 9px;
    color: ${colors.plus};
    font-size: 22px;
    font-weight: 300;
  }

  .toolbar {
    height: 52px;
    background: ${colors.toolbar};
    border-bottom: 1px solid ${colors.toolbarLine};
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 0 14px 0 16px;
  }

  .address {
    flex: 1;
    height: 36px;
    margin-left: 6px;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 0 16px;
    background: ${colors.address};
    border: 1px solid ${colors.addressBorder};
    border-radius: ${colors.addressRadius};
    font-size: 15px;
    color: ${colors.addressText};
    font-weight: 500;
  }

  .address .divider { width: 1px; height: 18px; background: ${colors.divider}; }
  .address .path { color: ${colors.addressPath}; font-weight: 400; }

  .action { width: 28px; height: 28px; margin-left: 6px; border-radius: 4px; }

  .avatar {
    width: 28px;
    height: 28px;
    border-radius: 50%;
    background: linear-gradient(135deg, #34d399 0%, #38bdf8 55%, #6366f1 100%);
  }

  .settings { display: block; width: ${FRAME.width}px; }

  .callout {
    position: absolute;
    left: 828px;
    width: 352px;
    padding: 20px 22px 20px;
    background: #ffffff;
    border-radius: 16px;
    box-shadow: 0 18px 40px rgba(17, 6, 48, 0.28), 0 0 0 1px rgba(109, 40, 217, 0.08);
  }

  .label {
    color: #6502d9;
    font-size: 15px;
    font-weight: 600;
    letter-spacing: 1.6px;
    text-transform: uppercase;
  }

  .title {
    margin-top: 8px;
    color: #1d0b45;
    font-size: 21px;
    font-weight: 700;
    line-height: 1.3;
    letter-spacing: -0.2px;
  }

  .text {
    margin-top: 10px;
    color: #4d4366;
    font-size: 16px;
  }
</style>
</head>
<body>
  <h1>You choose <span>what stays</span></h1>

  <div class="window">
    <div class="tabs">
      <span class="dot" style="left: 14px; background: #ff5f57"></span>
      <span class="dot" style="left: 34px; background: #febc2e"></span>
      <span class="dot" style="left: 54px; background: #28c840"></span>
      <div class="tab"><img src="${extensionIcon}" alt=""><span>Kept Sites</span><span class="close">✕</span></div>
      <span class="plus">+</span>
    </div>

    <div class="toolbar">
      ${icon(ARROW_LEFT, colors.icon)}
      ${icon(ARROW_RIGHT, colors.iconOff)}
      ${icon(RELOAD, colors.icon)}
      <div class="address">
        ${icon(EXTENSION_SITE, colors.icon)}
        <span>Clear Browsing Data Except Kept Sites</span>
        <span class="divider"></span>
        <span class="path">options.html</span>
      </div>
      <img class="action" src="${extensionIcon}" alt="">
      <span class="avatar"></span>
    </div>

    <img class="settings" src="${dataUrl(image)}" alt="">
  </div>
  ${callouts}
</body>
</html>`;
}


test.setTimeout(120000);


test("draws the settings page screenshot of each store", async ({ browser }) => {
  for (const [name, colors] of Object.entries(BROWSERS)) {
    const settings = await renderSettingsPage(browser, colors);

    const page = await browser.newPage({
      viewport: { width: WIDTH, height: HEIGHT },
      deviceScaleFactor: 1
    });

    await page.setContent(composeHtml(colors, settings));
    await page.evaluate(() => document.fonts.ready);

    await page.screenshot({
      path: path.join(ASSETS, name, `${name}-store-screenshot-settings.png`)
    });

    await page.close();
  }
});
