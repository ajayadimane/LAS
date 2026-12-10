"""Advisory tables (migrations/019_advisory_review.sql): advisors, reviews,
assignments, opinions.

Synchronous SQLAlchemy Core, run through asyncio.to_thread by the desk and
the web routes, like app/services/intake/cases.py. Every state change is a
conditional UPDATE (`WHERE status = ...`), so a double click, a late link or
two workers can never move an assignment twice; the partial unique index
keeps at most one live assignment per review.
"""

from __future__ import annotations

import base64
import hashlib
import json
import secrets
from dataclasses import dataclass
from datetime import date, datetime

from cryptography.fernet import Fernet
from sqlalchemy import text

from app.core.config import Settings
from app.services.advisory.matching import Advisor, Candidate, Profile

SOURCE_PREFIX = "wallet-person-custom-field:"
LIVE = ("INVITED", "ACCEPTED")
DONE_STATES = ("RELEASED", "WAIVED")


# -- keys ----------------------------------------------------------------------


def _base_key(settings: Settings) -> bytes:
    key = settings.intake_encryption_key
    if key is None or not key.get_secret_value():
        raise RuntimeError("INTAKE_ENCRYPTION_KEY is not set")
    return key.get_secret_value().encode()


def fernet(settings: Settings) -> Fernet:
    """Encrypts submitted forms. Derived from INTAKE_ENCRYPTION_KEY with its
    own label, so it is never the key used for intake events."""
    digest = hashlib.sha256(b"advisory-opinion:" + _base_key(settings)).digest()
    return Fernet(base64.urlsafe_b64encode(digest))


def link_secret(settings: Settings) -> bytes:
    """Signs the links in advisor mails (app/core/signed_tokens.py)."""
    return hashlib.sha256(b"advisory-link:" + _base_key(settings)).digest()


def new_ref() -> str:
    return f"LASA-{secrets.token_hex(5).upper()}"


def code_of(source_reference: str) -> str | None:
    if not source_reference.startswith(SOURCE_PREFIX):
        return None
    rest = source_reference[len(SOURCE_PREFIX) :]
    person_id, _, code = rest.rpartition(":")
    return code if person_id and code else None


def person_of(source_reference: str) -> str | None:
    if not source_reference.startswith(SOURCE_PREFIX):
        return None
    person_id, _, code = source_reference[len(SOURCE_PREFIX) :].rpartition(":")
    return person_id if person_id and code else None


# -- advisors --------------------------------------------------------------------

_ADVISOR_COLUMNS = """
    a.advisor_id, a.code, a.name, a.email, a.tier, a.sectors, a.schemes, a.banks,
    a.states, a.min_loan_inr, a.max_loan_inr, a.fee_inr, a.max_open_reviews,
    a.is_active, a.unavailable_from, a.unavailable_until, a.rating_avg,
    a.avg_turnaround_hours, a.reviews_completed, a.timeouts, a.last_assigned_at,
    a.former_bank, a.years_experience,
    (SELECT count(*) FROM advisory_assignments x
      WHERE x.advisor_id = a.advisor_id AND x.status IN ('INVITED', 'ACCEPTED'))
      AS open_reviews
"""


def _f(v) -> float | None:
    return float(v) if v is not None else None


def _advisor(row) -> Advisor:
    m = row._mapping
    return Advisor(
        advisor_id=m["advisor_id"],
        code=m["code"],
        name=m["name"],
        email=m["email"],
        tier=m["tier"],
        sectors=tuple(m["sectors"] or ()),
        schemes=tuple(m["schemes"] or ()),
        banks=tuple(m["banks"] or ()),
        states=tuple(m["states"] or ()),
        min_loan_inr=_f(m["min_loan_inr"]),
        max_loan_inr=_f(m["max_loan_inr"]),
        fee_inr=float(m["fee_inr"] or 0),
        max_open_reviews=m["max_open_reviews"],
        is_active=m["is_active"],
        unavailable_from=m["unavailable_from"],
        unavailable_until=m["unavailable_until"],
        rating_avg=_f(m["rating_avg"]),
        avg_turnaround_hours=_f(m["avg_turnaround_hours"]),
        reviews_completed=m["reviews_completed"],
        timeouts=m["timeouts"],
        last_assigned_at=m["last_assigned_at"],
        former_bank=m["former_bank"],
        years_experience=m["years_experience"],
        open_reviews=int(m["open_reviews"]),
    )


