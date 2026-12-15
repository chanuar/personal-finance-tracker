CREATE TRIGGER validate_transaction_link
AFTER INSERT ON transaction_links
BEGIN
  SELECT RAISE(ABORT, 'Incompatible debit and credit')
  WHERE NOT EXISTS (
    SELECT 1 FROM transactions d JOIN transactions c
    WHERE d.id = NEW.debit_id AND c.id = NEW.credit_id
      AND d.status = 'booked' AND c.status = 'booked'
      AND d.amount_minor < 0 AND c.amount_minor > 0
      AND d.currency = c.currency
      AND (NEW.kind = 'reimbursement' OR (
        d.account_id <> c.account_id
        AND -d.amount_minor = NEW.amount_minor AND c.amount_minor = NEW.amount_minor
      ))
  );

  SELECT RAISE(ABORT, 'Allocation exceeds transaction amount')
  WHERE (SELECT sum(amount_minor) FROM transaction_links WHERE debit_id = NEW.debit_id)
          > (SELECT -amount_minor FROM transactions WHERE id = NEW.debit_id)
     OR (SELECT sum(amount_minor) FROM transaction_links WHERE credit_id = NEW.credit_id)
          > (SELECT amount_minor FROM transactions WHERE id = NEW.credit_id);
END;
--> statement-breakpoint
CREATE TRIGGER replace_transaction_link
BEFORE UPDATE ON transaction_links
BEGIN
  SELECT RAISE(ABORT, 'Remove and recreate the link in one transaction');
END;
--> statement-breakpoint
CREATE TRIGGER protect_linked_transaction
BEFORE UPDATE OF account_id, amount_minor, currency, status ON transactions
WHEN (OLD.account_id <> NEW.account_id OR OLD.amount_minor <> NEW.amount_minor
      OR OLD.currency <> NEW.currency OR OLD.status <> NEW.status)
  AND EXISTS (SELECT 1 FROM transaction_links WHERE debit_id = OLD.id OR credit_id = OLD.id)
BEGIN
  SELECT RAISE(ABORT, 'Unlink the transaction before changing its financial details');
END;
--> statement-breakpoint
CREATE TRIGGER protect_replaced_transaction
AFTER INSERT ON transactions
WHEN EXISTS (SELECT 1 FROM transaction_links WHERE debit_id = NEW.id OR credit_id = NEW.id)
BEGIN
  SELECT RAISE(ABORT, 'Cannot replace a linked transaction');
END;
