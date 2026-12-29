// SPDX-License-Identifier: GPL-3.0-only
// The Appinit screen. It opens as the toolbar popup, and also in a tab (with
// "#tab" in its address) while the user picks a picture: a popup can close when
// the phone's picture picker opens, a tab stays put.
"use strict";

const $ = id => document.getElementById(id);

const inTab = location.hash === "#tab";
const DRAFT_LIFETIME = 60 * 60 * 1000;

let tab = null; // The website's tab.
let page = null; // What inspect.js found on it.
let editing = null; // Origin of the app being edited.
let apps = {};
let picture = null; // The user's own icon, or null for the website's.
let siteIcons = null; // The website's icons, null while they load.
let plateColor = ""; // Shown behind a website icon, as Android does.
let resumed = false; // This tab is finishing what the popup started.
let allowAgain = null; // Match pattern to ask for, if the user took access away.
// Why the background could not save an app.
const PROBLEMS = {
  address: "That address can’t be used. Open it in Firefox first, then use the address it ends up on.",
  taken: "You already have an app for that website.",
};
let swapped = null; // The address before "Desktop site" changed it.

function say(text) {
  // The box stays in the page so screen readers announce what appears in it.
  $("status").className = text ? "note" : "visually-hidden";
  $("status").textContent = text;
  if (text) {
    window.scrollTo(0, 0);
  }
}

const shortAddress = url => {
  const { host, pathname } = new URL(url);
  return host.replace(/^www\./, "") + (pathname === "/" ? "" : pathname);
};

function suggestName() {
  const candidates = [page.manifest?.short_name, page.manifest?.name, page.appName];
  const given = candidates.find(c => typeof c === "string" && c.trim());
  if (given) {
    return given.trim().slice(0, 30);
  }
  const host = new URL(page.url).hostname.replace(/^(www|m)\./, "").split(".")[0];
  return host.charAt(0).toUpperCase() + host.slice(1);
}

// Use the site's own start page when the current page belongs to it,
// otherwise open exactly the page the user is looking at.
function startUrl() {
  const current = new URL(page.url);
  current.hash = "";
  const { manifest, manifestUrl } = page;
  if (typeof manifest?.start_url === "string" && manifest.start_url) {
    try {
      const start = new URL(manifest.start_url, manifestUrl);
      const scope = new URL(manifest.scope || ".", manifest.scope ? manifestUrl : start);
      if (start.origin === current.origin && current.pathname.startsWith(scope.pathname)) {
        return start.href;
      }
    } catch {
      // A broken address in the site's manifest: use the current page.
    }
  }
  return current.href;
}

// ---- Icon preview -----------------------------------------------------------

// The largest icon in a manifest list.
function bestIcon(icons) {
  const size = icon => parseInt(icon.sizes, 10) || 0;
  return [...(icons || [])]
    .filter(icon => /\b(any|maskable)\b/.test(icon.purpose || "any"))
    .sort((a, b) => size(b) - size(a))[0];
}

// Draws an icon into a round "art" box the way an Android home screen would.
function paintArt(art, image, custom, icons, color) {
  const icon = custom || bestIcon(icons);
  art.classList.toggle("loading", !custom && icons === null);
  art.classList.toggle("maskable", !!icon && /\bmaskable\b/.test(icon.purpose || ""));
  art.style.backgroundColor = !custom && color ? color : "";
  image.classList.toggle("broken", !icon);
  if (icon) {
    image.src = icon.src;
  } else {
    image.removeAttribute("src");
  }
}

// The address the form is about before any change.
const baseUrl = () => (editing ? apps[editing]?.startUrl : page?.url);

const typedAddress = () => Appinit.parseAddress($("url").value, baseUrl());

