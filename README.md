# Crypto trading bot

A trading terminal that runs on your own computer. AI models look for good Solana coins and choose the trading
strategy. A bot then buys and sells those coins exactly at the rules, targets and stop of that strategy. The models can
be Claude, Grok or ChatGPT with your own plan, or free ones on your own graphics card. Every result is recorded, so you
can see what works.

**It trades with pretend money unless you turn real money on yourself.** See [Real money](#real-money).

> **Not financial advice, and not proven to make money.** In the first 12 finished paper trades it lost $3.66
> and won 2. It is being rebuilt to learn from its own results. The plan is in
> [docs/LEARNING_LOOP.md](docs/LEARNING_LOOP.md).

![Agents around the feed of coins](docs/agents.png)

_The coins in this picture are made up._

## Start it

You need Windows, [Node.js](https://nodejs.org) 24 or newer, [PostgreSQL](https://www.postgresql.org/download/) 18
on the same computer, and one AI model: [Claude Code](https://claude.com/claude-code) signed in, or a Cursor
account for Grok. Both together work best. Models on your own graphics card are optional, see
[Models on your own computer](#models-on-your-own-computer).

1. **Get the code.**

   ```bash
   git clone https://github.com/1Clide1/crypto-trading-bot.git
   cd crypto-trading-bot
   npm install
   ```

2. **Tell it how to reach the database.** Create `database.local.json` in the project folder. Git ignores it.
   `admin` is the login you chose while installing PostgreSQL. Make up a long, different password for each of
   the others; the app creates those logins for you.

   ```json
   {
     "host": "127.0.0.1",
     "port": 5432,
     "admin": { "user": "postgres", "password": "..." },
     "app": { "user": "desk_app", "password": "..." },
     "agents": { "user": "desk_agents", "password": "..." },
     "test": { "user": "desk_test", "password": "..." }
   }
   ```

3. **Create the tables and start.** After you update the code, run the first line again. It only adds what is
   missing and keeps your records.

   ```bash
   npm run db:setup
   npm start
   ```

4. **Open <http://localhost:4321>.** If Claude Code is signed in on this computer, the app finds it by itself.
   For Grok, press **Sign in to Grok** and approve it on Cursor's page. The agents then start by themselves on
   live market data, with paper money. Turn that off in **Settings, Agents and usage**.

The first time, a splash screen and a short tour of ten steps explain the screen. Nothing trades before you finish or
skip it. **Settings, Agents and usage** shows it again.

![A step of the tour](docs/tour.png)

![The desk at work](docs/desk.png)

## How a trade happens

```mermaid
flowchart LR
  A[Trending Solana coins] --> B[Cheap checks<br>size, liquidity, score]
  B --> C[Safety facts<br>holders, authorities, risks]
  C --> D[AI chooses the coin<br>and the strategy]
  D --> E[Hard limits<br>size, daily loss, fees]
  E --> F[The bot buys on paper<br>once every rule is met]
  F --> G[Prices checked every 3 seconds<br>stop, take profit, time limit]
  G --> H[Analytics]
```

- **Code does the maths and has the last word.** The agents give probabilities. They cannot change a
  stop, raise a size or skip a limit.
- **Selling never waits for an agent.** Prices are checked on a separate clock.
- **Unknown is never treated as fine.** A missing safety fact costs points or rules the coin out, and is
  shown as unknown.

### The strategies

One of them is in charge and trades the paper pool. The other three follow the same coins without money, so the
app always knows which one would do better.

| Strategy | Buys                          | Sells at a loss of | Takes profit at      |
| -------- | ----------------------------- | ------------------ | -------------------- |
| Scalp    | a fast 5-minute rise          | 6%                 | +8% and +15%         |
| Pullback | a small dip inside an uptrend | 8%                 | +12%, +18% and +25%  |
| Runner   | momentum that has held        | 10%                | +50%, +75% and +100% |
| Rebound  | a sharp fall in a sound coin  | 8%                 | +12%, +18% and +25%  |

Profits are sold in slices, so part of a gain is kept if the price turns. A stop-loss sells everything at
once. **Each coin is bought once and never again**, whether it won or lost.

A sudden drop can fill below the stop. Paper trades copy that, along with fees and price impact.

### One pool of $100

- There is one paper balance, and one strategy at a time trades it. Its name is at the top of the screen.
- **A failing strategy is replaced.** After at least 10 trades, the app looks at the last 20. When more of them
  failed than that strategy can afford, or the pool fell 10% since it took over, another one takes over and the
  name on the screen changes. Code decides when; the agents choose the next from the best results.
- **Under $20 the money has run out.** The app says why and starts again with $100. The screen counts how often
  that happened, and a refill is never shown as profit.
- A strategy that has not proven itself trades at half size.

### Who buys and sells

![Who buys and sells](docs/trading.png)

- **AI chooses, the bot trades** is the default. A model compares the feed every few minutes and chooses the best coin.
  The bot waits up to six hours with it, and buys only when it meets every rule of the strategy. It never acts by
  itself, and asks no model again, so a made-up number of a model cannot spoil a trade. This needs less usage.
- **AI decides every trade** asks the models about each coin before it is bought, and lets them sell early.

Both are followed on the same coins without money, and the app says which one trades better once there is enough data.
Real money copies only trades that Claude and Grok both checked, so never one of the bot alone.

### Meet the agents

Claude and Grok characters hover around the live feed and say what they concluded. Each model has a switch: turn
one off and its characters leave. When a model is out of usage, they stay, dimmed, with the time it is back.

- **Claude chooses the coins and the strategy.** When you let the AI decide every trade, it also judges each coin, in
  about 3 seconds, and may sell early.
- **Grok runs the feed and checks for tricks.** It takes 2 to 10 seconds, so it works alongside. It decides
  what the feed looks for, and can block a coin it thinks is manipulated. After 11 seconds Claude goes ahead
  on paper without it, and the coin is sold again if Grok then objects.
- **They cover for each other.** If Grok gets stuck, Claude looks after the feed too. If either runs out of
  usage, the other does both jobs. When all are asleep, the bot goes on with the coins that were chosen before.
- **ChatGPT can join** if you have a ChatGPT plan. It is off until you switch it on, and works through OpenAI's own
  Codex program with your sign-in, never with a paid API key. It steps in after Claude and Grok, and its word never
  counts for real money.
- **A model on your computer helps**, and is named after the model it runs. It works the screen and the feed. Only
  when no cloud model is available does it decide on trades, and then only with paper money.

### Which model does what

![The cloud models](docs/cloud.png)

Claude Sonnet judges coins and strategies. The smaller Haiku does simple work: moving through the screen and running
the feed. Change either in **Settings → Agents and usage**.

The judge is on **Automatic** until you choose a size yourself. It moves up to a more expensive model only when that one
was clearly right more often on the same coins, and down to a cheaper one only once it is proven to be as good, as fast
and as reliable. It says so in the activity when it changes.

Every ten minutes all models, in the cloud and on your computer, get the same question about the same coin, and
nothing is traded on the answers. Opus takes part every fourth time, because it costs the most. Four hours later the
price shows who was right, so the choice between them rests on mistakes, time and price.

![What each model costs and how well it works](docs/models.png)

Analytics also says whether a more expensive model is worth its price: two models at a time, on the same real coins,
from 50 shared results on. In a first test with made-up coins, Haiku found the one good coin among 80 as often as
Sonnet, for about a twelfth of the price.

**What a model reads first.** Before it judges a coin, it gets a short summary of what the app has measured: how
coins from that launchpad did, coins like it, coins tracked traders bought, and how often the model itself was right.
With fewer than 20 results it says "not enough data yet". The app also asks the same question without the summary,
and stops using it if it makes answers worse. **What it read first** under a decision shows the exact text.

### Models on your own computer

![Models on this computer](docs/local.png)

The app finds models in GGUF format that you already have, or searches Hugging Face for ones that fit your
graphics card. It needs `llama-server` from [llama.cpp](https://github.com/ggml-org/llama.cpp).

- **Choose for me** tests every model on the same questions and works with the best one.
- New models go into the folder `local models`. **Move** puts one on another drive, **Delete** puts it into the
  recycle bin.
- The main screen shows what the loaded model takes: context, graphics memory, RAM and processor.
- Only models that chat are listed, never ones that make pictures or videos.
- Every model takes an exam in the seven jobs of an agent: judging a coin, checking it for tricks, picking the best
  one, choosing a strategy, running the feed, working the screen and ideas for the loop. Code knows the right answers.
  A local model gets no job it failed, and Analytics shows the marks of each model.
- On an 8 GB graphics card, small models answered in 1 to 3 seconds. The best one so far was Qwen4 35B, with all 140
  right in 2 to 5 seconds, as good as Claude Sonnet with 139. It is larger than the card, so it needs about 32 GB of RAM as well, and the app leaves
  at least 3 GB of that free.
- Small models compare five coins at a time, twice in reverse order, because they lean towards the place in the list.
- A local model buys, on paper, only while every cloud model is out of usage or none is switched on.

![What each model got right in the exam](docs/exam.png)

The exam shows that a model does its job properly, not that it makes money. Granite and LFM3 took it before the last
improvements.

### The playbook

![The playbook](docs/playbook.png)

**Settings → Playbook** lists every rule in plain words. The agents get the same text with each decision, and
the code enforces the numbers, so the page, the agents and the code cannot drift apart. In short:

- **Buy** only when the odds are good enough. Claude says how likely the coin reaches the first target of the strategy in
  charge before its stop, in time. For +10% before -10% that takes 60%. For other targets it takes odds that are worth
  the same: 57% for Scalp, 50% for Pullback and Rebound, 20% for Runner, which wins five times what it loses.
- **Learn at half size.** Until a strategy is proven, lower odds are enough (50% for +10% before -10%), at half the usual
  size, so there are results to learn from. Real money never copies these.
- **Skip bundled coins.** When wallets linked to each other hold more than 25% of a coin, it is not bought.
  RugCheck says which wallets are linked, and the app reads what they hold now from Solana. Every coin in the feed
  is scanned, and again right before a buy. A scan that fails means "unknown", and unknown is not bought.
- **Skip expensive coins.** Nothing is bought when getting in and out costs more than 3%.
- **Low slippage.** A buy may pay at most 1% more than the price it was decided on, counting what the price rose
  since and what the buy itself adds. A slider changes it from 0.1% to 3%; 2% or lower is best. Stops have more
  room, because they have to go through.
- **Learn from every coin.** Each coin a strategy wants is followed with its real stop, targets and costs, bought
  or not. Those results set the odds the agents start from and what the feed looks for.
- **Expect a result first.** Before each buy the app writes down what similar coins really made: how many reached the
  first target, and the usual range after costs. When they clearly did worse than usual, the coin is left alone. With
  fewer than 20 similar coins this is "not known" and does not count. Analytics shows later whether it was right.
- **Sell** by rule: the stop sells everything, profits are taken in slices, and every trade has a time limit.

## Take over at any time

Press **Take over** and the agents stop, so you can use the trading screen yourself. Open paper trades
keep their stops. Press **Hand back to agents** and they start a fresh loop. **Holding now** at the top shows which
coins are held; a click on them leads to the details.

**Paper buy** and **Paper sell** on a coin's page trade by hand, under the same safety rules as the agents. What you
buy yourself never counts as a result of a strategy. **Save this coin** keeps a coin at the top, and its chart goes
from 2 hours to all time.

## The trading screen

The centre of the app is one live feed of Solana coins, best first, with a page and a chart for each. It
merges what is trending, most traded and most bought by real people on Jupiter, and leaves out coins that break
your size and safety limits or come from a launchpad you did not switch on. Filter it by size or launchpad.
Each coin has a priority from 0 to 100 and the reason for it:

- **Ready, 50 to 100:** a strategy wants to buy it now. Quality and the strength of the signal decide the order.
- **Nearly:** it meets at least 85% of what a strategy asks. It may be bought on paper, to learn from, and never
  with real money.
- **Waiting, up to 50:** within the limits, but no strategy wants it yet.
- **Bottom of the list:** already traded, recently turned down, or worth less than $1M.

Prices in the feed refresh about every 8 seconds, also while a trade is open.

The feed also keeps score of itself. It records what every listed coin would have made an hour later, after
costs, whether or not it was bought. If "Ready" does not beat the rest, the order is not worth following.

**The agents decide what comes first.** Every 10 minutes Grok reviews what each strategy has really made and
what the market offers, then chooses a strategy to look for, the launchpad with the best results and up to three traits that count extra, such as
growing holders or deep liquidity. The line above the feed always says what it is looking for and why. It can
also make the filters stricter than yours about safety, never looser, and cannot change stops, trade sizes or
loss limits. See or undo its changes in **Settings, Trading**.

**The models also pick coins by themselves.** Every few minutes a model compares the highest coins of the feed and picks
the most promising one. Each pick is followed without money, so results come much faster than from trades. The paper
pool buys it only after the judges and every limit agreed, at half size, and real money never copies it. When coins with
a higher priority prove to win more, only those are picked. The feed offers as many coins as the model can compare.

Claude works the feed in front of you, from the top. You see its pointer move, and what it did and why
underneath. It gives one command at a time: open the feed, scroll, open a coin, consider buying, sell, or
wait. Code checks the command and carries it out. When a coin becomes Ready, the desk looks at it right away
instead of waiting for the next scan.

### What each row shows

- **What it costs:** "About 1.6% to buy and sell" is what you lose by buying and selling the coin at the same
  price. It has to rise more than that before a trade makes money.
- **Linked wallets:** how many probably belong together, in how many groups, and what they hold.
- **Exchanges:** which large exchanges list the coin, found by its address and never by its name. A coin on
  several exchanges comes a little higher, which is no reason to buy it.

A coin's page opens with its chart. Coins high in the feed are loaded ahead, so theirs appears at once.

- **Pays holders back:** the project behind the coin returns at least 1% of the coin's worth a year to its
  holders, by buying back, burning or paying out. Found by the coin's address, on coins with at least 5,000 holders.

### Traders worth watching

**Settings → Wallets** keeps a list of traders' wallets. Paste your own, and the app adds more from public pages. It
works out each one's profit from the trades on Solana, and counts only traders who really make money. Their buys move
a coin up a little in the feed. They are never a reason to buy by themselves. Names and addresses stay on your computer.

### The state of the market

The line above the feed shows the fear and greed index, how many large coins beat Bitcoin, and the prices of
Bitcoin, Ethereum, Solana, Zcash, Hyperliquid and Venice. They are only watched, never traded. The models see them
as background, and the results will show whether they help.

### Every no has to prove itself

Each coin the app passes over is followed for four hours without money. Analytics then shows how often coins with
the same reason rose 10% before they fell 10%, next to the coins a strategy wanted. A rule that turns down too many
good coins becomes visible. No safety rule gets looser by itself.

### Launchpads

![The launchpads tab](docs/launchpads.png)

A launchpad is a site where anyone can create a coin. **Settings → Launchpads** lists them from oldest to
newest, with a switch that only you can change:

- **Off:** its coins are never shown, judged, followed or bought.
- **Test:** shown as “Watch only” and followed without money, so you can see how they do first.
- **Full:** may be bought with paper money, and with real money once that is unlocked.

A launchpad the app has not met before starts as Off, and the app tells you. When a coin's launchpad is not
known, the app looks it up on Solana and leaves the coin out until it is confirmed.

**No coin worth less than $1,000,000 is bought.** This, and the switches, are checked at every step, and the
database refuses such a buy as well. Coins from $100,000 are listed below the others, only to look at.

**A coin that was already worth $1,000,000 about an hour after it was made counts as a scam.** The app looks at
the first 90 minutes of every coin, keeps such a coin out for good, and follows its price for two weeks to see
whether the rule helps. A coin that is not checked yet is not bought. One older than 180 days cannot be checked,
because the free prices do not go back that far, and is allowed.

Some coins take a share of every transfer, often 1% or 3%. The app reads that from the coin itself and counts
it twice, for the buy and the sale. Until it is known, the coin is not bought.

While the app is open, it saves the price of every coin in the feed once a minute, and keeps following coins
that left for 14 days. Without the ones that failed, every test on that data would look too good.

## Study one coin

Paste a token address, or press **Study only this coin**. The agents watch that coin alone, choose the
strategy they think fits, and make simulated trades so you can compare their picks with the rules.

## How it improves itself

Once a day the app tests every strategy on older prices. Then it tries one change to when a strategy sells: its stop,
its targets or how long it holds.

- The idea is chosen on older prices and has to prove itself on newer ones it was not chosen on.
- Every further idea for the same strategy has to be more certain than the one before, so luck does not add up.
- A stop never gets wider than it was designed. Nothing is tried twice, and at most eight ideas a day.
- A change that does worse afterwards is undone. Analytics lists every idea, kept or not, with the reason.

- The paper pool uses a change only when it passed two tests on older prices, one on hidden prices and one on prices
  from after it was found, makes money after costs, and beats what the pool uses now. Losing less is not enough. Open
  trades keep the plan they were bought with.
- Coins that vanish count as a full loss, so they cannot make a strategy look better than it is.
- **Luck gets little room.** All coins rise and fall together, so a result needs at least eight different days, has to
  make money without its three best coins, and also with a slightly different stop, target and time. On random prices,
  3% of strategies pass the test by luck. Before these rules it was 30%.
- **Costs are a little too high on purpose.** Every test and every paper trade counts fees 25% higher than measured, and
  a stop sells 1% under its price.
- Models may suggest ideas too. Code decides which of them are allowed, and tests them like any other.

This has just started, and no change has reached the paper pool yet. For day trades it needs 100 coins with a
five-minute price history, which takes weeks to collect. It never touches real money.

## Does everything work?

![The system check](docs/check.png)

**Settings → System check** looks at every part of the app a few minutes after each start and once a day, or when you
press **Check now**. No model is asked, and no money is used.

- **The rules** are played on a made-up market with a memory of its own: a trade from buy to sale, a stop, a strategy
  that fails, a restart with an open trade, and a time without prices. None of it counts in your results.
- **The running app** is checked with real data: the feed, prices, the database, the candles for the tests, the wallet
  tracker, each model, and whether one real trade shows the same result everywhere.

Each part is **Working**, **Not working** with the reason, or **too early to say**. When something breaks, the activity
says it once.

## Usage limits

Every model is always shown with how much is used and when it resets. You get a heads-up at 80% and at 90%. At 95%
the app tells you to stop using that model, and at 98% it lets it sleep and moves to the one with more left. With a
model on your own computer, paper trading goes on. Without one, the app closes open positions and pauses until the
first reset. Claude reports its own limits. Cursor does not, so the Grok bar measures a daily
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
4. The switch stays **locked until paper trading proves a strategy makes money**, on the checks
   described [below](#is-it-ready-for-real-money). Then choose a strategy, the size of each trade and the most you accept to lose in total,
   then type `TRADE REAL MONEY`. Real trades then copy that strategy's paper trades, one coin at a time.

Before signing, the app does a trial run of every swap and refuses it if it would take more than agreed,
bring back less, or touch any other coin. The agents cannot reach the wallet or change a limit. Real
coins are sold even after you turn it off, and after a restart as soon as the wallet is connected again.

Costs on a $10 trade: usually 0.2% to 2.3% for getting in and out, plus about $0.05 that Solana holds as a deposit for each new coin. On a $1 trade that deposit alone is 5%.

In a real test, a $0.63 buy and its sale both went through in about 2 seconds together: 0.4 to 0.7 seconds each to send and confirm, the rest on prices and safety checks.

## Is it ready for real money?

![Analytics](docs/analytics.png)

Not yet, as the picture shows: so far every strategy loses. The chart compares the paper pool with simply holding
Bitcoin or SOL, and a refill never counts as profit.

No strategy wins 99% of its trades. The analytics tab uses a goal that can be measured: being 99% sure
that the average trade makes money after fees, over at least 200 trades and 14 days, plus the other
checks on that tab. Until all of them pass, treat every strategy as unproven.

A day strategy counts as profitable from 50% wins, one that holds for days or longer from 60%. Both have to make money
after costs. For real money, at least 60% of the trades have to win.

**First results are negative.** We replayed 36 simple buy-the-rise rules on 35 recent coins, and none
made money after fees. On the 26 coins this app would accept, the scalping rule lost 4.7% per trade,
close to the 4% it pays in fees on a $10 trade. Buying at random lost 4.0%. The agents were not
part of that test, so whether they add an edge is what the paper trading is for.

While it runs, the app collects up to six months of candles for every coin it meets, also those that failed. The
newest fifth is hidden from the agents and kept for one last blind test. `npm run lab` tests day, swing and hold
strategies on the rest and compares them with buying at random and with holding Bitcoin or Solana. There are not
enough candles yet for a result. Among them are trends above a 50-day average, breakouts after quiet days and deep dips
that turn, all only on established coins.

Coins under $1M are shown and not bought yet. Live quotes say that $10 in and out again costs 2.3% to 2.7% there. But
on 739 such coins of two days, buying one only because it rose lost 7% to 17% a trade. Which coin runs, and why, is
measured next.

`npm run research` covers every coin, including ones the app would reject, so its losses look larger.

`npm run backtest` replays the strategies on recent prices, and `npm run research` compares rules with
random entries. Past results do not predict future ones. Most people who trade these coins lose money.

**A trial of two weeks** is started by you under **Settings, Analytics**. After each week the app writes a report, as a
page and as a PDF, that says plainly whether it works: too early to say, not working, not good enough or working so far.
A result that is a loss is never called good. Real money stays off unless you turn it on yourself.

Analytics also charts every trade, compares launchpads and coins with many linked wallets, and shows which
multiple would have been best to sell at, from 1.05× to 2×. It projects each strategy forward: what $100 could become in 7, 30 and 90 days if results
stay the same, with a range instead of a single promise. It stays blank until a strategy has 20 trades.

**When the app was off,** it reads the prices it missed. If a stop or a target was passed, the trade ends at the price
of that moment. A price that only one candle shows is not believed.

## Dark and light

| Dark                        | Light                              |
| --------------------------- | ---------------------------------- |
| ![Dark mode](docs/desk.png) | ![Light mode](docs/desk-light.png) |

## For developers

```
shared/          types shared by server, engine and web
shared/playbook.ts  the rules, for the page, the agents and the code
shared/coinRules.ts  which coins may be shown and bought
server/engine/   market data, scoring, strategies, limits, paper fills, analytics
server/agents/   Claude, Grok, usage tracking, what they read before a question
server/local/    models on this computer
server/live/     real trades through Jupiter, off by default
server/terminal.ts  the trading screen the agents work
server/priceLog.ts  saves prices once a minute
server/earlyRises.ts  keeps out coins that rose to $1M at once
server/bundlerScans.ts  finds wallets that probably belong together
server/listings.ts  finds the exchanges that list a coin
server/coinLooks.ts  follows every coin that is passed over
server/modelTrials.ts  compares models on the same question
server/walletWatch.ts  follows traders' wallets and works out their profit
server/marketWatch.ts  the state of the market, and what projects earn
server/candleLog.ts  collects six months of candles
server/lab.ts    tests strategies on those candles
server/race.ts   how many coins a model compares well, how fast and for how much
server/tradeProjection.ts  what similar coins made, before a buy
server/tryouts.ts   follows every coin a strategy wants, bought or not
server/desk.ts   the loop that ties it together
server/store.ts  the only way to the records
server/db/       tables, checks, backups
web/             React and Tailwind interface
```

| Command               | What it does                                    |
| --------------------- | ----------------------------------------------- |
| `npm run dev`         | Runs with live reload                           |
| `npm run check`       | Types, lint, formatting and tests               |
| `npm run format`      | Formats everything with Prettier                |
| `npm run test:broken` | Breaks each rule and checks that a test notices |
| `npm run lab`         | Tests the strategies on collected candles       |
| `npm run db:setup`    | Creates or updates the tables                   |
| `npm run secrets`     | Looks for keys and passwords                    |

### Where the records go

Every record is checked by the app, written to a small file in `data/`, and saved in PostgreSQL moments later,
which checks it again. A record that fails is set aside with the reason and never used. If the database is
away, stop-losses keep working, new buys wait, and nothing is lost. Once a day the app adds up every balance
again, saves a backup, and restores it into an empty database to prove that it works.

### How it is tested

Tests make up thousands of cases, shrink a failure to its smallest example and print how to replay it.
`npm run test:broken` breaks each safety and money rule on purpose and expects a test to notice. The ideas come
from the [Blood](https://flaviocopes.com/blood/) language. `npm run secrets` looks for keys and passwords, and
runs by itself before every push.

Trade history and settings stay in `data/`, which git ignores. The server only listens on your own
computer and refuses requests from other websites.
