/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */
// Test only. Copy of GeckoView's ContentDelegateChild manifest step (Firefox for Android):
// on DOMContentLoaded of the top window, wait for idle, then obtain the manifest.
const lazy = {};
// The module's address differs between Firefox versions.
ChromeUtils.defineLazyGetter(lazy, "ManifestObtainer", () => {
  for (const uri of [
    "moz-src:///dom/manifest/ManifestObtainer.sys.mjs",
    "resource://gre/modules/ManifestObtainer.sys.mjs",
  ]) {
    try {
      return ChromeUtils.importESModule(uri).ManifestObtainer;
    } catch {}
  }
  throw new Error("ManifestObtainer not found");
});

export class ProbeChild extends JSWindowActorChild {
  handleEvent(event) {
    if (event.type !== "DOMContentLoaded" || this.contentWindow !== this.contentWindow?.top) {
      return;
    }
    this.sendAsyncMessage("loading");
    this.contentWindow.requestIdleCallback(async () => {
      let manifest = null;
      let error = "";
      try {
        manifest = await lazy.ManifestObtainer.contentObtainManifest(this.contentWindow);
      } catch (e) {
        error = String(e);
      }
      this.sendAsyncMessage("manifest", { manifest, error });
    });
  }
}
