# ![Personal Finance Tracker](assets/finance-header.svg)

Ever checked your bank balance and thought, _“Where did all my money go?”_

Me too! So I'm building a small app to find out.

I want to see how much I spent this month across all my accounts. Moving €200 from checking to savings should add **€0** to that total.

I'm starting with a read-only connection to my bank through [Enable Banking](https://enablebanking.com/accounts-api/). The plan is to run the app on my computer and keep my transaction history in a local SQLite database.