def load_advisors(engine) -> list[Advisor]:
    with engine.connect() as conn:
        rows = conn.execute(
            text(f"SELECT {_ADVISOR_COLUMNS} FROM advisors a ORDER BY a.code")
        ).all()
    return [_advisor(r) for r in rows]


def get_advisor(engine, code_or_email: str) -> Advisor | None:
    with engine.connect() as conn:
        row = conn.execute(
            text(
                f"SELECT {_ADVISOR_COLUMNS} FROM advisors a "
                "WHERE a.code = :v OR lower(a.email) = lower(:v)"
            ),
            {"v": code_or_email},
        ).first()
    return _advisor(row) if row else None


EDITABLE = (
    "name",
    "email",
    "phone",
    "tier",
    "former_bank",
    "years_experience",
    "sectors",
    "schemes",
    "banks",
    "states",
    "min_loan_inr",
    "max_loan_inr",
    "fee_inr",
    "max_open_reviews",
    "is_active",
    "unavailable_from",
    "unavailable_until",
    "notes",
)


def upsert_advisor(engine, code: str, fields: dict) -> tuple[int, bool]:
    """Create or update the advisor `code` with `fields` (only EDITABLE
    keys; already validated by the caller). Returns (id, created)."""
    data = {k: v for k, v in fields.items() if k in EDITABLE}
    with engine.begin() as conn:
        existing = conn.execute(
            text("SELECT advisor_id FROM advisors WHERE code = :c FOR UPDATE"),
            {"c": code},
        ).scalar_one_or_none()
        if existing is None:
            cols = ["code", *data]
            row_id = conn.execute(
                text(
                    f"INSERT INTO advisors ({', '.join(cols)}) "
                    f"VALUES ({', '.join(':' + c for c in cols)}) RETURNING advisor_id"
                ),
                {"code": code, **data},
            ).scalar_one()
            return row_id, True
        if data:
            sets = ", ".join(f"{k} = :{k}" for k in data)
            conn.execute(
                text(
                    f"UPDATE advisors SET {sets}, updated_at = now() "
                    "WHERE advisor_id = :id"
                ),
                {"id": existing, **data},
            )
        return existing, False


def advisor_rows(engine) -> list[dict]:
    """Every advisor with every column, for the CSV export."""
    with engine.connect() as conn:
        rows = conn.execute(text("SELECT * FROM advisors ORDER BY code")).all()
    return [dict(r._mapping) for r in rows]


# -- reviews ---------------------------------------------------------------------


@dataclass(frozen=True)
class NewArtifact:
    run_id: str
    source_reference: str
    version: int
    cam_snapshot: str | None


def artifacts_without_review(
    engine, services: list[str], required_from: datetime, limit: int = 20
) -> list[NewArtifact]:
    """Rendered report versions of reviewed services stored since
    ADVISORY_REQUIRED_FROM that have no review yet."""
    if not services:
        return []
    with engine.connect() as conn:
        rows = conn.execute(
            text("""
                SELECT a.run_id, a.source_reference, a.version, a.cam_snapshot::text
                FROM dpr_report_artifacts a
                WHERE a.render_status = 'RENDERED'
                  AND a.pdf_render_status IN ('RENDERED', 'FAILED')
                  AND a.source_reference LIKE :prefix
                  AND a.created_at >= :since
                  AND regexp_replace(a.source_reference, '^.*:', '')
                      = ANY(CAST(:services AS text[]))
                  AND NOT EXISTS (
                      SELECT 1 FROM advisory_reviews r
                      WHERE r.source_reference = a.source_reference
                        AND r.version = a.version)
                ORDER BY a.created_at LIMIT :limit
            """),
            {
                "prefix": SOURCE_PREFIX + "%",
                "since": required_from,
                "services": list(services),
                "limit": limit,
            },
        ).all()
    return [NewArtifact(str(r[0]), r[1], r[2], r[3]) for r in rows]