function showPreview() {
  const address = typedAddress();
  // Another website's icon is only read once the user has allowed it.
  const elsewhere = !picture && !!address && !!baseUrl() && !Appinit.sameSite(address, baseUrl());
  paintArt($("preview-art"), $("preview-image"), picture, elsewhere ? [] : siteIcons, plateColor);
  $("icon-note").hidden = !elsewhere;
  $("form-address").textContent = address ? `Opens ${shortAddress(address)}` : "";
  $("picture").textContent = picture ? "Choose another picture" : "Use my own picture";
  $("picture-reset").hidden = !picture;
}

let iconRequest = 0;
async function loadSiteIcons(name) {
  const request = ++iconRequest;
  let icons = [];
  try {
    icons = await browser.runtime.sendMessage({ type: "preview-icons", page, name, tabId: tab?.id });
  } catch (error) {
    console.warn("Appinit:", error);
  }
  if (request === iconRequest) {
    siteIcons = icons || [];
    showPreview();
  }
}

// ---- Screens ----------------------------------------------------------------

function showForm({ title, url, name, barColor, fullscreen, desktop, phoneUrl, advanced, button, hint, cancel }) {
  $("form-title").textContent = title;
  $("url").value = url;
  $("desktop").checked = !!desktop;
  $("advanced").open = !!advanced;
  swapped = desktop && phoneUrl ? { from: phoneUrl, to: url } : null;
  $("name").value = name;
  $("color").value = barColor;
  $("fullscreen").checked = fullscreen;
  $("submit").textContent = button;
  $("submit").disabled = false;
  $("form-hint").textContent = hint;
  $("cancel").hidden = !cancel;
  $("form").hidden = false;
  showPreview();
}

function hideScreens() {
  for (const id of ["form", "cropper", "current", "empty", "apps"]) {
    $(id).hidden = true;
  }
}

function showCurrent() {
  hideScreens();
  editing = null;
  picture = null;
  siteIcons = null;
  iconRequest++;
  $("apps").hidden = !Object.keys(apps).length;

  if (!page) {
    // The picture tab has no website of its own to talk about.
    $("empty").hidden = inTab;
    return;
  }
  const app = apps[new URL(page.url).origin];
  if (app) {
    $("current-title").textContent = app.name;
    $("current").hidden = false;
    showAccess(Appinit.matchPattern(app.origin));
    return;
  }
  showAddForm({
    name: suggestName(),
    barColor: Appinit.DEFAULT_BAR_COLOR,
    fullscreen: false,
  });
}

// The user can take a site's access away in Firefox's settings.
async function showAccess(pattern) {
  const allowed = await browser.permissions.contains({ origins: [pattern] });
  allowAgain = allowed ? null : pattern;
  $("current-text").textContent = allowed
    ? "This site is set up as an app."
    : "Appinit is no longer allowed on this site, so the app can’t work.";
  $("steps").textContent = allowed ? "Show me how to add it" : "Allow it again";
}

function showAddForm(values) {
  plateColor = page.manifest?.background_color || values.barColor;
  showForm({
    ...values,
    url: values.url ?? startUrl(),
    title: "Make this site an app",
    button: "Make it an app",
    hint: "Firefox may ask you to allow Appinit on this site. Tap “Allow”.",
    cancel: resumed,
  });
  if (siteIcons === null) {
    loadSiteIcons(values.name);
  }
}

function showEditForm(app, values) {
  editing = app.origin;
  iconRequest++; // Drop a preview that is still loading for another site.
  siteIcons = app.icons;
  plateColor = app.backgroundColor || values.barColor;
  showForm({
    ...values,
    url: values.url ?? app.startUrl,
    title: `Edit ${app.name}`,
    button: "Save",
    hint: "Changes reach your home screen after you open the app once and close it. A new address or Desktop site means adding the icon again.",
    cancel: true,
  });
}

function editApp(app) {
  say("");
  hideScreens();
  picture = app.customIcon || null;
  showEditForm(app, app);
  $("form-title").focus();
  window.scrollTo(0, 0);
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) {
    node.className = className;
  }
  return node;
}

