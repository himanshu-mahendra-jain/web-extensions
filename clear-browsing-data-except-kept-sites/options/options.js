import "../src/extension-api.js";
import {
  andList,
  listOf,
  localizePage,
  plural,
  t,
  uiLanguage
} from "../src/i18n.js";
import {
  CLEAR_HISTORY_FLAG,
  SITE_ORIGINS,
  parseSites,
  sanitizeHistoryClearedSites,
  sanitizeSites
} from "../src/site-utils.js";


const form =
  document.getElementById("site-form");

const input =
  document.getElementById("site-input");

const list =
  document.getElementById("site-list");

const message =
  document.getElementById("message");

const emptyState =
  document.getElementById("empty-state");

const submitButton =
  form.querySelector(
    'button[type="submit"]'
  );

const accessWarning =
  document.getElementById("access-warning");

const grantButton =
  document.getElementById("grant-access");

const startupCheckbox =
  document.getElementById("clear-on-startup");

const clearButton =
  document.getElementById("clear-now");

const lastClearStatus =
  document.getElementById("last-clear");

const accessText =
  document.getElementById("access-text");

const clearingNotice =
  document.getElementById("clearing-off");

const clearingOffText =
  document.getElementById("clearing-off-text");

const intro =
  document.getElementById("intro");

const turnOnButton =
  document.getElementById("turn-on");

const confirmDialog =
  document.getElementById("confirm-dialog");

const confirmHeading =
  document.getElementById("confirm-heading");

const confirmWarning =
  document.getElementById("confirm-warning");

const confirmButton =
  document.getElementById("confirm-action");

const exportButton =
  document.getElementById("export-sites");

const importButton =
  document.getElementById("import-sites");

const importFile =
  document.getElementById("import-file");

const transferStatus =
  document.getElementById("transfer-status");

const leftoversSection =
  document.getElementById("leftovers");

const leftoversButton =
  document.getElementById("clear-leftovers");

const leftoversStatus =
  document.getElementById("leftovers-status");


/*
 * What a clear deletes. Firefox for Android has no history API, and
 * browsingData is missing when its permission was not granted.
 */
const CAN_CLEAR_HISTORY =
  Boolean(extensionApi.history);

const CAN_CLEAR_SITE_DATA =
  Boolean(extensionApi.browsingData);


// What a clear deletes, as the page names it in other messages.
function clearedData() {
  if (CAN_CLEAR_HISTORY && CAN_CLEAR_SITE_DATA) {
    return t("dataAll");
  }

  if (CAN_CLEAR_SITE_DATA) {
    return t("dataNoHistory");
  }

  return CAN_CLEAR_HISTORY
    ? t("dataNoSiteData")
    : t("dataCookies");
}


const CLEARED_DATA =
  clearedData();


// Firefox can clear site data only of the sites it names.
const CAN_CLEAR_LEFTOVERS =
  Boolean(extensionApi.browsingData) &&
  !extensionApi.runtime.getURL("").startsWith("moz-extension:");


const dateFormat =
  new Intl.DateTimeFormat(uiLanguage(), {
    dateStyle: "medium",
    timeStyle: "short"
  });


let operationInProgress = false;


function setMessage(text, type = "status") {
  message.textContent = text;
  message.classList.remove("error", "success");

  if (type === "error") {
    message.classList.add("error");
  } else if (type === "success") {
    message.classList.add("success");
  }
}


function setBusy(isBusy) {
  operationInProgress = isBusy;

  form.setAttribute(
    "aria-busy",
    String(isBusy)
  );

  list.setAttribute(
    "aria-busy",
    String(isBusy)
  );

  input.disabled = isBusy;
  submitButton.disabled = isBusy;

  for (
    const control of
    list.querySelectorAll("button, input")
  ) {
    control.disabled = isBusy;
  }
}


async function getSites() {
  const result =
    await extensionApi.storage.local.get(
      "keptSites"
    );

  return sanitizeSites(
    result.keptSites
  );
}


// The kept sites, and those of them whose history is cleared.
async function getKeptSites() {
  const { keptSites, historyClearedSites } =
    await extensionApi.storage.local.get([
      "keptSites",
      "historyClearedSites"
    ]);

  const sites =
    sanitizeSites(keptSites);

  return {
    sites,
    historyCleared: new Set(
      sanitizeHistoryClearedSites(historyClearedSites, sites)
    )
  };
}


