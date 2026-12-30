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

1. **Models.** If Claude Code is signed in on this computer, the app finds it by itself. For Grok, press
   **Sign in to Grok** and approve it on Cursor's page. The app notices, asks a test question and shows
   that it works.
2. **Axiom.** Pick a browser and press **Open Axiom**. An ordinary window opens, so signing in with Google
   works. Sign in, then **close that window**. It opens again by itself, signed in, for the agents. The app
   never sees your password, and every launch starts signed out.
3. **That's it.** A sign-in test checks that the agents can read Pulse and a coin's stats, then they start
   by themselves. Turn automatic start off in **Settings, Agents and usage**.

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
  F --> G[Prices checked every 3 seconds<br>stop, take profit, time limit]
  G --> H[Analytics]
```

- **Code does the maths and has the last word.** The agents give probabilities. They cannot change a
  stop, raise a size or skip a limit.
- **Selling never waits for an agent.** Prices are checked on a separate clock.
- **Unknown is never treated as fine.** A bundler share that cannot be read costs points and is shown
  as unknown.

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

Three Claude and three Grok characters hover beside the Axiom view and say what they concluded. One
watches the buying, one looks for the catch, and one checks who holds the coin.

Automatic mode asks one Claude and one Grok per coin, for up to three coins at once. Four more join a
coin only when the two disagree or the call is close.

## Take over at any time

The Axiom window is shown live inside the app. Press **Take over** and the agents stop; your clicks and
keys go to Axiom. Open paper trades keep their stops. Press **Hand back to agents** and they start a
fresh loop.

## Watching Axiom

Axiom fills the centre of the app. After the first time, it opens by itself in the browser you chose, and
you sign in. The agents keep it on the Pulse feed, open coins from there to read their stats, and return to
the feed after each one. **Wider market** is a small extra list of real prices from public data.

### How agents control the browser

An agent looks at the page and gives one command at a time: open the feed, switch tab, scroll, open a
coin, consider buying, sell, or wait. A script checks the command and carries it out, and the result goes
back to the agent, so it learns from each step. You see its mouse move, and its command and reason under the
view. Buying and selling use paper money: the script can point at Axiom's order buttons but never presses
them. Turn steering off in **Settings, Trading**.

`npm run test:browser` checks the script against a page full of traps in a real browser.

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

## Is it ready for real money?

![Analytics](docs/analytics.png)

No strategy wins 99% of its trades. The analytics tab uses a goal that can be measured: being 99% sure
that the average trade makes money after fees, over at least 200 trades and 14 days, plus five other
checks. Until all of them pass, treat every strategy as unproven.

**First results are negative.** We replayed 36 simple buy-the-rise rules on 35 recent coins, and none
made money after fees. On the 26 coins this app would accept, the scalping rule lost 4.7% per trade,
close to the 4% it pays in fees on a $10 trade. Buying at random lost 4.0%. The agents and the Axiom
holder data were not part of that test, so whether they add an edge is what the paper trading is for.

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
