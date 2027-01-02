# Trading desk: rules for anyone (human or model) working here

## Usage tracking is mandatory

- Every call the app makes to Claude or Grok goes through `server/agents`, and is recorded by the usage tracker there. No side-channel model calls.
- The UI always shows a usage visualizer for both models. The user can switch a model off: then it is never asked, and its agents leave the screen. Out of usage is not the same: then they stay, dimmed.
- A limit that is used up is shown as 100%, with a full bar. Every limit a provider reports is shown with its reset time, next to what the desk used today.
- The user gets a heads-up at 80% and at 90% of every limit, in the app and from whoever is building in a thread, with the time it resets. After the reset the work goes on by itself.
- The usage of every paired thread (ChatGPT, Grok, a helper of the code reviewer) is tracked like Claude's own. Whoever gives it work looks first at how much of its limits is used and when they reset, and again with each report. What a provider does not say is unknown, not zero.
- The user sees it as a chart in the thread, one bar for each limit with its reset time: with each larger report, and always from 80%. The warnings at 80% and at 90% count for each paired thread. When one runs out, the user hears it at once, and what it left open is named and never counted as done.
- **Qwen4 on this PC may become a builder for small jobs** (`docs/QWEN_THREAD.md`). It works only while the trading app is off: its model is started by a program outside this project that refuses while the app runs, and stops as soon as the app starts. Nobody starts that model in another way. Until it has passed its first test it gets no real work. Money, stops, keys, the database, the phone door, rules and git are never its work: it only edits files, and Claude commits. Claude or ChatGPT reads every line before it is merged.
- **The app may run on cloud models, so that Qwen4 is free to build** and can look at the page while it works. All of this has to be true: Qwen4 passed its test, the cloud model has usage left and builds nothing at that moment, and the estimate says what the app will use. Then the app switches its local model off and that cloud model on, and back again when the job is done or the cloud model reaches 80% of a limit. This is the one exception to "its cloud models stay off while the app is being built".
  - The lock of Qwen4 then asks whether **the app uses the local model**, no longer whether the app runs. Until that is built and tested, the old lock counts: Qwen4 works only while the app is off.
  - For real money nothing changes, and a model that builds never judges coins for the app at the same time on the same limit.
  - When the test shows that Qwen4 does small jobs as well as Grok, it takes them over, and Grok tests the app instead: clicking through it, looking for faults, and answering as one of its models.
- **Every task is estimated before it is started or handed out,** one request as well as several together (a build order): how much usage it takes, and how long, with the resets and the waits in between.
  - It covers every model the user has access to at that moment: each provider that is signed in (`orchestrator_capabilities`), its smaller models too, and the local ones, which use no limit. A provider that is off, not signed in or out of usage is named with the time it is back.
  - It rests on what the threads show: limits and resets read just before, the handovers, the commits and their times, and the measured use in `docs/USAGE.md`. What was never measured is unknown: it gets a small piece of work first, and no number that looks like a measurement.
  - The user sees it in the main thread before the work goes out. A single small task gets one sentence: who, how much, how long. A build order, or a task above a tenth of a limit, gets a chart: what fits before 98%, what does not, when each part is done, how sure that is, and who could do it instead.
  - Work goes to the model that finishes it soonest for the least usage and is good enough for it, within the rules on who codes what. Some usage is kept for the review. It does not wait for a yes, unless it cannot be done before the next reset or the user has to choose.
  - After each part the real use is written into `docs/USAGE.md`, and the estimate is corrected when it is off by more than a third.
- When a limit fills faster than it lasts until its reset, the thread steps down for the next piece of work: first less reasoning, then a smaller model. Work about money, stops and secrets keeps the strong one, and waits instead. The user hears of every step down, and after the reset it goes back up.
- At 95% used (`usageWarnPct`) the user is told to stop using that cloud model. At 98% (`usageStopPct`) it says good night and is switched off by itself until the limit resets.
- When one model runs out, the desk moves to the one with more usage left and says so. Only when neither is available, and the models decide, does it close every open position and pause until the earliest reset. The bot then goes on with the coins that were chosen before, and sells by its rules. The user can take over then: in the user's hands, trades stay open, with their stops.

## Money

