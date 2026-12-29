// SPDX-License-Identifier: GPL-3.0-only
// Runs only on sites the user turned into an app.
"use strict";

(() => {
  if (window !== window.top || window.appinitLoaded) {
    return;
  }
  window.appinitLoaded = true;

  const HIDDEN_REL = "appinit-original-manifest";
  const STEPS_TIMEOUT_MS = 20000;
  const SITE_MANIFESTS = "link[rel~='manifest' i]:not([data-appinit])";

  // Hide the site's manifest at once, before Firefox reads it, so it can never
  // replace the app the user set up.
  function hideSiteManifests() {
    for (const link of document.querySelectorAll(SITE_MANIFESTS)) {
      link.rel = HIDDEN_REL;
    }
  }
  const observer = new MutationObserver(hideSiteManifests);
  observer.observe(document, { childList: true, subtree: true });
  hideSiteManifests();
  // Firefox reads the manifest once per page load, so stop watching soon after.
  window.addEventListener("load", () => setTimeout(() => observer.disconnect(), 3000), {
    once: true,
  });

  function restoreSiteManifests() {
    observer.disconnect();
    for (const link of document.querySelectorAll(`link[rel='${HIDDEN_REL}']`)) {
      link.rel = "manifest";
    }
  }

  // The link points at an ordinary address of this website: background.js answers
  // that one request with the app's manifest. Nothing the user chose (name, picture, address) is
  // written into the page, where the website could read it.
  const link = document.createElement("link");
  link.rel = "manifest";
  link.dataset.appinit = "";
  link.crossOrigin = "use-credentials";
  // Without the query and fragment, which can hold one-time codes.
  link.href = location.origin + location.pathname;
  document.documentElement.appendChild(link);

  // Firefox needs that address to load. The site's own manifest is the smallest
  // thing to ask for; otherwise the app's start page is known to work.
  function aimManifest(app) {
    const own = document.querySelector(`link[rel='${HIDDEN_REL}'][href]`);
    const ownUrl = own && new URL(own.href, document.baseURI);
    const url = ownUrl?.origin === location.origin ? ownUrl : new URL(app.startUrl);
    url.hash = "";
    link.href = url.href;
  }

  // background.js has seen the mark by now; the website does not need it.
  if (location.hash === Appinit.DESKTOP_MARK) {
    history.replaceState(null, "", location.pathname + location.search);
  }

  function showSteps(app) {
    const host = document.createElement("div");
    const root = host.attachShadow({ mode: "closed" });
    const make = (tag, text, style) => {
      const element = document.createElement(tag);
      element.textContent = text;
      Object.assign(element.style, style);
      return element;
    };
    // Always dark, in the dark colours of the extension's own screens.
    const text = "#fbfbfe";
    const accent = "#73a7ff";
    const card = make("div", "", {
      position: "fixed",
      left: "12px",
      right: "16px",
      bottom: "16px",
      maxWidth: "420px",
      maxHeight: "calc(100vh - 32px)",
      overflowY: "auto",
      boxSizing: "border-box",
      margin: "0 auto",
      padding: "16px",
      border: "1px solid #52525e",
      borderRadius: "12px",
      background: "#2b2a33",
      color: text,
      colorScheme: "dark",
      font: "16px/1.45 system-ui, sans-serif",
      boxShadow: "0 4px 24px rgba(0, 0, 0, 0.3)",
      zIndex: "2147483647",
      textAlign: "start",
    });
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-label", "Appinit: last step");
    card.lang = "en";
    card.dir = "ltr";

    const list = make("ol", "", { margin: "8px 0 12px", paddingLeft: "22px" });
    if (app.replaceIcon) {
      list.append(make("li", "Delete the old icon from your home screen."));
    }
    list.append(
      make("li", "Tap the ⋮ menu button of Firefox."),
      make("li", "Tap “Add app to Home screen”. It may be under “More”."),
      make("li", "If your phone asks, tap “Add”.")
    );
    const button = make("button", "Got it", {
      width: "100%",
      minHeight: "48px",
      border: "0",
      borderRadius: "8px",
      background: accent,
      color: "#101014",
      font: "600 16px system-ui, sans-serif",
      cursor: "pointer",
    });
    // Goes away on "Got it", or by itself. It can be shown again from Appinit.
    const dismiss = () => {
      clearTimeout(timer);
      host.remove();
      browser.runtime.sendMessage({ type: "steps-done" });
    };
    const timer = setTimeout(dismiss, STEPS_TIMEOUT_MS);
    button.addEventListener("click", dismiss);
    card.append(
      make("strong", `Appinit: one last step for ${app.name}`, { fontSize: "18px" }),
      list,
      make("p", "Only see “Add to Home screen” (without “app”)? Reload the page first.", {
        margin: "0 0 12px",
        fontSize: "14px",
      }),
      button
    );
    root.append(card);
    document.documentElement.appendChild(host);
  }

  const openedAsApp = () =>
    matchMedia("(display-mode: standalone), (display-mode: fullscreen)").matches &&
    // A full screen video is not the same thing as an installed app.
    !document.fullscreenElement;

  browser.storage.local.get("apps").then(({ apps }) => {
    const app = apps?.[location.origin];
    if (!app) {
      link.remove();
      restoreSiteManifests();
      return;
    }
    // A desktop app whose first request went out as a phone (its address could
    // not carry the mark) is loaded once more.
    if (app.desktop && openedAsApp()) {
      browser.runtime
        .sendMessage({ type: "app-window" })
        .then(reload => reload && location.reload());
    }

    // Firefox reads the manifest just after DOMContentLoaded.
    aimManifest(app);
    const whenReady = () => {
      aimManifest(app);
      if (openedAsApp()) {
        if (!app.onHomeScreen || app.showSteps || app.desktop) {
          browser.runtime.sendMessage({ type: "opened-as-app" });
        }
      } else if (app.showSteps) {
        showSteps(app);
      }
    };
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", whenReady, { once: true });
    } else {
      whenReady();
    }
  });
})();
