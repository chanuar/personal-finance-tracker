# ![Personal Finance Tracker](assets/finance-header.svg)

Ever checked your bank balance and thought, _“Where did all my money go?”_

Me too! So I'm building a small app to find out.

I want to see how much I spent this month across all my accounts. Moving €200 from checking to savings should add **€0** to that total.

The app stores records locally in SQLite. It can import Spanish Trade Republic statements and request read-only account access through [Enable Banking](https://enablebanking.com/accounts-api/). Live sync is still being validated.

## Run locally

Use the Node.js version in `.node-version`. You can start without bank credentials.

```sh
npm ci
npm run dev
```

Open **[the local app](http://127.0.0.1:3000)**. Before the database is ready, the setup page checks local files without contacting your bank. Run `npm run db:migrate` to initialize the tables or apply reviewed migrations.

### Pulso

The dashboard opens the latest month with booked transactions, preferring EUR. Switch currencies to see separate totals. Month navigation skips months without activity in the selected currency.

- **Resumen** shows spending, income, savings and net cash flow. Switch between bars and lines. Select a day to inspect it, or use the arrow keys and Enter. **Sin vivienda** excludes expenses categorized as Casa, Vivienda, Alquiler or Hipoteca.
- **Evolución** uses the same monthly totals as Resumen. **Tendencia** plots up to 3, 6 or 12 calendar months as bars or lines. Months without booked entries appear as gaps. Choose a month to open its summary. **Comparar** shows how income, spending, savings, net cash flow and categories changed between two recorded months in the same currency. The current month can still change.
- **Movimientos** filters by bank, category, type and search text. Search includes Bizum contacts and personal descriptions. The spending and income filters show adjusted totals alongside original amounts.
- **Cuentas** opens on **Reparto**. Select a bank or a month in its history to open **Detalle**. The charts use the last observed balance per month and currency, from a bank snapshot or a Trade Republic statement. The history grid identifies the currency and balance source. Select a letter to see the balance date and bank details. Missing balances stay blank. A partial total includes only banks with a balance for every account in that currency. **Actividad** includes transfers in each bank's activity and excludes confirmed internal transfers from combined cash flow.
- **Suscripciones** lists active plans across months for the selected currency. Add a plan by hand or review a suggestion. The monthly average spreads the estimated annual cost across twelve months. A charge can fall just across a month boundary without moving the expected billing day. Archiving only stops local tracking.
- **Bizum** shows incoming and outgoing payments and shared purchases. Search by sender or recipient when the bank provides a name. Open a received payment and choose **Marcar como reembolso**. Select the purchase month, find the charge and confirm all or part of the payment. **Desvincular** removes an allocation and its description. Both actions preserve the original bank records.

Open a transaction and choose **Añadir descripción** to add a personal label. Each link has its own description, editable from either side. Clear the field and save to remove it. Descriptions stay in local SQLite and do not affect classification or totals.

Choose **Editar categoría** to use an existing category or create one with a color. **Sin categoría** keeps a transaction uncategorized until you change it. **Restaurar clasificación automática** lets the rules decide again. In **Movimientos**, **Sin categorizar** shows expenses with a positive remaining cost and no category. Use **Seleccionar** to edit several visible transactions together.

For a recognized merchant, you can separately opt in to remembering the category for new purchases and applying it to the indicated number of matching purchases in your history. This skips manual choices, including purchases explicitly left uncategorized. A batch edit only changes the selected transactions. If the matching purchases change before confirmation, reload and review the selection again.

The dashboard reads SQLite through a same-origin request with caching disabled. **Ocultar importes** clears the search and hides amounts, Bizum names and personal descriptions on screen. The tab remembers this choice through reloads and visits to **Configuración** using session storage. Hiding amounts also hides pending matches and preserves an open subscription draft. Anyone with access to the local app can still read the data. Use **Configuración** to manage connections. Browsing stored history works without an active bank connection.

<details>
<summary>Local storage and configuration</summary>

On Windows the app uses `%LOCALAPPDATA%\PersonalFinanceTracker`. On other systems it defaults to `~/.local/share/PersonalFinanceTracker`.

- `finance.sqlite` stores the local database.
- `keys/` holds one private RSA key in PEM format. The setup page only checks for the file.
- `statements/` holds local PDF statements.
- `tls/` holds the localhost certificate and its private key.

To check the banking configuration, copy `.env.example` to `.env.local` and fill in the application ID. Keep the private keys and financial data outside the repository. The SQLite file contains session identifiers and financial records in plaintext. Protect it and any backups.

Set `REVOLUT_OWN_TOPUPS=true` in `.env.local` only if all Revolut card top-ups come from your own cards. Restart the server after changing it. Recognized credits are then internal even when the funding account is missing. Card debits require a matching credit or a balanced group of matches within five days. Repeated amounts stay unpaired. Revolut currency exchanges require both sides on the same day with the same stated target currency. These rules affect reporting only and preserve the original amounts in each currency.

</details>

<details>
<summary>Connect a bank locally</summary>

Use an active [Enable Banking application](https://enablebanking.com/docs/api/quick-start/) with restricted production access to your own accounts, AIS enabled and `https://localhost:3000/callback` registered. Only the server signs API requests. Bank requests pass through Enable Banking.

Stop the development server first. Use a trusted localhost certificate. For example, with [mkcert](https://github.com/FiloSottile/mkcert) on Windows, run the following in PowerShell. The installation adds a trusted local authority. Protect its private key and never share it.

```powershell
$tls = Join-Path $env:LOCALAPPDATA 'PersonalFinanceTracker\tls'
New-Item -ItemType Directory -Force -Path $tls
mkcert -install
mkcert -cert-file "$tls\localhost.pem" -key-file "$tls\localhost-key.pem" localhost 127.0.0.1 ::1
npm run db:migrate
npm run build
npm run bank
```

Open [bank settings](https://localhost:3000/?settings=1) and connect one bank at a time. If the bank returns to localhost on your phone, paste the complete return address in the original desktop tab within ten minutes. Keep it private. Revoke access from the app or reconnect after expiry. Local history survives both actions.

**Por revisar** in **Cuentas → Reparto** lists possible transfer pairs and unresolved bank or PDF records with eligible matches for the selected month and currency. Check the original records before choosing a match. For repeated PDF amounts, use the position within the booking day. Linking a source can update automatic classification without creating a transaction. Confirming a transfer excludes it from combined income and spending. Leave uncertain matches pending.

The dates beside each balance matter. The app uses the bank's reference date when supplied. **Captura** identifies balances dated by the time of download, including older snapshots without a reference date. Booked and available balances can differ, and a snapshot can predate the end of the month. Balance changes can therefore differ from the net movement of booked funds. Months with only a balance appear in **Cuentas** without creating transactions in **Resumen** or **Evolución**.

**Cuentas** shows the last successful sync and consent status for each connected bank. If one bank fails, the page identifies it and refreshes the others. While the browser is offline, you can still browse stored history with the local server running. Automatic checks resume when connectivity returns.

Subscription suggestions use the last two eligible charges from the same bank and merchant within 25 months. They allow four days of date variation and a 10% price change for monthly, quarterly, semiannual or yearly payments. Suggestions require confirmation. Forecasts use the saved price and billing date until you edit or archive the plan. They never create transactions or contact the provider.

While the page is open, the app checks for updates. Automatic requests are spaced at least six hours apart per connection. The first download requests 90 days for imagin and the longest available history for the other banks. Later downloads overlap by seven days. Trade Republic also supports requesting the preceding 90 days after the first sync. A successful empty period advances the next history request. Actual coverage depends on the bank.

</details>

<details>
<summary>Import a Trade Republic statement</summary>

Use a text-based Spanish PDF for a Trade Republic EUR current account with a Spanish IBAN. This step works offline without bank credentials.

In **Movimientos**, choose **Importar PDF** and select a file up to 20 MB. The local server previews the import on an in-memory copy of SQLite. Review the counts of new, matching and unresolved transactions. Duplicates and conflicting statements cannot be confirmed. If the file or database changes, preview it again. **Confirmar importación** creates a verified SQLite backup alongside the local database before saving. The app does not save a copy of the PDF.

For the command line, place the PDF in the local `statements/` folder.

Run `npm run statement` to validate the PDF without opening the database. PDF.js reads the columns by position. The importer checks each running balance and reconciles the opening balance, credits, debits and closing balance. It prints counts and keeps descriptions and amounts private.

To save the entries, initialize or migrate the local database and explicitly apply the import.

```sh
npm run db:migrate
npm run statement -- --apply
```

If several PDFs are present, select one with `npm run statement -- --file example.pdf`. Add `--apply` to save it. Only regular files in the local statements folder are accepted.

The importer identifies accounts by a hash of the IBAN. Reimporting the same file is a no-op. For overlapping statements it compares the booking date, position within the day, running balance, amount and description. Since migration 0009, new imports also record period boundaries and balances to detect omitted entries in either import order. Earlier imports retain the row checks. The importer ignores whitespace when comparing descriptions and retains both original source texts. A conflict rolls back the entire import. The PDF date is treated as the booking date. Operation dates remain unknown.

</details>

<details>
<summary>How monthly totals work</summary>

The server classifies transactions and calculates monthly totals. Open **Cuentas** and look under **Traspasos por confirmar** for unique matches across your accounts, including card top-ups. Review either side to confirm the pair. **Desvincular traspaso** restores both entries to their original treatment and removes the shared link description. Individual notes stay intact.

- `monthlyEntries` classifies booked transactions when read. A matched statement can supply a merchant missing from the bank feed. Manual edits take priority over saved merchant preferences and built-in rules. New purchases are identified by insertion order, including older transactions imported later. Bizum identifies a payment method and never creates a merchant rule.
- **Automática · Pago mensual** marks a category learned from two consecutive monthly charges you categorized alike. Subsequent charges must match the account, currency, amount, payment type and merchant or financing provider within three days of the original monthly due date. Short months use their last day when needed. A missed installment, overlapping candidates or a manual change stops the sequence. Saved merchant preferences take priority. Use **Sin categoría** to clear a match or **Restaurar clasificación automática** to evaluate it again. This rule leaves bank records and subscriptions unchanged.
- `monthlySummary` groups by booking month and currency. Cash flow uses the actual dates of receipts and payments. Savings use income minus net spending. Interest counts as income and financing payments count as spending. Investment purchases and sales affect cash flow only.
- For incoming payments, Pulso also checks the bank transaction code for an explicit Bizum label. A matching code and subcode from a known Bizum on the same account only suggests **Posible Bizum**. The app stores a fingerprint of that pair when supplied during sync. Use **Marcar como Bizum** to confirm one credit. Undo with **Quitar marca de Bizum** after removing any reimbursement links.
- An unlinked Bizum receipt counts as an inflow and income. A confirmed reimbursement reduces the original purchase and removes the allocated portion from income, even across months. An identifiable unlinked refund reduces spending when received. A later link moves that adjustment to the purchase month.
- Transfer suggestions require opposite amounts, the same currency, different accounts, booking dates within five days and supporting evidence. Only a confirmed link excludes both sides from cash flow and savings.

</details>

<details>
<summary>Database and development checks</summary>

Run `npm run db:migrate` to initialize the financial tables or apply reviewed migrations. Opening the setup page only checks SQLite. For schema changes, edit `src/server/database/schema.ts`, run `npm run db:generate` and review the SQL and snapshots in `drizzle/`. Test migrations on a disposable database first.

Each account uses one currency. Balances and transactions use signed integer minor units. A debit of €60 is stored as `-6000`. The operation date and booking date can differ.

- A bank connection can expire and be replaced without changing the account's history.
- `transactions` holds the entries used for reporting and any manual corrections. `transaction_sources` keeps separate bank and statement records. A unique match on account, booking date and signed amount links both sources. Ambiguous rows stay available for review.
- Only booked movements are synced. Without a stable bank reference, the importer uses the occurrence number within each date and signed amount. Partial daily feeds can make identical purchases indistinguishable.
- Statement files are identified by their SHA-256 digest per account. Each row has its own source key so two identical purchases can coexist.
- `transaction_links` pairs settled debits and credits in the same currency. An internal transfer must cover both entries in full across two accounts. Reimbursements can be partial and cannot exceed either entry. Remove and recreate a link in one database transaction to correct it.

Run `npm run check` for formatting, lint, types and Vitest. Run `npm run build` for the production build.

- `npm run test:unit` checks configuration, statement parsing and money conversion.
- `npm run test:integration` exercises temporary Git repositories, SQLite, PDF imports, consent and bank sync with synthetic data.
- `npm run test:browser` runs the latest production build in Chromium against a temporary SQLite database on loopback. Install the browser once with `npx playwright install chromium --only-shell` and rebuild after app changes. The test imports a synthetic PDF, assigns a category, links a Bizum, checks the totals and privacy mode, and manages a subscription. It also checks keyboard navigation, focus, narrow layouts and automated WCAG rules with axe-core. Manual checks with assistive technology remain necessary.
- `npm run check:history` checks the commits available locally for message format, private files and common credential patterns.

The pre-commit hook checks the staged files and runs ESLint and Prettier. Use a short English [Conventional Commit](https://www.conventionalcommits.org/en/v1.0.0/) subject such as `fix(db): preserve account history`. The commit hook checks the format and the 72-character limit. The pre-push hook checks each outgoing commit and runs `npm run check`.

Review the staged diff yourself. Pattern checks can miss secrets. Keep real credentials out of examples and tests.

</details>
