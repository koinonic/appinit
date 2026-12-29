// SPDX-License-Identifier: GPL-3.0-only
// Injected into the current tab when the popup opens: reads the page's name,
// manifest and icon links. The last expression is the result.
"use strict";

(async () => {
  const meta = name =>
    document.querySelector(`meta[name='${name}' i], meta[property='${name}' i]`)?.content?.trim();

  const link = document.querySelector(
    "link[rel='appinit-original-manifest'], link[rel~='manifest' i]:not([data-appinit])"
  );
  let manifest = null;
  let manifestUrl = "";
  if (link?.getAttribute("href")) {
    try {
      manifestUrl = new URL(link.getAttribute("href"), document.baseURI).href;
      // Fetch as the page would (content.fetch), with a time limit.
      const request = window.content?.fetch?.bind(window.content) || fetch;
      const response = await Promise.race([
        request(manifestUrl, {
          credentials: link.crossOrigin === "use-credentials" ? "include" : "omit",
          mode: "cors",
        }).then(r => (r.ok ? r.text() : null)),
        new Promise(done => setTimeout(done, 4000, null)),
      ]);
      const parsed = response && JSON.parse(response);
      manifest = parsed && typeof parsed === "object" ? parsed : null;
    } catch {
      manifest = null;
    }
  }

  return {
    url: location.href,
    title: document.title,
    appName: meta("application-name") || meta("apple-mobile-web-app-title") || meta("og:site_name") || "",
    manifest,
    manifestUrl,
    linkIcons: [
      ...document.querySelectorAll(
        "link[rel~='apple-touch-icon' i], link[rel~='apple-touch-icon-precomposed' i], link[rel~='icon' i]"
      ),
    ].map(icon => ({
      src: icon.href,
      sizes: icon.getAttribute("sizes") || "",
      type: icon.type || "",
    })),
  };
})();
