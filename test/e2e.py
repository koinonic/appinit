# SPDX-License-Identifier: GPL-3.0-only
"""End to end test of Appinit in desktop Firefox with Android's manifest timing.

Needs: firefox, geckodriver, selenium, openssl, xvfb.
Run:   FIREFOX=/path/to/firefox GECKODRIVER=/path/to/geckodriver \\
       xvfb-run -a -s "-screen 0 1280x1024x24" python3 test/e2e.py
Add SLOW=1 to force the slow start path.
"""
import base64, http.server, json, os, pathlib, random, shutil, ssl, struct, subprocess, sys, tempfile, threading, time, zlib

from selenium import webdriver
from selenium.webdriver.common.by import By
from selenium.webdriver.firefox.options import Options
from selenium.webdriver.firefox.service import Service

ROOT = pathlib.Path(__file__).resolve().parent.parent
ADDON_ID = "{7c0e4a52-9d1b-4e8a-b6f3-2a5c8d917e40}"
WIDGET = "_7c0e4a52-9d1b-4e8a-b6f3-2a5c8d917e40_-browser-action"
SHOTS = pathlib.Path(os.environ.get("SHOTS", tempfile.mkdtemp()))
HOSTS = ["full.test", "bare.test", "strict.test", "strictbare.test", "letter.test", "picture.test", "tube.test", "clear.test",
         "moved.test", "m.desk.test", "www.desk.test", "short.test", "www.short.test", "away.test"]
# A phone, so that "Desktop site" has something to change.
PHONE = "Mozilla/5.0 (Android 14; Mobile; rv:140.0) Gecko/140.0 Firefox/140.0"
SEEN = []  # (host, user agent) of every page the sites were asked for.


def png(size, rgb):
    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data))
    rows = (b"\0" + bytes(rgb) * size) * size
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b""))


def picture_png(width, height, pixel):
    """A PNG whose pixel at (x, y) is pixel(x, y)."""
    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data))
    rows = b"".join(b"\0" + bytes(c for x in range(width) for c in pixel(x, y)) for y in range(height))
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b""))


PICTURES = pathlib.Path(tempfile.mkdtemp())
RED, GREEN, BLUE = (220, 30, 30), (30, 180, 60), (30, 60, 220)
# Wide, so that a crop is needed: red, green and blue thirds.
(PICTURES / "wide.png").write_bytes(picture_png(900, 300, lambda x, y: (RED, GREEN, BLUE)[x // 300]))
(PICTURES / "tiny.png").write_bytes(picture_png(40, 40, lambda x, y: BLUE))
noise = random.Random(1)
(PICTURES / "photo.png").write_bytes(picture_png(1100, 700, lambda x, y: tuple(noise.randbytes(3))))
(PICTURES / "not-a-picture.png").write_bytes(b"this is not a picture")


def logo_png(size, share, white):
    """A wide red "play" logo, on a white square or on nothing."""
    width, height = size * share, size * share * 0.7

    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data))

    def pixel(x, y):
        u, v = x + 0.5 - size / 2, y + 0.5 - size / 2
        if -height * 0.22 <= u <= height * 0.28 and abs(v) <= (height * 0.28 - u) * 0.55:
            return (255, 255, 255, 255)
        if abs(u) <= width / 2 and abs(v) <= height / 2:
            return (255, 0, 0, 255)
        return (255, 255, 255, 255) if white else (0, 0, 0, 0)

    rows = b"".join(b"\0" + bytes(c for x in range(size) for c in pixel(x, y)) for y in range(size))
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b""))


def manifest(display, **extra):
    return json.dumps({
        "name": "Full Site Application", "short_name": "Full", "start_url": "/?src=pwa",
        "display": display, "theme_color": "#ff0000", "background_color": "#ffffff",
        "icons": [{"src": "i192.png", "sizes": "192x192", "type": "image/png"},
                  {"src": "i512.png", "sizes": "512x512", "type": "image/png", "purpose": "maskable"}],
        **extra}).encode()


