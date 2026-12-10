-- Apply to Core LAS-owned PostgreSQL only, after migrations 001-018.
--
-- Advisory review (LASA; user, 2026-12-09). Every DPR analysis report is
-- reviewed by an external advisor (a retired banker) before the customer or
-- the BA sees it. lasa@integramicro.co.in invites the best-matching advisor
-- (expertise, rating, turnaround, availability, fee), sends the DPR and the
-- LAS report once they accept, and they fill a signed web form. The report
-- and the advisory opinion are then released together
-- (app/services/advisory/).
--
-- advisors              the panel; edited with scripts/advisors.py
-- advisory_reviews      one per report version under review
-- advisory_assignments  one per advisor asked (invite, accept, submit)
-- advisory_opinions     the submitted form (encrypted) and its PDF

CREATE TABLE IF NOT EXISTS advisors (
    advisor_id BIGSERIAL PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    phone TEXT,
    -- PRIMARY advisors are asked first; RESERVE ones when no primary is
    -- available or the primary declines or times out.
    tier TEXT NOT NULL DEFAULT 'PRIMARY' CHECK (tier IN ('PRIMARY', 'RESERVE')),
    former_bank TEXT,
    years_experience INT CHECK (years_experience >= 0),
    -- Expertise tags, from the fixed vocabulary in
    -- app/services/advisory/vocabulary.py (the CLI rejects anything else).
    sectors TEXT[] NOT NULL DEFAULT '{}',
    schemes TEXT[] NOT NULL DEFAULT '{}',
    banks TEXT[] NOT NULL DEFAULT '{}',
    states TEXT[] NOT NULL DEFAULT '{}',
    min_loan_inr NUMERIC(14, 2),
    max_loan_inr NUMERIC(14, 2),
    fee_inr NUMERIC(10, 2) NOT NULL DEFAULT 0 CHECK (fee_inr >= 0),
    max_open_reviews INT NOT NULL DEFAULT 2 CHECK (max_open_reviews >= 1),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    unavailable_from DATE,
    unavailable_until DATE,
    -- Derived by our code; never edited by hand.
    rating_avg NUMERIC(3, 2),
    rating_count INT NOT NULL DEFAULT 0,
    avg_turnaround_hours NUMERIC(8, 2),
    reviews_completed INT NOT NULL DEFAULT 0,
    declines INT NOT NULL DEFAULT 0,
    timeouts INT NOT NULL DEFAULT 0,
    last_assigned_at TIMESTAMPTZ,
    notes TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS advisory_reviews (
    review_id BIGSERIAL PRIMARY KEY,
    ref TEXT NOT NULL UNIQUE,
    run_id UUID NOT NULL REFERENCES dpr_analysis_runs(run_id) ON DELETE CASCADE,
    source_reference TEXT NOT NULL,
    version INT NOT NULL,
    person_id TEXT NOT NULL,
    service_code TEXT NOT NULL,
    -- PENDING_MATCH  waiting for an advisor to be chosen
    -- INVITED        an advisor was asked, no answer yet
    -- ACCEPTED       the advisor has the documents and the form
    -- SUBMITTED      opinion in, its PDF being rendered
    -- RELEASED       opinion in: report + opinion visible together
    -- NEEDS_ATTENTION no advisor could be found / max attempts (ops)
    -- WAIVED         ops released the LAS report without an opinion
    state TEXT NOT NULL DEFAULT 'PENDING_MATCH' CHECK (state IN (
        'PENDING_MATCH', 'INVITED', 'ACCEPTED', 'SUBMITTED', 'RELEASED',
        'NEEDS_ATTENTION', 'WAIVED')),
    -- Plain matching tags only (sector, state, scheme, bank, loan amount),
    -- no names or numbers that identify the customer.
    profile JSONB NOT NULL DEFAULT '{}',
    attempts INT NOT NULL DEFAULT 0,
    attention_reason TEXT,
    ops_notified BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    released_at TIMESTAMPTZ,
    UNIQUE (source_reference, version)
);

CREATE INDEX IF NOT EXISTS advisory_reviews_state
    ON advisory_reviews (state, updated_at);

CREATE TABLE IF NOT EXISTS advisory_assignments (
    assignment_id BIGSERIAL PRIMARY KEY,
    review_id BIGINT NOT NULL REFERENCES advisory_reviews(review_id) ON DELETE CASCADE,
    advisor_id BIGINT NOT NULL REFERENCES advisors(advisor_id),
    tier TEXT NOT NULL,
    score NUMERIC(6, 2) NOT NULL,
    score_breakdown JSONB NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'INVITED' CHECK (status IN (
        'INVITED', 'ACCEPTED', 'DECLINED', 'ACCEPT_TIMEOUT',
        'SUBMIT_TIMEOUT', 'SUBMITTED', 'WITHDRAWN')),
    -- The id inside this assignment's signed links; links of a closed
    -- assignment stop working because the status no longer matches.
    token_id TEXT NOT NULL UNIQUE,
    fee_inr NUMERIC(10, 2) NOT NULL DEFAULT 0,
    invited_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    accept_by TIMESTAMPTZ NOT NULL,
    accepted_at TIMESTAMPTZ,
    -- When the DPR + LAS report mail went out (sent by the worker after
    -- the advisor accepts on the web page).
    documents_sent_at TIMESTAMPTZ,
    submit_by TIMESTAMPTZ,
    reminded_at TIMESTAMPTZ,
    submitted_at TIMESTAMPTZ,
    closed_at TIMESTAMPTZ,
    decline_reason TEXT
);

CREATE INDEX IF NOT EXISTS advisory_assignments_open
    ON advisory_assignments (status, accept_by, submit_by);
CREATE INDEX IF NOT EXISTS advisory_assignments_review
    ON advisory_assignments (review_id);
-- At most one live (invited or accepted) assignment per review.
CREATE UNIQUE INDEX IF NOT EXISTS advisory_assignments_one_live
    ON advisory_assignments (review_id) WHERE status IN ('INVITED', 'ACCEPTED');

CREATE TABLE IF NOT EXISTS advisory_opinions (
    opinion_id BIGSERIAL PRIMARY KEY,
    review_id BIGINT NOT NULL UNIQUE REFERENCES advisory_reviews(review_id) ON DELETE CASCADE,
    assignment_id BIGINT NOT NULL UNIQUE REFERENCES advisory_assignments(assignment_id),
    -- Plain summary for reporting; the full form is in form_ciphertext.
    accuracy TEXT NOT NULL,
    likelihood TEXT NOT NULL,
    form_ciphertext BYTEA NOT NULL,
    pdf BYTEA,
    -- 1-5, set by ops (scripts/advisors.py rate); feeds advisors.rating_avg.
    ops_rating SMALLINT CHECK (ops_rating BETWEEN 1 AND 5),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
