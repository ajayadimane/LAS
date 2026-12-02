-- Apply to Core LAS-owned PostgreSQL only, after migrations 001-017.
--
-- Feedback & grievance (user, 2026-12-02): a signed-in customer sends feedback
-- or raises a grievance from their dashboard. Both are kept here. A grievance
-- gets a ticket (GRV-<year>-<id>), a priority (URGENT/HIGH/NORMAL) and a
-- resolve-by time (due_at), and is emailed to the support center
-- (SUPPORT_CENTER_EMAIL); the customer gets an acknowledgement. Feedback is
-- stored only (FBK-<year>-<id>).
--
-- No admin tool updates `status` yet: support acts on the email, rows stay
-- OPEN. The optional attachment (PDF/PNG/JPG, FEEDBACK_ATTACHMENT_MAX_BYTES)
-- is kept for the record and attached to the support mail.

CREATE TABLE IF NOT EXISTS customer_feedback (
    feedback_id BIGSERIAL PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('FEEDBACK', 'GRIEVANCE')),
    ticket_ref TEXT UNIQUE,
    person_id TEXT NOT NULL,
    broker_id TEXT,
    category TEXT NOT NULL,
    service_code TEXT,
    rating SMALLINT CHECK (rating BETWEEN 1 AND 5),
    subject TEXT,
    message TEXT NOT NULL,
    priority TEXT CHECK (priority IN ('URGENT', 'HIGH', 'NORMAL')),
    blocking BOOLEAN NOT NULL DEFAULT FALSE,
    preferred_contact TEXT CHECK (preferred_contact IN ('phone', 'email')),
    attachment_name TEXT,
    attachment_type TEXT,
    attachment BYTEA,
    status TEXT NOT NULL DEFAULT 'OPEN'
        CHECK (status IN ('OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED')),
    due_at TIMESTAMPTZ,
    support_notified BOOLEAN NOT NULL DEFAULT FALSE,
    ack_sent BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS customer_feedback_person_idx
    ON customer_feedback (person_id, created_at DESC);

-- The support queue: open grievances, most urgent and soonest due first.
CREATE INDEX IF NOT EXISTS customer_feedback_open_grievance_idx
    ON customer_feedback (priority, due_at)
    WHERE kind = 'GRIEVANCE' AND status IN ('OPEN', 'IN_PROGRESS');