def insert_review(
    engine, artifact: NewArtifact, person_id: str, code: str, profile: Profile
) -> int | None:
    with engine.begin() as conn:
        return conn.execute(
            text("""
                INSERT INTO advisory_reviews
                    (ref, run_id, source_reference, version, person_id,
                     service_code, profile)
                VALUES (:ref, :run, :src, :ver, :person, :code, CAST(:profile AS jsonb))
                ON CONFLICT (source_reference, version) DO NOTHING
                RETURNING review_id
            """),
            {
                "ref": new_ref(),
                "run": artifact.run_id,
                "src": artifact.source_reference,
                "ver": artifact.version,
                "person": person_id,
                "code": code,
                "profile": json.dumps(profile.as_json()),
            },
        ).scalar_one_or_none()


@dataclass(frozen=True)
class Review:
    review_id: int
    ref: str
    run_id: str
    source_reference: str
    version: int
    person_id: str
    service_code: str
    state: str
    profile: Profile
    attempts: int
    attention_reason: str | None
    created_at: datetime
    released_at: datetime | None


_REVIEW_COLUMNS = (
    "review_id, ref, run_id, source_reference, version, person_id, service_code, "
    "state, profile, attempts, attention_reason, created_at, released_at"
)


def _review(row) -> Review:
    m = row._mapping
    return Review(
        review_id=m["review_id"],
        ref=m["ref"],
        run_id=str(m["run_id"]),
        source_reference=m["source_reference"],
        version=m["version"],
        person_id=m["person_id"],
        service_code=m["service_code"],
        state=m["state"],
        profile=Profile.from_json(m["profile"]),
        attempts=m["attempts"],
        attention_reason=m["attention_reason"],
        created_at=m["created_at"],
        released_at=m["released_at"],
    )


def load_review(engine, review_id: int) -> Review | None:
    with engine.connect() as conn:
        row = conn.execute(
            text(
                f"SELECT {_REVIEW_COLUMNS} FROM advisory_reviews WHERE review_id = :id"
            ),
            {"id": review_id},
        ).first()
    return _review(row) if row else None


def review_by_ref(engine, ref: str) -> Review | None:
    with engine.connect() as conn:
        row = conn.execute(
            text(f"SELECT {_REVIEW_COLUMNS} FROM advisory_reviews WHERE ref = :r"),
            {"r": ref.strip().upper()},
        ).first()
    return _review(row) if row else None


def list_reviews(engine, state: str | None = None, limit: int = 200) -> list[Review]:
    query = f"SELECT {_REVIEW_COLUMNS} FROM advisory_reviews"
    params: dict = {"limit": limit}
    if state:
        query += " WHERE state = :state"
        params["state"] = state
    query += " ORDER BY created_at DESC LIMIT :limit"
    with engine.connect() as conn:
        return [_review(r) for r in conn.execute(text(query), params).all()]


def reviews_in_state(engine, state: str, limit: int = 20) -> list[Review]:
    with engine.connect() as conn:
        rows = conn.execute(
            text(
                f"SELECT {_REVIEW_COLUMNS} FROM advisory_reviews WHERE state = :s "
                "ORDER BY updated_at LIMIT :limit"
            ),
            {"s": state, "limit": limit},
        ).all()
    return [_review(r) for r in rows]


def tried_advisors(engine, review_id: int) -> tuple[set[int], bool]:
    """Advisors already asked for this review, and whether a primary was."""
    with engine.connect() as conn:
        rows = conn.execute(
            text(
                "SELECT advisor_id, tier FROM advisory_assignments "
                "WHERE review_id = :id"
            ),
            {"id": review_id},
        ).all()
    return {r[0] for r in rows}, any(r[1] == "PRIMARY" for r in rows)


