# Handoff: isochronous-vicuna

State on 1 January 2027: the full app is built in the Canyon design, with a demo that runs without a ring. A real Ring 4 (firmware 2.9.9) connects, pairs, takes the key, syncs and measures live pulse. **The first real nights are in**, but their log has not been checked yet, so everything about sleep is only checked against the simulated ring.

## Goal

Use an Oura Ring 4 without the Oura app, account or subscription. Own app, maximum privacy, no computer needed to run it.

## Decisions

| Decision | Why |
|---|---|
| Web app with Web Bluetooth, hosted on GitHub Pages | Works today on Android without building an APK. Web Bluetooth needs https. |
| One self-contained `index.html`, no libraries | One file to upload. A strict CSP can block all network access. |
| Protocol ported from open_oura (MIT) | It is documented and tested. Not written from guesses. |
| Own app, not a fork of OpenRing | Full control of UI and data. Do not copy `codeman27/open-ring`: no licence found. |
| Canyon design: one sentence about the day on cream, then five flowing metallic cards, each opening its own page | Chosen by the owner from 64 designs (number 62). Plum is sleep, terracotta pulse, gold steps, green variability, rose temperature, everywhere. No dials, no toy look. The sentence only says what the data shows. |
| No reset or firmware commands in the code | A bug must not be able to erase or break the ring. |

Target devices: Galaxy Tab S5e (Android 11) and an Android phone. Safari and Chrome on iPhone can only show the demo. The Bluefy browser (App Store) has Web Bluetooth and lists the ring, but no connection has worked yet; it needs the ring's existing key.
Possible later step: Angular + Capacitor APK, if background sync is needed. `src/core.js` has no UI code and can be reused.

## Files

| File | Content |
|---|---|
| `src/core.js` | Packets, login, history sync, decoding, nights, stages, steps, export file format. No DOM. |
| `src/sim.js` | Simulated ring that speaks the same bytes, and the demo scenarios (`SCENES`). Used by demo and tests. |
| `src/sleep.webp`, `pulse.webp`, `steps.webp`, `calm.webp`, `warm.webp` | The five materials, 1560×2000, embedded in the page. Covers, cards and chart bars are all cut from them. Keep them at least this large: at half the size they looked blocky on phones and tablets. |
| `src/motion.js` | All movement. `Flow` makes the materials move like liquid metal on the graphics chip (WebGL2); the rest are springs, rolling digits and arriving words. |
| `src/sleep.wasm` | The sleep model, open_oura's own program built from `third_party/sleep` (how to rebuild: its README). Packed into the page, which runs it in a worker, offline. |
| `src/app.js` | IndexedDB, Bluetooth link, screens, import and export. |
| `src/style.css`, `src/young-serif.woff2`, `src/gantari.woff2` | Canyon look and its typefaces (Latin subsets without diacritics). |
| `sw.js`, `manifest.webmanifest`, `icons/` | Installing and offline use. Not part of `index.html`. |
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

- IndexedDB `ring`, version 1: `meta` (key, bookmark, `pids`, `days`, `analysis`), `events` (raw bytes, never deleted), `anchors`, `nights`. The demo uses `ring-demo`, wiped on each load; it never opens `ring`.
- Raw bytes are kept, so new decoders work on old data without syncing again. Raise `ANALYSIS` in `src/app.js` when `analyse()` changes: stored nights are then worked out again on the next start.
- Skin temperature (`0x46`) comes all day, also from a table or a charger. `worn()` keeps it only near a measured pulse, or by its warmth on days without a daytime pulse. It is finger skin, never call it body temperature, and it cannot be asked for: only a sync brings the newest reading.
- The battery's course is the ring's own note `0x61` starting with `0x24`, plus the level read at each sync (`meta.power`, last 3000). `outlook()` works out the days left. The other `0x61` notes are not understood and not shown.
- Each night stores `lines`, its curves in steps of five minutes; each day stores `hours`, its steps by hour.
- `pid` is one ring set-up or one imported stretch. `pids` lists all of them; the screens merge them.
- Today fills exactly one screen: the sentence scales with the height and the five cards share the rest (`container-type:size` on `.b`, `cqh`). It must be a grid: Chrome measures `cqh` too early in a flex column. `ui.py fit` checks this on five screen sizes, with swipes, Sync on Today and chart labels.
- A swipe presses the arrows beside the date (`touchstart`/`touchend` on the window). Charts, inputs and the screen edges are left out.
- `S.day` is the day shown on Today and Sleep, null for the newest. Pulse for a past day is worked out from the raw records when it is opened (`pulseOf()`), so it also works on days without a night.
- **Times are shown on the clock of the place where they happened**, never converted to where the device is now. `meta.zones` is a log of where the device was (`{ t, zone }`, written at each sync and each time the app comes to the front; `you` marks a zone set by hand for one night). `makePlace()` reads it: a moment takes the last zone before it, a night takes the next one only when the app was opened there within three hours of waking. Each night stores its `zone`, and its `day` follows from it.
- For syncs before this log existed the zone comes from the last byte of `0x42` (half hours, shown as UTC+1). Not confirmed that a real ring keeps it; 0 counts as unknown. The row "Time zone" on Sleep puts a night right by hand.
- Use `clockText(t, zone)`, `place.day(t)`, `dayId(t, zone)` for anything from the past. Never `getHours()` or `toLocaleTimeString()`.
- Import accepts only the app's own export. The zone log is in it, as rows of type `zone`. A jump in ring time (reboot) starts a new `pid`, so times stay right. Importing twice adds nothing.
- `sw.js` loads the newest version first and uses the saved copy when offline or after 3 seconds. It only touches the app's own files.
- The log never holds the key, nonce, serial number or health values. Keep it that way.
- Repo and page are public: never commit ring keys, exports or screenshots with real data.

