# isochronous-vicuna

A web app for the Oura Ring 4 that talks to the ring directly over Bluetooth. No account, no cloud, no subscription. Everything is stored in the browser, and the page cannot send data anywhere. It only loads its own files.

Today, sleep, skin temperature by day and night, steps by hour, trends over a week, month and year, live pulse, how long the battery will last, an early warning when your body works harder than usual, export and import. It can be installed like an app and then opens offline.

Needs Chrome on Android (or desktop Chrome with Bluetooth). Safari and Chrome on iPhone have no Web Bluetooth; the demo works there too.

## Demo

Ring, Open demo: the whole app with made-up data, no ring needed. Seven scenarios: steady sleeper, short nights, sick days, hard training, patchy data, first day, new ring. Your own data stays untouched. [Open it directly](https://erikbaksay.github.io/isochronous-vicuna/#demo).

## Use

1. Open the page over https in Chrome. Turn on Bluetooth and Location.
2. Use a new or factory reset ring that is not set up in the Oura app.
3. Connect ring, save the key file, install the key.

The key file is the only way back into the ring without a factory reset. Never commit it.

Export now and then: clearing Chrome's data deletes the history, and Import brings it back from the exported file. The file holds the readings, not the key.

Tap **Sync** beside the date on Today to fetch the newest data. Tap the date on Today or Sleep to choose a day, step with the arrows, or swipe left and right. It shows that day's night, steps and pulse.

Sleep stages, time asleep, steps and oxygen are estimates.

## Develop

    python3 build.py          # joins src/ into index.html
    node test/protocol.mjs    # protocol tests, no browser needed
    python3 test/ui.py        # every screen in Chrome with a fake ring; `demo`, `fit`, `scenes`, `ring`, `travel`, `moves`, `model` or `walk` runs one part

Edit `src/`, never `index.html`. Add `#demo` to the address for the demo, `#demo=sick` for one scenario (ids in `SCENES`, `src/sim.js`). How it works: [docs/handoff.md](docs/handoff.md).

## Credits

Ring protocol ported from [open_oura](https://github.com/Th0rgal/open_oura), MIT, © 2026 Thomas Marchand. Typefaces [Young Serif](https://github.com/noirblancrouge/YoungSerif) and Gantari, SIL Open Font License. Licence texts in `third_party/`.

Not affiliated with Oura. Not a medical device.