def create_assignment(
    engine, review_id: int, candidate: Candidate, accept_hours: float
) -> tuple[int, str] | None:
    """Invite `candidate` for this review. None = the review is no longer
    waiting for an advisor (someone else moved it)."""
    token_id = secrets.token_urlsafe(16)
    with engine.begin() as conn:
        moved = conn.execute(
            text("""
                UPDATE advisory_reviews SET state = 'INVITED',
                    attempts = attempts + 1, updated_at = now()
                WHERE review_id = :id AND state = 'PENDING_MATCH'
            """),
            {"id": review_id},
        ).rowcount
        if not moved:
            return None
        assignment_id = conn.execute(
            text("""
                INSERT INTO advisory_assignments
                    (review_id, advisor_id, tier, score, score_breakdown, token_id,
                     fee_inr, accept_by)
                VALUES (:review, :advisor, :tier, :score, CAST(:breakdown AS jsonb),
                        :token, :fee, now() + make_interval(secs => :accept))
                RETURNING assignment_id
            """),
            {
                "review": review_id,
                "advisor": candidate.advisor.advisor_id,
                "tier": candidate.advisor.tier,
                "score": candidate.score,
                "breakdown": json.dumps(candidate.breakdown),
                "token": token_id,
                "fee": candidate.advisor.fee_inr,
                "accept": accept_hours * 3600,
            },
        ).scalar_one()
        conn.execute(
            text(
                "UPDATE advisors SET last_assigned_at = now(), updated_at = now() "
                "WHERE advisor_id = :id"
            ),
            {"id": candidate.advisor.advisor_id},
        )
    return assignment_id, token_id


def undo_assignment(engine, assignment_id: int) -> None:
    """The invitation mail could not be sent: as if it was never made."""
    with engine.begin() as conn:
        review_id = conn.execute(
            text("""
                DELETE FROM advisory_assignments
                WHERE assignment_id = :id AND status = 'INVITED'
                RETURNING review_id
            """),
            {"id": assignment_id},
        ).scalar_one_or_none()
        if review_id is not None:
            conn.execute(
                text("""
                    UPDATE advisory_reviews SET state = 'PENDING_MATCH',
                        attempts = greatest(attempts - 1, 0), updated_at = now()
                    WHERE review_id = :id AND state = 'INVITED'
                """),
                {"id": review_id},
            )


def needs_attention(engine, review_id: int, reason: str) -> None:
    with engine.begin() as conn:
        conn.execute(
            text("""
                UPDATE advisory_reviews SET state = 'NEEDS_ATTENTION',
                    attention_reason = :reason, ops_notified = false, updated_at = now()
                WHERE review_id = :id AND state = 'PENDING_MATCH'
            """),
            {"id": review_id, "reason": reason[:500]},
        )


def attention_unnotified(engine) -> list[Review]:
    with engine.connect() as conn:
        rows = conn.execute(
            text(
                f"SELECT {_REVIEW_COLUMNS} FROM advisory_reviews "
                "WHERE state = 'NEEDS_ATTENTION' AND NOT ops_notified"
            )
        ).all()
    return [_review(r) for r in rows]


def mark_ops_notified(engine, review_id: int) -> None:
    with engine.begin() as conn:
        conn.execute(
            text(
                "UPDATE advisory_reviews SET ops_notified = true WHERE review_id = :id"
            ),
            {"id": review_id},
        )


# -- assignments -------------------------------------------------------------------


@dataclass(frozen=True)
class Assignment:
    assignment_id: int
    review_id: int
    advisor_id: int
    token_id: str
    status: str
    tier: str
    fee_inr: float
    invited_at: datetime
    accept_by: datetime
    accepted_at: datetime | None
    submit_by: datetime | None
    documents_sent_at: datetime | None
    advisor_name: str
    advisor_email: str
    advisor_code: str
    review: Review


_ASSIGNMENT_QUERY = f"""
    SELECT x.assignment_id, x.advisor_id, x.token_id, x.status, x.tier,
           x.fee_inr, x.invited_at, x.accept_by, x.accepted_at, x.submit_by,
           x.documents_sent_at, a.name AS advisor_name, a.email AS advisor_email,
           a.code AS advisor_code,
           {", ".join("r." + c for c in _REVIEW_COLUMNS.split(", "))}
    FROM advisory_assignments x
    JOIN advisors a ON a.advisor_id = x.advisor_id
    JOIN advisory_reviews r ON r.review_id = x.review_id
"""