class Site(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        host = self.headers["Host"].split(":")[0]
        path = self.path.split("?")[0]
        head, body, kind, status = "", None, "text/html; charset=utf-8", 200
        if path == "/":
            agent = self.headers["User-Agent"]
            SEEN.append((host, agent))
        # A bare address that sends on to "www.", and one that leaves the website.
        if host in ("short.test", "away.test") and path != "/sw.js":
            self.send_response(301)
            where = "www.short.test" if host == "short.test" else "moved.test"
            self.send_header("Location", f"https://{where}:{self.server.server_port}{self.path}")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if path == "/view" and "id=1" in self.path:
            body = b"<!doctype html><title>view</title><h1>only with its number</h1>"
        # Like YouTube: each version sends the other kind of device away.
        if path == "/" and host.endswith(".desk.test") and host.startswith("m.") != ("Mobile" in agent):
            self.send_response(302)
            other = "www" if host.startswith("m.") else "m"
            self.send_header("Location", f"https://{other}.desk.test:{self.server.server_port}/")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if path == "/sw.js" and host.endswith(".desk.test"):
            # A service worker that passes pages on, as many big sites have.
            body = (b"onactivate = () => clients.claim();"
                    b"onfetch = e => e.respondWith(fetch(e.request));")
            kind = "text/javascript"
        if path == "/" and host.endswith(".desk.test"):
            head = ("<link rel=apple-touch-icon sizes=180x180 href=/touch.png><script>"
                    "navigator.serviceWorker.register('/sw.js');"
                    "onload = () => document.documentElement.dataset.seen = navigator.userAgent"
                    "</script>")
        if path in ("/", "/other"):
            if host == "full.test":
                head = '<link rel="manifest" href="/app.webmanifest">'
            elif host == "strict.test":
                head = '<link rel="manifest" href="/app.webmanifest">'
            elif host == "bare.test":
                head = '<link rel="apple-touch-icon" sizes="180x180" href="/touch.png">'
            elif host == "strictbare.test":
                head = '<link rel="icon" href="/big.png">'
            elif host == "tube.test":
                head = ('<link rel="apple-touch-icon" sizes="180x180" href="/white.png">'
                        '<link rel="icon" sizes="144x144" href="/logo.png">')
            elif host == "clear.test":
                head = '<link rel="icon" sizes="144x144" href="/logo.png">'
            elif host == "moved.test":
                head = '<link rel="apple-touch-icon" sizes="180x180" href="/touch.png">'
            body = (f"<!doctype html><html><head><meta charset=utf-8><meta name=viewport "
                    f"content='width=device-width'><title>{host} title</title>{head}</head>"
                    f"<body><h1>{host}</h1></body></html>").encode()
        elif path == "/app.webmanifest" and host in ("full.test", "strict.test"):
            body = manifest("standalone" if host == "full.test" else "browser")
            kind = "application/manifest+json"
        elif path in ("/i192.png", "/i512.png", "/big.png", "/touch.png") and host != "letter.test":
            size = {"/i192.png": 192, "/i512.png": 512, "/big.png": 512, "/touch.png": 180}[path]
            body, kind = png(size, (200, 40, 40)), "image/png"
        elif path == "/white.png" and host == "tube.test":
            body, kind = logo_png(180, 0.45, True), "image/png"
        elif path == "/logo.png" and host in ("tube.test", "clear.test"):
            body, kind = logo_png(144, 0.9, False), "image/png"
        if body is None:
            body, kind, status = b"not found", "text/plain", 404
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        if host.startswith("strict"):
            self.send_header("Content-Security-Policy", "default-src 'self'")
        self.end_headers()
        self.wfile.write(body)


def serve():
    folder = pathlib.Path(tempfile.mkdtemp())
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2",
                    "-subj", "/CN=test", "-addext", "subjectAltName=" + ",".join("DNS:" + h for h in HOSTS),
                    "-keyout", folder / "k.pem", "-out", folder / "c.pem"], check=True, capture_output=True)
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Site)
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(folder / "c.pem", folder / "k.pem")
    server.socket = context.wrap_socket(server.socket, server_side=True)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server.server_address[1]


PORT = serve()
url = lambda host, path="/": f"https://{host}:{PORT}{path}"

os.environ["MOZ_DISABLE_CONTENT_SANDBOX"] = "1"  # lets the test actor load from this folder
options = Options()
options.binary_location = os.environ.get("FIREFOX", "firefox")
options.accept_insecure_certs = True
SERVICE_ARGS = ["--allow-system-access"]
options.set_preference("network.dns.localDomains", ",".join(HOSTS))
options.set_preference("extensions.webextOptionalPermissionPrompts", False)
options.set_preference("network.proxy.type", 0)
options.set_preference("general.useragent.override", PHONE)
driver = webdriver.Firefox(options=options, service=Service(os.environ.get("GECKODRIVER", "geckodriver"), service_args=SERVICE_ARGS))
driver.set_window_size(420, 860)


def chrome(script, *args):
    with driver.context("chrome"):
        return driver.execute_async_script(
            "const done = arguments[arguments.length - 1]; const args = [...arguments].slice(0, -1);"
            "(async () => {" + script + "})().then(v => done({ok: v}), e => done({err: String(e) + e.stack}));",
            *args)


def run(script, *args):
    result = chrome(script, *args)
    if "err" in result:
        raise RuntimeError(result["err"])
    return result.get("ok")


def wait(check, what, seconds=15):
    end = time.time() + seconds
    while time.time() < end:
        value = check()
        if value:
            return value
        time.sleep(0.2)
    raise AssertionError("timed out: " + what)


failures = []


def expect(condition, label):
    print(("PASS  " if condition else "FAIL  ") + label)
    if not condition:
        failures.append(label)