// Orders domains from their last label: example.com, mail.example.com, www.example.com.
function byDomain(first, second) {
  const left = first.split(".").reverse();
  const right = second.split(".").reverse();

  for (
    let index = 0;
    index < Math.min(left.length, right.length);
    index++
  ) {
    if (left[index] !== right[index]) {
      return left[index] < right[index] ? -1 : 1;
    }
  }

  return left.length - right.length;
}


// The closest kept site that site is a subdomain of, or null.
function keptParentOf(site, sites) {
  for (
    let index = site.indexOf(".") + 1;
    index > 0;
    index = site.indexOf(".", index) + 1
  ) {
    const parent = site.slice(index);

    if (sites.has(parent)) {
      return parent;
    }
  }

  return null;
}


// The outermost kept site that site is under, or site itself.
function keptRootOf(site, sites) {
  let root = site;

  for (
    let parent = keptParentOf(root, sites);
    parent !== null;
    parent = keptParentOf(root, sites)
  ) {
    root = parent;
  }

  return root;
}


/*
 * The kept sites in alphabetical order, except that a kept subdomain
 * is listed right under the kept site it belongs to, so a history
 * choice that differs from its site's is seen next to it.
 */
function displayOrder(sites) {
  const keptSet = new Set(sites);

  return sites
    .map((site) => ({ site, root: keptRootOf(site, keptSet) }))
    .sort((first, second) => {
      if (first.root !== second.root) {
        return first.root < second.root ? -1 : 1;
      }

      return byDomain(first.site, second.site);
    })
    .map(({ site }) => site);
}


/*
 * Says when a kept subdomain treats history differently from the
 * kept site it is under, which it then overrides.
 */
function historyNote(site, sites, historyCleared) {
  const parent =
    keptParentOf(site, sites);

  if (
    parent === null ||
    historyCleared.has(site) === historyCleared.has(parent)
  ) {
    return "";
  }

  return historyCleared.has(site)
    ? t("historyClearedHere", parent)
    : t("historyKeptHere", parent);
}


async function renderSites() {
  const { sites, historyCleared } =
    await getKeptSites();

  const keptSet = new Set(sites);

  emptyState.hidden = sites.length > 0;
  list.hidden = sites.length === 0;
  exportButton.disabled = sites.length === 0;

  const fragment =
    document.createDocumentFragment();

  displayOrder(sites).forEach((site, index) => {
    const item =
      document.createElement("li");

    const details =
      document.createElement("div");

    const label =
      document.createElement("span");

    const actions =
      document.createElement("div");

    const removeButton =
      document.createElement("button");

    details.className = "site";
    actions.className = "site-actions";

    label.className = "site-name";
    label.id = `site-name-${index}`;
    label.textContent = site;
    details.append(label);

    const note =
      historyNote(site, keptSet, historyCleared);

    if (note) {
      const noteText =
        document.createElement("span");

      noteText.className = "site-note";
      noteText.id = `site-note-${index}`;
      noteText.textContent = note;
      details.append(noteText);
    }

    // Firefox for Android cannot clear history, so there is nothing to choose.
    if (CAN_CLEAR_HISTORY) {
      actions.append(
        historyToggle(site, index, note ? `site-note-${index}` : null, !historyCleared.has(site))
      );
    }

    removeButton.type = "button";
    removeButton.textContent = t("remove");
    removeButton.disabled = operationInProgress;

    removeButton.setAttribute(
      "aria-label",
      t("removeSite", site)
    );

    removeButton.addEventListener(
      "click",
      async () => {
        if (operationInProgress) {
          return;
        }

        setMessage("");
        setBusy(true);

        try {
          await removeSite(site);
        } catch (error) {
          console.error(error);

          setMessage(
            t("removeFailed"),
            "error"
          );

          return;
        } finally {
          setBusy(false);
        }

        // Only now are the buttons and the field enabled again.
        focusAfterRemoval(index);
      }
    );

    actions.append(removeButton);

    item.append(
      details,
      actions
    );

    fragment.appendChild(item);
  });

  // The list is drawn again on every change; a focused checkbox keeps the focus.
  const focusedSite =
    list.contains(document.activeElement)
      ? document.activeElement.dataset.site
      : undefined;

  list.replaceChildren(fragment);

  if (focusedSite) {
    focusHistoryToggle(focusedSite);
  }
}


function focusHistoryToggle(site) {
  for (
    const checkbox of
    list.querySelectorAll('input[type="checkbox"]')
  ) {
    if (checkbox.dataset.site === site) {
      checkbox.focus();
    }
  }
}


