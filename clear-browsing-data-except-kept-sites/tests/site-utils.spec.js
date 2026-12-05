import { test, expect } from "@playwright/test";

import {
  KeptSites,
  SITE_ORIGINS,
  isValidSite,
  normalizeSite,
  parseSites,
  sanitizeHistoryClearedSites,
  sanitizeSites
} from "../src/site-utils.js";


test.describe("normalizeSite", () => {
  for (const [input, site] of [
    ["example.com", "example.com"],
    ["  https://www.Example.COM/path?q=1  ", "example.com"],
    ["http://mail.example.co.uk:8080/", "mail.example.co.uk"],
    ["example.com.", "example.com"],
    ["localhost", "localhost"],
    ["http://localhost:3000/app", "localhost"],
    ["192.168.0.1", "192.168.0.1"],
    ["http://10.0.0.138/admin", "10.0.0.138"]
  ]) {
    test(`turns ${JSON.stringify(input)} into ${site}`, () => {
      expect(normalizeSite(input)).toBe(site);
    });
  }


  for (const input of ["", "   ", "intranet", "-bad.com", "exa mple.com"]) {
    test(`rejects ${JSON.stringify(input)}`, () => {
      expect(normalizeSite(input)).toBeNull();
    });
  }
});


test.describe("parseSites", () => {
  test("reads sites separated by commas, semicolons and new lines", () => {
    expect(parseSites("a.test, https://www.b.test/x;c.test\r\nd.test\n\n e.test ,")).toEqual({
      sites: ["a.test", "b.test", "c.test", "d.test", "e.test"],
      historyCleared: [],
      invalid: []
    });
  });


  test("lists each site once, in the order given", () => {
    expect(parseSites("b.test, a.test, www.b.test").sites).toEqual(["b.test", "a.test"]);
  });


  test("reports the entries that are not sites, as typed", () => {
    expect(parseSites("a.test, intranet , exa mple.com")).toEqual({
      sites: ["a.test"],
      historyCleared: [],
      invalid: ["intranet", "exa mple.com"]
    });
  });


  test("finds nothing in empty text", () => {
    expect(parseSites(" , \n ")).toEqual({ sites: [], historyCleared: [], invalid: [] });
  });


  test("with history flags, reads the sites whose history is cleared, as exported", () => {
    expect(parseSites("github.com\ngoogle.com clear-history\r\nreddit.com  CLEAR-HISTORY , b.test", { historyFlags: true })).toEqual({
      sites: ["github.com", "google.com", "reddit.com", "b.test"],
      historyCleared: ["google.com", "reddit.com"],
      invalid: []
    });
  });


  test("with history flags, a site named twice clears its history if either line says so", () => {
    expect(parseSites("a.test\nwww.a.test clear-history", { historyFlags: true })).toEqual({
      sites: ["a.test"],
      historyCleared: ["a.test"],
      invalid: []
    });
  });


  test("with history flags, other words after a site are still a typo", () => {
    expect(parseSites("a.test keep-history\nclear-history\nexa mple.com clear-history", { historyFlags: true })).toEqual({
      sites: [],
      historyCleared: [],
      invalid: ["a.test keep-history", "clear-history", "exa mple.com clear-history"]
    });
  });


  test("a site typed with clear-history in the field is a typo", () => {
    expect(parseSites("google.com clear-history").invalid).toEqual(["google.com clear-history"]);
  });
});


test("isValidSite accepts domains, localhost and IPv4 addresses only", () => {
  for (const site of ["example.com", "a-b.example.org", "localhost", "0.0.0.0", "255.255.255.255"]) {
    expect(isValidSite(site), site).toBe(true);
  }

  for (const site of [
    undefined,
    42,
    "",
    "com",
    "example.c",
    "256.1.1.1",
    "01.2.3.4",
    "1.2.3",
    "1.2.3.4.5",
    "[::1]",
    `${"a".repeat(64)}.com`
  ]) {
    expect(isValidSite(site), String(site)).toBe(false);
  }
});


test("sanitizeSites keeps valid sites once, sorted", () => {
  expect(
    sanitizeSites(["b.com", "localhost", "a.com", "b.com", "bad", null])
  ).toEqual(["a.com", "b.com", "localhost"]);

  expect(sanitizeSites(undefined)).toEqual([]);
});


test("sanitizeHistoryClearedSites keeps only valid sites that are still kept", () => {
  expect(
    sanitizeHistoryClearedSites(["reddit.com", "gone.com", "bad", "google.com", "reddit.com"], ["google.com", "reddit.com", "github.com"])
  ).toEqual(["google.com", "reddit.com"]);

  // Settings saved before history could be cleared have no list.
  expect(sanitizeHistoryClearedSites(undefined, ["google.com"])).toEqual([]);
});


test("SITE_ORIGINS covers every HTTP and HTTPS site", () => {
  expect(SITE_ORIGINS).toEqual(["http://*/*", "https://*/*"]);
});


