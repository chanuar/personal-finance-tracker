# ![Personal Finance Tracker](assets/finance-header.svg)

Ever checked your bank balance and thought, _“Where did all my money go?”_

Me too! So I'm building a small app to find out.

I want to see how much I spent this month across all my accounts. Moving €200 from checking to savings should add **€0** to that total.

The first screen checks local SQLite storage and the configuration for [Enable Banking](https://enablebanking.com/accounts-api/). The command line can import Spanish Trade Republic statements. Live bank sync is still in development.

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
- `statements/` holds local PDF statements.

To check the banking configuration, copy `.env.example` to `.env.local` and fill in the application ID. The HTTPS callback is reserved for the future consent flow. Keep the private key and financial data outside the repository.

</details>

<details>
<summary>Import a Trade Republic statement</summary>

Place a text-based Spanish PDF for a Trade Republic EUR current account with a Spanish IBAN in the local `statements/` folder. This step works offline without bank credentials.

Run `npm run statement` to validate the PDF without opening the database. PDF.js reads the columns by position. The importer checks each running balance and reconciles the opening balance, credits, debits and closing balance. It prints counts and keeps descriptions and amounts private.

To save the entries, initialize or migrate the local database and explicitly apply the import.

```sh
npm run db:migrate
npm run statement -- --apply
```

If several PDFs are present, select one with `npm run statement -- --file example.pdf`. Add `--apply` to save it. Only regular files in the local statements folder are accepted.

The importer identifies accounts by a hash of the IBAN. Reimporting the same file is a no-op. For overlapping statements it compares the booking date, position within the day, running balance, amount and original description. A conflict rolls back the entire import. The PDF date is treated as the booking date. Operation dates remain unknown.

</details>

<details>
<summary>Database and development checks</summary>

Run `npm run db:migrate` to initialize the financial tables or apply reviewed migrations. Opening the setup page only checks SQLite. For schema changes, edit `src/server/database/schema.ts`, run `npm run db:generate` and review the SQL and snapshots in `drizzle/`. Test migrations on a disposable database first.

Each account uses one currency. Balances and transactions use signed integer minor units. A debit of €60 is stored as `-6000`. The operation date and booking date can differ.

- A bank connection can expire and be replaced without changing the account's history.
- `transactions` holds the entries used for reporting and any manual corrections. `transaction_sources` keeps separate bank and statement records. Matching PDF entries with bank feeds is still in development.
- Statement files are identified by their SHA-256 digest per account. Each row has its own source key so two identical purchases can coexist.
- `transaction_links` pairs settled debits and credits in the same currency. An internal transfer must cover both entries in full across two accounts. Reimbursements can be partial and cannot exceed either entry. Remove and recreate a link in one database transaction to correct it.

Run `npm run check` for formatting, lint, types and all tests. Run `npm run build` for the production build.

- `npm run test:unit` validates the banking configuration.
- `npm run test:integration` exercises temporary Git repositories, SQLite migrations, financial constraints and the rendered setup page with synthetic data.
- `npm run check:history` checks the commits available locally for message format, private files and common credential patterns.

The pre-commit hook checks the staged files and runs ESLint and Prettier. Use a short English [Conventional Commit](https://www.conventionalcommits.org/en/v1.0.0/) subject such as `fix(db): preserve account history`. The commit hook checks the format and the 72-character limit. The pre-push hook checks each outgoing commit and runs `npm run check`.

Review the staged diff yourself. Pattern checks can miss secrets. Keep real credentials out of examples and tests.

</details>