// The Keep history checkbox of one kept site.
function historyToggle(site, index, noteId, keepsHistory) {
  const toggle =
    document.createElement("label");

  const checkbox =
    document.createElement("input");

  const text =
    document.createElement("span");

  toggle.className = "history-toggle";

  checkbox.type = "checkbox";
  checkbox.checked = keepsHistory;
  checkbox.disabled = operationInProgress;
  checkbox.dataset.site = site;

  /*
   * Named by its visible label, then the site, as "Keep history
   * example.com": voice control finds it by what it shows, and a
   * screen reader tells the rows apart.
   */
  text.id = `keep-history-${index}`;
  text.textContent = t("keepHistory");

  checkbox.setAttribute(
    "aria-labelledby",
    `keep-history-${index} site-name-${index}`
  );

  if (noteId) {
    checkbox.setAttribute("aria-describedby", noteId);
  }

  checkbox.addEventListener("change", async () => {
    const keeps = checkbox.checked;

    setMessage("");
    setBusy(true);

    try {
      await setKeepsHistory(site, keeps);
    } catch (error) {
      console.error(error);

      checkbox.checked = !keeps;

      setMessage(
        t("historyChangeFailed"),
        "error"
      );
    } finally {
      setBusy(false);
    }

    // Only now is the checkbox enabled again, in the list drawn anew.
    focusHistoryToggle(site);
  });

  toggle.append(
    checkbox,
    text
  );

  return toggle;
}


async function setKeepsHistory(site, keeps) {
  const { sites, historyCleared } =
    await getKeptSites();

  if (keeps) {
    historyCleared.delete(site);
  } else if (sites.includes(site)) {
    historyCleared.add(site);
  }

  await extensionApi.storage.local.set({
    historyClearedSites: [...historyCleared].sort()
  });

  setMessage(
    keeps
      ? t("historyWillBeKept", site)
      : t("historyWillBeCleared", site),
    "success"
  );

  await renderSites();
}


// Says what happened to each site entered, in one message.
function describeEntries({ added, kept, invalid }) {
  const parts = [];

  if (added.length === 1) {
    parts.push(t("siteKept", added[0]));
  } else if (added.length > 1) {
    parts.push(plural("sitesKept", added.length));
  }

  if (kept.length === 1) {
    parts.push(t("siteAlreadyKept", kept[0]));
  } else if (kept.length > 1) {
    parts.push(plural("sitesAlreadyKept", kept.length));
  }

  if (invalid.length > 0) {
    parts.push(describeInvalid(invalid));
  }

  return parts.join(" ");
}


function describeInvalid(invalid) {
  return invalid.length === 1
    ? t("invalidDomain", invalid[0])
    : t("invalidDomains", listOf(invalid));
}


async function addSites(entered, invalid) {
  const sites =
    await getSites();

  const added = entered.filter(
    (site) => !sites.includes(site)
  );

  if (added.length > 0) {
    await extensionApi.storage.local.set({
      keptSites: [...sites, ...added].sort()
    });
  }

  // Only the entries that could not be kept stay, to be corrected.
  input.value = invalid.join(", ");

  if (invalid.length > 0) {
    input.setAttribute("aria-invalid", "true");
  }

  setMessage(
    describeEntries({
      added,
      kept: entered.filter(
        (site) => sites.includes(site)
      ),
      invalid
    }),
    invalid.length > 0
      ? "error"
      : added.length > 0
        ? "success"
        : "status"
  );

  await renderSites();
}


async function removeSite(site) {
  const { sites, historyCleared } =
    await getKeptSites();

  historyCleared.delete(site);

  // Kept again later, a site keeps its history until told otherwise.
  await extensionApi.storage.local.set({
    keptSites: sites.filter(
      (item) => item !== site
    ),
    historyClearedSites: [...historyCleared].sort()
  });

  setMessage(
    t("siteRemoved", site, CLEARED_DATA),
    "success"
  );

  await renderSites();
}


// Focus the Remove button that took the removed one's place.
function focusAfterRemoval(index) {
  const remainingButtons =
    list.querySelectorAll("button");

  if (remainingButtons.length > 0) {
    const targetButton =
      remainingButtons[index] ||
      remainingButtons[remainingButtons.length - 1];

    targetButton?.focus();
  } else {
    input.focus();
  }
}


function setTransferStatus(text, type = "status") {
  transferStatus.textContent = text;
  transferStatus.classList.toggle("error", type === "error");
  transferStatus.classList.toggle("success", type === "success");
}


