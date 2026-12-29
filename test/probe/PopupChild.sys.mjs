// SPDX-License-Identifier: GPL-3.0-only
// Test only: lets the test read and tap the extension popup.
export class PopupChild extends JSWindowActorChild {
  receiveMessage({ name, data }) {
    const win = this.contentWindow;
    if (name === "eval") {
      const sandbox = Cu.Sandbox(win, { sandboxPrototype: win, wantXrays: true });
      return Cu.evalInSandbox(data, sandbox);
    }
    const element = win.document.querySelector(data);
    element.scrollIntoView();
    const r = element.getBoundingClientRect();
    for (const type of ["mousedown", "mouseup"]) {
      win.synthesizeMouseEvent(type, r.x + r.width / 2, r.y + r.height / 2, { button: 0, clickCount: 1 }, {});
    }
    return true;
  }
}
