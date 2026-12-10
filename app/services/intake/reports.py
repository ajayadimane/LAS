"""Bookkeeping for writing finished DPR reports back to the wallet
(migrations/014_dpr_report_wallet_sync.sql).

The DPR worker stores reports in our Postgres and never calls the vendor (it
holds no token). Core's intake worker, which has its own vendor session,
picks up each newly rendered report version once: the service status becomes
"Report ready", the PDF goes to the service's report custom field,
and the BD is emailed (app/services/intake/processor.py:_sync_reports).

Synchronous SQLAlchemy, run through asyncio.to_thread by the processor.
"""

from dataclasses import dataclass
from datetime import datetime

from sqlalchemy import text

SOURCE_PREFIX = "wallet-person-custom-field:"
MAX_ATTEMPTS = 5


@dataclass(frozen=True)
class ReportToSync:
    run_id: str
    source_reference: str
    version: int

    @property
    def person_and_code(self) -> tuple[str, str] | None:
        """wallet-person-custom-field:<person_id>:<code> -> (person_id, code)."""
        if not self.source_reference.startswith(SOURCE_PREFIX):
            return None
        rest = self.source_reference[len(SOURCE_PREFIX) :]
        person_id, _, code = rest.rpartition(":")
        return (person_id, code) if person_id and code else None


def discover(
    engine,
    lookback_hours: float,
    *,
    advisory_services: list[str] | None = None,
    advisory_from: datetime | None = None,
) -> int:
    """Queue every report version rendered recently and not yet synced. The
    PDF may have failed to render: the status is still written then.

    With advisory review on (`advisory_from` set), a report of a reviewed
    service stored since then is queued only once its review is RELEASED
    or WAIVED, so "Report ready" reaches the wallet with the opinion; the
    lookback then counts from the release (app/services/advisory/)."""
    advisory_on = advisory_from is not None
    with engine.begin() as conn:
        return conn.execute(
            text("""
                INSERT INTO dpr_report_wallet_sync (run_id, source_reference, version)
                SELECT a.run_id, a.source_reference, a.version
                FROM dpr_report_artifacts a
                LEFT JOIN advisory_reviews r
                  ON r.source_reference = a.source_reference AND r.version = a.version
                WHERE a.render_status = 'RENDERED'
                  AND a.pdf_render_status IN ('RENDERED', 'FAILED')
                  AND a.source_reference LIKE :prefix
                  AND (a.created_at > now() - make_interval(secs => :lookback)
                       OR r.released_at > now() - make_interval(secs => :lookback))
                  AND (NOT CAST(:advisory_on AS boolean)
                       OR r.state IN ('RELEASED', 'WAIVED')
                       OR NOT (
                           regexp_replace(a.source_reference, '^.*:', '')
                               = ANY(CAST(:services AS text[]))
                           AND a.created_at >= CAST(:since AS timestamptz)))
                ON CONFLICT (run_id) DO NOTHING
            """),
            {
                "prefix": SOURCE_PREFIX + "%",
                "lookback": lookback_hours * 3600,
                "advisory_on": advisory_on,
                "services": list(advisory_services or []),
                "since": advisory_from,
            },
        ).rowcount


def claim_due(engine, limit: int = 10) -> list[ReportToSync]:
    with engine.begin() as conn:
        rows = conn.execute(
            text("""
                UPDATE dpr_report_wallet_sync SET attempts = attempts + 1,
                    next_attempt_at =
                        now() + make_interval(secs => 60 * power(2, attempts)),
                    updated_at = now()
                WHERE run_id IN (
                    SELECT run_id FROM dpr_report_wallet_sync
                    WHERE status IN ('PENDING', 'FAILED') AND attempts < :max
                      AND next_attempt_at <= now()
                    ORDER BY created_at LIMIT :limit
                    FOR UPDATE SKIP LOCKED
                )
                RETURNING run_id, source_reference, version
            """),
            {"max": MAX_ATTEMPTS, "limit": limit},
        ).all()
    return [ReportToSync(str(r[0]), r[1], r[2]) for r in rows]


def finish(
    engine,
    run_id: str,
    status: str,
    *,
    outcome: str | None = None,
    bd_emailed: bool = False,
    error: str | None = None,
) -> None:
    with engine.begin() as conn:
        conn.execute(
            text("""
                UPDATE dpr_report_wallet_sync SET status = :status, outcome = :outcome,
                    bd_emailed = :emailed, last_error = :error, updated_at = now()
                WHERE run_id = :id
            """),
            {
                "id": run_id,
                "status": status,
                "outcome": outcome,
                "emailed": bd_emailed,
                "error": (error or "")[:500] or None,
            },
        )


def latest_case_for_person(engine, person_id: str) -> str | None:
    """The newest intake case of this customer (for threading the BD mail)."""
    with engine.connect() as conn:
        row = conn.execute(
            text(
                "SELECT case_id FROM intake_cases WHERE person_id = :p "
                "ORDER BY created_at DESC LIMIT 1"
            ),
            {"p": person_id},
        ).first()
    return str(row[0]) if row else None