/*
 * Saves the kept sites as a text file, one per line. A site whose
 * history is cleared is followed by clear-history.
 */
async function exportSites() {
  const { sites, historyCleared } =
    await getKeptSites();

  const lines = sites.map((site) => {
    return historyCleared.has(site)
      ? `${site} ${CLEAR_HISTORY_FLAG}`
      : site;
  });

  const url = URL.createObjectURL(
    new Blob([`${lines.join("\n")}\n`], {
      type: "text/plain"
    })
  );

  const link =
    document.createElement("a");

  link.href = url;
  link.download = "kept-sites.txt";
  link.click();

  // The download may start after click() returns.
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}


// A list of kept sites takes a few kilobytes; a larger file is not one.
const MAX_IMPORT_BYTES = 1024 * 1024;


/*
 * Replaces the kept sites with the ones in the file. Sites that
 * are kept now and missing from the file would be cleared, so
 * that is confirmed first. A file over 1 MB is refused unread.
 */
async function importSites(file) {
  if (file.size > MAX_IMPORT_BYTES) {
    setTransferStatus(
      t("fileTooLarge", file.name),
      "error"
    );

    return;
  }

  const { sites, historyCleared, invalid } =
    parseSites(await file.text(), { historyFlags: true });

  if (sites.length === 0) {
    setTransferStatus(
      t("fileNoDomains", file.name),
      "error"
    );

    return;
  }

  const current =
    await getSites();

  const dropped = current.filter(
    (site) => !sites.includes(site)
  );

  if (
    dropped.length > 0 &&
    !(await confirmDanger({
      title: t("replaceTitle"),
      lines: [
        t(
          "replaceText",
          plural("siteCount", current.length),
          plural("siteCount", sites.length),
          file.name
        ),
        plural("importDropped", dropped.length, CLEARED_DATA)
      ],
      action: t("replaceAction")
    }))
  ) {
    return;
  }

  // The file says whose history is cleared; a site without clear-history keeps it.
  await extensionApi.storage.local.set({
    keptSites: [...sites].sort(),
    historyClearedSites: [...historyCleared].sort()
  });

  await renderSites();

  setTransferStatus(
    [
      plural("sitesImported", sites.length, file.name),
      ...(invalid.length > 0 ? [describeInvalid(invalid)] : [])
    ].join(" "),
    invalid.length > 0 ? "error" : "success"
  );
}


// What is cleared without site access, which only cookies need.
function accessWarningText() {
  if (CAN_CLEAR_HISTORY && CAN_CLEAR_SITE_DATA) {
    return t("accessHistorySiteData");
  }

  if (CAN_CLEAR_HISTORY) {
    return t("accessHistory");
  }

  return CAN_CLEAR_SITE_DATA
    ? t("accessSiteData")
    : t("accessNothing");
}


localizePage();

accessText.textContent =
  accessWarningText();

clearingOffText.textContent =
  t("clearingOffText", CLEARED_DATA);

// Firefox for Android has no history to choose about.
intro.textContent = CAN_CLEAR_HISTORY
  ? `${t("intro", CLEARED_DATA)} ${t("introHistoryChoice", t("keepHistory"))}`
  : t("intro", CLEARED_DATA);

emptyState.textContent =
  t("noSites", CLEARED_DATA);

leftoversSection.hidden = !CAN_CLEAR_LEFTOVERS;


async function renderAccess() {
  const hasAccess =
    await extensionApi.permissions.contains({
      origins: SITE_ORIGINS
    });

  accessWarning.hidden = hasAccess;
}


// Says what the browser did not let the extension clear.
function unsupportedText({ historySkipped, siteDataSkipped }) {
  if (historySkipped && siteDataSkipped) {
    return t("skippedHistorySiteData");
  }

  if (historySkipped) {
    return t("skippedHistory");
  }

  return siteDataSkipped
    ? t("skippedSiteData")
    : "";
}