- Real money goes only through `server/live`. It is off at every launch, and only the user can turn it on, in the app, with a typed confirmation and their own limits. Agents have no command that reaches it, and no one turns it on for the user. The switch stays locked until every readiness check passes on paper (`notProven`).
- The wallet key comes from the app's Real money tab or from the user's own `.env` file, which git ignores. Only `server/live/savedKey.ts` reads that file. Never put the key in code, comments, tests, `process.env`, logs, the database, a reply or a prompt, and never ask for it in a chat.
- **On paper, a coded bot buys and sells by default** (`trader: 'bot'`): only coins that a model chose, and exactly at the rules, targets and stop of the strategy in charge. It never acts by itself, and asks no model again for the trade, which saves usage. The models look for good coins, run the feed, choose and replace strategies, and test. The user can let the models decide instead. Who trades better is measured on the same coins (`server/traders.ts`), and the app says when the models are surely better. Only a local model is asked for that comparison.
- When the models decide: Claude decides every buy and early sale. Grok runs the feed and can block a coin, but never holds Claude up for more than `RULES.secondOpinionSeconds`. Each does the other’s job when it is stuck or out of usage.
- ChatGPT is optional and off until the user turns it on. It steps in after Claude and Grok, answers through the user's own ChatGPT plan by way of the Codex program, never through an API key, and gets no tool that reaches files, programs or the internet. It does not count for real money: `countsForRealMoney` is the one rule for buying, selling early and being ready.
- **Gemini never decides about real money:** no buy, no early sale, no vote, no veto lifted, and its answers never make a strategy proven or the desk ready. What it finds may help the models that do decide: ideas for strategies, facts about a coin, results of tests. That data is saved with its name on it and checked by code like data from outside. A model that decides sees that it came from Gemini, and it never replaces the check of Claude or Grok. A strategy from its idea reaches real money only the usual way: proven on new prices, and each trade checked by both.
- When the models decide, a cloud model that is on and has usage left decides every buy and every early sale. Only when every cloud model is out of usage, or none is switched on, does a model on this computer (`server/local`) do every job, on paper. A cloud model that only fails for some minutes gives it no right to buy: then nothing is bought. A local model gets to buy next to a cloud model that works only once its results prove that it is as good. For real money only the two cloud models count.
- A buy may pay at most `maxSlippagePct` more than the price it was decided on, on paper and with real money. Taking a profit is held to it on the first try. A stop has more room, because it has to go through.
- The app never changes the folder or the program of the user's Local AI Agent by itself. Only the user's own click, confirmed, moves a model or puts it into the recycle bin, and no other program is ever pushed off the graphics card.
- While the app is being built, its cloud models stay off, because they use the same limits as the threads that build it. They are switched on only for a test that needs them, as briefly as that takes, and off again right after. The app runs on a local model meanwhile. Such a test asks cloud and local models the same questions, so they can be compared. A test of the local models themselves uses no cloud model at all.
- Local AI can do every job that the cloud models do, because some users have no cloud plan: judging, checking, picking, choosing a strategy, running the feed and the screen, and ideas for the loop. A new job for a model is only finished when it also works with a local one alone.
- Local models get more attention than the cloud ones, because they need it. Their harness (`server/local`: engine options, context, seats, the form of a question and of an answer) is improved again and again, as part of the learning loop. `server/exam.ts` gives every model all the jobs of an agent, on made-up situations where code knows the right answer, and measures how often it is right, how often an answer cannot be used, and how long it takes. Run it again after every change to the harness or to a prompt; a change that makes any job worse is undone.
- A local model may do a job only when it passed the exam for it. Models that cannot do several jobs at the same time without failing do not get several. Every result is saved for cloud and local models alike, with at least 20 answers for each job, so both can be compared fairly.
- Downloaded models are quantized by Unsloth whenever Unsloth has made them, otherwise by the maker or a well-known group. A large model may leave no less than 3 GB of RAM free for the user.
- Local AI means models that chat. Models for pictures and videos, and helpers that only read, are never listed, loaded, downloaded or tested here.
- Addresses and names of tracked wallets stay in the database on this computer: never in code, tests, documents or pictures. A tracked wallet's buy is a clue for the feed, never a reason to buy by itself.
- The owner's [Local AI Agent](https://github.com/1Clide1/Local-AI-Agent-Tool) is the baseline for everything about local models. Look at it every time before changing `server/local`: which options, context, memory limits and models were found to work best. Where a measurement on the desk's own questions says otherwise, the measurement wins, and the comment says so.
- Real money copies a trade only when both models checked it and the strategy is proven (`isProven`). So a trade of the bot alone is never copied.
- There is one paper pool of $100, traded by one strategy at a time. The rules are in `server/engine/pool.ts` and `RULES`. Code decides when a strategy has to go and when the pool is empty; a model only chooses among the strategies code allows.
- The pool is refilled only when it is empty and nothing is open. Every refill is counted, and is never shown as profit.
- An unproven strategy trades at half size. All others follow the same coins without money.
- The rules live in `shared/playbook.ts`. The page, the prompts and the code all read them from there. Change a rule there, not in a prompt.
- Stops, sizing and limits are code. No model can widen a stop, raise a size or skip a veto.
- Never try to get past a bot check: no hiding automation, no solving checks. The app uses public data and official APIs, and does not control other sites. When a site refuses, the app stops and says so.
- Agents work the app's own trading screen (`server/terminal.ts`) through the typed commands in `server/agents/pilot.ts`. Anything that is not a known command on something they can see is refused.
- Agents may adjust only the order of the feed and the search filters, in `server/agents/tuning.ts`. Safety filters can get stricter than the user set them, never looser.
- A coin is bought once, by one strategy, and never again, whatever the result. That also goes for the next pool. Only when the user starts again does a new record begin.
- Profits are sold in several slices (clipping). A stop-loss sells everything at once.
- A phone can only look (`server/phone.ts`): on the home network, with the code from the app, and off at every start. It reads only what is in `PHONE_READS`, through `forPhone`, and never wallets, folders or sign-ins. A control that changes something gets the class `pc-only`.
- Backtests come first: at the start, and as the first work of the learning loop (`server/backtests.ts`). Every strategy is tested on every coin the app found and did not filter out, with trades of up to a day, a week, a month, three months and a year. New paper buys of the desk wait for the first round, for ten minutes at most. Stops, sales and what the user buys never wait. A backtest can show that a strategy loses; only prices from after it was written can prove it.
- Filtered coins are tested apart, against the kept ones, from the moment of the decision (`server/engine/filterTest.ts`). The result never loosens a safety filter by itself.
- `null` means unknown. Never turn it into zero, and never show an estimate as a measurement.

