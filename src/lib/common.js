// SPDX-License-Identifier: GPL-3.0-only
// Shared by the background script, the popup and the content script.
"use strict";

var Appinit = {
  DEFAULT_BAR_COLOR: "#000000",
  // Added to a desktop app's start address. It tells background.js that the tab
  // is that app before the first request leaves. Servers never see it.
  DESKTOP_MARK: "#appinit-desktop",

  // Firefox only installs apps from secure (https) pages.
  isSupportedUrl(url) {
    try {
      return new URL(url).protocol === "https:";
    } catch {
      return false;
    }
  },

  // Match patterns cannot contain a port, so this is scheme + host name.
  matchPattern(url) {
    return `https://${new URL(url).hostname}/*`;
  },

  isHexColor(value) {
    return /^#[0-9a-f]{6}$/i.test(value || "");
  },

  // A picture chosen by the user is stored as a PNG or JPEG inside a data: URL.
  isCustomIcon(icon) {
    return /^data:image\/(png|jpeg);base64,/.test(icon?.src || "");
  },

  // An address the user typed, as a full https address, or "" if it is not one.
  // "youtube.com/feed" typed while on www.youtube.com keeps the "www.".
  parseAddress(text, currentUrl) {
    let value = String(text || "").trim();
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
      value = `https://${value}`;
    }
    try {
      const url = new URL(value);
      if (url.protocol !== "https:" || url.username || url.password || !url.hostname.includes(".")) {
        return "";
      }
      const current = currentUrl && new URL(currentUrl).hostname;
      if (current === `www.${url.hostname}`) {
        url.hostname = current;
      }
      return url.href;
    } catch {
      return "";
    }
  },

  // The permissions to ask for with an address the user typed. For a main
  // address (example.com, www.example.com, example.co.uk) that includes the
  // "www." and "m." versions it may send the browser on to.
  sitePatterns(address) {
    const { hostname } = new URL(address);
    const name = hostname.replace(/^(www|m)\./, "");
    const main = /^[^.]+\.([^.]+|[^.]{2,3}\.[^.]{2})$/.test(name);
    const hosts = main ? [hostname, name, `www.${name}`, `m.${name}`] : [hostname];
    return [...new Set(hosts)].map(host => `https://${host}/*`);
  },

  // m.youtube.com, www.youtube.com and youtube.com are one website.
  sameSite(a, b) {
    const name = url => new URL(url).hostname.replace(/^(www|m)\./, "").replace(/\.m\./, ".");
    return name(a) === name(b);
  },

  // The computer version of a phone address: m.example.com becomes
  // www.example.com, and en.m.example.org becomes en.example.org.
  desktopAddress(address) {
    const url = new URL(address);
    const host = url.hostname.replace(/^m\.(?=.+\.)/, "www.").replace(/\.m\./, ".");
    if (host === url.hostname) {
      return address;
    }
    url.hostname = host;
    return url.href;
  },

  // The same string Firefox sends when "Desktop site" is switched on.
  desktopUserAgent(userAgent) {
    const version = /rv:([\d.]+)/.exec(userAgent)?.[1] || "140.0";
    return `Mozilla/5.0 (X11; Linux x86_64; rv:${version}) Gecko/20100101 Firefox/${version}`;
  },

  // The address the home screen icon opens.
  launchUrl(app) {
    return app.desktop && !app.startUrl.includes("#")
      ? app.startUrl + Appinit.DESKTOP_MARK
      : app.startUrl;
  },

  // The web app manifest Firefox will read for a saved app. The output must be
  // the same on every page load, or Firefox keeps rewriting the shortcut.
  buildManifest(app) {
    const barColor = Appinit.isHexColor(app.barColor)
      ? app.barColor
      : Appinit.DEFAULT_BAR_COLOR;
    const startUrl = Appinit.launchUrl(app);
    return {
      name: app.name,
      short_name: app.name,
      start_url: startUrl,
      scope: `${app.origin}/`,
      id: startUrl,
      display: app.fullscreen ? "fullscreen" : "standalone",
      // Firefox ignores theme_color unless background_color is set as well.
      // The site's own background is kept so its icon looks as usual.
      theme_color: barColor,
      background_color: app.backgroundColor || barColor,
      // A picture the user chose wins over the site's own icons.
      icons: app.customIcon ? [app.customIcon] : app.icons,
    };
  },
};
