# Progress

What was asked for, and where it stands. The plan itself is in [LEARNING_LOOP.md](LEARNING_LOOP.md).
**Done** means built, tested, reviewed and on GitHub. **Built** means it waits for the review.

## The 13 steps

| Step | What                                        | Status                                                                                                                                                                                                                                     |
| ---- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1    | Database, records, price guard              | Done, v0.2.0                                                                                                                                                                                                                               |
| 2    | Launchpad switches, $1M rule, the feed      | Done, v0.3.0                                                                                                                                                                                                                               |
| 3    | Free bundler scanner for every coin         | Done, v0.6.0                                                                                                                                                                                                                               |
| 4    | Wallet tracker                              | Built with the user's own list. Results of following them are being measured                                                                                                                                                               |
| 5    | One pool, switching, longer trades          | Pool, switching and catching up after a pause built. Longer trades run in the lab every day, without money, until one passes                                                                                                               |
| 6    | Prove the strategies: backtests, blind test | Backtests and the blind test built, v0.8.0. Waiting for enough candles                                                                                                                                                                     |
| 7    | Briefings for the agents                    | Built for judging coins, saved with each decision, and tested against the same question without it. Still to add: the rules, market cap groups, lessons, and one for every other role                                                      |
| 8    | Agents and models                           | Models are asked about the target, stop and time limit of the strategy in charge and graded the same way, compare the whole feed, and pick coins from it. The best model for each job and the sign-in for Gemini and ChatGPT are not built |
| 9    | Projections before each trade               | What similar coins made is written down before each buy, shown with the trade and checked afterwards. It can stop a buy. It does not replace the confidence of the models yet: that waits until it proves right                            |
| 10   | The live desk                               | Pool, agents around the feed and fast charts built. Rest to do                                                                                                                                                                             |
| 11   | Analytics                                   | First charts exist. Most is not started                                                                                                                                                                                                    |
| 12   | System check, then the learning loop        | Not started                                                                                                                                                                                                                                |
| 13   | 14-day trial, report, real money            | Not started. Only the user turns real money on                                                                                                                                                                                             |

## Asked for along the way