## How this project is built

- **Who codes what.** Large jobs go to the Claude and ChatGPT threads: anything over several files, the database, tests of strategies, the loop, and always money, stops and secrets. Small jobs go to Grok or Gemini when they are available and have usage left: one page detail, a text, a document, one small test. Claude or ChatGPT reads that work before it is merged, and the code reviewer approves it like any other. When Grok and Gemini are not available, small jobs do not wait.
- ChatGPT can only work about 35 minutes in every 5 hours. So it gets small and medium pieces that are finished on their own: about 7 minutes, 300 lines and 5 files each, at most 4 in a round. A piece that takes longer than 12 minutes is split, never thrown away. It builds until 80% of the 5-hour limit, with unit tests for the pieces it finished; testing the code as a whole is the reviewer's work. From 80% to 100% the limit belongs to the app, where ChatGPT is switched on as an agent and is measured, and switched off again when its next round of building begins. Large work goes to Claude, or to Neon where its rules allow it, or is cut up first. Measured again when its limits or its model change (`docs/USAGE.md`).
- Gemini 4 Neon (thread "Neon builder (paired with Claude)", through Antigravity) gets medium jobs once it has passed its test: accessibility, formulas with their tests, pages, local models. Money, stops, keys of the wallet and the database stay with Claude and ChatGPT.
- This split is checked once a month against new results for coding, from at least two independent sources, next to what we saw here: how often the work of each model had to be fixed. When the numbers changed, the rule is rewritten to fit them, and the user hears what changed and why. Last checked on 2027-01-01: on Terminal-Bench 4.1 ChatGPT (GPT-6.3 Astra) had 68 to 72% and Claude 66%; on SWE-bench Pro Claude led with 90 to 93%, Grok 4.5 had 65% and Gemini 3.1 Pro 54%. The sources mix results of makers with independent ones and do not agree on everything.
- ChatGPT is paired with Claude in the main thread. Work in parallel in a separate worktree on the next part the main thread needs. Agree on file ownership before editing, reserve specific lines for any shared wiring, and leave the main thread's changes alone. Send Claude each finished commit with test results and anything still unchecked.
- The app has one learning loop, for everything in it: strategies, ways of selling, models, briefings, the feed, and later real trades. No part gets a loop of its own. It runs by itself, again and again: measure, try one change, test it, keep it or undo it, and go on from the best version.
- Once that loop is confirmed to work, it is made to work with real money as well. Confirmed means that the code reviewer approved it and that it went a whole round on paper: a change was found, proven on new prices, used by the pool, and kept or undone on its results. Then real trades feed the same loop with their real prices and costs, and a change reaches real money only after it was proven on paper. The loop never turns real money on, and never changes the user's limits, the readiness checks or the wallet.
- Paired threads never overlap. Every part of the work, every file and every migration number has one owner at a time. Before a thread edits something that another one owns, it asks, and waits for the yes. The main thread keeps the list of who owns what and settles doubts. Work that turns out to overlap goes to the owner of the file; the other thread drops its copy.
- Paired models work at the same time, each on a different part of the app, never both on the same work. While one tests the app, the other builds or tests another part. The code reviewer and its helper divide a commit before they start, and the reviewer puts the results together. Heavy runs still take turns, so the PC stays usable.
- The plan is `docs/LEARNING_LOOP.md`. Its "Changed since" list wins over the rest.
- Claude leads in the main thread. The Grok that builds is the thread "Grok (paired with Claude)", and no other. It builds separate parts at the same time, in its own copy of the code, so the two never edit the same files. Claude checks and runs Grok's work before using it.
- The code reviewer thread tests rules with made-up cases (`tests/properties`) and watches the running app. It may check code only when a whole batch is finished and ready to go into `main`, and never before: no work in progress, no single part, no commit on the testing branch. Nothing goes into `main` without that check. Until then the threads that build run their own tests, and a piece that passes them goes to `learning-loop`.
- **The code reviewer is paired with Gemini Neon,** because both get much done for little usage. They divide the commit before they start, and nobody checks what their own model wrote: the reviewer (Claude) takes the work of Neon and ChatGPT, Neon the work of Claude and ChatGPT. Money, stops, secrets and the phone door are always read by the reviewer as well. Neon works by the instructions of the reviewer's thread: made-up cases, the broken rules, the running app. It reports faults with the steps that show them, and approves nothing. Only the reviewer says APPROVED, after checking what Neon found.
- **A review begins only with enough usage to finish it.** Just before it, both limits of both are read, and the work is estimated: the size of the change, the property tests, the broken rules, trying out the app, and a second round for the fixes. It begins when that estimate and half as much again fits into what is left of the week, and the 5-hour limit is less than 20% used. Otherwise it waits for the reset, or is cut into parts that each end with a result, security first. The user sees the estimate before, and the real use after. Neon keeps 20% of its week free for it.
- One request names one commit. The answer is APPROVED or NOT APPROVED with what must change. After fixes, only the changes and what they touch are checked again. If a batch is not approved, everything is fixed and it goes back to the reviewer, as often as it takes. The user has said yes to that for good and is not asked again.
- `learning-loop` is the testing branch. It gets every commit right away, also on GitHub, once the tests of what changed pass and the commit was searched for secrets and personal details.
- `main` gets nothing until the code reviewer has approved that exact commit. What it finds is fixed first, with a test that failed before the fix. Then the approved commit goes to `main`, with a version number and a tag.
- After the reviewer has approved a batch, the main thread brings README.md up to date: what the app does, how it works and how to run it, with pictures and GIFs of the real app where they help. That commit may only change documents and pictures, so it needs no second review.
- A part is finished only when the running app uses it: something calls it at the right moment, its result is saved and changes what the app does or shows, and a test proves that whole way. A module with good tests that nothing calls is half a part, and is reported as open.
- One commit for one change, with every file that belongs to it: code, tests, broken rules, documents, pictures and the version number. No separate commits for parts of the same change, so there are few commits. Changes that have nothing to do with each other stay apart.
- The repository becomes public once the first approved version is pushed, and GitHub Actions stays switched off. Everything pushed can be read and copied by anyone, forever. Before every push, look for keys, passwords, wallet addresses, e-mail addresses, folder names of this PC and pictures that show any of them.
- Commits use the owner's GitHub no-reply address, never a personal one.
- Only the owner can push or open pull requests. Branches and version tags cannot be force-pushed or deleted. Leave those rules on, and never use `--force`.

