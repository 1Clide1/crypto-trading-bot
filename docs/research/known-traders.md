# Public trader lists

Research only, 30 December 2026. No final wallet list was collected. Only wallets that a source itself publishes, or that the owner shared, can be used later. This note does not try to find who owns any other wallet.

## Kolscan

- Site: [kolscan.io](https://kolscan.io). The leaderboard is free to read in a browser. No paid plan was found.
- Official API: none found.
- Terms, read on this date: users must not use bots or automation, and must not scrape, data-mine, or query the site excessively. [Terms](https://kolscan.io/terms), last updated 17 January 2025.
- Automated reading: not allowed by those terms. The leaderboard was not scraped.
- Wallet count: unknown. A third-party project claims a scraped count. That count was not used.

## MadeOnSol

- Site: [madeonsol.com](https://madeonsol.com). The free API includes `GET /kol/wallets`, the KOL roster.
- Free limits, from MadeOnSol's own pricing and docs: 200 calls a day, 60 a minute, free key valid 30 days. A key needs sign-in. No key was created, because this task does not sign up for services.
- Terms, effective 19 December 2026: free API data is for internal use. Showing it to other users needs the Business plan. Caching beyond 24 hours, redistribution, and rebuilding their database are not allowed. [Terms](https://madeonsol.com/terms).
- Automated reading: allowed through the official API, within those limits and the internal-use license. The desk shows data to its user, so the free license may not cover that display. That needs a decision before any key is used.
- Wallet count: unknown. The roster was not downloaded.

## copy.top

- Site: [copy.top](https://copy.top). `GET /v1/traders?platform=pumpfun` is documented as free with no key.
- Limits, from copy.top's own pages: about 20 calls a minute and 1,000 a day without a key. A free key raises that. No key was requested.
- Terms, updated 22 December 2026: do not scrape the service, or use bots or automated access they have not authorized. A free API key is for personal use, AI agents, and testing. Showing the data in a product offered to others needs a paid plan or a written agreement. [Terms](https://copy.top/terms).
- One live call, `limit=1`, returned a pump.fun leaderboard row with a handle and a name. That row did not include a Solana wallet address. Whether a later profile call returns the wallet was not checked.
- Wallet count: unknown. The leaderboard was not collected.
- StonkFun: the documented platform filter is pump.fun and fomo. A StonkFun filter was not confirmed.

## GMGN

- Site: [gmgn.ai](https://gmgn.ai). Terms updated 9 December 2026 forbid robots, scrapers, and other automated access that GMGN has not authorized. [Terms](https://gmgn.ai/static/tos.html).
- An official Agent API exists and needs a registered key. No key was created.
- Wallet count: unknown. The site was not scraped.

## StonkFun

- StonkFun's own developer pages describe launch, token, pair and reward reads. They do not document a public list of well-known traders. [Developers](https://stonkfun.xyz/developers).
- `https://stonkfun.world/traders` returned HTTP 404 on this date.
- Other sites show top traders of the STONK token. Their terms were not confirmed, so those pages were not collected.
- Wallet count: unknown. No StonkFun trader list was confirmed as free and allowed for automated reading.

## What this means for the tracker

None of these sources gave a usable, allowed, counted wallet list on this date without a signup, a paid plan, or scraping that the terms forbid. The final list was not started.
