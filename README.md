# Appinit

Put any website on your Android home screen as a shortcut that opens without Firefox's tab bar or address bar. Your other extensions (such as an ad blocker) keep working.

It looks like an app, but it is not one. No separate app is installed: the shortcut opens the website in Firefox with the bars hidden.

## Contents

* [Using it](#using-it)
* [Try it on your phone](#try-it-on-your-phone)
* [Limits](#limits)
* [Privacy](#privacy)
* [Contributing](#contributing)
* [Security](#security)

## Using it

1. Open the website in Firefox for Android.
2. Tap **⋮**, then **Extensions**, then **Appinit**.
3. Tap **Make it an app**, then **Allow**.
4. A card appears on the page. Tap **⋮**, then **Add app to Home screen** (it may be under **More**), then **Add**.

Step 4 cannot be automated: Firefox does not let any extension add home screen icons.

## Try it on your phone

You need a computer with Node.js and `adb` (Android platform tools).

1. On the phone, turn on **USB debugging** (Android developer options).
2. In Firefox, turn on **Remote debugging via USB** (in Settings).
3. Connect the phone and run `adb devices` to get its ID.
4. In this folder:

```
npm ci
npm run start:android -- --android-device=YOUR_DEVICE_ID
```

This is a temporary install: it lasts until Firefox closes. For a permanent install, Mozilla has to sign it.

If nothing is added after tapping **Add**, some phones need a "Home screen shortcuts" permission switched on for Firefox in Android's settings.

## Limits

* One shortcut per website address (`m.example.com` and `music.example.com` count as two).
* Only `https` websites.
* With **Desktop site** on, some websites may still show their phone layout.
* Appinit cannot open shortcuts in private browsing: Firefox for Android does not let extensions open private tabs.
* Going to another website inside a shortcut (for example to sign in) brings Firefox's bar back. This is a Firefox safety feature.
* The bottom navigation bar is black for dark sites and white for light ones.
* Pictures in formats Firefox cannot read (such as HEIC) need to be saved as JPG or PNG first.

## Privacy

Appinit collects, sends and sells no data about you. It has no server, account, analytics or ads.

### Stored on your device

In Firefox's storage for this extension:

* Per shortcut: address, name, colour, full screen and desktop site choices, and icon.
* Your own picture is processed on your device and never uploaded. Only the finished icon is kept.
* During setup, a temporary note (what you typed, your picture, and the page's address, title and icon details) in case Firefox closes the screen. It is deleted when you finish, next open Appinit from the menu, or Firefox next starts.
* While Firefox runs, which tabs are desktop site shortcuts.

Appinit does not work in private tabs, so nothing from private browsing is stored.

### What websites see

Your choices go to Firefox, not into web pages.

### Network requests

Only to websites you use Appinit with, never to its developer:

* Opening Appinit on a website reads its web app manifest as Firefox does (with your cookies if the page asks) and may download its icons.
* Typing a different address opens it once, with your cookies for that site, to see where it leads. For a different website, its page, manifest and icons are also downloaded.
* Using a shortcut makes Firefox ask the website for one extra file (manifest or start page), which Appinit swaps for your settings.
* Viewing your list may load icons again from the websites (or wherever they keep them).

### Permissions

Access to a website is requested only when you make a shortcut for it, and given back when you remove the last one. For a typed address, the request may include its `www.` and `m.` forms; only the one used is kept.

### Deleting your data

Remove a shortcut in Appinit, or uninstall Appinit to delete everything. Press and hold home screen icons to delete them.

## Contributing

Thank you for helping. Appinit is for people who are not comfortable with technology, so the simplest answer usually wins.

### Set up

```
npm ci
npm run lint
npm run build
```

The end-to-end test needs Firefox, geckodriver, OpenSSL, Python and a virtual display (`xvfb`):

```
pip install -r test/requirements.txt
FIREFOX=/path/to/firefox GECKODRIVER=/path/to/geckodriver xvfb-run -a npm test
```

Run it a second time with `SLOW=1`. That forces the case where Firefox reads the manifest before the saved shortcut has loaded.

### Rules that keep Appinit publishable

These follow Mozilla's [add-on policies](https://extensionworkshop.com/documentation/publish/add-on-policies/).

* No remote code, no minified or generated files. What is in `src/` is exactly what ships.
* No data collection, analytics or calls to a developer server.
* No new permission without a reason given in the pull request.
* Do not remove or weaken a website's security headers.
* Third-party files only as unmodified releases, with their source and licence listed in a `THIRD_PARTY_NOTICES.md`.
* Never build page content with `innerHTML` from website data. Use `textContent`.

### Style

Plain JavaScript, no build step. Keep wording on screen short and free of jargon. Keep the look plain: the phone's own font, one accent colour, light and dark. The colours are at the top of `src/popup/popup.css`.

### Pull requests

Say what changed and how you checked it. For screen changes, add a screenshot. Contributions are accepted under the GPL-3.0 licence of this project.

### What is where

| Path | What it is |
|---|---|
| `src/` | Exactly what ships, no build step |
| `src/background.js` | Saves shortcuts, switches the content script on per site |
| `src/content.js` | Supplies the web app manifest and shows the last step card |
| `src/desktop.js` | The page side of **Desktop site** |
| `src/inspect.js` | Reads the current page's name and icons |
| `src/lib/` | Manifest and icon logic |
| `src/popup/` | The screen you see, including the picture cropper |
| `test/` | End-to-end test in desktop Firefox with a copy of Android's manifest reading step |

## Security

Please do not report a security problem in a public issue. Use **Report a vulnerability** on the repository's Security tab (GitHub private vulnerability reporting).

Say which version you used, what you did and what happened. Only the latest released version is supported.