## Records

- Everything the app saves goes through `server/store.ts`. Nothing else may open the database; ESLint refuses it.
- Saving checks the record (`server/db/records.ts`), writes it to a small local file and returns at once. PostgreSQL gets it moments later and checks it again. Stops never wait for the database; new buys do.
- A record that fails a check goes to `data_issues` with the reason. It is never used, guessed or quietly repaired. After 30 days it is removed (`purgeWrong`), only when that day's backup was tested.
- Migrations in `server/db/migrations` are numbered and run once. Never edit one that is on `main`: add the next.
- Starting again never deletes trades or lessons.
- Passwords are in `database.local.json`, which git ignores. Never print or copy it.

## Design sources

The three X posts the user linked are inspiration, not requirements. The Jev model is not used.

## Code

- TypeScript run directly by Node (erasable syntax only, `.ts` in import paths). `shared/` is the contract between server, engine and web.
- `const` only. No `let`, no `var`.
- Every variable, parameter and field has a real type. `any` is not allowed: not written, not implicit, and not hidden in what a library or `JSON.parse` returns. TypeScript may work the type out from the value; where it cannot, write it.
- Reuse types: share them from `shared/types.ts`, or build on them with `Pick`, `Omit` and `Partial`, instead of writing the same shape twice.
- Data from outside is `unknown` until it is checked. Never get around the rule with a cast. `npm run check` refuses `any` in every form, and `@ts-ignore`, `@ts-expect-error` and ESLint comments that would hide it.
- Names say what a value is or what a function does, in as few words as that takes. No one-letter names, except `x` and `y` for screen coordinates.
- Few comments: only where the reason is not obvious from the code.
- Formatted by Prettier, checked by ESLint. Types, lint, format, secrets and the tests of what changed pass before every commit.
- Never use GitHub Actions or add workflow files. All testing runs locally.
- No keys, sign-ins, trade history or browser profiles in git.

