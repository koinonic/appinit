// SPDX-License-Identifier: GPL-3.0-only
// Stores apps and switches Appinit on for the sites the user chose. Nothing else.
"use strict";

async function getApps() {
  return (await browser.storage.local.get("apps")).apps || {};
}

// All changes to the app list go through one queue, so none overwrites another.
let queue = Promise.resolve();
function changeApps(change) {
  const result = queue.then(async () => {
    const apps = await getApps();
    const value = await change(apps);
    await browser.storage.local.set({ apps });
    return value;
  });
  queue = result.catch(() => {});
  return result;
}

// Makes the registered content scripts match the saved apps and granted sites.
// Firefox drops registrations when an extension is updated, so this also repairs.
async function syncScripts() {
  const apps = await getApps();
  const wanted = new Map();
  const add = (id, pattern, script) =>
    wanted.set(id, { id, matches: [pattern], runAt: "document_start", persistAcrossSessions: true, ...script });
  for (const app of Object.values(apps)) {
    const pattern = Appinit.matchPattern(app.origin);
    if (await browser.permissions.contains({ origins: [pattern] })) {
      add(`appinit:${pattern}`, pattern, { js: ["lib/common.js", "content.js"] });
      if (app.desktop) {
        add(`appinit-desktop:${pattern}`, pattern, { js: ["desktop.js"], world: "MAIN" });
      }
    }
  }
  const registered = await browser.scripting.getRegisteredContentScripts();
  const have = new Set(registered.map(s => s.id));
  const stale = registered.filter(s => !wanted.has(s.id));
  if (stale.length) {
    await browser.scripting.unregisterContentScripts({ ids: stale.map(s => s.id) });
  }
  const missing = [...wanted.values()].filter(script => !have.has(script.id));
  if (missing.length) {
    await browser.scripting.registerContentScripts(missing);
  }
}

let syncing = Promise.resolve();
function sync() {
  syncing = syncing.then(syncScripts).catch(e => console.error("Appinit:", e));
  return syncing;
}

// Where an address really leads, such as example.com to www.example.com. The
// app must be saved for that website, or it would open outside the app. Returns
// "" when the address cannot be opened or leads to a different website.
async function followAddress(address, desktop) {
  try {
    const response = await fetch(address, {
      credentials: "include",
      headers: desktop ? { "User-Agent": Appinit.desktopUserAgent(navigator.userAgent) } : {},
      signal: AbortSignal.timeout(8000),
    });
    response.body?.cancel();
    const landed = new URL(response.url);
    if (!Appinit.sameSite(address, landed.href)) {
      return "";
    }
    const url = new URL(address);
    url.host = landed.host;
    return url.href;
  } catch {
    return "";
  }
}

// What inspect.js would find on a site, for an address that is not the page the
// user is looking at.
async function readSite(url) {
  const page = { url, manifest: null, manifestUrl: "", linkIcons: [] };
  const get = address =>
    fetch(address, { credentials: "omit", signal: AbortSignal.timeout(6000) });
  try {
    const response = await get(url);
    const base = response.url;
    const html = new DOMParser().parseFromString(await response.text(), "text/html");
    const resolve = node => new URL(node.getAttribute("href"), base).href;
    page.linkIcons = [
      ...html.querySelectorAll("link[rel~='apple-touch-icon' i][href], link[rel~='icon' i][href]"),
    ].map(icon => ({
      src: resolve(icon),
      sizes: icon.getAttribute("sizes") || "",
      type: icon.getAttribute("type") || "",
    }));
    const link = html.querySelector("link[rel~='manifest' i][href]");
    if (link) {
      page.manifestUrl = resolve(link);
      const manifest = await (await get(page.manifestUrl)).json();
      page.manifest = manifest && typeof manifest === "object" ? manifest : null;
    }
  } catch (error) {
    // The icon then comes from the fixed addresses, or is a letter.
    console.warn("Appinit:", error);
  }
  return page;
}

