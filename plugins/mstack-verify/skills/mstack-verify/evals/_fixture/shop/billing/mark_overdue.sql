-- Runs on the production database only, started by the hosted scheduler.
-- The procedure is defined in that database and is not part of this repository.
CALL billing.mark_overdue_invoices();
