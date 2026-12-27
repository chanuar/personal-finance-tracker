# Personal Finance Tracker

A local Next.js App Router app with strict TypeScript and SQLite. The interface is Spanish; repository documentation is English. The repository is public and the data is not.

## Commands

- Use the Node version in `.node-version` and install with `npm ci`.
- Before handoff: `npm run check` (format, lint, types and tests), then `npm run build`.
- One test file: `npx vitest run src/server/recurrence.unit.test.ts`.
- UI changes: `npm run test:browser` after a fresh build. It tests the latest production build, so an old build gives old results. It needs Chromium once: `npx playwright install chromium --only-shell`.
- Dependency changes: also run `npm audit` and `npm outdated`.
- Keep the Git hooks enabled. They check staged files, commit subjects (72 characters at most) and outgoing history for private files and credentials.

## Private data

- Keep PEM files, statements, databases, session data and real financial records outside the repository. The app stores them in `%LOCALAPPDATA%\PersonalFinanceTracker`.
- Never expose them in logs, URLs, fixtures, screenshots, client props or public environment variables. Never log document text, filenames or account identifiers.
- Use synthetic data in tests and for visual checks.
- Development and production servers, including the HTTPS listener, stay on loopback.

## Database

- Edit `src/server/database/schema.ts`, run `npm run db:generate`, then review the SQL and snapshots in `drizzle/`.
- Test migrations against disposable storage. Never reset or push schema changes directly to a live personal database.
- When rebuilding tables, preserve the SQLite triggers in `drizzle/0001_transaction_link_guards.sql` and run `npm run test:integration`. Drizzle does not know about them.
- When the app starts to depend on a new table or column, add it to `hasFinancialSchema` in `src/server/database/client.ts`, which decides whether a database is ready.

## Financial rules

- Amounts are signed integer minor units.
- Keep transaction sources separate from manual edits. Manual edits win.
- Exclude transfers between owned accounts from income and expenses. Leave ambiguous matches for review instead of guessing.
- Classification, recurrence and transfer rules run when data is read. They never create transactions or write links.
- `npm run statement` stays read-only by default. Test `--apply` against disposable storage. PDF processing lives in `src/server/statements/`.

## Bank access

- Keep it read-only.
- The banking controls on `/` and the `/callback` handler need `npm run bank` after a build; `npm run dev` does not enable them.
- Preserve host, origin and single-use state validation. Use mocked API responses in tests.

## Code

- Mark server entry points with `server-only`. `schema.ts` and `src/server/storage.ts` leave it out because `drizzle.config.ts` and plain Node scripts load them.
- Tests are `*.unit.test.ts` for rules and `*.integration.test.ts` for behavior across boundaries.
- The plugin entries in `overrides` in `package.json` exist because those plugins declare ESLint 9 as their limit. Remove each one when its plugin supports ESLint 10.
