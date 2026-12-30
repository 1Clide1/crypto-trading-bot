# Trading desk

A trading terminal that runs on your own computer. Claude and Grok judge Solana coins in parallel,
code runs the trades, and every result is recorded so you can see which strategy works.

**It trades with pretend money only.** There is no code in this version that can place a real order.

![Taking over the Axiom window and handing it back to the agents](docs/takeover.gif)

## Start it

You need [Node.js](https://nodejs.org) 24 or newer, [Claude Code](https://claude.com/claude-code)
signed in, and Chrome, Edge, Floorp or another Chrome or Firefox based browser.

```bash
npm install
npm start
```

Open <http://localhost:4321>.

1. Pick a browser and press **Open Axiom**. Sign in yourself in the window that opens. The app never
   sees your password, and every launch starts signed out.
2. Optional: connect Grok in **Settings, Agents and usage**. It uses your Cursor sign-in.
3. Press **Start agents**.

No Axiom account to hand? **Practice without Axiom** runs the same loop on public market data.

![The desk at work](docs/desk.png)

## How a trade happens

```mermaid
flowchart LR
  A[Axiom Pulse and<br>trending lists] --> B[Cheap checks<br>size, liquidity, score]
  B --> C[Safety facts<br>bundlers, holders, authorities]
  C --> D[Claude and Grok<br>answer in parallel]
  D --> E[Hard limits<br>size, daily loss, fees]
  E --> F[Paper buy]
  F --> G[Prices checked every 2 seconds<br>stop, take profit, time limit]
  G --> H[Analytics]
```

- **Code does the maths and has the last word.** The agents give probabilities. They cannot change a
  stop, raise a size or skip a limit.
- **Selling never waits for an agent.** Prices are checked on a separate clock.
- **Unknown is never treated as fine.** A bundler share that cannot be read costs points and is shown
  as unknown.

### The strategies

Three run side by side, each with its own pretend $100, so they can be compared fairly.

| Strategy | Buys                          | Sells at a loss of | Takes profit at |
| -------- | ----------------------------- | ------------------ | --------------- |
| Scalp    | a fast 5-minute rise          | 6%                 | +8% and +15%    |
| Pullback | a small dip inside an uptrend | 8%                 | +12% and +25%   |
| Runner   | momentum that has held        | 10%                | +50% and +100%  |

A sudden drop can fill below the stop. Paper trades copy that, along with fees and price impact.

### How many agents run

Automatic mode asks one Claude and one Grok per coin, for up to three coins at once. Four more join a
coin only when the two disagree or the call is close.

## Take over at any time

The Axiom window is shown live inside the app. Press **Take over** and the agents stop; your clicks and
keys go to Axiom. Open paper trades keep their stops. Press **Hand back to agents** and they start a
fresh loop.

## Study one coin

Paste a token address, or press **Study only this coin**. The agents watch that coin alone, choose the
strategy they think fits, and make simulated trades so you can compare their picks with the rules.

## Usage limits

Both models are always shown with how much is used and when it resets. At 90% the app tells you, moves
to the model with more left, and only if neither is available closes open positions and pauses until
the first reset. Claude reports its own limits. Cursor does not, so the Grok bar measures a daily
budget that you set.

## Is it ready for real money?

![Analytics](docs/analytics.png)

No strategy wins 99% of its trades. The analytics tab uses a goal that can be measured: being 99% sure
that the average trade makes money after fees, over at least 200 trades and 14 days, plus five other
checks. Until all of them pass, treat every strategy as unproven.

**First results are negative.** We replayed 36 simple buy-the-rise rules on 35 recent coins, and none
made money after fees. On the 26 coins this app would accept, the scalping rule lost 4.7% per trade,
close to the 4% it pays in fees on a $10 trade. Buying at random lost 4.0%. The agents and the Axiom
holder data were not part of that test, so whether they add an edge is what the paper trading is for.

`npm run research` covers all 35 coins, including 9 the app would reject, so its losses look larger.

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
server/browser/  finding browsers and controlling the Axiom window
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

Check Axiom's terms on automated use before you rely on this with your account.
