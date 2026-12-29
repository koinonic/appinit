// SPDX-License-Identifier: GPL-3.0-only
// Turns any picture the user chooses into an app icon: move it, zoom it, done.
// Everything happens on the phone. Nothing is uploaded.
"use strict";

var AppinitCropper = (() => {
  // A phone shows only the middle of a "maskable" icon. Firefox for Android adds
  // a margin around it and Android then trims to 72/108 of the result, which
  // leaves this share of the width. The square the user sees maps onto it, so
  // the finished icon looks like the preview.
  const VISIBLE = 0.8727;
  const MAX_SOURCE = 2048; // Large photos are shrunk first to save memory.
  const MAX_ZOOM = 8;
  const MIN_SHARE = 0.65; // Room to pull a logo in from the round corners.
  const LIGHT_BACKGROUND = "#ffffff";
  const DARK_BACKGROUND = "#1c1b22";

  let canvas = null;
  let slider = null;
  let source = null; // The decoded picture, at most MAX_SOURCE pixels wide.
  let fill = LIGHT_BACKGROUND;
  let scale = 1;
  let x = 0; // Top left corner of the picture, in frame units.
  let y = 0;
  let minScale = 1;
  let maxScale = 1;
  const FRAME = 1000; // The crop square has this many units a side.
  const pointers = new Map();

  function makeCanvas(width, height) {
    const element = document.createElement("canvas");
    element.width = width;
    element.height = height;
    return element;
  }

  async function decode(file) {
    const url = URL.createObjectURL(file);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      // An SVG without a size of its own reports 0.
      const width = image.naturalWidth || 1024;
      const height = image.naturalHeight || 1024;
      const shrink = Math.min(1, MAX_SOURCE / Math.max(width, height));
      const copy = makeCanvas(
        Math.max(1, Math.round(width * shrink)),
        Math.max(1, Math.round(height * shrink))
      );
      copy.getContext("2d").drawImage(image, 0, 0, copy.width, copy.height);
      return copy;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  // The colour for any space the picture does not cover: its own corner colour,
  // or for a see-through logo, whichever of white or black shows it better.
  function backgroundFor(picture) {
    const small = makeCanvas(32, 32);
    const context = small.getContext("2d", { willReadFrequently: true });
    context.drawImage(picture, 0, 0, 32, 32);
    const { data } = context.getImageData(0, 0, 32, 32);
    const pixel = (col, row) => data.slice((row * 32 + col) * 4, (row * 32 + col) * 4 + 4);
    const corners = [pixel(0, 0), pixel(31, 0), pixel(0, 31), pixel(31, 31)];

    if (corners.every(c => c[3] > 250)) {
      const average = i => Math.round(corners.reduce((sum, c) => sum + c[i], 0) / 4);
      const hex = i => average(i).toString(16).padStart(2, "0");
      return `#${hex(0)}${hex(1)}${hex(2)}`;
    }
    let light = 0;
    let weight = 0;
    for (let i = 0; i < data.length; i += 4) {
      light += (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) * data[i + 3];
      weight += data[i + 3];
    }
    return weight && light / weight > 215 ? DARK_BACKGROUND : LIGHT_BACKGROUND;
  }

  const clamp = (value, a, b) => Math.min(Math.max(value, Math.min(a, b)), Math.max(a, b));

  // A picture larger than the square must cover it. A smaller one stays inside.
  function keepInPlace() {
    x = clamp(x, 0, FRAME - source.width * scale);
    y = clamp(y, 0, FRAME - source.height * scale);
  }

  function paint(context, size, offset) {
    // offset and size are in output pixels; size is the side of the crop square.
    const unit = size / FRAME;
    context.imageSmoothingQuality = "high";
    context.drawImage(
      source,
      offset + x * unit,
      offset + y * unit,
      source.width * scale * unit,
      source.height * scale * unit
    );
  }

  function draw() {
    const context = canvas.getContext("2d");
    context.fillStyle = fill;
    context.fillRect(0, 0, canvas.width, canvas.height);
    paint(context, canvas.width, 0);
  }

  // Zoom so that the point (px, py) of the square stays under the finger.
  function zoomTo(next, px = FRAME / 2, py = FRAME / 2) {
    next = clamp(next, minScale, maxScale);
    x = px - ((px - x) * next) / scale;
    y = py - ((py - y) * next) / scale;
    scale = next;
    keepInPlace();
    // The slider moves in even steps of "times bigger", not of pixels.
    slider.value = Math.round((1000 * Math.log(scale / minScale)) / Math.log(maxScale / minScale));
    draw();
  }

  function move(dx, dy) {
    x += dx;
    y += dy;
    keepInPlace();
    draw();
  }

  // Screen position to frame units.
  function toFrame(event) {
    const box = canvas.getBoundingClientRect();
    return {
      x: ((event.clientX - box.left) / box.width) * FRAME,
      y: ((event.clientY - box.top) / box.height) * FRAME,
    };
  }

  function middleAndSpread() {
    const [a, b] = [...pointers.values()];
    return {
      x: (a.x + b.x) / 2,
      y: (a.y + b.y) / 2,
      spread: Math.hypot(a.x - b.x, a.y - b.y),
    };
  }

  function onPointerDown(event) {
    if (!source) {
      return;
    }
    canvas.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, toFrame(event));
  }

  function onPointerMove(event) {
    const before = pointers.get(event.pointerId);
    if (!before) {
      return;
    }
    const now = toFrame(event);
    if (pointers.size === 1) {
      pointers.set(event.pointerId, now);
      move(now.x - before.x, now.y - before.y);
    } else if (pointers.size === 2) {
      const old = middleAndSpread();
      pointers.set(event.pointerId, now);
      const next = middleAndSpread();
      move(next.x - old.x, next.y - old.y);
      if (old.spread > 0) {
        zoomTo((scale * next.spread) / old.spread, next.x, next.y);
      }
    }
  }

  function onKey(event) {
    const step = FRAME / 40;
    const moves = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    if (moves[event.key]) {
      move(...moves[event.key]);
    } else if (event.key === "+" || event.key === "=") {
      zoomTo(scale * 1.1);
    } else if (event.key === "-") {
      zoomTo(scale / 1.1);
    } else {
      return;
    }
    event.preventDefault();
  }

  return {
    /** Wires up the crop canvas and zoom slider. Call once. */
    setup(canvasElement, sliderElement) {
      canvas = canvasElement;
      slider = sliderElement;
      canvas.addEventListener("pointerdown", onPointerDown);
      canvas.addEventListener("pointermove", onPointerMove);
      for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
        canvas.addEventListener(type, event => pointers.delete(event.pointerId));
      }
      canvas.addEventListener("keydown", onKey);
      canvas.addEventListener(
        "wheel",
        event => {
          if (source) {
            event.preventDefault();
            const at = toFrame(event);
            zoomTo(scale * (event.deltaY < 0 ? 1.1 : 1 / 1.1), at.x, at.y);
          }
        },
        { passive: false }
      );
      slider.addEventListener("input", () => {
        if (source) {
          zoomTo(minScale * (maxScale / minScale) ** (slider.value / 1000));
        }
      });
    },

    /**
     * Loads a picture and fills the square with its middle.
     * Rejects when the file is not a picture this browser can read.
     * @returns {Promise<{small: boolean}>}
     */
    async load(file) {
      source = await decode(file);
      fill = backgroundFor(source);
      const cover = FRAME / Math.min(source.width, source.height);
      const contain = FRAME / Math.max(source.width, source.height);
      minScale = contain * MIN_SHARE;
      maxScale = cover * MAX_ZOOM;
      scale = cover;
      x = (FRAME - source.width * scale) / 2;
      y = (FRAME - source.height * scale) / 2;
      pointers.clear();
      zoomTo(cover);
      return { small: Math.max(source.width, source.height) < 192 };
    },

    /** The finished icon, ready to go into a web app manifest. */
    icon() {
      const size = AppinitTile.SIZE;
      const output = makeCanvas(size, size);
      const context = output.getContext("2d");
      context.fillStyle = fill;
      context.fillRect(0, 0, size, size);
      const crop = size * VISIBLE;
      paint(context, crop, (size - crop) / 2);
      return AppinitTile.encode(output);
    },
  };
})();
