// SPDX-License-Identifier: GPL-3.0-only
export class ProbeParent extends JSWindowActorParent {
  receiveMessage(message) {
    const browser = this.browsingContext.top.embedderElement;
    if (browser) {
      browser.appinitProbe = message.name === "loading" ? null : message.data;
    }
  }
}