def _assignment(row) -> Assignment:
    m = row._mapping
    return Assignment(
        assignment_id=m["assignment_id"],
        review_id=m["review_id"],
        advisor_id=m["advisor_id"],
        token_id=m["token_id"],
        status=m["status"],
        tier=m["tier"],
        fee_inr=float(m["fee_inr"] or 0),
        invited_at=m["invited_at"],
        accept_by=m["accept_by"],
        accepted_at=m["accepted_at"],
        submit_by=m["submit_by"],
        documents_sent_at=m["documents_sent_at"],
        advisor_name=m["advisor_name"],
        advisor_email=m["advisor_email"],
        advisor_code=m["advisor_code"],
        review=_review(row),
    )


def assignment_by_token(engine, token_id: str) -> Assignment | None:
    with engine.connect() as conn:
        row = conn.execute(
            text(_ASSIGNMENT_QUERY + " WHERE x.token_id = :t"), {"t": token_id}
        ).first()
    return _assignment(row) if row else None


def load_assignment(engine, assignment_id: int) -> Assignment | None:
    with engine.connect() as conn:
        row = conn.execute(
            text(_ASSIGNMENT_QUERY + " WHERE x.assignment_id = :id"),
            {"id": assignment_id},
        ).first()
    return _assignment(row) if row else None


def live_assignment(engine, review_id: int) -> Assignment | None:
    with engine.connect() as conn:
        row = conn.execute(
            text(
                _ASSIGNMENT_QUERY
                + " WHERE x.review_id = :id AND x.status IN ('INVITED', 'ACCEPTED')"
            ),
            {"id": review_id},
        ).first()
    return _assignment(row) if row else None


def accept(engine, token_id: str, submit_hours: float) -> bool:
    """INVITED -> ACCEPTED, if the invitation has not lapsed."""
    with engine.begin() as conn:
        review_id = conn.execute(
            text("""
                UPDATE advisory_assignments SET status = 'ACCEPTED',
                    accepted_at = now(),
                    submit_by = now() + make_interval(secs => :submit)
                WHERE token_id = :t AND status = 'INVITED' AND accept_by > now()
                RETURNING review_id
            """),
            {"t": token_id, "submit": submit_hours * 3600},
        ).scalar_one_or_none()
        if review_id is None:
            return False
        conn.execute(
            text(
                "UPDATE advisory_reviews SET state = 'ACCEPTED', updated_at = now() "
                "WHERE review_id = :id AND state = 'INVITED'"
            ),
            {"id": review_id},
        )
    return True


def decline(engine, token_id: str, reason: str, unavailable_until: date | None) -> bool:
    """INVITED -> DECLINED; the review goes back to be matched again. A date
    puts the advisor on leave until then."""
    with engine.begin() as conn:
        row = conn.execute(
            text("""
                UPDATE advisory_assignments SET status = 'DECLINED',
                    closed_at = now(), decline_reason = :reason
                WHERE token_id = :t AND status = 'INVITED'
                RETURNING review_id, advisor_id
            """),
            {"t": token_id, "reason": (reason or "")[:500] or None},
        ).first()
        if row is None:
            return False
        review_id, advisor_id = row
        _back_to_matching(conn, review_id)
        conn.execute(
            text("""
                UPDATE advisors SET declines = declines + 1, updated_at = now(),
                    unavailable_from = CASE WHEN CAST(:until AS date) IS NULL
                        THEN unavailable_from ELSE current_date END,
                    unavailable_until =
                        COALESCE(CAST(:until AS date), unavailable_until)
                WHERE advisor_id = :id
            """),
            {"id": advisor_id, "until": unavailable_until},
        )
    return True


def _back_to_matching(conn, review_id: int) -> None:
    conn.execute(
        text("""
            UPDATE advisory_reviews SET state = 'PENDING_MATCH', updated_at = now()
            WHERE review_id = :id AND state IN ('INVITED', 'ACCEPTED')
        """),
        {"id": review_id},
    )


