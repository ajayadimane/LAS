-- Apply to Core LAS-owned PostgreSQL only, after migrations 001-016.
--
-- Backfill: before 2026-12-01 a FAILED run left its report branch at
-- QUEUED (or RUNNING), so it still looked in progress. jobs.py now sets
-- report_status=FAILED together with the run; this brings the rows written
-- before that in line. Idempotent: re-running it matches nothing.
UPDATE dpr_analysis_branch_status b
SET report_status = 'FAILED', updated_at = now()
FROM dpr_analysis_runs r
WHERE r.run_id = b.run_id
  AND r.status = 'FAILED'
  AND b.report_status IN ('QUEUED', 'RUNNING');
