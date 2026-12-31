# Security

Please report a security problem privately: open the **Security** tab of this repository and choose **Report a vulnerability**. Do not open a public issue for it, and never include a wallet key, a password or a recovery phrase.

Only the newest version on `main` is looked after.

## How this app treats secrets

- It runs on your own computer and only answers requests from it.
- Your wallet key stays in `.env` or in memory, and your database passwords in `database.local.json`. Git ignores both files.
- Real trading is off at every start and locked until paper trading passes every check.

Never commit either file. If a key was ever shared, move the funds to a new wallet: removing it from the code does not make it safe again.