## Demo

- `#demo` or `#demo=<scenario>`; changing the address reloads the page. Entered and left in the Ring tab.
- The simulated ring syncs the last two weeks through the normal code. The rest of the year is worked out directly, which keeps the start short.
- A scenario is one entry in `SCENES`: a function from the day to bedtime, pulse, temperature and so on. All values are made up; never base one on real readings.

## Estimates

- **Sleep stages**: the ring does not send them. A night with nearly every heartbeat (`0x60`), movement (`0x72`) and skin temperature (`0x75`) goes through the sleep model. Its author trained it on simulated nights and compared it with Oura's app on 14 nights of one person (92.6% of 30 second steps the same). It is not checked against a sleep lab, so it is shown as "estimate" too. The connection log says how it went, for example `sleep model: done×1; too little movement×3`. All other nights, and browsers that cannot run the model, use the rule of thumb: `estimateStages()` scores 5 minute steps from pulse, variability and movement, compared with the same night.
- **Steps**: `stepsPerMinute()` turns the activity level (`0x50`) into a walking pace. Cycling or housework counts wrongly. Shown as "about". The first sync also switches on the ring's walking sensor (`0x0b`). It does **not** send a step count, only walking patterns (`0x7e` and `0x7f`), stored raw. What their columns mean is not public, so turning them into steps needs a walk with counted steps.
- **Oxygen**: open_oura's Gen 4 formula.
- **Early warning**: `signs()` compares skin temperature asleep, lowest pulse, breathing and variability with the median and spread of the last 42 days. It needs 14 nights, and 10 readings of a measure. Two measures off, or one far off two nights running, is "some signs"; three off with at least one far off is "strong signs". Only the direction of strain counts. These are our own limits, tried on made-up nights only: check them against real nights. Nothing is stored, it is worked out on each look. `meta.usual` holds what you marked: `sick` (`{ from, to }` in day ids, `to` null while it lasts) and `from` (start over). `apart()` keeps those nights out of `usual()` and `signs()`. It is not in the export. Keep the wording a hint, never a diagnosis.

## Not known until a real night is synced

1. Does the ring report bedtimes (`0x76`)? If not, the night is estimated from sleep samples (`0x6a`).
2. Which night records does firmware 2.9.9 send? The connection log lists the counts. Without `0x72` the sleep model cannot run.
3. Does a Ring 4 accept the walking sensor and send `0x7e` and `0x7f`? open_oura saw it on a Ring 5 only.
4. Are oxygen, breathing, skin temperature, stages and steps plausible?
5. Does the movement run smoothly on the Tab S5e? `Flow` draws 30 pictures a second (every one after a touch), lowers its quality when the device is slow, and then turns itself off and says so in the log ("movement: off"). It rests after 45 seconds without a touch and when hidden. Reduced motion turns all movement off.

## Next

1. First real night. Adjust from the connection log.
2. Walk 200 counted steps, sync, and work out the step count from the walking patterns.
3. A dark version for the evening, if wanted.