| Request                                                                        | Status                                                                                                                |
| ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| One $100 pool, refilled when empty, refills counted                            | Done, v0.5.0                                                                                                          |
| The strategy's name changes smoothly                                           | Done, v0.5.0                                                                                                          |
| Agents wrap around the feed, a switch per model, dimmed when out               | Done, v0.5.0                                                                                                          |
| The fastest possible chart                                                     | Done, v0.5.0: 0.03 s for the top coins                                                                                |
| $1M about an hour after it was made is a scam                                  | Done, v0.4.0                                                                                                          |
| Smaller coins below the others, only to look at                                | Done, v0.4.0                                                                                                          |
| Database, price guard, void the false trade                                    | Done, v0.2.0                                                                                                          |
| Public repository, protected branches, no GitHub Actions                       | Done                                                                                                                  |
| README with pictures after every approved batch                                | Done each time                                                                                                        |
| Every variable has a real type, no `any`                                       | Done, v0.3.0                                                                                                          |
| Which exchanges list a coin, by its address                                    | Done, v0.6.0                                                                                                          |
| Follow coins that are not bought, and learn from every no                      | Built, v0.7.0                                                                                                         |
| Searching and sorting on a cheap model, analysis on a strong one               | Models are compared on the same questions now, v0.7.0. Choosing follows from the results, step 8                      |
| Cost, speed and accuracy of each model in the database                         | Built, v0.7.0                                                                                                         |
| No made-up data, wrong data removed, the rest kept forever                     | Built, v0.7.0                                                                                                         |
| Market mood, coins to watch, projects that pay holders back                    | Built, v0.7.0                                                                                                         |
| The most important data in charts                                              | First charts built, v0.7.0. The rest in step 11                                                                       |
| Agents take part in the tests, and the loop learns from it                     | Not started, steps 6 and 12. Following coins and comparing models already grade the agents on live prices             |
| AI models on this computer: use, compare, refuse, search, download             | Built. Answers proven on the processor; on the graphics card once it is free                                          |
| Cloud and local shown apart                                                    | Built                                                                                                                 |
| Local models as quick as the cloud                                             | Measured: 0.8 s (4B) and 1.2 s (9B) against 1.7 s for Sonnet. Accuracy is being measured                              |
| Every model compared, cloud and local, for the analytics                       | Built                                                                                                                 |
| What a local model costs: context, compression, RAM, GPU, processor            | Built                                                                                                                 |
| A file with what matters when the context is compressed too often              | Built. Not needed so far: every question fitted                                                                       |
| Models in "local models", move to another drive, delete to the recycle bin     | Built                                                                                                                 |
| Used-up limits at 100%, warning at 95%, asleep at 98%                          | Built                                                                                                                 |
| Take over and trade on paper by hand, saved coins, chart ranges                | Built                                                                                                                 |
| Icons for launchpads, sections in the feed, "Watch only" instead of "Test"     | Built                                                                                                                 |
| Coins that nearly meet the rules are contenders                                | Built                                                                                                                 |
| Agents read the whole feed as one list                                         | Built                                                                                                                 |
| Profitable from 50% wins, real money recommended from 60%                      | Built as checks. Needs results                                                                                        |
| The loop also tries sizes, targets and how many days to hold                   | Not started, steps 5, 6 and 12                                                                                        |
| A published baseline of what was learned, for new users                        | Not started. Needs enough results                                                                                     |
| Heads-up at 80% and 90% of a limit, and work goes on after the reset           | Built                                                                                                                 |
| Paper trades say what is held, by which strategy and what sells it             | Built                                                                                                                 |
| The best local model works by default, named after the model                   | Built                                                                                                                 |
| Confirm which traders really make money, and find more of them                 | Built: worked out from their own trades. A public Telegram channel adds more                                          |
| Low slippage, on paper and for real buys                                       | Built, 1% unless changed. The rise since the decision counts too                                                      |
| The cloud decides on buying and selling while it has usage left                | Built                                                                                                                 |
| Trading ideas from two videos                                                  | Built as three candidates in the lab. They need five-minute prices, which are still being collected                   |
| Stops and targets that were passed while the app was off                       | Built: found in the candles of that time, sold at the price of then                                                   |
| Cloud models in a tidy list: providers left, details right                     | Built                                                                                                                 |
| Models read what the desk measured before each question                        | Built, with a test of whether it helps. Choosing a strategy and the feed get results already                          |
| Squarer buttons and switches, each corner a little different                   | Built                                                                                                                 |
| Top row of the screen lined up                                                 | Built                                                                                                                 |
| Feed prices stay fresh while a trade is open                                   | Built: every 8 seconds, was up to 70                                                                                  |
| Coin pictures in the feed, on the coin's page and in every list of the desk    | Built. Only pictures kept by Jupiter are loaded                                                                       |
| The activity names the local model that was in use                             | Built                                                                                                                 |
| What is held now, in the top row with a way to the details                     | Built                                                                                                                 |
| Trend, swing and mean reversion strategies from the user's list                | Built as three candidates in the lab. They need more price history                                                    |
| Longer trades need 60% wins, ideally 70%, and 70% certainty that it is no luck | Built                                                                                                                 |
| Menus in the style of the app, that fit every window                           | Built for all four menus. The feed is readable on a narrow screen again                                               |
| How many coins each model compares at once, how fast and for how much          | Haiku and Sonnet measured, 80 at once. Local models follow when the PC is free                                        |
| Is a dearer model worth it, on the same real coins                             | Built in the analytics. Needs 50 shared results                                                                       |
| Models pick coins from the whole feed, and get stricter when that is proven    | Built. Followed without money, bought on paper after the judges                                                       |
| The feed offers as many coins as the model can compare                         | Built                                                                                                                 |
| Splash screen and guided first start with a character                          | Not started. Comes last                                                                                               |
| Hourly, daily, monthly, yearly and all-time tests: back, blind and future      | Results per period, backtests and blind test at three lengths built, v0.8.0. The future test for longer trades is not |
| More strategies with evidence that they work                                   | Not started, step 6                                                                                                   |
| Optional sign-in for Gemini and ChatGPT                                        | Not started, step 8                                                                                                   |
| Loop may use Claude up to 95% of the week                                      | Not started, step 12                                                                                                  |
| Tested 8 hours a day                                                           | Not started, step 13                                                                                                  |
| Trial: a week on paper, then a week with the user's small wallet               | Not started, step 13                                                                                                  |
| PDF report by e-mail on day 14, once                                           | Not started, step 13                                                                                                  |

## Decisions that wait for the user

- The finished screen, in dark and light (step 10).
- Turning on real money (step 13).
