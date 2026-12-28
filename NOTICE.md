# Third-party notices

## Stockfish (engine analysis)

This app bundles the lite single-threaded WebAssembly build of
[Stockfish.js](https://github.com/nmrugg/stockfish.js) 17.1
(npm package `stockfish@17.1.0`, files
`stockfish-17.1-lite-single-03e3232.js` / `.wasm`), which is a port of the
[Stockfish](https://github.com/official-stockfish/Stockfish) chess engine.

- Stockfish.js: (c) 2025, Chess.com, LLC; based on Stockfish by T. Romstad,
  M. Costalba, J. Kiiski, G. Linscott and other contributors.
- NNUE network by Linmiao Xu (linrock):
  https://tests.stockfishchess.org/nns?network_name=nn-9067e33176e
- License: **GNU General Public License v3.0** — full text in
  [`LICENSE.stockfish`](LICENSE.stockfish). Source code is available from
  the Stockfish.js and Stockfish repositories linked above.

The engine is downloaded lazily, only when the user runs analysis, and runs
entirely in the browser in a Web Worker. No game data leaves the device.

## Other libraries

- [Chessground](https://github.com/lichess-org/chessground) (board UI) — GPL-3.0
- [chess.js](https://github.com/jhlywa/chess.js) (rules / PGN parsing) — BSD-2-Clause