// Saves a new app, or moves the app "draft.replaces" to another website.
async function createApp(draft) {
  const { replaces, typed } = draft;
  let { startUrl } = draft;
  if (!(await browser.permissions.contains({ origins: [Appinit.matchPattern(startUrl)] }))) {
    return false;
  }
  const apps = await getApps();
  const old = replaces ? apps[replaces] : null;
  if (replaces && !old) {
    return true; // It was removed in the meantime.
  }
  if (typed) {
    startUrl = await followAddress(startUrl, draft.desktop);
    const landed = startUrl && new URL(startUrl).origin;
    const problem = !startUrl
      ? "address"
      : landed !== replaces && apps[landed]
        ? "taken"
        : "";
    if (problem) {
      await releaseUnused(Appinit.sitePatterns(draft.startUrl));
      return problem;
    }
  }
  const origin = new URL(startUrl).origin;

  let icons, backgroundColor, letter;
  if (old && Appinit.sameSite(old.startUrl, startUrl)) {
    ({ icons, backgroundColor, letter } = old);
  } else {
    const near = !!draft.page && Appinit.sameSite(draft.page.url, startUrl);
    const page = near ? draft.page : await readSite(startUrl);
    icons = await AppinitIcons.choose(page, draft.name, near ? draft.tabId : null);
    backgroundColor = page.manifest?.background_color || "";
    // A letter tile is redrawn when the app is renamed.
    letter = icons[0]?.src === AppinitIcons.letter(draft.name)[0].src;
  }

  const app = {
    origin,
    name: draft.name,
    startUrl,
    barColor: draft.barColor,
    fullscreen: !!draft.fullscreen,
    desktop: !!draft.desktop,
    backgroundColor,
    // The address before "Desktop site" swapped it, to put back later.
    phoneUrl: draft.phoneUrl || "",
    icons,
    letter,
    customIcon: Appinit.isCustomIcon(draft.customIcon) ? draft.customIcon : null,
    showSteps: true,
    replaceIcon: !!old,
    onHomeScreen: false,
  };
  await changeApps(apps => {
    if (old) {
      delete apps[replaces];
    }
    apps[origin] = app;
  });
  await sync();
  if (old) {
    await forgetSite(replaces);
  }
  if (typed) {
    await releaseUnused(Appinit.sitePatterns(draft.startUrl));
  }
  await showSite(draft.tabId, app);
  return true;
}

// Shows the app's website, so the last step card appears and Firefox reads the
// new manifest. A tab already on that website is only reloaded.
async function showSite(tabId, app) {
  let tab = null;
  if (tabId != null) {
    // The user may have closed that tab while choosing a picture.
    tab = await browser.tabs.update(tabId, { active: true }).catch(() => null);
  }
  tab ||= await browser.tabs.create({ active: true });
  if (app.desktop) {
    await markDesktopTab(tab.id, app.origin);
  }
  // The address is only visible on sites Appinit may access.
  if (tab.url && URL.canParse(tab.url) && new URL(tab.url).origin === app.origin) {
    await browser.tabs.reload(tab.id);
  } else {
    await browser.tabs.update(tab.id, { url: Appinit.launchUrl(app) });
  }
}

// The popup can close while Firefox shows the permission question, so the
// request is saved first and finished from here. Both paths share this lock.
let finishing = null;
function finishPending() {
  finishing ||= (async () => {
    const { pending, problem } = await browser.storage.local.get(["pending", "problem"]);
    if (!pending) {
      // Already dealt with: say why if it did not work.
      return problem || false;
    }
    // Forget requests the user walked away from.
    if (Date.now() - pending.time > 5 * 60 * 1000) {
      await browser.storage.local.remove("pending");
      return false;
    }
    // true, false (not allowed yet), or why the address could not be used.
    const result = await createApp(pending);
    if (typeof result === "string") {
      // Kept for the popup, which Firefox may have closed by now.
      await browser.storage.local.set({ problem: result });
    }
    if (result) {
      await browser.storage.local.remove("pending");
    }
    return result;
  })().finally(() => {
    finishing = null;
  });
  return finishing;
}

