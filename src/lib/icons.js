// SPDX-License-Identifier: GPL-3.0-only
// Makes the icon for an app. Runs in the background page.
"use strict";

var AppinitIcons = (() => {
  const MIN_INSTALL_SIZE = 192; // Firefox's minimum for "Add app".
  const TIMEOUT_MS = 6000;
  const SIZE = AppinitTile.SIZE;
  // The share of a maskable icon that a phone shows (see cropper.js).
  const VISIBLE = 0.8727;
  const LIGHT = "#ffffff";
  const DARK = "#1c1b22";
  const MAX_UPSCALE = 8; // Tiny favicons are not blown up further than this.

  const isSvg = icon =>
    icon.type === "image/svg+xml" || /\.svg([?#]|$)|^data:image\/svg/i.test(icon.src);

  const declaredSize = icon =>
    Math.max(
      0,
      ...String(icon.sizes || "")
        .split(/\s+/)
        .map(s => parseInt(s, 10) || 0)
    );

  const isLauncherIcon = icon =>
    (icon.purpose || "any").split(/\s+/).some(p => p === "any" || p === "maskable");

  function resolve(src, base) {
    try {
      const url = new URL(src, base);
      return ["https:", "data:"].includes(url.protocol) ? url.href : null;
    } catch {
      return null;
    }
  }

  // The site's own manifest icons, with absolute addresses, otherwise untouched.
  function manifestIcons(page) {
    const list = Array.isArray(page.manifest?.icons) ? page.manifest.icons : [];
    return list.flatMap(icon => {
      const src = typeof icon?.src === "string" && resolve(icon.src, page.manifestUrl);
      if (!src) {
        return [];
      }
      const clean = { src };
      for (const key of ["sizes", "type", "purpose"]) {
        if (typeof icon[key] === "string") {
          clean[key] = icon[key];
        }
      }
      return [clean];
    });
  }

  function loadImage(src) {
    return new Promise(done => {
      const image = new Image();
      const timer = setTimeout(() => done(null), TIMEOUT_MS);
      image.onload = () => {
        clearTimeout(timer);
        done(image);
      };
      image.onerror = () => {
        clearTimeout(timer);
        done(null);
      };
      image.src = src;
    });
  }

  // A copy of the icon fetched by the website's own page. This works before the
  // user has allowed Appinit on the site, for the preview.
  async function fetchInTab(tabId, address) {
    try {
      const [result] = await browser.scripting.executeScript({
        target: { tabId },
        args: [address],
        func: async url => {
          const request = window.content?.fetch?.bind(window.content) || fetch;
          const response = await request(url, { credentials: "omit" });
          return response.ok ? response.blob() : null;
        },
      });
      return result?.result || null;
    } catch {
      return null;
    }
  }

  async function fetchHere(url) {
    try {
      const response = await fetch(url, {
        credentials: "omit",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      return response.ok ? await response.blob() : null;
    } catch {
      return null;
    }
  }

  // Loads an image. "drawable" is false when its pixels cannot be copied.
  async function measure(icon, tabId) {
    let image = null;
    const blob =
      (await fetchHere(icon.src)) ||
      (tabId == null ? null : await fetchInTab(tabId, icon.src));
    if (blob) {
      const objectUrl = URL.createObjectURL(blob);
      image = await loadImage(objectUrl);
      URL.revokeObjectURL(objectUrl);
    }
    const drawable = !!image;
    // Another host without CORS: the size can still be read.
    image ||= await loadImage(icon.src);
    if (!image) {
      return null;
    }
    const size = isSvg(icon) ? Math.max(image.naturalWidth, SIZE) : image.naturalWidth;
    return { icon, image, drawable, size };
  }

  function square(size) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    return canvas;
  }

  const luminance = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const distance = (a, b) => Math.max(...[0, 1, 2].map(i => Math.abs(a[i] - b[i])));
  const hex = rgb => "#" + rgb.map(v => Math.round(v).toString(16).padStart(2, "0")).join("");

  function parseHex(value) {
    const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value || "");
    if (!match) {
      return null;
    }
    const digits = match[1].length === 3 ? match[1].replace(/./g, "$&$&") : match[1];
    return [0, 2, 4].map(i => parseInt(digits.slice(i, i + 2), 16));
  }

  // Looks at the picture: where its content is, and whether it brings its own
  // background (a "tile", such as a logo on a white square).
  function study(image, width, height) {
    const N = 256;
    const fit = N / Math.max(width, height);
    const box = {
      x: (N - width * fit) / 2,
      y: (N - height * fit) / 2,
      w: width * fit,
      h: height * fit,
    };
    const canvas = square(N);
    const context = canvas.getContext("2d", { willReadFrequently: true });
    context.drawImage(image, box.x, box.y, box.w, box.h);
    const { data } = context.getImageData(0, 0, N, N);
    const pixel = (x, y) => data.subarray((y * N + x) * 4, (y * N + x) * 4 + 4);

    // The smallest circle, around the middle of their bounds, that holds all
    // the pixels that pass the test.
    function extent(test) {
      let left = N, top = N, right = 0, bottom = 0, count = 0;
      for (let y = 0; y < N; y++) {
        for (let x = 0; x < N; x++) {
          if (test(pixel(x, y))) {
            left = Math.min(left, x);
            right = Math.max(right, x + 1);
            top = Math.min(top, y);
            bottom = Math.max(bottom, y + 1);
            count++;
          }
        }
      }
      if (!count) {
        return null;
      }
      const cx = (left + right) / 2;
      const cy = (top + bottom) / 2;
      let radius = 0;
      for (let y = top; y < bottom; y++) {
        for (let x = left; x < right; x++) {
          if (test(pixel(x, y))) {
            radius = Math.max(radius, Math.hypot(x + 0.5 - cx, y + 0.5 - cy));
          }
        }
      }
      return { left, top, width: right - left, height: bottom - top, cx, cy, radius, count };
    }

    const solid = extent(p => p[3] >= 32);
    if (!solid) {
      return null;
    }
    const { left, top, width: w, height: h } = solid;
    const inset = 3;
    const midX = left + Math.floor(w / 2);
    const midY = top + Math.floor(h / 2);
    const edges = [
      pixel(midX, Math.min(N - 1, top + inset)),
      pixel(midX, Math.max(0, top + h - 1 - inset)),
      pixel(Math.min(N - 1, left + inset), midY),
      pixel(Math.max(0, left + w - 1 - inset), midY),
    ];
    const ratio = w / h;
    const coverage = solid.count / (w * h);
    const uniform = edges.every(e => e[3] > 250 && distance(e, edges[0]) < 24);

    let total = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] >= 32) {
        total += luminance(data.subarray(i, i + 3));
      }
    }
    const light = total / solid.count;

    if (ratio > 0.9 && ratio < 1.1 && coverage >= 0.75 && uniform) {
      const background = [0, 1, 2].map(i => edges.reduce((sum, e) => sum + e[i], 0) / 4);
      const content = extent(p => p[3] >= 32 && distance(p, background) > 40);
      return { kind: "tile", box, solid, content, background, light };
    }
    // An opaque square that is not one flat colour: a photo or a gradient.
    if (ratio > 0.9 && ratio < 1.1 && coverage >= 0.97) {
      return { kind: "full", box, solid, light };
    }
    return { kind: "logo", box, solid, light };
  }

  // Draws a site's icon as a clean app icon: no plate around a plate, and the
  // logo neither tiny nor cut off.
  function compose({ image, icon }, siteColor) {
    const canvas = square(SIZE);
    const context = canvas.getContext("2d");
    context.imageSmoothingQuality = "high";
    const width = image.naturalWidth || SIZE;
    const height = image.naturalHeight || SIZE;
    const site = parseHex(siteColor);
    const maskable = /\bmaskable\b/.test(icon.purpose || "");
    const found = maskable ? null : study(image, width, height);

    const fill = colour => {
      context.fillStyle = colour;
      context.fillRect(0, 0, SIZE, SIZE);
    };

    // Already made to be cut to shape, or a photo: use the whole picture.
    if (!found || found.kind === "full") {
      fill(site ? hex(site) : LIGHT);
      context.drawImage(image, 0, 0, SIZE, SIZE);
      return canvas;
    }

    const { box, solid, content } = found;
    let background;
    let scale; // Icon pixels per pixel of the 256 pixel study.
    let centre = solid;
    if (found.kind === "tile") {
      background = hex(found.background);
      scale = (SIZE * VISIBLE) / Math.max(solid.width, solid.height);
      if (content) {
        const across = (2 * content.radius * scale) / SIZE;
        if (across > 0.8) {
          scale *= 0.8 / across;
        } else if (across < 0.55 && luminance(found.background) > 235) {
          // A small logo lost in white space. A coloured tile is a design of
          // its own and is left as it is.
          scale *= 0.74 / across;
          centre = content;
        }
      }
    } else {
      const logo = found.light;
      if (site && Math.abs(luminance(site) - logo) > 60) {
        background = hex(site);
      } else {
        background = logo > 200 ? DARK : LIGHT;
      }
      scale = (0.74 * SIZE) / (2 * solid.radius);
    }
    // A study pixel covers width / box.w pixels of the picture.
    scale = Math.min(scale, MAX_UPSCALE * (width / box.w));

    fill(background);
    context.drawImage(
      image,
      SIZE / 2 + (box.x - centre.cx) * scale,
      SIZE / 2 + (box.y - centre.cy) * scale,
      box.w * scale,
      box.h * scale
    );
    return canvas;
  }

  function letterIcon(name) {
    const canvas = square(SIZE);
    const context = canvas.getContext("2d");
    context.fillStyle = "#0061e0";
    context.fillRect(0, 0, SIZE, SIZE);
    context.fillStyle = "#ffffff";
    context.font = `bold ${SIZE * 0.5}px sans-serif`;
    context.textAlign = "center";
    context.textBaseline = "middle";
    const letter = [...name.trim()][0] || "A";
    context.fillText(letter.toUpperCase(), SIZE / 2, SIZE * 0.54);
    return [AppinitTile.encode(canvas)];
  }

  // The manifest icons in the order Firefox for Android tries them: maskable
  // first, then the largest.
  const firefoxOrder = (a, b) => {
    const maskable = icon => /\bmaskable\b/.test(icon.purpose || "");
    return maskable(b) - maskable(a) || declaredSize(b) - declaredSize(a);
  };

  /**
   * @param {object} page   What inspect.js found on the page.
   * @param {string} name   App name, used for the letter tile.
   * @param {number} tabId  The website's tab, if it is still open.
   */
  async function choose(page, name, tabId) {
    const siteColor = page.manifest?.background_color;
    const own = manifestIcons(page);

    // A good manifest icon: the same one Firefox would use.
    const installable = own
      .filter(i => isLauncherIcon(i) && !isSvg(i) && declaredSize(i) >= MIN_INSTALL_SIZE)
      .sort(firefoxOrder);
    let blocked = null;
    for (const icon of installable.slice(0, 3)) {
      const found = await measure(icon, tabId);
      if (found?.drawable) {
        return [AppinitTile.encode(compose(found, siteColor))];
      }
      blocked ||= found && icon;
    }
    if (blocked) {
      return [blocked]; // Its pixels cannot be read: hand it on unchanged.
    }

    const linked = (page.linkIcons || []).flatMap(icon => {
      const src = resolve(icon.src, page.url);
      return src ? [{ ...icon, src }] : [];
    });
    const fallbacks = ["/apple-touch-icon.png", "/favicon.ico"].map(path => ({
      src: new URL(path, page.url).href,
    }));
    const unique = new Map(
      [...own.filter(isLauncherIcon), ...linked, ...fallbacks].map(i => [i.src, i])
    );
    const candidates = [...unique.values()]
      .sort((a, b) => declaredSize(b) - declaredSize(a))
      .slice(0, 8);
    const measured = (await Promise.all(candidates.map(c => measure(c, tabId))))
      .filter(found => found && found.size >= 32)
      .sort((a, b) => b.size - a.size);

    const best = measured.find(found => found.drawable);
    const locked = measured[0];
    if (locked && !locked.drawable && locked.size >= 96 && !isSvg(locked.icon) && locked.size > 2 * (best?.size || 0)) {
      const size = Math.max(locked.size, MIN_INSTALL_SIZE);
      return [{ src: locked.icon.src, sizes: `${size}x${size}`, purpose: "any" }];
    }
    return best ? [AppinitTile.encode(compose(best, siteColor))] : letterIcon(name);
  }

  return { choose, letter: letterIcon };
})();
