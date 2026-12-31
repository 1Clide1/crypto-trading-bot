# Launchpads and coin origin

Checked on 30 December 2026. Dates and Jupiter labels were kept only when a source or a live Jupiter token record confirmed them. Anything else is `null`.

## Starting list

| Launchpad                    | First release | Jupiter label       | Default | Source                                                                                                                                                                                                                                                                           |
| ---------------------------- | ------------- | ------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| pump.fun                     | 2024-01-19    | `pump.fun`          | Full    | [Wikipedia](https://en.wikipedia.org/wiki/Pump.fun), citing the 19 January 2024 launch post                                                                                                                                                                                      |
| Moonshot (now Moonit)        | 2024-06-24    | `moonshot`          | Off     | [The Block](https://www.theblock.co/news/ecosystems/2024-06-25-dexscreener-released-a-pump-fun-competitor-moonshot-301748). Live token `EuwTQRtAQQe3FjvVMXepm8vrw3CLpRoQSoEpv6Fomoon`                                                                                            |
| Believe (first called Clout) | unknown       | `Believe`           | Off     | Month is January 2025, but the day conflicts ([CryptoNews](https://cryptonews.com/exclusives/launchcoin-believe-future-of-meme-coins/) says 27 January; a court filing says the first token launched 24 January). Live label from `BLVxek8YMXUQhcKmMvrFTrzh5FXg8ec88Crp6otEaCMf` |
| Raydium LaunchLab            | 2025-04-16    | `raydium-launchlab` | Off     | [Raydium docs](https://docs.raydium.io/introduction/history-and-milestones). One live coin also returned the label `Raydium`                                                                                                                                                     |
| Bonk (letsbonk.fun)          | 2025-04-25    | `letsbonk.fun`      | Test    | [CoinDesk](https://www.coindesk.com/markets/2025/04/29/bonk-bets-gain-favor-as-new-token-issuance-platform-nets-800k-in-3-days). Live token USELESS                                                                                                                              |
| Meteora bonding curve        | 2025-04-24    | `met-dbc`           | Test    | [Meteora](https://meteoraag.medium.com/meteora-genesis-summary-21-october-2025-3a9d914c437f) says April 2025. The day is not confirmed. Live `/tokens/v2/recent`                                                                                                                 |
| Boop                         | 2025-05-01    | unknown             | Off     | [Decrypt](https://decrypt.co/317452/crypto-influencers-350k-airdrop-solana-meme-coins). Jupiter has a Boop screener, but no token `launchpad` string was seen                                                                                                                    |
| Bags                         | 2025-05-21    | `bags.fun`          | Full    | [Solana Compass](https://solanacompass.com/projects/bags) says May 2025. The day is not confirmed. Live token `H8WTvo3ZXSYHJAcYqzCforbG8coR1FDAX2kHFfqHBAGS`                                                                                                                     |
| Jupiter Studio               | 2025-07-03    | `jup-studio`        | Off     | [PANews](https://www.panews.io/articles/wb3x56ug). Live token `7iNukjQoENLGcP2VEy13dHkpQG1rXv7RenguH6gEjups`                                                                                                                                                                     |
| Heaven                       | 2025-08-15    | unknown             | Off     | [The Block](https://www.theblock.co/news/ecosystems/2025-08-28-new-solana-launchpad-heaven-grabs-15-market-share-outpaces-rivals-with-god-flywheel-model-368668). Token label not seen                                                                                           |
| StonkFun                     | 2026-08-03    | `stonkfun`          | Full    | [web3wagmi](https://blog.web3wagmi.com/stonkfun-guide) and other reports. Not confirmed on a StonkFun page. Live token `613pZo1z3DRD2iByu31DLTN6oHCr9SdjbgSrM6Z3NmB2`                                                                                                            |
| Purps                        | unknown       | `purps`             | Off     | Live token `purpFPo5voy6fEu8jxSCwVdMs1zyYEYAH6FBQvTYCZK`                                                                                                                                                                                                                         |
| Perpspad                     | unknown       | `perpspad`          | Off     | Live token `PerPsCe2SJ7Q25CN4R5TTX4fmBdmknE2hQmqCt96fHL`                                                                                                                                                                                                                         |
| OTC                          | unknown       | unknown             | Off     | [Jupiter OTC screener](https://jup.ag/spot/launchpads/otc). Token label not seen                                                                                                                                                                                                 |

## What was corrected

- Moonshot's first day is 24 June 2024, not only "June 2024". Jupiter's label is `moonshot`, not `moonit`.
- Believe's Jupiter label is `Believe`, with a capital B. The first day stays unknown.
- Bags' Jupiter label is `bags.fun`, as the starting list said. The first day stays unknown.
- The days of Meteora and Bags were given by the owner of this app. Sources only name the months, April and May 2025.
- Boop, Heaven and OTC labels stay unknown.
- Moonit is marked not active because [moon.it](https://moon.it/) showed "Back soon!" on this date. Other active flags stay unknown unless a source said the launchpad is active.

## What origin can and cannot confirm

`confirmOrigin` reads Solana through `rpc()`. A mint ending in `pump` is not evidence.

It can confirm:

- pump.fun, from the bonding-curve account owned by `6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P`
- Moonshot, from the curve account owned by `MoonCVVNZFSYkqNXP6bxHLPL6QQJiMagDL3qcqUQTrG`
- Boop, from the bonding-curve account owned by `boop8hVGQGqehUK2iVEMEnMrL5RbjywRzHKBmBE7ry4`
- Bonk and StonkFun, from a LaunchLab pool whose platform config is a known Bonk or StonkFun account. StonkFun quotes are not only SOL, USDC or SPYx, so the pool is found with `getProgramAccounts` through `rpcResult()`, matching the base mint. Older StonkFun coins that never used LaunchLab are confirmed only when this mint is not a known quote coin, a Raydium CLMM pool for the mint was created by `5CEbueQnq1Ym2uSSx2xXds3jQAqT1BDnkA59RZobSPAG`, and the other side is a known quote coin. If both sides could be the launched coin, the answer is unknown.
- Transfer fee is its own field, `transferFeeBps`. `0` means the mint was read and has no transfer-fee extension. `null` means the mint could not be read. When the fee changes at a later epoch, the higher of the older and newer rates is used.
- Bags, Believe and Jupiter Studio, only when a Meteora config names the Bags leftover receiver, the Believe fee claimer `9supzj2Nbnjut3r9UFfWE2RiuAenQMoYaNtZXmmtm5oC`, or the Studio fee claimer `8rE9CtCjwhSmbwL5fbJBtRFsS3ohfMcDFeTTC7t4ciUA`

It cannot yet tell apart every brand on a shared curve. A LaunchLab pool with any other platform stays unknown, including a plain Raydium LaunchLab coin. A Meteora config with any other fee claimer stays unknown, including Purps, Perpspad, Moonshot-on-Meteora, and a Studio coin whose fee claimer is not the one address checked here. Believe configs that name the creator as fee claimer also stay unknown. Heaven is not confirmed: no pool address was derived. `rpc()` still returns only the `value` field. `rpcResult()` returns the whole result, which is what `getProgramAccounts` needs.

## StonkFun coins checked on 30 December 2026

LaunchLab pool seeds are `["pool", base mint, quote mint]`. The quote is whatever the creator picked. A coin still on the curve and a graduated coin use the same pool account. Transfer fees were read from the Token-2022 mint.

| Coin     | Age and state             | Program      | Platform or creator                                     | Quote                                                                                             | Transfer fee | Origin    |
| -------- | ------------------------- | ------------ | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ------------ | --------- |
| TINU     | 31 Dec 2026, on the curve | LaunchLab    | `4E876qZTE9FJMrBzgVtBrSrzz2TLivB5Y5QXPjB4gZL7`          | TRX `GbbesPbaYh5uiAZSYNXTc7w9jty1rpg3P9L4JeN4LkKc`                                                | none         | confirmed |
| SFROGS   | 31 Dec 2026, on the curve | LaunchLab    | `66CwTvzppcUfUhs7XXyMFw9jAovokjxJQq9vm64P89BX`          | SPCXX `Xs3oZwbHvqis4NYcf4YKWmEia2eC84wSiVrcYcTqpH8`                                               | none         | confirmed |
| ZCAT     | 30 Aug 2026, direct pool  | Raydium CLMM | launcher `5CEbueQnq1Ym2uSSx2xXds3jQAqT1BDnkA59RZobSPAG` | `A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS` and `EusZu64TcWGwygABNZf5aCvmJD63iY69JsDWvEspkcsa` | 3%           | confirmed |
| STARSHIP | graduated                 | LaunchLab    | `6BwHHDg3u1854jC8PDLXvR4spTcLNaoBxLJNGC4nTESt`          | SPCXX                                                                                             | 1%           | confirmed |
| SI       | 21 Sep 2026, graduated    | LaunchLab    | `6BwHHDg3u1854jC8PDLXvR4spTcLNaoBxLJNGC4nTESt`          | `Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh`                                                     | 1%           | confirmed |
| DOGEOLO  | 6 Oct 2026, graduated     | LaunchLab    | `6BwHHDg3u1854jC8PDLXvR4spTcLNaoBxLJNGC4nTESt`          | `VVV4UdRywr7SLafPHzqXwRCw7myXkmgCtitXUvj8g8c`                                                     | 3%           | confirmed |
| LENDR    | 25 Nov 2026, graduated    | LaunchLab    | `6BwHHDg3u1854jC8PDLXvR4spTcLNaoBxLJNGC4nTESt`          | SOL                                                                                               | 1%           | confirmed |

STARSHIP was unknown before because its quote is SPCXX, not SPYx. Platform `5SNwWxf9orfhfEiMdpUdkyUNdpk2N7WSZcG8yPbiriYH` is also named StonkFun on chain and is accepted, but none of these seven coins used it.

Raydium documents `InitializeV2` and `InitializeWithToken2022` as callable by anyone, using an existing platform config. StonkFun's own developer page says a launch can be built against LaunchLab without using the StonkFun site. A platform can restrict which global configs it accepts. Whether StonkFun or Bonk currently turn that restriction on was not read from the platform accounts. So "confirmed" means the coin was launched through that platform config, not that it was launched on the brand's own website. The page should say that.

## Twelve coins

| Coin                | Mint                                           | Jupiter label  | Origin result                                                           |
| ------------------- | ---------------------------------------------- | -------------- | ----------------------------------------------------------------------- |
| ARENA               | `FCeBoFPTx1KkZQmnFUNAwWDYihjcnEzm89pbyrMNpump` | `pump.fun`     | confirmed `pump-fun`                                                    |
| USELESS             | `Dz9mQ9NzkBcCsuGPFJ3r1bS4wgqKMHBPiVuniW8Mbonk` | `letsbonk.fun` | confirmed `letsbonk`                                                    |
| STARSHIP            | `613pZo1z3DRD2iByu31DLTN6oHCr9SdjbgSrM6Z3NmB2` | `stonkfun`     | confirmed `stonkfun`, quote SPCXX, transfer fee 1%                      |
| BAGSPAY             | `H8WTvo3ZXSYHJAcYqzCforbG8coR1FDAX2kHFfqHBAGS` | `bags.fun`     | confirmed `bags`                                                        |
| JS                  | `7iNukjQoENLGcP2VEy13dHkpQG1rXv7RenguH6gEjups` | `jup-studio`   | unknown: fee claimer was `CWcERiVd7xkUrcJK5QBdcKC5GG8JMATMLNHtCEUguwPz` |
| UKFLMS              | `EuwTQRtAQQe3FjvVMXepm8vrw3CLpRoQSoEpv6Fomoon` | `moonshot`     | unknown: now on Meteora, fee claimer not a known brand                  |
| PURPS               | `purpFPo5voy6fEu8jxSCwVdMs1zyYEYAH6FBQvTYCZK`  | `purps`        | unknown: Meteora brand keys not confirmed                               |
| PERPSPAD            | `PerPsCe2SJ7Q25CN4R5TTX4fmBdmknE2hQmqCt96fHL`  | `perpspad`     | unknown: Meteora brand keys not confirmed                               |
| BELIEVE             | `BLVxek8YMXUQhcKmMvrFTrzh5FXg8ec88Crp6otEaCMf` | `Believe`      | unknown: no curve or config match                                       |
| boop                | `21UU2iZynDoJNsFzE1YPc8LSLuiRhjq9QbnXu3vBfray` | `Raydium`      | unknown: LaunchLab platform is not Bonk or StonkFun                     |
| BONK                | `DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263` | blank          | unknown: no launchpad account matched                                   |
| invalid pump suffix | `11111111111111111111111111111111pump`         | not queried    | unknown: address could not be read                                      |

Jupiter's label and the chain check agreed on pump.fun, letsbonk.fun and Bags. The other rows stayed unknown rather than copying Jupiter's label.
