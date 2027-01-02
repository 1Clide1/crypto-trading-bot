# What work really uses

Measured, to estimate the next build order. A piece is one finished commit of a usual size: 300 to 600 lines with its tests. Percentages are of the limit of that plan, so they say nothing about which model is better.

| Date       | Who                   | Work                                                                                                                                        | Time      | 5-hour limit | Week     |
| ---------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | --------- | ------------ | -------- |
| 2027-01-01 | ChatGPT, medium       | Market strip, feed from $20K, selling in steps, entry of the Runner, half of the coin kinds: about 5 pieces                                 | 35 min    | 97%          | 15%      |
| 2027-01-01 | Claude, low           | Phone view, backtests, filter test, real costs, history of filtered coins, older phones, checks of the work of ChatGPT: about 9 pieces      | 2.5 hours | about 35%    | about 5% |
| 2027-01-01 | Qwen4 on this PC      | One line on the page, about a tenth of a piece. Claude wrote the job and checked it                                                         | 50 s      | none         | none     |
| 2027-01-02 | Gemini 4 Neon, medium | Gemini free-tier model, 3 small test commits, candle indicators, WCAG 2.2 AA audit + small fixes, `neonUsage.ts`: about 3 pieces            | 18 min    | 17%          | 4.9%     |
| 2027-01-02 | Gemini Neon, medium   | Gemini as a model, three small jobs, usage script, test endpoint, model choice, indicators, WCAG check: about 12 pieces, measured by Claude | 50 min    | 37%          | 9%       |

So a piece takes ChatGPT about 20% of its 5-hour limit and 3% of its week, and Claude about 4% and 0.6%. Only one evening was measured, so a third more or less is normal.

## Which models there are

Read on 2027-01-01. All models of one provider share its limits. Look again before each estimate.

| Provider                    | Models                                     | Measured                                                        | Now                                                                |
| --------------------------- | ------------------------------------------ | --------------------------------------------------------------- | ------------------------------------------------------------------ |
| ChatGPT                     | GPT-6.3 Astra, 6.2 Sol, 6.1 Terra, 6 Luna  | Astra at medium: 3% of the week for a piece. Others unknown     | Week 31%, 5 hours 100% until Jan 2, 12:56 AM                       |
| Claude                      | Opus 5.6, Sonnet 5.6, Haiku 5.5, Fable 5.2 | Opus: about 0.6% of the week for a piece. Others unknown        | Week 95% until Jan 5, 5 PM                                         |
| Grok Build                  | Grok 4.7, 4.6, Composer 2.5                | Unknown                                                         | Out until about Jan 5                                              |
| Gemini, through Antigravity | Gemini 4 Neon (medium)                     | About 1.6% of the week and 5.7% of 5h per piece (1st run)       | Week 4.9% (resets Jan 9, 12:55 AM), 5h 17% (resets Jan 2, 5:55 AM) |
| On this computer            | Qwen4 35B and smaller ones                 | No limit. Not measured as builders, they do the jobs of the app | Ready                                                              |

## Gemini 4 Neon

Checked with `node tools/neonUsage.ts` (`agy usage --json`). What cannot be read is `unknown`, never `0` and never a guess.

| Read at (local)  | Job                                                    | Minutes | 5-hour limit | Reset          | Weekly limit | Reset           | Note                                          |
| ---------------- | ------------------------------------------------------ | ------- | ------------ | -------------- | ------------ | --------------- | --------------------------------------------- |
| 2027-01-02 00:55 | Before Job 1 (Gemini free-tier model)                  | —       | unknown      | unknown        | unknown      | unknown         | `agy usage --json` asks to sign in standalone |
| 2027-01-02 01:02 | After Job 1 (Gemini free-tier model)                   | 7       | unknown      | unknown        | unknown      | unknown         | `agy usage --json` asks to sign in standalone |
| 2027-01-02 01:08 | After Job 2 (three small test commits)                 | 4       | unknown      | unknown        | unknown      | unknown         | `agy usage --json` asks to sign in standalone |
| 2027-01-02 01:11 | After Job 3 (candle indicators)                        | 3       | unknown      | unknown        | unknown      | unknown         | `agy usage --json` asks to sign in standalone |
| 2027-01-02 01:16 | After Job 4 (WCAG 2.2 AA audit + fixes)                | 4       | unknown      | unknown        | unknown      | unknown         | `agy usage --json` asks to sign in standalone |
| 2027-01-02 01:13 | After Jobs 1–4 (read by Claude via `agy usage --json`) | 18      | 17%          | Jan 2, 5:55 AM | 4.9%         | Jan 9, 12:55 AM | First real measurement (all 4 jobs together)  |

To measure next: Sol, Terra or Luna, and Sonnet, each on one small piece that a stronger model checks. When a smaller one is good enough, the week lasts longer.

## Estimate of 2027-01-01 for the build order

| Part                                                   | Pieces            |
| ------------------------------------------------------ | ----------------- |
| A. Tidy up, renumber migrations                        | 0.5               |
| B. Trade the best tested strategy                      | 3                 |
| C. CoinGecko, Meteora, the key field                   | 4                 |
| D. Filter, costs, year, indicators                     | 5                 |
| E. Each model on the same data, Priority, stricter bar | 4                 |
| F. Runner                                              | 4                 |
| Own strategies                                         | 6                 |
| Local models                                           | 3                 |
| Database on another drive                              | 3                 |
| Rest of the plan, A to F                               | 8                 |
| WCAG                                                   | 5                 |
| Together                                               | 45.5, or 30 to 61 |

ChatGPT has 67% of its week left until 98%, which is about 22 pieces. That covers A to E and the Runner.