run("""
  Services.io.getProtocolHandler("resource").QueryInterface(Ci.nsIResProtocolHandler).setSubstitution("appinitprobe",
      Services.io.newFileURI(new FileUtils.File(args[0])));
  ChromeUtils.registerWindowActor("Probe", {
    parent: { esModuleURI: "resource://appinitprobe/ProbeParent.sys.mjs" },
    child: { esModuleURI: "resource://appinitprobe/ProbeChild.sys.mjs", events: { DOMContentLoaded: {} } },
  });
  ChromeUtils.registerWindowActor("Popup", {
    parent: { esModuleURI: "resource://appinitprobe/PopupParent.sys.mjs" },
    child: { esModuleURI: "resource://appinitprobe/PopupChild.sys.mjs" },
    matches: ["moz-extension://*/*"],
  });
""", str(ROOT / "test" / "probe"))
# SLOW=1 delays the content script's settings, so Firefox always reads first.
EXTENSION = ROOT / "src"
if os.environ.get("SLOW"):
    EXTENSION = pathlib.Path(shutil.copytree(EXTENSION, pathlib.Path(tempfile.mkdtemp()) / "ext"))
    script = (EXTENSION / "content.js").read_text()
    needle = 'browser.storage.local.get("apps").then('
    assert needle in script
    (EXTENSION / "content.js").write_text(script.replace(needle,
        'new Promise(r => setTimeout(r, 1500)).then(() => browser.storage.local.get("apps")).then('))
driver.install_addon(str(EXTENSION), temporary=True)
run("CustomizableUI.addWidgetToArea(args[0], 'nav-bar');", WIDGET)

probe = lambda: run("return gBrowser.selectedBrowser.appinitProbe || null;")


def popup_send(name, data):
    return run("""
      const b = document.querySelector("browser.webextension-popup-browser");
      if (!b?.browsingContext?.currentWindowGlobal) return null;
      try {
        return await b.browsingContext.currentWindowGlobal.getActor("Popup").sendQuery(args[0], args[1]);
      } catch (e) {
        if (args[0] === "eval" && /about:blank|not available|destroyed/i.test(String(e))) return null;
        throw e;
      }
    """, name, data)


def popup_eval(expression):
    return popup_send("eval", expression)


def open_popup():
    run("""
      const node = document.getElementById(args[0]);
      (node.querySelector(".unified-extensions-item-action-button") || node).click();
    """, WIDGET)
    wait(lambda: popup_eval("document.readyState === 'complete' && !!document.body && "
                            "[...document.querySelectorAll('#form,#current,#empty')].some(e => !e.hidden)"),
         "popup ready")


def popup_click(selector):
    """A real (trusted) tap, which permissions.request needs."""
    popup_send("click", selector)


def shot_popup(name):
    time.sleep(0.6)
    width, height = popup_eval("[innerWidth, document.body.scrollHeight]")
    data = run("""
      const b = document.querySelector("browser.webextension-popup-browser");
      const bitmap = await b.browsingContext.currentWindowGlobal.drawSnapshot(
        new DOMRect(0, 0, args[0], args[1]), 2, "white");
      const canvas = document.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
      canvas.width = bitmap.width; canvas.height = bitmap.height;
      canvas.getContext("2d").drawImage(bitmap, 0, 0);
      return canvas.toDataURL();
    """, width, height)
    (SHOTS / f"{name}.png").write_bytes(base64.b64decode(data.split(",")[1]))


def close_popup():
    run("document.querySelector('browser.webextension-popup-browser')?.closest('panel')?.hidePopup();")
    time.sleep(0.5)


def installable(m):
    """Fenix: secure page, display other than browser, a name, a >=192px any/maskable icon."""
    return (bool(m) and m.get("display") != "browser" and bool(m.get("name") or m.get("short_name"))
            and any(int(size.split("x")[0]) >= 192 for icon in m.get("icons", [])
                    for size in icon.get("sizes", []) if size != "any"))


def decode(src):
    """Size of an icon, its corner and middle colours, and how much of it is red."""
    return driver.execute_async_script("""
      const done = arguments[arguments.length - 1];
      const image = new Image();
      image.onload = () => {
        const w = image.width, h = image.height;
        const c = document.createElement("canvas");
        c.width = w; c.height = h;
        const x = c.getContext("2d");
        x.drawImage(image, 0, 0);
        const data = x.getImageData(0, 0, w, h).data;
        let left = w, right = 0, seeThrough = 0;
        for (let i = 0; i < data.length; i += 4) {
          if (data[i + 3] < 250) seeThrough++;
          if (data[i] > 180 && data[i + 1] < 90 && data[i + 2] < 90) {
            left = Math.min(left, (i / 4) % w); right = Math.max(right, (i / 4) % w);
          }
        }
        done({ size: [w, h], seeThrough, red: Math.max(0, right - left) / w,
               corner: [...data.slice(0, 3)] });
      };
      image.src = arguments[0];
    """, src)


def near_red(colour):
    return all(abs(a - b) < 12 for a, b in zip(colour, (200, 40, 40)))


def survives_firefox(width, height):
    """Firefox for Android loses a cached icon it did not have to resize. It
    decodes to a longest side of `target` pixels and resizes if the width differs."""
    return all(round(width * min(target / max(width, height), 2)) != target for target in range(32, 1025))


def cards():
    return driver.execute_script("return document.querySelectorAll(':root > div').length")