function button(label, onClick, className = "", spoken = "") {
  const node = element("button", label, `btn ${className}`.trim());
  node.type = "button";
  if (spoken) {
    node.setAttribute("aria-label", spoken);
  }
  node.addEventListener("click", onClick);
  return node;
}

function renderList() {
  const items = Object.values(apps).sort((a, b) => a.name.localeCompare(b.name));
  $("list").replaceChildren(
    ...items.map(app => {
      const item = document.createElement("li");

      const head = element("div", "", "app");
      const art = element("span", "", "art");
      const image = document.createElement("img");
      image.alt = "";
      art.append(image);
      paintArt(art, image, app.customIcon, app.icons, app.backgroundColor || app.barColor);
      const text = element("div", "", "meta");
      text.append(
        element("strong", app.name),
        element("span", shortAddress(app.startUrl))
      );
      head.append(art, text);

      const actions = element("div", "", "actions");
      const normal = () =>
        actions.replaceChildren(
          button("Open", async () => {
            await browser.tabs.create({ url: Appinit.launchUrl(app) });
            window.close();
          }, "", `Open ${app.name}`),
          button("Edit", () => editApp(app), "", `Edit ${app.name}`),
          button("Remove", confirmRemove, "danger", `Remove ${app.name}`)
        );
      const question = element("p", `Remove ${app.name}?`, "question");
      const confirmRemove = () => {
        actions.before(question);
        actions.replaceChildren(
          button(
            "Yes, remove",
            async () => {
              await browser.runtime.sendMessage({ type: "remove", origin: app.origin });
              await load();
              say("Removed. To delete the icon too, press and hold it on your home screen.");
            },
            "danger"
          ),
          button("Keep", () => {
            question.remove();
            normal();
            actions.lastElementChild.focus();
          })
        );
        actions.lastElementChild.focus();
      };
      normal();

      item.append(head, actions);
      return item;
    })
  );
}

async function load() {
  const stored = await browser.storage.local.get(["apps", "problem"]);
  apps = stored.apps || {};
  renderList();
  showCurrent();
  // The last try failed while this popup was closed.
  if (PROBLEMS[stored.problem]) {
    say(PROBLEMS[stored.problem]);
    browser.storage.local.remove("problem");
  }
}

// ---- The picture ------------------------------------------------------------

const formValues = () => ({
  name: $("name").value.trim(),
  barColor: $("color").value,
  fullscreen: $("fullscreen").checked,
  desktop: $("desktop").checked,
  // Remembered so that switching "Desktop site" off can put it back.
  phoneUrl: $("desktop").checked && swapped?.to === $("url").value ? swapped.from : "",
});

// Everything needed to carry the form over to the picture tab.
function makeDraft(picking) {
  return {
    ...formValues(),
    url: $("url").value,
    advanced: $("advanced").open,
    origin: editing,
    page: editing ? null : page,
    tabId: tab?.id ?? null,
    picture,
    siteIcons,
    picking,
    time: Date.now(),
  };
}

function saveDraft(picking = false) {
  if (inTab) {
    return browser.storage.local.set({ editor: makeDraft(picking) });
  }
  return Promise.resolve();
}

let beforeCrop = [];
function openCropper() {
  say("");
  beforeCrop = ["form", "apps"].filter(id => !$(id).hidden);
  hideScreens();
  $("cropper").hidden = false;
  $("crop-area").hidden = true;
  $("crop-help").textContent = "Any picture and any size works.";
  $("choose").textContent = "Choose from your phone";
  $("choose").classList.add("primary");
  $("file").value = "";
  $("crop-title").focus();
  window.scrollTo(0, 0);
}

function closeCropper() {
  hideScreens();
  for (const id of beforeCrop) {
    $(id).hidden = false;
  }
  saveDraft();
  showPreview();
  $("picture").focus();
}

AppinitCropper.setup($("crop-canvas"), $("zoom"));

