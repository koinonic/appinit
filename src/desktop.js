// SPDX-License-Identifier: GPL-3.0-only
// Runs in the page itself, only on sites saved with "Desktop site", and does
// nothing outside the installed app. background.js changes what the server is
// told; this changes what the page is told, and the width it is laid out at.
"use strict";

(() => {
  if (window !== window.top || !matchMedia("(display-mode: standalone), (display-mode: fullscreen)").matches) {
    return;
  }
  const version = /rv:([\d.]+)/.exec(navigator.userAgent)?.[1] || "140.0";
  const values = {
    userAgent: `Mozilla/5.0 (X11; Linux x86_64; rv:${version}) Gecko/20100101 Firefox/${version}`,
    appVersion: "5.0 (X11)",
    platform: "Linux x86_64",
    oscpu: "Linux x86_64",
  };
  for (const [name, value] of Object.entries(values)) {
    Object.defineProperty(Navigator.prototype, name, { get: () => value, configurable: true });
  }

  // Lay the page out as wide as on a small computer screen.
  const WIDE = "width=1024";
  const widen = node => {
    if (node.nodeName === "META" && node.name.toLowerCase() === "viewport" && node.content !== WIDE) {
      node.content = WIDE;
    }
  };
  new MutationObserver(records => {
    for (const { type, target, addedNodes } of records) {
      (type === "attributes" ? [target] : addedNodes).forEach(widen);
    }
  }).observe(document, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["content"],
  });
  document.querySelectorAll("meta").forEach(widen);
})();