// Gives permissions back that no app uses.
async function releaseUnused(patterns) {
  const used = new Set(Object.keys(await getApps()).map(Appinit.matchPattern));
  const origins = patterns.filter(pattern => !used.has(pattern));
  if (origins.length) {
    await browser.permissions.remove({ origins });
  }
}

async function forgetSite(origin) {
  await unmarkDesktopTabs(origin);
  await releaseUnused([Appinit.matchPattern(origin)]);
}

async function removeApp(origin) {
  await changeApps(apps => {
    delete apps[origin];
  });
  await sync();
  await forgetSite(origin);
}

async function editApp(message) {
  const app = await changeApps(apps => {
    const app = apps[message.origin];
    if (!app) {
      return null;
    }
    const startUrl = Appinit.isSupportedUrl(message.startUrl) &&
      new URL(message.startUrl).origin === app.origin
      ? message.startUrl
      : app.startUrl;
    // Firefox never changes what an existing icon opens, or how: add it again.
    const again = startUrl !== app.startUrl || !!message.desktop !== !!app.desktop;
    Object.assign(app, {
      name: message.name,
      barColor: message.barColor,
      fullscreen: message.fullscreen,
      desktop: !!message.desktop,
      startUrl,
      phoneUrl: message.phoneUrl || "",
      customIcon: Appinit.isCustomIcon(message.customIcon) ? message.customIcon : null,
    });
    if (app.letter) {
      app.icons = AppinitIcons.letter(app.name);
    }
    if (again) {
      Object.assign(app, { showSteps: true, replaceIcon: true, onHomeScreen: false });
    }
    return { ...app, again };
  });
  if (app?.again) {
    await unmarkDesktopTabs(app.origin);
    await sync();
    await showSite(null, app);
  }
  return !!app?.again;
}

async function updateApp(origin, values) {
  const app = (await getApps())[origin];
  // Pages report on every load: only write when something is different.
  if (!app || Object.entries(values).every(([key, value]) => app[key] === value)) {
    return;
  }
  await changeApps(apps => {
    if (apps[origin]) {
      Object.assign(apps[origin], values);
    }
  });
}

// ---- Desktop site -----------------------------------------------------------

// Which tabs are desktop apps: tab id to the app's origin. Kept in session
// storage because Firefox may stop this page while the tabs stay open.
const desktopTabs = browser.storage.session
  .get("desktopTabs")
  .then(stored => stored.desktopTabs || {});

const saveDesktopTabs = tabs => browser.storage.session.set({ desktopTabs: tabs });

async function markDesktopTab(tabId, origin) {
  const tabs = await desktopTabs;
  if (tabs[tabId] === origin) {
    return false;
  }
  tabs[tabId] = origin;
  await saveDesktopTabs(tabs);
  return true;
}

async function unmarkDesktopTabs(origin, keep) {
  const tabs = await desktopTabs;
  for (const [tabId, marked] of Object.entries(tabs)) {
    if (marked === origin && Number(tabId) !== keep) {
      delete tabs[tabId];
    }
  }
  await saveDesktopTabs(tabs);
}

browser.tabs.onRemoved.addListener(async tabId => {
  const tabs = await desktopTabs;
  if (tabs[tabId]) {
    delete tabs[tabId];
    await saveDesktopTabs(tabs);
  }
});

// Read once and kept up to date: every request to an added site asks.
let knownApps = null;
browser.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.apps) {
    knownApps = Promise.resolve(changes.apps.newValue || {});
  }
});
const appsNow = () => (knownApps ||= getApps());

const originOf = url => (url && URL.canParse(url) ? new URL(url).origin : "");

// A desktop app's icon opens an address with a mark: remember the tab before its
// first request is sent.
browser.webRequest.onBeforeRequest.addListener(
  async details => {
    if (details.tabId < 0 || !details.url.endsWith(Appinit.DESKTOP_MARK)) {
      return;
    }
    const origin = originOf(details.url);
    if ((await appsNow())[origin]?.desktop) {
      await markDesktopTab(details.tabId, origin);
    }
  },
  { urls: ["https://*/*"], types: ["main_frame"] },
  ["blocking"]
);