$("picture").addEventListener("click", async () => {
  if (inTab) {
    openCropper();
    $("file").click();
    return;
  }
  await browser.storage.local.set({ editor: makeDraft(true) });
  await browser.tabs.create({ url: browser.runtime.getURL("popup/popup.html#tab") });
  window.close();
});

$("picture-reset").addEventListener("click", () => {
  picture = null;
  showPreview();
  saveDraft();
});

$("choose").addEventListener("click", () => $("file").click());

$("file").addEventListener("change", async () => {
  const file = $("file").files[0];
  if (!file) {
    return;
  }
  say("");
  try {
    const { small } = await AppinitCropper.load(file);
    $("crop-area").hidden = false;
    $("crop-help").textContent = small
      ? "This picture is small, so it may look blurry."
      : "Drag to move. Pinch or slide to zoom. Keep the important part in the circle.";
    $("choose").textContent = "Choose a different picture";
    $("choose").classList.remove("primary");
  } catch (error) {
    console.warn("Appinit:", error);
    say("Appinit can’t open this file. Try a JPG or PNG picture.");
  }
  // So choosing the same file again still counts as a change.
  $("file").value = "";
});

$("use-picture").addEventListener("click", () => {
  picture = AppinitCropper.icon();
  say("");
  closeCropper();
});

$("crop-cancel").addEventListener("click", () => {
  say("");
  closeCropper();
});

// ---- The form ---------------------------------------------------------------

async function closeThisTab() {
  await browser.tabs.remove((await browser.tabs.getCurrent()).id);
}

async function leaveTab() {
  await browser.storage.local.remove("editor");
  if (tab?.id != null) {
    await browser.tabs.update(tab.id, { active: true }).catch(() => {});
  }
  await closeThisTab();
}

$("name").addEventListener("input", () => saveDraft());
// The stand-in tile for a site without an icon shows the first letter.
$("name").addEventListener("change", () => {
  const name = $("name").value.trim();
  if (!editing && !picture && name) {
    loadSiteIcons(name);
  }
});
for (const id of ["color", "fullscreen"]) {
  $(id).addEventListener("input", () => saveDraft());
}
$("url").addEventListener("input", () => {
  showPreview();
  saveDraft();
});
// A phone address such as m.youtube.com would only send a computer elsewhere.
$("desktop").addEventListener("change", () => {
  const address = typedAddress();
  if ($("desktop").checked) {
    const wide = address && Appinit.desktopAddress(address);
    if (wide && wide !== address) {
      swapped = { from: $("url").value, to: wide };
      $("url").value = wide;
    }
  } else if (swapped && $("url").value === swapped.to) {
    $("url").value = swapped.from;
  }
  showPreview();
  saveDraft();
});

