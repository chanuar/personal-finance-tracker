# ![Personal Finance Tracker](assets/finance-header.svg)

Ever checked your bank balance and thought, _“Where did all my money go?”_

Me too! So I'm building a small app to find out.

I want to see how much I spent this month across all my accounts. Moving €200 from checking to savings should add **€0** to that total.

The first screen checks local SQLite storage and looks for the configuration needed for [Enable Banking](https://enablebanking.com/accounts-api/). Bank connections and statement imports are still in development.

## Run locally

Use the Node.js version in `.node-version`. You can start without bank credentials.

```sh
npm ci
npm run dev
```

Open **[the local setup page](http://127.0.0.1:3000)**. It checks the files on your computer without contacting your bank.

<details>
<summary>Local storage and configuration</summary>

On Windows the app uses `%LOCALAPPDATA%\PersonalFinanceTracker`. On other systems it defaults to `~/.local/share/PersonalFinanceTracker`.

- `finance.sqlite` stores the local database.
- `keys/` holds one private RSA key in PEM format. The setup page only checks for the file.
- `statements/` holds bank statements for future imports.

To check the banking configuration, copy `.env.example` to `.env.local` and fill in the application ID. The HTTPS callback is reserved for the future consent flow. Keep the private key and financial data outside the repository.

</details>

<details>
<summary>Database and development checks</summary>

Edit `src/server/database/schema.ts`, run `npm run db:generate` and review the generated files in `drizzle/`. Apply reviewed migrations with `npm run db:migrate`. The initial schema has no financial tables.

Run `npm run check` for formatting, lint, types and all tests. Run `npm run build` for the production build.

- `npm run test:unit` validates the banking configuration.
- `npm run test:integration` exercises temporary Git repositories, SQLite databases and the rendered setup page with synthetic data.
- `npm run check:history` checks the commits available locally for message format, private files and common credential patterns.

The pre-commit hook checks the staged files and runs ESLint and Prettier. Use a short English [Conventional Commit](https://www.conventionalcommits.org/en/v1.0.0/) subject such as `fix(db): preserve account history`. The commit hook checks the format and the 72-character limit. The pre-push hook checks each outgoing commit and runs `npm run check`.

Review the staged diff yourself. Pattern checks can miss secrets. Keep real credentials out of examples and tests.

</details>
