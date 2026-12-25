# Handoff: isochronous-vicuna

State on 25 December 2026: version 1 is built and passes its tests against a **simulated** ring. It has **not** been tried on a real ring yet.

## Goal

Use an Oura Ring 4 without the Oura app, account or subscription. Own app, maximum privacy, no computer needed to run it.

## Decisions

| Decision | Why |
|---|---|
| Web app with Web Bluetooth, hosted on GitHub Pages | Works today on Android without building an APK. Web Bluetooth needs https. |
| One self-contained `index.html`, no libraries | One file to upload. A strict CSP can block all network access. |
| Protocol ported from open_oura (MIT) | It is documented and tested. Not written from guesses. |
| Own app, not a fork of OpenRing | Full control of UI and data. Do not copy `codeman27/open-ring`: no licence found. |
| No reset or firmware commands in the code | A bug must not be able to erase or break the ring. |

Target devices: Galaxy Tab S5e (Android 11) and an Android phone. An iPhone can only show the demo.
Possible later step: Angular + Capacitor APK, if background sync is needed. `src/core.js` has no UI code and can be reused.

## Files

| File | Content |
|---|---|
| `src/core.js` | Packets, login, history sync, decoding, night analysis. No DOM. |
| `src/sim.js` | Simulated ring that speaks the same bytes. Used by demo and tests. |
| `src/app.js` | IndexedDB, Bluetooth link, screens, dial chart. |
| `src/style.css` | Light and dark theme. |
| `build.py` | Joins the above into `index.html`. |
| `test/` | `protocol.mjs` uses known byte vectors from open_oura. `ui.py` runs the real page with a fake Bluetooth adapter. |

## Ring protocol in short

- Service `98ed0001-a541-11e4-b6a0-0002a5d5c51b`, write `…0002`, notify `…0003`. Packets are `tag, length, payload`, little-endian. Extended commands use tag `0x2f`.
- A factory reset ring accepts a new 16 byte key once (`0x24`, reply `0x25`). Each connection then logs in: get a 15 byte nonce, answer with AES-128 of it.
- The first secured access triggers Android pairing and may fail. The app retries up to 8 times without disconnecting, then reconnects.
- History: flush, request from a bookmark, repeat until nothing is left. Newer firmware uses the extended request; older firmware (2.6.7) falls back to batches of 255.
- A full batch of 255 can end between events with the same time. The bookmark then stays on that time and duplicates are ignored on save. Do not "simplify" this, it would lose data.
- Ring time is tenths of a second since boot. `time_sync` events (`0x42`) tie it to the clock, so every sync sets the clock first.
- Live heart rate must be requested again every 15 s. It is switched back to automatic on stop.
- Sensors are off after a key-only setup. The app turns on daytime HR (2), SpO2 (4) and resting HR (8).

## Data

- IndexedDB `ring`: `meta` (key, bookmark), `events` (raw bytes, never deleted), `anchors`, `nights`. The demo uses `ring-demo`, wiped on each load.
- Raw bytes are kept, so new decoders work on old data without syncing again.
- The log never holds the key, nonce, serial number or health values. Keep it that way.
- Repo and page are public: never commit ring keys, exports or screenshots with real data.

## Not known until a real ring is tried

1. Does the ring appear in Chrome's picker? Fallback: "Show all Bluetooth devices".
2. Does pairing succeed on Android 11?
3. Which event types does this firmware send? The log lists the counts after a sync.
4. Are SpO2, breathing and temperature plausible? SpO2 uses open_oura's Gen 4 formula and is an estimate.
5. Does the ring report bedtimes (`0x76`)? If not, the night is estimated from sleep samples (`0x6a`).

## Next

1. First real connection. Fix from the connection log.
2. Import of an exported CSV. Clearing Chrome's data currently loses the history.
3. Offline use: service worker and manifest.
4. Trends over weeks.
5. Sleep stages. Ring 4 does not send them, so they would be an estimate.
6. Steps from events `0x7e` and `0x7f`.
