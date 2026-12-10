-- Apply to Core LAS-owned PostgreSQL only, after migrations 001-018.
--
-- A DPR that does not name the customer's registered name may still be
-- analysed when the uploader confirms it (user, 2026-12-10; a Pay now
-- customer, or a Pay later one whose dues are settled). Who confirmed
-- ('customer' or 'bd:<id>') and when; NULL = the name matched (or the run
-- predates this). Printed on the report so a reader knows the DPR was not
-- matched to the customer.
ALTER TABLE dpr_analysis_runs
    ADD COLUMN IF NOT EXISTS name_override_by TEXT,
    ADD COLUMN IF NOT EXISTS name_override_at TIMESTAMPTZ;
