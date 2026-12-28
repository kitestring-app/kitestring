# Kitestring Site Blocker

A Chrome extension that follows Kitestring's timer. While a focus block runs, the
sites you choose show a quiet "can wait" page. They open again when the block ends,
in breaks and when you pause. Installing it is the opt-in: Kitestring works the same
without it.

## Install by hand

1. Download this repository ([ZIP](https://github.com/kitestring-app/kitestring/archive/refs/heads/main.zip))
   and unzip it somewhere you will keep it. Chrome loads the extension from that folder.
2. Open `chrome://extensions` and turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose the `extension` folder.
4. If the Kitestring web app is open, reload its tab once. The Mac app needs nothing.
5. Open the extension from the puzzle-piece menu, add a site such as `youtube.com`,
   and choose **Allow** when Chrome asks.

To update, replace the folder and press the reload arrow on `chrome://extensions`.

## How it behaves

- `youtube.com` covers `www.youtube.com`, `m.youtube.com` and every other subdomain.
- A tab already on a blocked site is covered when focus starts. Its button brings the
  same address back afterwards, but unsaved text in that page may be lost.
- Only page visits are blocked. A YouTube video playing inside Kitestring keeps playing.
- The web app reports changes directly. With sites on the list, the extension checks the Mac
  timer about every 30 seconds and on tab changes and page loads. Visits to a selected site
  get a fresh check. Other events within two seconds can share an answer. A page can appear
  briefly before the check finishes, and background checks may be delayed by the browser.
- With Hard mode on, a block can't be paused, so the sites stay blocked to the end.
  You can still remove a site from the list.
- It works in this Chrome profile only. Incognito windows need **Allow in Incognito**
  in the extension's details.
- A copy of the web app hosted on your own address needs that address added to
  `content_scripts` in `manifest.json`.

## Permissions

| Permission | Why |
| --- | --- |
| Each site you add (asked one at a time) | Redirect that site and cover its open tabs. Removed again with the site. |
| `127.0.0.1:4748` | Read the Mac app's timer on this computer. |
| Kitestring's own web addresses | Read when the running focus block ends. |
| `declarativeNetRequestWithHostAccess` | Chrome applies the block itself, only on sites you allowed. |
| `activeTab` | Offer "Block this site" for the tab you open the extension on. |
| `alarms`, `storage` | End the block on time and keep your list. |

The extension doesn't ask for browsing history. Opening the popup gives it temporary
access to the current tab's address so it can suggest a site. On the Kitestring web
addresses in the manifest it watches the focus timer attribute. The popup can check the
Mac timer even with an empty list. The request stays on this computer and contains
no site names or browsing addresses.

The site list stays in local extension storage. Timer state and active rules last for
the browser session. The blocked page keeps the return address in its URL after the
`#` sign. It can include private paths and query parameters, so avoid sharing that
address or a screenshot of it. The extension has no analytics.

## Publishing to the Chrome Web Store

Not done. It needs the owner's own developer account:

- [Register](https://developer.chrome.com/docs/webstore/register) with a developer email
  (it can't be changed later) and pay the one-time fee.
- Upload a ZIP of this folder without the `*.test.js` files.
- A listing: description, category, the 128px icon and at least one 1280×800 screenshot.
- [Privacy fields](https://developer.chrome.com/docs/webstore/cws-dashboard-privacy): the
  single purpose ("block chosen sites while a Kitestring focus block runs"), a reason for
  each permission (the table above), the data-use disclosure (none collected) and a link
  to a public privacy policy page.

## Tests

`npx vitest run extension` covers the rules and the service worker against a stand-in for
Chrome's APIs. It does not load the extension in a browser.