def add(host, name=None):
    driver.get(url(host))
    wait(probe, host + " first load")
    before = probe()["manifest"]
    open_popup()
    if host == "full.test":
        shot_popup("popup-add")
    if name:
        popup_eval(f"document.getElementById('name').value = {json.dumps(name)}")
    wait(lambda: popup_eval("!document.getElementById('preview-art').classList.contains('loading')"), "preview")
    previews[host] = popup_eval("document.getElementById('preview-image').src")
    run("gBrowser.selectedBrowser.appinitProbe = null;")
    popup_click("#submit")
    wait(lambda: (probe() or {}).get("manifest", {}) and probe()["manifest"].get("theme_color", "").startswith("#000000"),
         host + " app manifest", 20)
    close_popup()
    return before, probe()["manifest"]


previews = {}

try:
    before, after = add("full.test", "My Full")
    expect(before["theme_color"].lower().startswith("#ff0000"), "site manifest is the original before adding")
    expect(after["name"] == "My Full", "chosen name is used")
    expect(after["theme_color"].lower().startswith("#000000"), "status bar is black")
    expect(after["background_color"].lower().startswith("#ffffff"), "site background colour is kept")
    expect(after["start_url"] == url("full.test", "/?src=pwa"), "site start page is used")
    expect(after["scope"] == url("full.test"), "scope covers the whole site")
    icon = after["icons"][0]
    drawn = decode(icon["src"])
    expect(len(after["icons"]) == 1 and near_red(drawn["corner"]) and "maskable" in icon["purpose"],
           "the site's maskable icon is used as it is")
    expect(drawn["size"] == [500, 512] and survives_firefox(*drawn["size"]) and not survives_firefox(512, 512),
           "icon shape makes Firefox keep its cached copy")
    expect(installable(after), "Firefox would offer 'Add app' (full.test)")
    wait(lambda: cards() == 1, "last step card")
    shown = time.time()
    time.sleep(0.5)
    driver.save_screenshot(str(SHOTS / "last-step.png"))
    time.sleep(max(0, 17 - (time.time() - shown)))
    expect(cards() == 1, "the card is still there after 17 seconds")
    wait(lambda: cards() == 0, "card gone", 6)
    expect(True, "the card goes away by itself after 20 seconds")
    driver.refresh()
    time.sleep(3)
    expect(cards() == 0, "and does not come back on the next load")

    # A logo on a white square, like YouTube's, becomes a clean tile.
    for host, label in (("tube.test", "logo on a white square"), ("clear.test", "see-through logo")):
        _, after = add(host)
        src = after["icons"][0]["src"]
        expect(previews[host] == src, f"preview before allowing matches the finished icon ({label})")
        driver.get(url("full.test"))
        drawn = decode(src)
        (SHOTS / f"{host}-icon.png").write_bytes(base64.b64decode(src.split(",")[1]))
        expect(drawn["corner"] == [255, 255, 255] and drawn["seeThrough"] == 0 and 0.55 < drawn["red"] < 0.8
               and drawn["size"] == [500, 512], f"big logo on one plain tile, red {drawn['red']:.2f} ({label})")

    for host, label in (("bare.test", "no manifest"), ("strict.test", "strict security + manifest"),
                        ("strictbare.test", "strict security, no manifest"), ("letter.test", "no icons at all")):
        _, after = add(host)
        expect(installable(after), f"Firefox would offer 'Add app' ({label})")
        expect(after["theme_color"].lower().startswith("#000000") and after["start_url"].startswith(url(host)),
               f"black status bar and right start page ({label})")
        if host == "bare.test":
            expect(after["icons"][0]["src"].startswith("data:image/png"), "small touch icon is redrawn large")
        if host == "letter.test":
            expect(after["icons"][0]["src"].startswith("data:image/png"), "letter tile is used")

    # The manifest must be right on every later load, not only the first.
    for host in ("full.test", "bare.test", "strict.test"):
        # A strict site may need one self-repairing load before it settles.
        driver.get(url(host))
        wait(lambda: ((probe() or {}).get("manifest") or {}).get("theme_color", "").startswith("#000000"),
             host + " settled")
        good = 0
        for _ in range(20):
            run("gBrowser.selectedBrowser.appinitProbe = null;")
            driver.get(url(host))
            result = wait(probe, host + " reload")
            good += bool(result["manifest"]) and result["manifest"]["theme_color"].lower().startswith("#000000")
        expect(good == 20, f"manifest in place in time on {good}/20 reloads ({host})")

    # A picture of the user's own.
    site_handle = driver.current_window_handle

    def open_picture_tab(tap):
        before = set(driver.window_handles)
        popup_click(tap)
        handle = wait(lambda: set(driver.window_handles) - before, "picture tab").pop()
        driver.switch_to.window(handle)
        wait(lambda: js("return document.getElementById('cropper')?.hidden === false"), "cropper")
        return handle

    def js(script, *args):
        return driver.execute_script(script, *args)

    def find(selector):
        return driver.find_element(By.CSS_SELECTOR, selector)

    def choose(name):
        find("#file").send_keys(str(PICTURES / name))

    def pixels(*points):
        """Size and type of the chosen icon, and its colours at the given shares of it."""
        return driver.execute_async_script("""
          const done = arguments[arguments.length - 1];
          const icon = AppinitCropper.icon();
          const image = new Image();
          image.onload = () => {
            const c = document.createElement("canvas");
            c.width = image.width; c.height = image.height;
            const x = c.getContext("2d");
            x.drawImage(image, 0, 0);
            done({ size: [image.width, image.height], type: icon.type, length: icon.src.length,
                   colors: arguments_[0].map(([px, py]) =>
                     [...x.getImageData(px * (c.width - 1), py * (c.height - 1), 1, 1).data].slice(0, 3)) });
          };
          image.src = icon.src;
        """.replace("arguments_[0]", json.dumps(points)))

    near = lambda a, b: all(abs(x - y) < 12 for x, y in zip(a, b))

    def key(name, times=1):
        js("for (let i = 0; i < arguments[1]; i++) document.getElementById('crop-canvas')"
           ".dispatchEvent(new KeyboardEvent('keydown', {key: arguments[0], bubbles: true}))", name, times)

    driver.get(url("picture.test"))
    wait(probe, "picture.test first load")
    open_popup()
    popup_eval("document.getElementById('name').value = 'Mine'; document.getElementById('color').value = '#223344'")
    editor = open_picture_tab("#picture")
    expect(js("return document.getElementById('crop-area').hidden"), "picture tab asks for a picture first")
    driver.save_screenshot(str(SHOTS / "picture-choose.png"))

    choose("not-a-picture.png")
    wait(lambda: "can’t open" in js("return document.getElementById('status').textContent"), "bad file")
    expect(js("return document.getElementById('crop-area').hidden"), "a broken file gives a plain message")

    choose("tiny.png")
    wait(lambda: not js("return document.getElementById('crop-area').hidden"), "tiny picture")
    expect("small" in js("return document.getElementById('crop-help').textContent"), "tiny picture gets a warning")
    expect(pixels((0.5, 0.5))["size"] == [500, 512], "tiny picture is resized")

    choose("photo.png")
    wait(lambda: "Drag" in js("return document.getElementById('crop-help').textContent"), "photo")
    photo = pixels((0.5, 0.5))
    expect(photo["type"] == "image/jpeg" and photo["size"] == [500, 512], "a big photo is stored as a JPEG")

    choose("wide.png")
    time.sleep(0.8)
    middle = pixels((0.5, 0.5), (0.1, 0.5))
    expect(near(middle["colors"][0], GREEN), "a wide picture starts on its middle")
    key("ArrowRight", 60)
    expect(near(pixels((0.5, 0.5))["colors"][0], RED), "the picture can be moved")
    key("ArrowLeft", 200)
    expect(near(pixels((0.5, 0.5))["colors"][0], BLUE), "moving stops at the edge of the picture")
    key("-", 40)
    whole = pixels((0.5, 0.5), (0.25, 0.5), (0.75, 0.5))["colors"]
    expect(near(whole[0], GREEN) and near(whole[1], RED) and near(whole[2], BLUE), "zooming out shows the whole picture")
    js("const z = document.getElementById('zoom'); z.value = 1000; z.dispatchEvent(new Event('input'))")
    expect(near(pixels((0.15, 0.5))["colors"][0], GREEN), "the zoom slider zooms in")

    # Drag with a finger or mouse.
    js("const z = document.getElementById('zoom'); z.value = 0; z.dispatchEvent(new Event('input'))")
    choose("wide.png")
    time.sleep(0.8)
    from selenium.webdriver.common.action_chains import ActionChains
    stage = find("#crop-canvas")
    # From near the left edge to near the right one, whatever size the square is.
    reach = int(stage.rect["width"] * 0.4)
    (ActionChains(driver).move_to_element_with_offset(stage, -reach, 0).click_and_hold()
        .move_by_offset(reach, 0).move_by_offset(reach, 0).release().perform())
    expect(near(pixels((0.5, 0.5))["colors"][0], RED), "dragging moves the picture")
    driver.save_screenshot(str(SHOTS / "picture-crop.png"))

    find("#use-picture").click()
    wait(lambda: not js("return document.getElementById('form').hidden"), "back to the form")
    expect(js("return document.getElementById('name').value") == "Mine", "the form keeps what was typed")
    expect(js("return document.getElementById('preview-image').src.startsWith('data:image/')"), "preview shows the picture")
    driver.save_screenshot(str(SHOTS / "picture-form.png"))
    driver.switch_to.window(site_handle)
    run("gBrowser.selectedBrowser.appinitProbe = null;")
    driver.switch_to.window(editor)
    find("#submit").click()
    wait(lambda: editor not in driver.window_handles, "picture tab closes")
    driver.switch_to.window(site_handle)
    wait(lambda: ((probe() or {}).get("manifest") or {}).get("theme_color", "").startswith("#223344"), "app with picture", 20)
    own = probe()["manifest"]
    expect(own["name"] == "Mine" and len(own["icons"]) == 1 and own["icons"][0]["src"].startswith("data:image/")
           and "maskable" in own["icons"][0]["purpose"], "Firefox gets the user's picture as the app icon")
    expect(installable(own), "Firefox would offer 'Add app' (own picture)")
    seen_by_site = driver.execute_async_script("""
      const done = arguments[arguments.length - 1];
      Promise.all(['default', 'force-cache'].map(cache => fetch(location.href, {cache}).then(r => r.text())))
        .then(texts => done(document.documentElement.outerHTML + texts.join('')));
    """)
    expect("Mine" not in seen_by_site and "data:" not in seen_by_site and "#223344" not in seen_by_site,
           "the website cannot read the app's name, picture or colour")

    # Go back to the website's picture.
    driver.get(url("picture.test"))
    wait(probe, "picture.test")
    open_popup()
    popup_eval("[...document.querySelectorAll('#list li')].find(l => l.textContent.includes('Mine'))"
               ".querySelectorAll('button')[1].click()")
    shot_popup("popup-edit-picture")
    popup_eval("document.getElementById('picture-reset').click()")
    popup_click("#submit")
    wait(lambda: "Saved" in popup_eval("document.getElementById('status').textContent"), "saved")
    close_popup()
    run("gBrowser.selectedBrowser.appinitProbe = null;")
    driver.refresh()
    reset = wait(probe, "reset")["manifest"]
    expect(reset["icons"][0]["src"] != own["icons"][0]["src"], "the website's picture can be restored")

    # Changing the picture of an existing app.
    open_popup()
    popup_eval("[...document.querySelectorAll('#list li')].find(l => l.textContent.includes('Mine'))"
               ".querySelectorAll('button')[1].click()")
    editor = open_picture_tab("#picture")
    choose("wide.png")
    wait(lambda: not js("return document.getElementById('crop-area').hidden"), "picture for existing app")
    find("#use-picture").click()
    find("#submit").click()
    wait(lambda: "Saved" in js("return document.getElementById('status').textContent"), "saved in tab")
    expect(js("return document.getElementById('form').hidden && !document.getElementById('apps').hidden"),
           "after saving, the tab shows the app list")
    driver.close()
    driver.switch_to.window(site_handle)
    run("gBrowser.selectedBrowser.appinitProbe = null;")
    driver.refresh()
    changed = wait(probe, "changed")["manifest"]
    expect(changed["icons"][0]["src"].startswith("data:image/") and "maskable" in changed["icons"][0]["purpose"],
           "an existing app gets the new picture")

    # A letter tile follows the name.
    def app_row(name, action):
        popup_eval(f"[...document.querySelectorAll('#list li')].find(l => l.textContent.includes('{name}'))"
                   f".querySelector('button[aria-label^=\\'{action}\\']').click()")

    def icon_on_site(host):
        run("gBrowser.selectedBrowser.appinitProbe = null;")
        driver.get(url(host))
        return wait(probe, host)["manifest"]

    old_tile = icon_on_site("letter.test")["icons"][0]["src"]
    open_popup()
    app_row("Letter", "Edit")
    popup_eval("document.getElementById('name').value = 'Zed'")
    popup_click("#submit")
    wait(lambda: "Saved" in popup_eval("document.getElementById('status').textContent"), "saved")
    close_popup()
    expect(icon_on_site("letter.test")["icons"][0]["src"] != old_tile, "renaming redraws the letter tile")

    # Access taken away in Firefox's settings can be given back.
    run("""
      const { ExtensionPermissions } = ChromeUtils.importESModule("resource://gre/modules/ExtensionPermissions.sys.mjs");
      await ExtensionPermissions.remove(args[0], { permissions: [], origins: ["https://letter.test/*"] },
        WebExtensionPolicy.getByID(args[0]).extension);
    """, ADDON_ID)
    icon_on_site("letter.test")
    open_popup()
    wait(lambda: popup_eval("document.getElementById('steps').textContent") == "Allow it again", "access notice")
    expect(True, "lost access is explained")
    run("gBrowser.selectedBrowser.appinitProbe = null;")
    popup_click("#steps")
    wait(lambda: ((probe() or {}).get("manifest") or {}).get("name") == "Zed", "app back", 20)
    expect(True, "allowing again brings the app back")
    close_popup()

    # ---- Advanced: the address and "Desktop site" ----------------------------

    def status():
        return popup_eval("document.getElementById('status').textContent")

    def edit(name, **fields):
        app_row(name, "Edit")
        popup_eval("document.getElementById('advanced').open = true")
        if "url" in fields:
            popup_eval(f"const f = document.getElementById('url'); f.value = {json.dumps(fields['url'])};"
                       "f.dispatchEvent(new Event('input'))")
        if fields.get("desktop"):
            popup_eval("document.getElementById('desktop').click()")

    def stored():
        return run("""
          const { ExtensionStorageIDB } = ChromeUtils.importESModule("resource://gre/modules/ExtensionStorageIDB.sys.mjs");
          const policy = WebExtensionPolicy.getByID(args[0]);
          const db = await ExtensionStorageIDB.open(ExtensionStorageIDB.getStoragePrincipal(policy.extension));
          return (await db.get("apps")).apps || {};
        """, ADDON_ID)

    def granted():
        return run("""
          const { ExtensionPermissions } = ChromeUtils.importESModule("resource://gre/modules/ExtensionPermissions.sys.mjs");
          return (await ExtensionPermissions.get(args[0])).origins;
        """, ADDON_ID)

    def submit_and_get_new_tab():
        before = set(driver.window_handles)
        popup_click("#submit")
        handle = wait(lambda: set(driver.window_handles) - before, "site opens").pop()
        driver.switch_to.window(handle)
        close_popup()
        return handle

    def app_window(address):
        """Opens an address the way the installed app's window does."""
        driver.switch_to.new_window("tab")
        run("gBrowser.selectedBrowser.browsingContext.displayMode = 'standalone';")
        del SEEN[:]
        driver.get(address)

    def page_agent():
        return driver.execute_script("return document.documentElement.dataset.seen || ''")

    main = driver.current_window_handle
    driver.get(url("bare.test"))
    wait(probe, "bare.test")
    open_popup()
    edit("Bare", url="http://bare.test")
    popup_click("#submit")
    wait(lambda: "won’t work" in status(), "bad address")
    expect(True, "an address that is not https is refused")
    popup_eval(f"const f = document.getElementById('url'); f.value = {json.dumps(url('strict.test'))};"
               "f.dispatchEvent(new Event('input'))")
    popup_click("#submit")
    wait(lambda: "already have an app" in status(), "taken address")
    expect(True, "an address another app has is refused")
    popup_eval(f"const f = document.getElementById('url'); f.value = {json.dumps(url('bare.test', '/other?a=1'))};"
               "f.dispatchEvent(new Event('input'))")
    submit_and_get_new_tab()
    moved = wait(lambda: (probe() or {}).get("manifest"), "new start page", 20)
    expect(moved["start_url"] == url("bare.test", "/other?a=1"), "another page of the same site can be opened")
    wait(lambda: cards() == 1, "card after address change")
    driver.save_screenshot(str(SHOTS / "last-step-again.png"))
    expect(stored()[url("bare.test", "")]["replaceIcon"], "the card says to delete the old icon")
    driver.close()
    driver.switch_to.window(main)

    open_popup()
    edit("Bare", url=url("moved.test"))
    expect(popup_eval("!document.getElementById('icon-note').hidden"), "a new website's icon is announced")
    shot_popup("popup-advanced")
    submit_and_get_new_tab()
    moved = wait(lambda: (probe() or {}).get("manifest"), "new website", 20)
    apps = stored()
    expect(moved["start_url"] == url("moved.test") and moved["name"] == "Bare"
           and url("moved.test", "") in apps and url("bare.test", "") not in apps,
           "an app can be moved to another website")
    expect(apps[url("moved.test", "")]["icons"][0]["src"].startswith("data:image/png")
           and not apps[url("moved.test", "")]["letter"], "with the new website's icon")
    expect("https://bare.test/*" not in granted() and "https://moved.test/*" in granted(),
           "and the old website's permission is given back")
    driver.close()
    driver.switch_to.window(main)

    # A typed address that sends the browser on, and one that goes elsewhere.
    # Not under SLOW: a read that beats the saved settings asks for the bare path.
    if not os.environ.get("SLOW"):
        driver.get(url("strictbare.test", "/view?id=1"))
        result = wait(lambda: (probe() or {}).get("manifest"), "page with a query")
        expect(result["theme_color"].lower().startswith("#000000"), "a page that needs its query still gives the app")

    driver.get(url("bare.test"))
    open_popup()
    edit("Bare", url=url("away.test"))
    popup_click("#submit")
    wait(lambda: "can’t be used" in (status() or ""), "address leaving the site", 20)
    apps = stored()
    expect(url("moved.test", "") in apps and url("away.test", "") not in apps and "https://away.test/*" not in granted(),
           "an address that leads to another website is refused and nothing changes")
    popup_eval(f"const f = document.getElementById('url'); f.value = {json.dumps(url('short.test', '/other'))};"
               "f.dispatchEvent(new Event('input'))")
    submit_and_get_new_tab()
    wait(lambda: ((probe() or {}).get("manifest") or {}).get("start_url") == url("www.short.test", "/other"),
         "followed to www", 25)
    wait(lambda: cards() == 1, "card after following")
    apps = stored()
    expect(url("www.short.test", "") in apps and url("moved.test", "") not in apps,
           "an address that sends you to www. is saved as that website")
    expect("https://www.short.test/*" in granted()
           and not {"https://short.test/*", "https://m.short.test/*", "https://moved.test/*"} & set(granted()),
           "only the permission the app needs is kept")
    driver.close()
    driver.switch_to.window(main)

    # Desktop site on an existing app: its old icon has no mark in its address.
    driver.get(url("full.test"))
    open_popup()
    edit("My Full", desktop=True)
    submit_and_get_new_tab()
    desktop = wait(lambda: (probe() or {}).get("manifest"), "desktop app", 20)
    expect(desktop["start_url"] == url("full.test", "/?src=pwa#appinit-desktop"), "desktop app start page")
    driver.close()
    driver.switch_to.window(main)
    app_window(url("full.test", "/?src=pwa"))
    wait(lambda: len(SEEN) >= 2 and "X11" in SEEN[-1][1], "old icon reloads as desktop")
    time.sleep(1.5)
    expect("Mobile" in SEEN[0][1] and len([a for _, a in SEEN if "X11" in a]) >= 1 and len(SEEN) <= 4,
           f"an old icon is loaded once more as a computer ({len(SEEN)} page requests)")
    driver.close()
    driver.switch_to.window(main)

    # Desktop site from the start, on a site that sends phones elsewhere.
    driver.get(url("m.desk.test"))
    wait(probe, "m.desk.test")
    expect(driver.current_url == url("m.desk.test"), "a phone gets the phone site")
    open_popup()
    popup_eval("document.getElementById('name').value = 'Desk'; document.getElementById('advanced').open = true;"
               "document.getElementById('desktop').click()")
    expect(popup_eval("document.getElementById('url').value") == url("www.desk.test"),
           "Desktop site swaps a phone address for the computer one")
    popup_eval("document.getElementById('desktop').click()")
    expect(popup_eval("document.getElementById('url').value") == url("m.desk.test"), "and swaps it back")
    popup_eval("document.getElementById('desktop').click()")
    del SEEN[:]
    popup_click("#submit")
    wait(lambda: ((probe() or {}).get("manifest") or {}).get("name") == "Desk", "desktop app set up", 20)
    close_popup()
    desk = probe()["manifest"]
    expect(desk["start_url"] == url("www.desk.test", "/#appinit-desktop") and installable(desk),
           "Firefox would offer 'Add app' (desktop site)")
    expect(driver.current_url == url("www.desk.test"), f"set up stays on the computer site ({driver.current_url})")
    wait(lambda: cards() == 1, "card on the desktop site")

    app_window(desk["start_url"])
    wait(lambda: page_agent(), "desktop app window")
    expect(driver.current_url == url("www.desk.test") and all("X11" in a for _, a in SEEN),
           f"the app asks the server for the computer site ({driver.current_url})")
    expect("X11" in page_agent() and "Mobile" not in page_agent(), "the page is told it is a computer")
    expect(driver.execute_script("return document.querySelector('meta[name=viewport]').content") == "width=1024",
           "and is laid out wide")
    time.sleep(1)
    driver.refresh()  # Now through the site's service worker.
    wait(lambda: page_agent(), "second load")
    expect(driver.current_url == url("www.desk.test") and "X11" in SEEN[-1][1],
           "still the computer site with a service worker in the way")
    time.sleep(2.5)  # Long enough for the app to report that it is open.
    driver.close()
    driver.switch_to.window(main)

    driver.switch_to.new_window("tab")
    driver.get(url("www.desk.test"))
    time.sleep(1)
    expect(driver.current_url == url("m.desk.test"), f"ordinary tabs still get the phone site ({driver.current_url})")
    driver.close()
    driver.switch_to.window(main)

    # Edit, then remove.
    driver.get(url("full.test"))
    open_popup()
    shot_popup("popup-list")
    popup_eval("[...document.querySelectorAll('#list li')].find(l => l.textContent.includes('My Full'))"
               ".querySelectorAll('button')[1].click()")
    popup_eval("document.getElementById('name').value = 'Renamed'; document.getElementById('color').value = '#112233'")
    shot_popup("popup-edit")
    popup_click("#submit")
    wait(lambda: "Saved" in popup_eval("document.getElementById('status').textContent"), "saved")
    close_popup()
    run("gBrowser.selectedBrowser.appinitProbe = null;")
    driver.refresh()
    edited = wait(probe, "edited")["manifest"]
    expect(edited["name"] == "Renamed" and edited["theme_color"].lower().startswith("#112233")
           and edited["start_url"] == url("full.test", "/?src=pwa#appinit-desktop"),
           "edit changes name and colour, keeps start page")

    open_popup()
    popup_eval("[...document.querySelectorAll('#list li')].find(l => l.textContent.includes('Renamed'))"
               ".querySelector('button.danger').click()")
    popup_eval("[...document.querySelectorAll('#list li')].find(l => l.textContent.includes('Renamed'))"
               ".querySelector('button.danger').click()")  # "Yes, remove"
    wait(lambda: "Removed" in popup_eval("document.getElementById('status').textContent"), "removed")
    close_popup()
    run("gBrowser.selectedBrowser.appinitProbe = null;")
    driver.get(url("full.test"))
    restored = wait(probe, "restored")["manifest"]
    expect(restored["theme_color"].lower().startswith("#ff0000"), "removing restores the site's own manifest")
    origins = run("""
      const { ExtensionPermissions } = ChromeUtils.importESModule("resource://gre/modules/ExtensionPermissions.sys.mjs");
      return (await ExtensionPermissions.get(args[0])).origins;
    """, ADDON_ID)
    expect("https://full.test/*" not in origins, "removing gives the site permission back")
finally:
    print("screenshots:", SHOTS)
    driver.quit()

sys.exit(1 if failures else 0)
