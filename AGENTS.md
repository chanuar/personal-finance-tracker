# Personal Finance Tracker

A local Next.js App Router application with strict TypeScript and SQLite. Run both development and production servers on loopback. Keep the interface in Spanish and repository documentation in English.

- Use `src/app/` for pages and route handlers, `src/server/` for private configuration and storage, and `src/server/database/schema.ts` for Drizzle tables. Mark server entry points with `server-only`.
- Use `npm run db:generate` for schema changes. Review SQL and snapshots in `drizzle/`. Test migrations against disposable storage. Never reset or push schema changes directly to a live personal database.
- Keep transaction sources separate from manual edits. Use integer minor units. When rebuilding tables, preserve the SQLite triggers in `drizzle/0001_transaction_link_guards.sql` and run the integration suite.
- Keep `npm run statement` read-only by default. Test `--apply` against disposable storage. Use `src/server/statements/` for PDF processing. Never log document text, filenames or account identifiers.
- Keep PEM files, statements, databases, session data and real financial records outside the repository. Never expose them in logs, URLs, fixtures, screenshots, client props or public environment variables. Use synthetic data for tests.
- Keep bank access read-only. Exclude transfers between owned accounts from income and expenses. Preserve ambiguous matches for review.
- Banking controls on `/` and the `/callback` handler require `npm run bank` after a build. Keep the HTTPS listener on loopback. Preserve host, origin and single-use state validation. Use mocked API responses in tests.

Use the Node version in `.node-version` and install with `npm ci`. Run `npm run check` and `npm run build` before handoff. Run `npm audit` and `npm outdated` when changing dependencies. Keep the Git hooks enabled.

Write focused `*.unit.test.ts` tests for rules and `*.integration.test.ts` tests for behavior across boundaries. Avoid comments that repeat the code. Keep each commit focused and use an English Conventional Commit subject of at most 72 characters.