function renderLastClear(lastClear) {
  lastClearStatus.classList.remove("error");

  if (!lastClear) {
    lastClearStatus.textContent =
      t("nothingClearedYet");

    return;
  }

  const when =
    dateFormat.format(new Date(lastClear.time));

  if (lastClear.failed) {
    lastClearStatus.classList.add("error");

    lastClearStatus.textContent =
      t("clearFailed", when);

    return;
  }

  const removed = [];

  // Firefox for Android lets extensions clear neither of these.
  const skipped = [
    unsupportedText(lastClear)
  ];

  if (!lastClear.historySkipped) {
    removed.push(plural(
      "historyEntries",
      lastClear.historyRemoved
    ));
  }

  if (lastClear.cookiesSkipped) {
    skipped.push(
      t("cookiesSkipped")
    );
  } else {
    removed.push(plural(
      "cookieCount",
      lastClear.cookiesRemoved
    ));
  }

  const what = removed.length > 0
    ? andList(removed)
    : t("nothing");

  const summary = lastClear.leftoversCleared
    ? t("lastClearedLeftovers", when, what)
    : lastClear.siteDataCleared
      ? t("lastClearedSiteData", when, what)
      : t("lastCleared", when, what);

  lastClearStatus.textContent = [
    summary,
    ...skipped
  ].filter(Boolean).join(" ");
}


async function renderSettings() {
  const {
    clearOnStartup,
    lastClear
  } = await extensionApi.storage.local.get([
    "clearOnStartup",
    "lastClear"
  ]);

  renderClearOnStartup(
    clearOnStartup === true
  );

  renderLastClear(lastClear);
}


// Clearing on startup is off until turned on here.
function renderClearOnStartup(isOn) {
  startupCheckbox.checked = isOn;
  clearingNotice.hidden = isOn;
}


// Answers the dialog that is open, or did not hear its close event yet.
let settleConfirm = () => {};

/*
 * Shows a warning and resolves true only when the user confirms.
 * Cancel has the focus, and Escape closes the dialog without a
 * value, so neither confirms by accident. The last line is bold.
 */
function confirmDanger({ title, lines, action }) {
  // The close event is queued, so the last dialog's can still be on its way.
  settleConfirm();

  confirmHeading.textContent = title;
  confirmButton.textContent = action;

  confirmWarning.replaceChildren(
    ...lines.map((line) => {
      const paragraph =
        document.createElement("p");

      paragraph.textContent = line;

      return paragraph;
    })
  );

  confirmDialog.returnValue = "";
  confirmDialog.showModal();

  return new Promise((resolve) => {
    const onClose = () => {
      // An open dialog got the last one's close event.
      if (!confirmDialog.open) {
        settleConfirm();
      }
    };

    settleConfirm = () => {
      confirmDialog.removeEventListener("close", onClose);
      settleConfirm = () => {};
      resolve(confirmDialog.returnValue === "confirm");
    };

    confirmDialog.addEventListener("close", onClose);
  });
}


function confirmTurnOn({ sites, historyCleared }) {
  return confirmDanger({
    title: t("turnOnTitle"),
    lines: [
      sites.length > 0
        ? t("turnOnKept", CLEARED_DATA)
        : t("turnOnNone", CLEARED_DATA),
      ...(CAN_CLEAR_HISTORY && historyCleared.size > 0
        ? [t("turnOnHistoryCleared", t("keepHistory"))]
        : []),
      t("cannotRecover", CLEARED_DATA)
    ],
    action: t("turnOnClearing")
  });
}


async function setClearOnStartup(isOn) {
  if (
    isOn &&
    !(await confirmTurnOn(
      await getKeptSites()
    ))
  ) {
    renderClearOnStartup(false);

    return;
  }

  await extensionApi.storage.local.set({
    clearOnStartup: isOn
  });

  renderClearOnStartup(isOn);
}


function changeClearOnStartup(isOn) {
  setClearOnStartup(isOn).catch((error) => {
    console.error(error);

    renderClearOnStartup(!isOn);
  });
}


input.addEventListener("input", () => {
  if (input.getAttribute("aria-invalid") === "true") {
    input.removeAttribute("aria-invalid");

    if (message.classList.contains("error")) {
      setMessage("");
    }
  }
});


form.addEventListener(
  "submit",
  async (event) => {
    event.preventDefault();

    if (operationInProgress) {
      return;
    }

    setMessage("");

    const { sites, invalid } =
      parseSites(input.value);

    if (sites.length === 0) {
      input.setAttribute(
        "aria-invalid",
        "true"
      );

      setMessage(
        invalid.length > 1
          ? describeInvalid(invalid)
          : t("enterValidDomain"),
        "error"
      );

      input.focus();

      return;
    }

    input.removeAttribute("aria-invalid");

    setBusy(true);

    try {
      await addSites(sites, invalid);
    } catch (error) {
      console.error(error);

      setMessage(
        sites.length > 1
          ? t("addSitesFailed")
          : t("addSiteFailed"),
        "error"
      );
    } finally {
      setBusy(false);
      input.focus();
    }
  }
);


