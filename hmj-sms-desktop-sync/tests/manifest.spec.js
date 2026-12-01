import fs from "node:fs";
import path from "node:path";

import { test, expect } from "@playwright/test";

import { testManifests } from "../../test-support/manifests.js";


const EXTENSION_PATH = path.resolve(__dirname, "..");


// Firefox gives extensions no service worker, so no Web Push.
testManifests(EXTENSION_PATH, { firefox: false });


/*
 * A new permission would make the browser disable the extension on update until the user
 * accepts it, so the push receiver works with the permissions every version had.
 */
test("asks for the same permissions as every version before", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(EXTENSION_PATH, "manifest.json"), "utf8"));

  expect(manifest.permissions).toEqual(["storage", "notifications", "clipboardWrite", "offscreen"]);
  expect(manifest.host_permissions).toBeUndefined();
  expect(manifest.optional_permissions).toBeUndefined();
});