$("form").addEventListener("submit", async event => {
  event.preventDefault();
  const values = formValues();
  if (!values.name) {
    $("name").focus();
    say("Type a name for the app first.");
    return;
  }

  const address = typedAddress();
  if (!address) {
    $("advanced").open = true;
    $("url").focus();
    say("That address won’t work. Type one like youtube.com (only https websites).");
    return;
  }
  const origin = new URL(address).origin;
  if (origin !== editing && apps[origin]) {
    say(`You already have an app for that website: ${apps[origin].name}.`);
    return;
  }

  if (editing && origin === editing) {
    const again = await browser.runtime.sendMessage({
      type: "edit",
      origin: editing,
      ...values,
      startUrl: address,
      customIcon: picture,
    });
    if (inTab) {
      resumed = false;
      await browser.storage.local.remove("editor");
    }
    if (again) {
      // The website is now open, with the card that says what to do.
      await (inTab ? closeThisTab() : window.close());
      return;
    }
    await load();
    say(
      "Saved. Open the app once and close it to see the change." +
        (inTab ? " You can close this tab." : "")
    );
    return;
  }

  // permissions.request must be called directly from the tap, so nothing is
  // awaited before it. The background finishes even if this popup closes.
  // An address other than the page on screen may send the browser elsewhere.
  const typed = !!editing || new URL(address).origin !== new URL(page.url).origin;
  browser.storage.local.remove("problem");
  browser.storage.local.set({
    pending: {
      ...values,
      customIcon: picture,
      page: editing ? null : page,
      startUrl: address,
      typed,
      replaces: editing,
      tabId: editing ? null : tab.id,
      time: Date.now(),
    },
  });
  const allowed = await browser.permissions.request({
    origins: typed ? Appinit.sitePatterns(address) : [Appinit.matchPattern(address)],
  });
  if (!allowed) {
    await browser.storage.local.remove("pending");
    say("Appinit needs “Allow” for that website. Nothing was changed.");
    return;
  }
  $("submit").disabled = true;
  $("submit").setAttribute("aria-busy", "true");
  say("Setting up your app…");
  const failed = message => {
    $("submit").disabled = false;
    $("submit").removeAttribute("aria-busy");
    say(message);
  };
  try {
    const result = await browser.runtime.sendMessage({ type: "finish-add" });
    if (PROBLEMS[result]) {
      browser.storage.local.remove("problem");
      failed(PROBLEMS[result]);
    } else if (!inTab) {
      window.close();
    } else if (editing) {
      await browser.storage.local.remove("editor");
      await closeThisTab();
    } else {
      await leaveTab();
    }
  } catch (error) {
    console.error("Appinit:", error);
    failed("Something went wrong. Reload the page and try again.");
  }
});

$("cancel").addEventListener("click", () => {
  say("");
  if (resumed) {
    leaveTab();
  } else {
    showCurrent();
  }
});

$("steps").addEventListener("click", async () => {
  // Asked first, while the tap still counts.
  if (allowAgain && !(await browser.permissions.request({ origins: [allowAgain] }))) {
    return;
  }
  await browser.runtime.sendMessage({
    type: "show-steps",
    origin: new URL(page.url).origin,
    tabId: tab.id,
  });
  window.close();
});

// ---- Start ------------------------------------------------------------------

async function readWebsite() {
  // Opening Appinit afresh drops anything left unfinished.
  await browser.storage.local.remove(["editor", "pending"]);
  try {
    [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    if (tab && Appinit.isSupportedUrl(tab.url)) {
      const [result] = await browser.scripting.executeScript({
        target: { tabId: tab.id },
        files: ["/inspect.js"],
      });
      page = result?.result || null;
    }
  } catch (error) {
    // Pages such as addons.mozilla.org do not allow extensions.
    console.warn("Appinit:", error);
  }
  await load();
}

// Carries on where the popup left off.
async function resumeDraft() {
  const { editor } = await browser.storage.local.get("editor");
  apps = (await browser.storage.local.get("apps")).apps || {};
  renderList();
  const app = editor?.origin ? apps[editor.origin] : null;
  if (!editor || Date.now() - editor.time > DRAFT_LIFETIME || (!app && !editor.page)) {
    hideScreens();
    $("apps").hidden = !Object.keys(apps).length;
    say("To change an app, open Appinit from the menu again.");
    return;
  }
  resumed = true;
  tab = editor.tabId == null ? null : { id: editor.tabId };
  picture = editor.picture;
  siteIcons = editor.siteIcons;
  hideScreens();
  if (app) {
    showEditForm(app, editor);
  } else {
    page = editor.page;
    showAddForm(editor);
  }
  if (editor.picking) {
    openCropper();
  }
}

if (inTab) {
  resumeDraft();
} else {
  readWebsite();
}

// Open the help page in a new tab and get the popup out of the way.
document.getElementById("help").addEventListener("click", async (event) => {
  event.preventDefault();
  await browser.tabs.create({ url: event.currentTarget.href });
  if (!inTab) window.close();
});