grantButton.addEventListener("click", () => {
  /*
   * permissions.request() must start directly inside the
   * click handler, before the first await. Firefox rejects
   * it once the user gesture is gone.
   */
  extensionApi.permissions.request({
    origins: SITE_ORIGINS
  })
    .then(renderAccess)
    .catch((error) => {
      console.error(error);
    });
});


startupCheckbox.addEventListener("change", () => {
  changeClearOnStartup(startupCheckbox.checked);
});


turnOnButton.addEventListener("click", () => {
  changeClearOnStartup(true);
});


exportButton.addEventListener("click", () => {
  setTransferStatus("");

  exportSites().catch((error) => {
    console.error(error);

    setTransferStatus(
      t("exportFailed"),
      "error"
    );
  });
});


importButton.addEventListener("click", () => {
  importFile.click();
});


importFile.addEventListener("change", () => {
  const [file] = importFile.files;

  // The same file can be chosen again after this.
  importFile.value = "";

  if (!file) {
    return;
  }

  setTransferStatus("");

  importSites(file).catch((error) => {
    console.error(error);

    setTransferStatus(
      t("importFailed", file.name),
      "error"
    );
  });
});


clearButton.addEventListener("click", async () => {
  const sites =
    await getSites();

  if (
    sites.length === 0 &&
    !(await confirmDanger({
      title: t("clearEverythingTitle"),
      lines: [
        t("clearEverythingText", CLEARED_DATA),
        t("cannotRecover", CLEARED_DATA)
      ],
      action: t("clearEverything")
    }))
  ) {
    return;
  }

  await requestClear("clear-now");
});


leftoversButton.addEventListener("click", async () => {
  const { sites, historyCleared } =
    await getKeptSites();

  const hasKeptSites =
    sites.length > 0;

  if (
    !(await confirmDanger({
      title: t("leftoversTitle"),
      lines: [
        hasKeptSites
          ? t("leftoversKept", CLEARED_DATA)
          : t("clearEverythingText", CLEARED_DATA),
        ...(hasKeptSites
          ? [t("leftoversSubdomains")]
          : []),
        // Without their history, fewer of these sites' addresses are found.
        ...(historyCleared.size > 0
          ? [t("leftoversHistoryCleared", t("keepHistory"))]
          : []),
        t("cannotRecover", CLEARED_DATA)
      ],
      action: t("clearLeftovers")
    }))
  ) {
    return;
  }

  leftoversStatus.classList.remove("error");
  leftoversStatus.textContent =
    t("clearing");

  const result =
    await requestClear("clear-leftovers");

  leftoversStatus.classList.toggle("error", Boolean(result.failed));
  leftoversStatus.textContent = result.failed
    ? t("leftoversFailed")
    : t("leftoversCleared");
});


// Asks the background script for a clear, then shows how it went.
async function requestClear(type) {
  clearButton.disabled = true;
  leftoversButton.disabled = true;
  lastClearStatus.classList.remove("error");
  lastClearStatus.textContent =
    t("clearing");

  let result;

  try {
    const response =
      await extensionApi.runtime.sendMessage({ type });

    result = response?.ok
      ? response.result
      : { time: Date.now(), failed: true };
  } catch (error) {
    console.error(error);

    result = {
      time: Date.now(),
      failed: true
    };
  }

  renderLastClear(result);

  clearButton.disabled = false;
  leftoversButton.disabled = false;

  return result;
}


extensionApi.storage.onChanged.addListener(
  (changes, areaName) => {
    if (areaName !== "local") {
      return;
    }

    if (changes.keptSites || changes.historyClearedSites) {
      renderSites().catch((error) => {
        console.error(error);
      });
    }

    if (changes.clearOnStartup) {
      renderClearOnStartup(
        changes.clearOnStartup.newValue === true
      );
    }

    if (
      changes.lastClear &&
      !clearButton.disabled
    ) {
      renderLastClear(
        changes.lastClear.newValue
      );
    }
  }
);


extensionApi.permissions.onAdded.addListener(renderAccess);

extensionApi.permissions.onRemoved.addListener(renderAccess);


Promise.all([
  renderSites(),
  renderAccess(),
  renderSettings()
]).catch((error) => {
  console.error(error);

  setMessage(
    t("loadFailed"),
    "error"
  );
});
