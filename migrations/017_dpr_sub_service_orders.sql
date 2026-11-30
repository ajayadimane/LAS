-- Apply to Core LAS-owned PostgreSQL only, after migrations 001-016.
--
-- Follow-ups to a ready DPR Analysis report (user, 2026-11-30): DPR
-- Reanalysis (a revised DPR is analysed again, giving a new report version)
-- and DPR Correction (the LAS team corrects the DPR and uploads it). Each is
-- an order, paid like a service (Pay now / Pay later). Kept here rather than
-- in vendor custom fields: the vendor never adds a new field to an existing
-- person, so no customer with a ready report could ever use one.
--
-- Status:
--   AWAITING_BD  the customer asked; their BD authorizes or declines
--   PROCESSING   Pay later transfer started; outcome unknown if it stays
--   PAID         reanalysis: waiting for the revised DPR
--   ANALYSING    reanalysis: run_id queued
--   IN_PROGRESS  correction: the LAS team is working on it
--   COMPLETED    new report version / corrected DPR delivered
--   DECLINED     the BD declined the customer's request
-- One open order per customer and sub-service at a time.

CREATE TABLE IF NOT EXISTS dpr_sub_service_orders (
    order_id BIGSERIAL PRIMARY KEY,
    person_id TEXT NOT NULL,
    code TEXT NOT NULL,
    parent_code TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('AWAITING_BD', 'PROCESSING', 'PAID',
        'ANALYSING', 'IN_PROGRESS', 'COMPLETED', 'DECLINED')),
    pay_mode TEXT NOT NULL CHECK (pay_mode IN ('pay_now', 'pay_later')),
    -- Whole rupees, as charged (the fee when ordered).
    amount INT NOT NULL,
    transfer_txn TEXT,
    requested_by TEXT NOT NULL CHECK (requested_by IN ('BD', 'CUSTOMER')),
    -- The BD who ordered or authorized it.
    broker_id TEXT,
    -- Reanalysis: the analysis of the revised DPR (dpr_analysis_runs).
    run_id UUID,
    -- Reanalysis: the revised DPR's name (its bytes are staged for the run
    -- only). Correction: the corrected DPR, kept for download.
    file_name TEXT,
    file_content_type TEXT,
    file_data BYTEA,
    -- Captured when ordered, for the "corrected DPR ready" mail.
    customer_email TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    completed_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS dpr_sub_service_orders_one_open
    ON dpr_sub_service_orders (person_id, code)
    WHERE status NOT IN ('COMPLETED', 'DECLINED');

CREATE INDEX IF NOT EXISTS dpr_sub_service_orders_person
    ON dpr_sub_service_orders (person_id, created_at DESC);

CREATE INDEX IF NOT EXISTS dpr_sub_service_orders_run
    ON dpr_sub_service_orders (run_id) WHERE run_id IS NOT NULL;