def expire_due(engine) -> list[tuple[int, str]]:
    """Lapsed invitations (ACCEPT_TIMEOUT) and lapsed accepted reviews
    (SUBMIT_TIMEOUT); their reviews go back to be matched again. Returns
    (assignment_id, new status)."""
    out: list[tuple[int, str]] = []
    with engine.begin() as conn:
        rows = conn.execute(
            text("""
                UPDATE advisory_assignments SET closed_at = now(),
                    status = CASE WHEN status = 'INVITED' THEN 'ACCEPT_TIMEOUT'
                                  ELSE 'SUBMIT_TIMEOUT' END
                WHERE (status = 'INVITED' AND accept_by <= now())
                   OR (status = 'ACCEPTED' AND submit_by <= now())
                RETURNING assignment_id, review_id, advisor_id, status
            """)
        ).all()
        for assignment_id, review_id, advisor_id, status in rows:
            _back_to_matching(conn, review_id)
            conn.execute(
                text(
                    "UPDATE advisors SET timeouts = timeouts + 1, updated_at = now() "
                    "WHERE advisor_id = :id"
                ),
                {"id": advisor_id},
            )
            out.append((assignment_id, status))
    return out


def withdraw(engine, review_id: int) -> int | None:
    """Ops: take the review away from its live advisor and match again.
    Returns the withdrawn assignment id, if there was one."""
    with engine.begin() as conn:
        assignment_id = conn.execute(
            text("""
                UPDATE advisory_assignments SET status = 'WITHDRAWN', closed_at = now()
                WHERE review_id = :id AND status IN ('INVITED', 'ACCEPTED')
                RETURNING assignment_id
            """),
            {"id": review_id},
        ).scalar_one_or_none()
        conn.execute(
            text("""
                UPDATE advisory_reviews SET state = 'PENDING_MATCH', updated_at = now(),
                    attention_reason = NULL
                WHERE review_id = :id
                  AND state IN ('INVITED', 'ACCEPTED', 'NEEDS_ATTENTION')
            """),
            {"id": review_id},
        )
    return assignment_id


def waive(engine, review_id: int) -> bool:
    """Ops: release the LAS report without an opinion."""
    with engine.begin() as conn:
        conn.execute(
            text("""
                UPDATE advisory_assignments SET status = 'WITHDRAWN', closed_at = now()
                WHERE review_id = :id AND status IN ('INVITED', 'ACCEPTED')
            """),
            {"id": review_id},
        )
        return bool(
            conn.execute(
                text("""
                    UPDATE advisory_reviews SET state = 'WAIVED', released_at = now(),
                        updated_at = now()
                    WHERE review_id = :id AND state NOT IN ('RELEASED', 'WAIVED',
                                                             'SUBMITTED')
                """),
                {"id": review_id},
            ).rowcount
        )


def documents_due(engine) -> list[Assignment]:
    with engine.connect() as conn:
        rows = conn.execute(
            text(
                _ASSIGNMENT_QUERY
                + " WHERE x.status = 'ACCEPTED' AND x.documents_sent_at IS NULL"
            )
        ).all()
    return [_assignment(r) for r in rows]


def mark_documents_sent(engine, assignment_id: int) -> None:
    with engine.begin() as conn:
        conn.execute(
            text(
                "UPDATE advisory_assignments SET documents_sent_at = now() "
                "WHERE assignment_id = :id"
            ),
            {"id": assignment_id},
        )


def reminders_due(engine, fraction: float) -> list[Assignment]:
    with engine.connect() as conn:
        rows = conn.execute(
            text(
                _ASSIGNMENT_QUERY
                + """ WHERE x.status = 'ACCEPTED' AND x.reminded_at IS NULL
                      AND x.documents_sent_at IS NOT NULL
                      AND now() >= x.accepted_at + (x.submit_by - x.accepted_at) * :f"""
            ),
            {"f": fraction},
        ).all()
    return [_assignment(r) for r in rows]


def mark_reminded(engine, assignment_id: int) -> None:
    with engine.begin() as conn:
        conn.execute(
            text(
                "UPDATE advisory_assignments SET reminded_at = now() "
                "WHERE assignment_id = :id"
            ),
            {"id": assignment_id},
        )


# -- opinions ----------------------------------------------------------------------