test.describe("KeptSites.hasUrl", () => {
  const sites = ["example.com", "localhost"];

  const isKeptUrl = (url, keptSites) => new KeptSites(keptSites).hasUrl(url);


  test("keeps a kept site and its subdomains", () => {
    expect(isKeptUrl("https://example.com/inbox", sites)).toBe(true);
    expect(isKeptUrl("http://mail.example.com/", sites)).toBe(true);
    expect(isKeptUrl("https://a.b.example.com/x", sites)).toBe(true);
    expect(isKeptUrl("http://localhost:3000/", sites)).toBe(true);
  });


  test("does not keep look-alikes, parents or other sites", () => {
    expect(isKeptUrl("https://notexample.com/", sites)).toBe(false);
    expect(isKeptUrl("https://example.com.evil.net/", sites)).toBe(false);
    expect(isKeptUrl("https://com/", sites)).toBe(false);
    expect(isKeptUrl("https://other.org/", sites)).toBe(false);
  });


  test("does not keep URLs without a host", () => {
    expect(isKeptUrl("file:///home/user/example.com", sites)).toBe(false);
    expect(isKeptUrl("not a url", sites)).toBe(false);
    expect(isKeptUrl("https://example.com/", [])).toBe(false);
  });
});


test.describe("KeptSites.hasCookieDomain", () => {
  const sites = ["mail.example.com"];

  const isKeptCookieDomain = (domain, keptSites) => new KeptSites(keptSites).hasCookieDomain(domain);


  test("keeps cookies of the kept site and its subdomains", () => {
    expect(isKeptCookieDomain("mail.example.com", sites)).toBe(true);
    expect(isKeptCookieDomain(".mail.example.com", sites)).toBe(true);
    expect(isKeptCookieDomain("eu.mail.example.com", sites)).toBe(true);
  });


  test("keeps cookies of parent domains, which the kept site receives", () => {
    expect(isKeptCookieDomain(".example.com", sites)).toBe(true);
    expect(isKeptCookieDomain("example.com", sites)).toBe(true);
  });


  test("does not keep cookies of sibling or unrelated domains", () => {
    expect(isKeptCookieDomain("drive.example.com", sites)).toBe(false);
    expect(isKeptCookieDomain(".notmail.example.com", sites)).toBe(false);
    expect(isKeptCookieDomain(".other.com", sites)).toBe(false);
    expect(isKeptCookieDomain(".", sites)).toBe(false);
  });
});


test.describe("KeptSites.hasSubdomainOf", () => {
  test("names the domains a kept site is under, not the site or its subdomains", () => {
    const kept = new KeptSites(["mail.example.com", "localhost"]);

    expect(kept.hasSubdomainOf("example.com")).toBe(true);
    expect(kept.hasSubdomainOf("com")).toBe(true);
    expect(kept.hasSubdomainOf("mail.example.com")).toBe(false);
    expect(kept.hasSubdomainOf("eu.mail.example.com")).toBe(false);
    expect(kept.hasSubdomainOf("ample.com")).toBe(false);
    expect(kept.hasSubdomainOf("localhost")).toBe(false);
  });
});


test.describe("KeptSites.keepsHistoryOf", () => {
  const keepsHistory = (host, sites, historyCleared) => new KeptSites(sites, historyCleared).keepsHistoryOf(host);


  test("keeps the history of every kept host when no site clears it", () => {
    expect(keepsHistory("example.com", ["example.com"])).toBe(true);
    expect(keepsHistory("mail.example.com", ["example.com"])).toBe(true);
    expect(keepsHistory("other.com", ["example.com"])).toBe(false);
  });


  test("a kept site that clears history clears it for its subdomains too", () => {
    expect(keepsHistory("reddit.com", ["reddit.com"], ["reddit.com"])).toBe(false);
    expect(keepsHistory("old.reddit.com", ["reddit.com"], ["reddit.com"])).toBe(false);
    expect(keepsHistory(".www.Reddit.com.", ["reddit.com"], ["reddit.com"])).toBe(false);
  });


  test("the closest kept site decides: a subdomain clears its history, the rest keeps theirs", () => {
    const sites = ["example.com", "mail.example.com"];

    expect(keepsHistory("mail.example.com", sites, ["mail.example.com"])).toBe(false);
    expect(keepsHistory("inbox.mail.example.com", sites, ["mail.example.com"])).toBe(false);
    expect(keepsHistory("www.example.com", sites, ["mail.example.com"])).toBe(true);
    expect(keepsHistory("example.com", sites, ["mail.example.com"])).toBe(true);
  });


  test("the closest kept site decides: a subdomain keeps its history, the rest clears theirs", () => {
    const sites = ["example.com", "mail.example.com"];

    expect(keepsHistory("mail.example.com", sites, ["example.com"])).toBe(true);
    expect(keepsHistory("inbox.mail.example.com", sites, ["example.com"])).toBe(true);
    expect(keepsHistory("www.example.com", sites, ["example.com"])).toBe(false);
    expect(keepsHistory("example.com", sites, ["example.com"])).toBe(false);
  });


  test("with three levels each host follows the closest one", () => {
    const sites = ["example.com", "mail.example.com", "eu.mail.example.com"];
    const historyCleared = ["mail.example.com"];

    expect(keepsHistory("www.example.com", sites, historyCleared)).toBe(true);
    expect(keepsHistory("us.mail.example.com", sites, historyCleared)).toBe(false);
    expect(keepsHistory("eu.mail.example.com", sites, historyCleared)).toBe(true);
    expect(keepsHistory("a.eu.mail.example.com", sites, historyCleared)).toBe(true);
  });


  test("clearing history does not change which hosts are kept", () => {
    const kept = new KeptSites(["example.com"], ["example.com"]);

    expect(kept.hasHost("mail.example.com")).toBe(true);
    expect(kept.hasCookieDomain(".example.com")).toBe(true);
  });
});
