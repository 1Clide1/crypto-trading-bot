# Candle history

`server/engine/candles.ts` reads GeckoTerminal coin candles and Coinbase BTC and SOL candles. BTC and SOL are for comparison only. The app never trades them.

`server/candleLog.ts` runs it while the app is on: BTC and SOL once a day, and coins one page at a time, only when nothing else needs the source. Every page is saved at once, so a restart goes on where it was. Days come before hours and minutes, and each history is brought up to date after a week. The newest fifth of the six months goes to `blind.candles`, which the agents' login cannot read. GeckoTerminal allows about 10 questions a minute, so `server/engine/http.ts` keeps the whole app under that.

## What it does

- Asks for up to 183 days. Each size reports `from`, `to`, `reachedWantedFrom` and `stoppedBecause`, so a short history is visible.
- Only the deepest pool of a coin is read. What came before it was usually on the bonding curve, under $1M. A coin can also move its main pool later; that part is then missing.
- `checkSeries` drops bars that are missing, non-positive, inverted, in the future, or duplicated. It reports gaps and jumps. It does not fill a gap.
- `aggregateBars` builds a larger bar only when every smaller bar in that bucket is present. An incomplete bucket is reported, not treated as finished.
- `replayGap` walks bars after a trade opened. A stop wins if the stop and a target share a bar. If the bar opens beyond a level, the fill is the open. Missing bars are reported.
- Coinbase is asked every 0.5 seconds. After a refusal the app waits, and longer after each refusal in a row.

## Live check on 30 December 2026

One page per size, 12 second GeckoTerminal pacing.

| Coin                                                | Result                                                                                   |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| BONK `DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263` | 20 pools. Daily bars reached the 6-month window in one page: 183 bars.                   |
| `NotARealMint1111111111111111111111111111111`       | Missing. GeckoTerminal returned HTTP 404 for the pool list, and every size stayed empty. |
| BTC-USD on Coinbase                                 | One daily page returned. A 2-day window produced 2 bars.                                 |

Minute history for six months was not pulled live. At 1,000 bars a page and 12 seconds between calls, one coin's minute series is many pages. The unit tests cover paging, a 429 retry, a failed page, and abort, using saved samples.

## What stayed untested live

- A full 6-month minute, 15-minute and hour pull for a real coin.
- SOL on Coinbase.
- A failed coin that GeckoTerminal still lists with no usable candles. The missing-mint case above is the failure that was checked.