def submit(
    engine, token_id: str, accuracy: str, likelihood: str, ciphertext: bytes
) -> int | None:
    """ACCEPTED -> SUBMITTED with the opinion stored; the review waits for
    its PDF (the worker renders it, then releases). None = this link can no
    longer submit (already submitted, lapsed, withdrawn)."""
    with engine.begin() as conn:
        row = conn.execute(
            text("""
                UPDATE advisory_assignments SET status = 'SUBMITTED',
                    submitted_at = now(), closed_at = now()
                WHERE token_id = :t AND status = 'ACCEPTED' AND submit_by > now()
                RETURNING assignment_id, review_id, advisor_id,
                    EXTRACT(EPOCH FROM (now() - accepted_at)) / 3600.0
            """),
            {"t": token_id},
        ).first()
        if row is None:
            return None
        assignment_id, review_id, advisor_id, hours = row
        conn.execute(
            text("""
                INSERT INTO advisory_opinions
                    (review_id, assignment_id, accuracy, likelihood, form_ciphertext)
                VALUES (:review, :assignment, :accuracy, :likelihood, :c)
            """),
            {
                "review": review_id,
                "assignment": assignment_id,
                "accuracy": accuracy,
                "likelihood": likelihood,
                "c": ciphertext,
            },
        )
        conn.execute(
            text(
                "UPDATE advisory_reviews SET state = 'SUBMITTED', updated_at = now() "
                "WHERE review_id = :id"
            ),
            {"id": review_id},
        )
        conn.execute(
            text("""
                UPDATE advisors SET
                    avg_turnaround_hours = (COALESCE(avg_turnaround_hours, 0)
                        * reviews_completed + :h) / (reviews_completed + 1),
                    reviews_completed = reviews_completed + 1, updated_at = now()
                WHERE advisor_id = :id
            """),
            {"id": advisor_id, "h": float(hours or 0)},
        )
    return review_id


@dataclass(frozen=True)
class Opinion:
    opinion_id: int
    review_id: int
    ref: str
    version: int
    accuracy: str
    likelihood: str
    ciphertext: bytes
    pdf: bytes | None
    created_at: datetime
    advisor_name: str
    advisor_email: str
    former_bank: str | None
    years_experience: int | None


_OPINION_QUERY = """
    SELECT o.opinion_id, o.review_id, r.ref, r.version, o.accuracy, o.likelihood,
           o.form_ciphertext, o.pdf, o.created_at, a.name, a.email, a.former_bank,
           a.years_experience
    FROM advisory_opinions o
    JOIN advisory_reviews r ON r.review_id = o.review_id
    JOIN advisory_assignments x ON x.assignment_id = o.assignment_id
    JOIN advisors a ON a.advisor_id = x.advisor_id
"""


def _opinion(row) -> Opinion:
    return Opinion(
        opinion_id=row[0],
        review_id=row[1],
        ref=row[2],
        version=row[3],
        accuracy=row[4],
        likelihood=row[5],
        ciphertext=bytes(row[6]),
        pdf=bytes(row[7]) if row[7] is not None else None,
        created_at=row[8],
        advisor_name=row[9],
        advisor_email=row[10],
        former_bank=row[11],
        years_experience=row[12],
    )


def opinion_of_review(engine, review_id: int) -> Opinion | None:
    with engine.connect() as conn:
        row = conn.execute(
            text(_OPINION_QUERY + " WHERE o.review_id = :id"), {"id": review_id}
        ).first()
    return _opinion(row) if row else None


def release(engine, review_id: int, pdf: bytes | None) -> bool:
    """SUBMITTED -> RELEASED: the report gate opens and the wallet sync
    picks the report up on its next pass."""
    with engine.begin() as conn:
        conn.execute(
            text("UPDATE advisory_opinions SET pdf = :pdf WHERE review_id = :id"),
            {"id": review_id, "pdf": pdf},
        )
        return bool(
            conn.execute(
                text("""
                    UPDATE advisory_reviews SET state = 'RELEASED', released_at = now(),
                        updated_at = now()
                    WHERE review_id = :id AND state = 'SUBMITTED'
                """),
                {"id": review_id},
            ).rowcount
        )