## Secrets

- No secret may ever reach GitHub, the page, a log, a prompt, a test or a reply: wallet keys, passwords, API keys, sign-ins, `.env`, `database.local.json` and everything in `data/`.
- `npm run secrets` looks for them in every file, and is part of `npm run check`. Git runs the same check on every commit before a push (`.githooks/pre-push`), also for secrets that a later commit removed. Never skip it with `--no-verify`, and never loosen it to get a push through.
- When it finds something, stop and tell the user where it is, without repeating it. A real key that was ever in a commit has to be replaced, not only deleted.
- Free keys for price data are in `.env.data`, which git ignores, apart from the wallet in `.env`. Only the user enters them, in a private field or the file. Only `server/dataKeys.ts` reads them, and no agent opens the file.
- A new service, key or private file is added to `tools/checkSecrets.ts` and `.gitignore` before it is used.
- Code reads a secret in one place, keeps it in memory and never puts it in an error, a state or a record. `tests/secrets.test.ts` proves it for the wallet key and the database passwords.

## Working on it

- The main thread works without stopping until everything that was asked for is done, or until one of its own limits is 98% used. It does not slow down or pause earlier to save usage; the warnings at 80% and 90% still come.
- Every thread, main or paired, works until one of its limits is 98% used. Then it commits what it has, says what is open, waits, and goes on by itself 30 seconds after the reset if its session is still open. This repeats until everything is done.
- When a thread is at 98% and another model has usage left, that model takes over the open work until the reset. Before 98%, the thread hands it a note: the commit, what is open, which files it now owns, and what it may not touch. After the reset the first thread checks that work and takes its files back. With no other model available, the work waits.
- A takeover changes no other rule: no model approves its own work, nothing goes to `main` before the code reviewer approved it, and work about money, stops and secrets waits for the strong model.
- Do not stop between prompts while something that was asked for is still open. Go on with the next step while a review or a long check runs. Stop only for a suggestion that would make the request genuinely much better, or for what only the user can do.
- `docs/PROGRESS.md` lists everything that was asked for and where it stands. Bring it up to date with every batch.
- When the app is tested, the user can watch: open it in the preview of the thread and show pictures there, not only in a hidden browser.
- The view of the app in the thread always shows the newest version that runs. After every restart or new build of the app it is loaded again and looked at. When the app is switched off, the view is closed.
- Heavy checks run with few processes at once (`maxWorkers` in `vite.config.ts`, `AT_ONCE` in `tests/properties/broken.ts`). The PC crashed once while every core was busy.

## Testing and review

- While building, a thread runs only the tests that cover what it changed (`npx vitest related --run <files>`), and `tests/broken.test.ts` when the text of a broken rule may have changed. The whole `npm run check` runs once for a batch, right before it goes to the code reviewer. Nothing goes to `main` without it.
- Before writing or reviewing tests, read how the Blood language does it: its [testing guide](https://raw.githubusercontent.com/anomalyco/blood/v0.0.19/docs/guide/testing.md) and its [verify library](https://raw.githubusercontent.com/anomalyco/blood/v0.0.19/pkg/verify/README.md). We borrow the ideas, not the language.
- Test a rule with made-up cases (`holds` in `tests/properties/check.ts`). A failure shrinks to its smallest case and prints how to replay it.
- Compare a fast calculation with a slow one that is obviously right. For anything with states, visit every state that can be reached.
- A test that never reaches the case proves nothing, so count the cases that matter and fail when there are too few.
- Say how sure a result is: proved (every state was visited), sampled (random cases passed) or unknown. Never call sampled proved.
- Every safety and money rule has an entry in `tests/properties/broken.ts`. `npm run test:broken` breaks each one in memory and expects its test to fail.
- Code is reviewed with the `mattpocock-skills:code-review` skill: once against these rules and once against `docs/LEARNING_LOOP.md`, reported apart. Then the property tests run on that commit.
