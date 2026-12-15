# Unfinished features and limitations

1. **Windows installer not built here.** The sandbox is Linux with no MSVC/Windows toolchain. The Tauri Rust crate *compiles* (`cargo check`, Linux) and its tested core passes, but the `.exe/.msi` must be produced by `BUILD-WINDOWS.bat` or the GitHub Actions workflow. First Windows build is untested by me; expect to report any compile message.
2. **No live API calls were made** (DexScreener, GeckoTerminal, CoinGecko, DexPaprika, Telegram): the sandbox blocks them. Everything network-facing is tested against mock servers/simulated responses in the providers' documented shapes. Run `npm run verify-providers` and the in-app Telegram test.
3. **DexPion not implemented** — no public API documentation found. Disabled, cannot be enabled.
4. **Wallet / live trading: framework only.** Settings, limits, paper-default, explicit-enable, order-proposal display, per-order/daily/slippage checks and the emergency-disable switch exist and are tested, but **no signer exists** (no WalletConnect/Phantom link, no swap router), so no order can be signed or sent. A future signer must be added behind `src/js/trading/signer.js`; it never needs a seed phrase or private key.
5. **No historical-data replay with real market data** (no network). Three-candle behaviour was tested on synthetic series run through the real engine, including a candle-by-candle walk-forward.
6. **Token age** = oldest pool creation reported by the provider (no chain RPC for mint creation time).
7. **Candle freshness:** a provider may publish a closed candle late; the app retries twice at +60 s when exactly one candle is missing, otherwise treats it as "no trades". A confirmation can therefore be late by up to ~2 min (both timestamps are in the message).
8. App must be running to monitor; no tray/background service and no auto-start with Windows.
9. 4h on DexPaprika needs a key; 15m on DexPaprika needs a key.
10. No chart (deliberately; the signal card shows level, price and timestamps).