def released_opinion(
    engine, source_reference: str, version: int | None = None
) -> Opinion | None:
    """The released opinion on `version` of this report, or on its latest
    rendered version. None = no opinion (not reviewed, waived, or from
    before advisory review)."""
    with engine.connect() as conn:
        if version is None:
            version = conn.execute(
                text(
                    "SELECT max(version) FROM dpr_report_artifacts "
                    "WHERE source_reference = :ref AND render_status = 'RENDERED'"
                ),
                {"ref": source_reference},
            ).scalar_one_or_none()
            if version is None:
                return None
        row = conn.execute(
            text(
                _OPINION_QUERY + " WHERE r.source_reference = :ref AND r.version = :v"
                " AND r.state = 'RELEASED'"
            ),
            {"ref": source_reference, "v": version},
        ).first()
    return _opinion(row) if row else None


def rate(engine, review_id: int, rating: int) -> bool:
    """Ops' 1-5 rating of an opinion; the advisor's average is recomputed."""
    with engine.begin() as conn:
        advisor_id = conn.execute(
            text("""
                UPDATE advisory_opinions o SET ops_rating = :r
                FROM advisory_assignments x
                WHERE o.review_id = :id AND x.assignment_id = o.assignment_id
                RETURNING x.advisor_id
            """),
            {"id": review_id, "r": rating},
        ).scalar_one_or_none()
        if advisor_id is None:
            return False
        conn.execute(
            text("""
                UPDATE advisors a SET rating_avg = s.avg, rating_count = s.n,
                    updated_at = now()
                FROM (
                    SELECT avg(o.ops_rating) AS avg, count(o.ops_rating) AS n
                    FROM advisory_opinions o
                    JOIN advisory_assignments x ON x.assignment_id = o.assignment_id
                    WHERE x.advisor_id = :a AND o.ops_rating IS NOT NULL
                ) s
                WHERE a.advisor_id = :a
            """),
            {"a": advisor_id},
        )
    return True


def payouts(engine, start: date, end: date) -> list[dict]:
    """Submitted reviews per advisor between two dates (inclusive start,
    exclusive end), with the fee agreed at invitation."""
    with engine.connect() as conn:
        rows = conn.execute(
            text("""
                SELECT a.code, a.name, a.email, count(*) AS reviews,
                       sum(x.fee_inr) AS fees
                FROM advisory_assignments x JOIN advisors a USING (advisor_id)
                WHERE x.status = 'SUBMITTED'
                  AND x.submitted_at >= :start AND x.submitted_at < :end
                GROUP BY a.code, a.name, a.email ORDER BY a.code
            """),
            {"start": start, "end": end},
        ).all()
    return [dict(r._mapping) for r in rows]


def assignments_of(engine, review_id: int) -> list[dict]:
    with engine.connect() as conn:
        rows = conn.execute(
            text("""
                SELECT x.assignment_id, a.code, a.name, x.tier, x.score,
                       x.score_breakdown, x.status, x.invited_at, x.accepted_at,
                       x.submitted_at, x.decline_reason
                FROM advisory_assignments x JOIN advisors a USING (advisor_id)
                WHERE x.review_id = :id ORDER BY x.invited_at
            """),
            {"id": review_id},
        ).all()
    return [dict(r._mapping) for r in rows]


# -- the gate ------------------------------------------------------------------------


def held_for_review(
    engine, settings: Settings, source_reference: str, version: int | None
) -> bool:
    """Whether this report version is waiting for its advisory opinion and
    must not be shown yet. Fails closed: a version that should be reviewed
    but has no review row yet (the worker has not picked it up) is held."""
    if not settings.advisory_enabled or settings.advisory_required_from is None:
        return False
    if code_of(source_reference) not in settings.advisory_services:
        return False
    query = (
        "SELECT a.version, a.created_at, r.state FROM dpr_report_artifacts a "
        "LEFT JOIN advisory_reviews r ON r.source_reference = a.source_reference "
        "AND r.version = a.version WHERE a.source_reference = :ref"
    )
    params: dict = {"ref": source_reference}
    if version is None:
        query += " AND a.render_status = 'RENDERED' ORDER BY a.version DESC LIMIT 1"
    else:
        query += " AND a.version = :v"
        params["v"] = version
    with engine.connect() as conn:
        row = conn.execute(text(query), params).first()
    if row is None:
        return False
    _version, created_at, state = row
    if created_at < settings.advisory_required_from:
        return False
    return state not in DONE_STATES
