# Trading desk

A trading terminal that runs on your own computer. Claude and Grok judge Solana coins in parallel,
code runs the trades, and every result is recorded so you can see which strategy works.

**It trades with pretend money unless you turn real money on yourself.** See [Real money](#real-money).

![Agents working the trading screen](docs/agents.gif)

## Start it

You need [Node.js](https://nodejs.org) 24 or newer, and [Claude Code](https://claude.com/claude-code)
signed in.

```bash
npm install
npm start
```

Open <http://localhost:4321>.

1. **Models.** If Claude Code is signed in on this computer, the app finds it by itself. For Grok, press
   **Sign in to Grok** and approve it on Cursor's page. The app notices, asks a test question and shows
   that it works.
2. **That is all.** The agents start by themselves on live market data. Turn automatic start off in
   **Settings, Agents and usage**.

![The desk at work](docs/desk.png)

## How a trade happens

```mermaid
flowchart LR
  A[Trending Solana coins] --> B[Cheap checks<br>size, liquidity, score]
  B --> C[Safety facts<br>holders, authorities, risks]
  C --> D[Claude and Grok<br>answer in parallel]
  D --> E[Hard limits<br>size, daily loss, fees]
  E --> F[Paper buy]
  F --> G[Prices checked every 3 seconds<br>stop, take profit, time limit]
  G --> H[Analytics]
```

- **Code does the maths and has the last word.** The agents give probabilities. They cannot change a
  stop, raise a size or skip a limit.
- **Selling never waits for an agent.** Prices are checked on a separate clock.
- **Unknown is never treated as fine.** A missing safety fact costs points or rules the coin out, and is
  shown as unknown.

### The strategies

Three run side by side, each with its own pretend $100, so they can be compared fairly.

| Strategy | Buys                          | Sells at a loss of | Takes profit at      |
| -------- | ----------------------------- | ------------------ | -------------------- |
| Scalp    | a fast 5-minute rise          | 6%                 | +8% and +15%         |
| Pullback | a small dip inside an uptrend | 8%                 | +12%, +18% and +25%  |
| Runner   | momentum that has held        | 10%                | +50%, +75% and +100% |

Profits are sold in slices, so part of a gain is kept if the price turns. A stop-loss sells everything at
once. **Each coin is bought once and never again**, whether it won or lost.

A sudden drop can fill below the stop. Paper trades copy that, along with fees and price impact.

### Meet the agents

Three Claude and three Grok characters hover beside the trading screen and say what they concluded. One
watches the buying, one looks for the catch, and one checks who holds the coin.

Automatic mode asks one Claude and one Grok per coin, for up to three coins at once. Four more join a
coin only when the two disagree or the call is close.

## Take over at any time

Press **Take over** and the agents stop, so you can use the trading screen yourself. Open paper trades
keep their stops. Press **Hand back to agents** and they start a fresh loop.

## The trading screen

The centre of the app is one live feed of Solana coins, best first, with a page and a chart for each. It
merges what is trending and most traded on Jupiter, from every launchpad, and leaves out coins that break
your size and safety limits. Each coin has a priority from 0 to 100 and the reason for it:

- **Ready, 50 to 100:** a strategy wants to buy it now. Quality and the strength of the signal decide the order.
- **Waiting, up to 50:** within the limits, but no strategy wants it yet.
- **Bottom of the list:** already traded, or recently turned down.

The feed also keeps score of itself. It records what every listed coin would have made an hour later, after
costs, whether or not it was bought. If "Ready" does not beat the rest, the order is not worth following.

Agents work the feed in front of you, from the top. You see their pointer move, and what they did and why
underneath.

An agent looks at the screen and gives one command at a time: open the feed, scroll, open a coin, consider buying, sell, or wait. Code checks the command and carries it out, and the result goes back
to the agent, so it learns from each step. Turn this off in **Settings, Trading**.

Agents may adjust the search filters every 15 minutes, and say why. They can be stricter than you about
safety, never looser, and cannot change stops, trade sizes or loss limits. See or undo their changes in
**Settings, Trading**.

## Study one coin

Paste a token address, or press **Study only this coin**. The agents watch that coin alone, choose the
strategy they think fits, and make simulated trades so you can compare their picks with the rules.

## Usage limits

Both models are always shown with how much is used and when it resets. At 90% the app tells you, moves
to the model with more left, and only if neither is available closes open positions and pauses until
the first reset. Claude reports its own limits. Cursor does not, so the Grok bar measures a daily
budget that you set.

## Real money

Real buying and selling on Solana goes through [Jupiter](https://jup.ag), which needs no account and
no paid plan. It is **off every time the app starts**, and only you can turn it on, in **Settings →
Real money**:

1. Make a separate Solana wallet with an amount you can afford to lose.
2. Copy `.env.example` to `.env` and put that account's private key in it. Git ignores `.env`, and the
   app connects the wallet at every start. Or enter the key in the app each time, and it is never saved.
   Never paste a key into a chat or a website, and never enter a recovery phrase anywhere.
3. Type `TEST TRADE` to buy BONK with 15% of the wallet and sell it straight back. Links to both
   transactions show that it worked.
4. To let it trade, choose a strategy, the size of each trade and the most you accept to lose in total,
   then type `TRADE REAL MONEY`. Real trades then copy that strategy's paper trades, one coin at a time.

Before signing, the app does a trial run of every swap and refuses it if it would take more than agreed,
bring back less, or touch any other coin. The agents cannot reach the wallet or change a limit. Real
coins are sold even after you turn it off, and after a restart as soon as the wallet is connected again.

Costs on a $10 trade: usually 0.2% to 2.3% for getting in and out, plus about $0.05 that Solana holds as a deposit for each new coin. On a $1 trade that deposit alone is 5%.

In a real test, a $0.63 buy and its sale both went through in about 2 seconds together: 0.4 to 0.7 seconds each to send and confirm, the rest on prices and safety checks.

## Is it ready for real money?

![Analytics](docs/analytics.png)

No strategy wins 99% of its trades. The analytics tab uses a goal that can be measured: being 99% sure
that the average trade makes money after fees, over at least 200 trades and 14 days, plus five other
checks. Until all of them pass, treat every strategy as unproven.

**First results are negative.** We replayed 36 simple buy-the-rise rules on 35 recent coins, and none
made money after fees. On the 26 coins this app would accept, the scalping rule lost 4.7% per trade,
close to the 4% it pays in fees on a $10 trade. Buying at random lost 4.0%. The agents were not
part of that test, so whether they add an edge is what the paper trading is for.

Smaller coins did worse, not better. Getting in and out of a $10 trade cost about 19% under $1M market
cap, 10% from $1M to $10M and 4% above $10M, so the minimum stays at $1M.

`npm run research` covers every coin, including ones the app would reject, so its losses look larger.

`npm run backtest` replays the strategies on recent prices, and `npm run research` compares rules with
random entries. Past results do not predict future ones. Most people who trade these coins lose money.

Analytics also projects each strategy forward: what $100 could become in 7, 30 and 90 days if results
stay the same, with a range instead of a single promise. It stays blank until a strategy has 20 trades.

## Dark and light

| Dark                        | Light                              |
| --------------------------- | ---------------------------------- |
| ![Dark mode](docs/desk.png) | ![Light mode](docs/desk-light.png) |

## For developers

```
shared/          types shared by server, engine and web
server/engine/   market data, scoring, strategies, limits, paper fills, analytics
server/agents/   Claude, Grok, usage tracking
server/live/     real trades through Jupiter, off by default
server/terminal.ts  the trading screen the agents work
server/desk.ts   the loop that ties it together
web/             React and Tailwind interface
```

| Command          | What it does                      |
| ---------------- | --------------------------------- |
| `npm run dev`    | Runs with live reload             |
| `npm run check`  | Types, lint, formatting and tests |
| `npm run format` | Formats everything with Prettier  |

Trade history and settings stay in `data/`, which git ignores. The server only listens on your own
computer and refuses requests from other websites.
