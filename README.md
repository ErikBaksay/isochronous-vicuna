# isochronous-vicuna

A web app for the Oura Ring 4 that talks to the ring directly over Bluetooth. No account, no cloud, no subscription. Everything is stored in the browser, and the page blocks its own network access.

Needs Chrome on Android (or desktop Chrome with Bluetooth). iPhone browsers have no Web Bluetooth; there you can open the demo only.

## Use

1. Open the page over https in Chrome. Turn on Bluetooth and Location.
2. Use a new or factory reset ring that is not set up in the Oura app.
3. Connect ring, save the key file, install the key.

The key file is the only way back into the ring without a factory reset. Never commit it.

## Develop

    python3 build.py          # joins src/ into index.html
    node test/protocol.mjs    # protocol tests, no browser needed
    python3 test/ui.py        # full setup and sync in Chrome with a fake ring

Edit `src/`, never `index.html`. Add `#demo` to the address for made-up data. How it works: [docs/handoff.md](docs/handoff.md).

## Credits

Ring protocol ported from [open_oura](https://github.com/Th0rgal/open_oura), MIT, © 2026 Thomas Marchand. Licence text in `third_party/`.

Not affiliated with Oura. Not a medical device.
