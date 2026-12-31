# Bundler scan

Checked on 30 December 2026. "Probably linked" is the right phrase: a shared transfer graph is not proof that one person controls the wallets.

## What the scan returns

`scanHoldings` in `server/engine/bundlers.ts` gives the share that linked wallets hold now, and each group with its number of wallets and its share. `scanLaunch` gives the share bought within about a second of the coin being made. Both throw when any part could not be read. The app then calls the number unknown, and an unknown coin is never bought.

RugCheck's insider graph says which wallets are probably linked. It names at most 10 groups, so a coin with 10 groups may have more. The app then says "at least". Current holdings come from Solana token accounts, not from RugCheck's holdings. Launchpad programs, the Bags authority, the StonkFun launcher and the Raydium authority are left out of the groups.

Whether they are buying or selling needs two scans. The first scan leaves it unknown.

## isitbundled.com

On this date `https://isitbundled.com` and `https://isitbundled.com/api/v1/token/<mint>` both answered HTTP 404, `DEPLOYMENT_NOT_FOUND` on Vercel. The same 404 came back for a pump.fun coin, a Bags coin, a StonkFun coin, a Bonk coin and a Meteora coin. `/terms` and `/privacy` also returned 404.

So on this date the API did not work, and its limits and terms could not be read. Older public notes said it needed no key and covered pump.fun launches. Those notes were not confirmed live. The scan falls back to Solana.

## Launch buys from Solana

For pump.fun the scan pages back through the trades of the bonding curve, which ends when the curve is full, so its first trade is found much sooner than through the coin itself. At most 45 pages of 1,000 trades are read, one at a time. Then it counts what wallets gained in the first slot and the two after it. The curve is known by its address and left out. On other launchpads its address is not known, and one account that got more than half the supply is taken for the curve.

Funding from the same wallet was not measured. That needs each buyer's earlier transactions.

## Twenty coins

Measured with the first version, which read only 1,000 trades of the coin and so rarely reached its launch.

Holdings are the share still held by the RugCheck groups. Launch share is unknown when the creation slot was not reached. isitbundled returned nothing for every coin.

| Coin      | Launchpad    | Wallets | Groups | Held now % | Launch bought %                | Problem               |
| --------- | ------------ | ------- | ------ | ---------- | ------------------------------ | --------------------- |
| FUN       | pump.fun     | 0       | 0      | 0          | unknown                        | too many transactions |
| $GTAPF    | pump.fun     | 0       | 0      | 0          | unknown                        | too many transactions |
| PUMP/VISA | pump.fun     | 0       | 0      | 0          | 100 before the curve exclusion | later recheck needed  |
| Max       | pump.fun     | 1324    | 10     | 4.77       | unknown                        | too many transactions |
| RAT       | pump.fun     | 37      | 6      | 1.67       | unknown                        | too many transactions |
| baton     | pump.fun     | 36      | 10     | 0          | unknown                        | too many transactions |
| PNN       | pump.fun     | 65      | 10     | 1.14       | unknown                        | too many transactions |
| AINN      | pump.fun     | 251     | 10     | 2.63       | unknown                        | too many transactions |
| USELESS   | letsbonk.fun | 2       | 1      | 0          | unknown                        | too many transactions |
| MET       | met-dbc      | 1609    | 1      | 3.65       | unknown                        | too many transactions |
| MAXIMUS   | pump.fun     | 7       | 2      | 0          | unknown                        | too many transactions |
| three     | pump.fun     | 793     | 10     | 4.36       | unknown                        | too many transactions |
| LUDLOW    | pump.fun     | 37      | 9      | 6.29       | unknown                        | too many transactions |
| Ban       | pump.fun     | 570     | 2      | 54.11      | unknown                        | too many transactions |
| 2027      | pump.fun     | 2613    | 10     | 11.26      | unknown                        | too many transactions |
| MM        | pump.fun     | 162     | 7      | 1.86       | unknown                        | too many transactions |
| WIFYEAR   | pump.fun     | 22      | 5      | 0.56       | unknown                        | too many transactions |
| Pnut      | pump.fun     | 63      | 7      | 0.01       | unknown                        | too many transactions |
| ANSEM     | pump.fun     | 59      | 8      | 0.15       | unknown                        | too many transactions |
| BAGSPAY   | bags.fun     | 31      | 10     | 0.00       | unknown                        | too many transactions |

STARSHIP, a StonkFun coin, had 7 probably linked wallets in 1 group holding 0.20%. Its launch share was unknown for the same transaction limit. TINU, still on the StonkFun curve, had no RugCheck group, and after leaving out the curve its launch buys were 6.62%.

## Where the sources disagree

- isitbundled could not be compared. It did not answer.
- RugCheck holdings were not used. On USELESS the graph itself showed one wallet with a raw holding of 900000000000, while Solana showed the linked group holding about 0% now.
- A launch share of 100% on a new coin disagreed with the later holding of 0%. That 100% counted the curve. After the curve was left out, TINU's launch share was 6.62%.
- Ban's linked groups hold 54% now. That is above the plan's 25% buy limit.

RugCheck returned at most 10 groups on these coins. A coin with more groups may be under-counted.
