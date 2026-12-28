Sleep stages from pulse beats, movement and skin temperature.

`src/ported` and `data` are unchanged files from open_oura (`crates/oura-analysis`, 8 December 2026, MIT, see `../open_oura-LICENSE`). Only `src/lib.rs`, `src/ported/mod.rs` and `src/ported/sleepstaging/mod.rs` are written here. The model was trained by its author on simulated nights only.

`examples/stage.rs` runs the same code outside the page. The night in `test/protocol.mjs` was compared with it.

Rebuild `src/sleep.wasm` after a change:

    rustup target add wasm32-unknown-unknown
    cd third_party/sleep && cargo test --release && cargo build --release --target wasm32-unknown-unknown
    cp target/wasm32-unknown-unknown/release/sleep.wasm ../../src/sleep.wasm
