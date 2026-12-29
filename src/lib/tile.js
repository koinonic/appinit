// SPDX-License-Identifier: GPL-3.0-only
// Turns a finished square canvas into a manifest icon. Used for every icon
// Appinit hands to Firefox.
"use strict";

var AppinitTile = {
  SIZE: 512,
  // Why the icon is stored 500 wide and 512 tall:
  // Firefox for Android resizes a manifest icon while decoding it, keeps that
  // bitmap in a cache, and throws the bitmap away after making a shortcut
  // (AdaptiveIconProcessor calls recycle()). The next shortcut from the same
  // icon then comes out blank. When the decoded width differs from the target
  // size, Firefox copies the bitmap first and the cached one survives. It also
  // stretches the copy back to a square, so nothing looks different.
  WIDTH: 500,
  JPEG_OVER: 300000, // Characters. Photos are far smaller as JPEG.

  encode(square) {
    const { SIZE, WIDTH, JPEG_OVER } = AppinitTile;
    const narrow = document.createElement("canvas");
    narrow.width = WIDTH;
    narrow.height = SIZE;
    const context = narrow.getContext("2d");
    context.imageSmoothingQuality = "high";
    context.drawImage(square, 0, 0, WIDTH, SIZE);

    let type = "image/png";
    let src = narrow.toDataURL(type);
    if (src.length > JPEG_OVER) {
      type = "image/jpeg";
      src = narrow.toDataURL(type, 0.92);
    }
    // "maskable": the icon fills the tile, so the phone cuts it to its own
    // icon shape instead of shrinking it onto a coloured plate.
    return { src, type, sizes: `${SIZE}x${SIZE}`, purpose: "maskable" };
  },
};