// In those tabs the app's website is told it is talking to a computer. Other
// tabs are left alone, and no other header is touched.
browser.webRequest.onBeforeSendHeaders.addListener(
  async details => {
    const tabs = await desktopTabs;
    const from = originOf(details.documentUrl || details.originUrl);
    let origin;
    if (details.tabId >= 0) {
      origin = tabs[details.tabId];
      const target = details.type === "main_frame" ? originOf(details.url) : from;
      if (!origin || target !== origin) {
        return {};
      }
    } else {
      // A request from the site's service worker, while its app is open.
      origin = Object.values(tabs).find(marked => marked === from);
    }
    if (!origin || !(await appsNow())[origin]?.desktop) {
      return {};
    }
    for (const header of details.requestHeaders) {
      if (header.name.toLowerCase() === "user-agent") {
        header.value = Appinit.desktopUserAgent(header.value);
      }
    }
    return { requestHeaders: details.requestHeaders };
  },
  { urls: ["https://*/*"] },
  ["blocking", "requestHeaders"]
);

// ---- Messages ---------------------------------------------------------------

browser.runtime.onMessage.addListener((message, sender) => {
  // Messages from a web page's content script may only report on that page.
  const fromPopup = sender.url?.startsWith(browser.runtime.getURL(""));
  if (!fromPopup) {
    const origin = sender.url && new URL(sender.url).origin;
    switch (message.type) {
      case "opened-as-app":
        // The tab the app was set up in goes back to being an ordinary tab.
        unmarkDesktopTabs(origin, sender.tab?.id);
        return updateApp(origin, { onHomeScreen: true, showSteps: false, replaceIcon: false });
      case "steps-done":
        return updateApp(origin, { showSteps: false, replaceIcon: false });
      case "app-window":
        // True when the page has to be loaded again, as a computer this time.
        return sender.tab ? markDesktopTab(sender.tab.id, origin) : false;
    }
    return undefined;
  }
  switch (message.type) {
    case "finish-add":
      return finishPending();
    case "edit":
      return editApp(message);
    case "preview-icons":
      return AppinitIcons.choose(message.page, message.name, message.tabId);
    case "show-steps":
      // sync() again in case access was just given back.
      return updateApp(message.origin, { showSteps: true })
        .then(sync)
        .then(getApps)
        .then(apps => apps[message.origin] && showSite(message.tabId, apps[message.origin]));
    case "remove":
      return removeApp(message.origin);
  }
  return undefined;
});

// ---- The manifest -----------------------------------------------------------

// content.js points the manifest link at the page itself. That one request is
// answered with the app's manifest, so the website never gets to read it. Only
// manifest requests on added sites are touched, and no security header is
// changed.
browser.webRequest.onBeforeRequest.addListener(
  details => {
    if (details.type !== "web_manifest" || !details.documentUrl) {
      return;
    }
    const filter = browser.webRequest.filterResponseData(details.requestId);
    const original = [];
    filter.ondata = event => original.push(event.data);
    filter.onstop = async () => {
      let app;
      try {
        app = (await getApps())[new URL(details.documentUrl).origin];
      } catch (e) {
        console.error("Appinit:", e);
      }
      if (app) {
        filter.write(new TextEncoder().encode(JSON.stringify(Appinit.buildManifest(app))));
      } else {
        original.forEach(chunk => filter.write(chunk));
      }
      filter.close();
    };
  },
  { urls: ["https://*/*"], types: ["web_manifest"] },
  ["blocking"]
);

browser.permissions.onAdded.addListener(() => finishPending().then(sync));
browser.permissions.onRemoved.addListener(sync);
browser.runtime.onInstalled.addListener(sync);
browser.runtime.onStartup.addListener(() => {
  // Notes from a set up that was never finished.
  browser.storage.local.remove(["editor", "pending"]);
  sync();
});
