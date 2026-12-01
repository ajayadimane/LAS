"""Integration tests for the durable job registry (app/services/dpr_agentic/jobs.py).

Needs a real Postgres: the SQL (ON CONFLICT ... RETURNING, CURRENT_TIMESTAMP +
interval arithmetic) is not portable to SQLite. See tests/conftest.py for how
to point DPR_TEST_DATABASE_URL at one; otherwise these are skipped.
"""

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from decimal import Decimal

from cryptography.fernet import Fernet
from sqlalchemy import text

from app.services.documents import StoredFile
from app.services.dpr_agentic.branch_status import (
    init_branches,
    mark_report_completed,
)
from app.services.dpr_agentic.jobs import (
    claim,
    fail_stuck_run,
    finish,
    get_run,
    list_claimable,
    reap_exhausted,
    record_token_usage,
    release,
    renew_lease,
    requeue_failed,
    submit,
    submit_capped,
)
from app.services.dpr_agentic.upload_staging import stage_upload
from app.services.dpr_agentic.worker import failure_origin

KEY = Fernet.generate_key()


def _stage(engine, run_id: str) -> None:
    stage_upload(
        engine,
        run_id,
        StoredFile(name="dpr.pdf", content_type="application/pdf", data=b"%PDF-1"),
        KEY,
    )


def _submit(engine, **overrides):
    defaults = dict(
        service_request_id="SR-1",
        document_sha256="a" * 64,
        source_reference="wallet-person-custom-field:9000000013:DPR_ANALYSIS",
    )
    defaults.update(overrides)
    return submit(engine, **defaults)


def test_submit_is_idempotent_on_the_same_key(dpr_pg):
    run_id1, created1 = _submit(dpr_pg)
    run_id2, created2 = _submit(dpr_pg)
    assert created1 is True
    assert created2 is False
    assert run_id1 == run_id2


def test_submit_with_a_different_key_is_a_new_run(dpr_pg):
    run_id1, _ = _submit(dpr_pg)
    run_id2, created2 = _submit(dpr_pg, document_sha256="b" * 64)
    assert created2 is True
    assert run_id1 != run_id2


def test_claim_succeeds_once_on_a_queued_run(dpr_pg):
    run_id, _ = _submit(dpr_pg)
    token = claim(dpr_pg, run_id)
    assert token is not None
    row = get_run(dpr_pg, run_id)
    assert row["status"] == "RUNNING"
    assert row["attempts"] == 1


def test_claim_refuses_a_run_id_that_does_not_exist(dpr_pg):
    assert claim(dpr_pg, "00000000-0000-0000-0000-000000000000") is None


def test_claim_refuses_a_run_with_an_unexpired_lease(dpr_pg):
    """Two workers must never both claim the same run."""
    run_id, _ = _submit(dpr_pg)
    first = claim(dpr_pg, run_id, lease_seconds=900)
    assert first is not None
    second = claim(dpr_pg, run_id, lease_seconds=900)
    assert second is None


def test_claim_reclaims_a_run_whose_lease_has_expired(dpr_pg):
    run_id, _ = _submit(dpr_pg)
    assert claim(dpr_pg, run_id, lease_seconds=900) is not None
    expired = datetime.now(timezone.utc) - timedelta(seconds=1)
    with dpr_pg.begin() as conn:
        conn.execute(
            text("UPDATE dpr_analysis_runs SET lease_until=:expired WHERE run_id=:id"),
            {"expired": expired, "id": run_id},
        )
    second = claim(dpr_pg, run_id, lease_seconds=900)
    assert second is not None
    assert get_run(dpr_pg, run_id)["attempts"] == 2


def test_claim_stops_after_four_attempts(dpr_pg):
    """attempts < 4 in the WHERE clause: a 5th claim must be refused."""
    run_id, _ = _submit(dpr_pg)
    expired = datetime.now(timezone.utc) - timedelta(seconds=1)
    for _ in range(4):
        assert claim(dpr_pg, run_id, lease_seconds=900) is not None
        with dpr_pg.begin() as conn:
            conn.execute(
                text(
                    "UPDATE dpr_analysis_runs SET lease_until=:expired WHERE run_id=:id"
                ),
                {"expired": expired, "id": run_id},
            )
    assert claim(dpr_pg, run_id, lease_seconds=900) is None
    assert get_run(dpr_pg, run_id)["attempts"] == 4


def test_renew_lease_extends_it_and_keeps_status_running(dpr_pg):
    run_id, _ = _submit(dpr_pg)
    token = claim(dpr_pg, run_id, lease_seconds=1)
    before = get_run(dpr_pg, run_id)
    assert renew_lease(dpr_pg, run_id, token, lease_seconds=900) is True
    with dpr_pg.connect() as conn:
        lease_until = conn.execute(
            text("SELECT lease_until FROM dpr_analysis_runs WHERE run_id=:id"),
            {"id": run_id},
        ).scalar_one()
    assert lease_until > datetime.now(timezone.utc) + timedelta(seconds=800)
    assert get_run(dpr_pg, run_id)["status"] == "RUNNING"
    assert before["status"] == "RUNNING"  # unchanged by the renewal


def test_renew_lease_refuses_a_wrong_token(dpr_pg):
    run_id, _ = _submit(dpr_pg)
    claim(dpr_pg, run_id, lease_seconds=1)
    wrong_but_valid_uuid = "00000000-0000-0000-0000-000000000000"
    assert renew_lease(dpr_pg, run_id, wrong_but_valid_uuid, lease_seconds=900) is False


def test_renew_lease_refuses_a_malformed_token(dpr_pg):
    run_id, _ = _submit(dpr_pg)
    claim(dpr_pg, run_id, lease_seconds=1)
    assert renew_lease(dpr_pg, run_id, "not-a-uuid", lease_seconds=900) is False


def test_renew_lease_does_nothing_once_the_run_is_finished(dpr_pg):
    run_id, _ = _submit(dpr_pg)
    token = claim(dpr_pg, run_id)
    assert finish(dpr_pg, run_id, token, success=True) is True
    assert renew_lease(dpr_pg, run_id, token, lease_seconds=900) is False


def test_finish_requires_the_matching_lease_token(dpr_pg):
    """A worker that lost its lease must not be able to complete the run."""
    run_id, _ = _submit(dpr_pg)
    claim(dpr_pg, run_id)
    wrong_but_valid_uuid = "00000000-0000-0000-0000-000000000000"
    assert finish(dpr_pg, run_id, wrong_but_valid_uuid, success=True) is False
    assert get_run(dpr_pg, run_id)["status"] == "RUNNING"


def test_finish_refuses_a_malformed_token_instead_of_raising(dpr_pg):
    """lease_token is a UUID column; a garbled token must not crash finish()."""
    run_id, _ = _submit(dpr_pg)
    claim(dpr_pg, run_id)
    assert finish(dpr_pg, run_id, "not-a-uuid-at-all", success=True) is False
    assert get_run(dpr_pg, run_id)["status"] == "RUNNING"


def test_finish_marks_success_and_clears_the_lease(dpr_pg):
    run_id, _ = _submit(dpr_pg)
    token = claim(dpr_pg, run_id)
    assert (
        finish(dpr_pg, run_id, token, success=True, artifact_ref="report-123") is True
    )
    row = get_run(dpr_pg, run_id)
    assert row["status"] == "COMPLETED"
    assert row["artifact_ref"] == "report-123"
    # The lease is gone, so no one -- not even the same token -- can finish it again.
    assert finish(dpr_pg, run_id, token, success=True) is False


def test_finish_marks_failure_with_an_error_code(dpr_pg):
    run_id, _ = _submit(dpr_pg)
    token = claim(dpr_pg, run_id)
    assert finish(dpr_pg, run_id, token, success=False, error_code="GeminiAgentError")
    row = get_run(dpr_pg, run_id)
    assert row["status"] == "FAILED"
    assert row["error_code"] == "GeminiAgentError"


def test_fail_stuck_run_terminal_fails_a_queued_run_with_no_lease(dpr_pg):
    """The case fail_stuck_run() exists for: a run that was never claimed
    (e.g. a config error raised while building run_claimed_analysis()'s own
    arguments, before claim() ever runs) must not stay QUEUED forever."""
    run_id, _ = _submit(dpr_pg)
    assert get_run(dpr_pg, run_id)["status"] == "QUEUED"
    assert fail_stuck_run(dpr_pg, run_id, "AttributeError") is True
    row = get_run(dpr_pg, run_id)
    assert row["status"] == "FAILED"
    assert row["error_code"] == "AttributeError"


def test_fail_stuck_run_never_fails_a_run_under_a_live_lease(dpr_pg):
    """A RUNNING run with a live lease belongs to another worker: a worker
    whose own attempt raised must not fail it from under them."""
    run_id, _ = _submit(dpr_pg)
    claim(dpr_pg, run_id)  # RUNNING, with an active lease
    assert fail_stuck_run(dpr_pg, run_id, "RuntimeError") is False
    assert get_run(dpr_pg, run_id)["status"] == "RUNNING"


def test_fail_stuck_run_fails_a_running_run_whose_lease_expired(dpr_pg):
    run_id, _ = _submit(dpr_pg)
    claim(dpr_pg, run_id)
    _expire(dpr_pg, run_id)  # nobody holds it any more
    assert fail_stuck_run(dpr_pg, run_id, "RuntimeError") is True
    row = get_run(dpr_pg, run_id)
    assert row["status"] == "FAILED"
    assert row["error_code"] == "RuntimeError"


def test_fail_stuck_run_is_a_no_op_once_already_terminal(dpr_pg):
    """Safe to call unconditionally after a normal finish() -- it must never
    clobber a result that's already COMPLETED or re-fail an already-FAILED
    run with a different error_code."""
    run_id, _ = _submit(dpr_pg)
    token = claim(dpr_pg, run_id)
    finish(dpr_pg, run_id, token, success=True, artifact_ref="report-123")
    assert fail_stuck_run(dpr_pg, run_id, "SomeLaterError") is False
    row = get_run(dpr_pg, run_id)
    assert row["status"] == "COMPLETED"
    assert row["artifact_ref"] == "report-123"


def test_get_run_returns_none_for_an_unknown_id(dpr_pg):
    assert get_run(dpr_pg, "00000000-0000-0000-0000-000000000000") is None


def test_get_run_token_columns_are_null_before_record_token_usage_is_called(dpr_pg):
    run_id, _ = _submit(dpr_pg)
    row = get_run(dpr_pg, run_id)
    assert row["gemini_calls"] is None
    assert row["prompt_tokens"] is None
    assert row["completion_tokens"] is None
    assert row["total_tokens"] is None


def test_record_token_usage_persists_the_totals_onto_the_run(dpr_pg):
    run_id, _ = _submit(dpr_pg)
    record_token_usage(
        dpr_pg,
        run_id,
        gemini_calls=11,
        prompt_tokens=10000,
        completion_tokens=2000,
        total_tokens=12000,
    )
    row = get_run(dpr_pg, run_id)
    assert row["gemini_calls"] == 11
    assert row["prompt_tokens"] == 10000
    assert row["completion_tokens"] == 2000
    assert row["total_tokens"] == 12000


def test_record_token_usage_stores_the_cost_and_the_rates_it_used(dpr_pg):
    from decimal import Decimal

    run_id, _ = _submit(dpr_pg)
    record_token_usage(
        dpr_pg,
        run_id,
        gemini_calls=3,
        prompt_tokens=1000,
        completion_tokens=200,
        total_tokens=1500,
        thinking_tokens=300,
        cached_tokens=100,
        search_queries=2,
        gemini_model="gemini-3.8-flash",
        cost_usd=Decimal("0.030550"),
        cost_inr=Decimal("2.7037"),
        usd_to_inr=88.5,
        price_rates={"input_per_mtok_usd": "0.75"},
    )
    row = get_run(dpr_pg, run_id)
    assert (row["thinking_tokens"], row["cached_tokens"]) == (300, 100)
    assert row["search_queries"] == 2 and row["gemini_model"] == "gemini-3.8-flash"
    assert row["cost_usd"] == Decimal("0.030550")
    assert row["cost_inr"] == Decimal("2.7037")
    with dpr_pg.connect() as conn:
        rates = conn.execute(
            text("SELECT price_rates FROM dpr_analysis_runs WHERE run_id=:id"),
            {"id": run_id},
        ).scalar_one()
    assert rates == {"input_per_mtok_usd": "0.75"}


def test_record_token_usage_stores_the_per_role_breakdown(dpr_pg):
    run_id, _ = _submit(dpr_pg)
    by_role = {"finance": {"calls": 2, "truncated_calls": 1, "cost_usd": "0.009"}}
    record_token_usage(
        dpr_pg,
        run_id,
        gemini_calls=2,
        prompt_tokens=2000,
        completion_tokens=600,
        total_tokens=4000,
        usage_by_role=by_role,
    )
    with dpr_pg.connect() as conn:
        stored = conn.execute(
            text("SELECT usage_by_role FROM dpr_analysis_runs WHERE run_id=:id"),
            {"id": run_id},
        ).scalar_one()
    assert stored == by_role


def test_record_token_usage_is_unconditional_and_never_checks_status_or_lease(dpr_pg):
    """Called from scripts/dpr_worker.py's own `finally`, after the run has
    already reached its terminal state (finish() or fail_stuck_run() already
    ran) -- there is nothing left to race, so this writes regardless of
    status, unlike finish()/fail_stuck_run() which both guard their UPDATE."""
    run_id, _ = _submit(dpr_pg)
    token = claim(dpr_pg, run_id)
    finish(dpr_pg, run_id, token, success=True, artifact_ref="report-123")
    record_token_usage(
        dpr_pg,
        run_id,
        gemini_calls=5,
        prompt_tokens=500,
        completion_tokens=100,
        total_tokens=600,
    )
    row = get_run(dpr_pg, run_id)
    assert row["status"] == "COMPLETED"  # untouched
    assert row["total_tokens"] == 600


def _expire(engine, run_id: str) -> None:
    with engine.begin() as conn:
        conn.execute(
            text("UPDATE dpr_analysis_runs SET lease_until=:expired WHERE run_id=:id"),
            {
                "expired": datetime.now(timezone.utc) - timedelta(seconds=1),
                "id": run_id,
            },
        )


def test_list_claimable_finds_queued_and_stale_running_runs(dpr_pg):
    queued, _ = _submit(dpr_pg)
    stale, _ = _submit(dpr_pg, document_sha256="b" * 64)
    claim(dpr_pg, stale)
    _expire(dpr_pg, stale)
    held, _ = _submit(dpr_pg, document_sha256="c" * 64)
    claim(dpr_pg, held)  # fresh lease -- not claimable yet
    for run_id in (queued, stale, held):
        _stage(dpr_pg, run_id)

    claimable = list_claimable(dpr_pg)

    assert set(claimable) == {queued, stale}


def test_list_claimable_skips_a_run_whose_upload_is_not_staged_yet(dpr_pg):
    """submit() and stage_upload() are separate commits: a worker polling in
    between must not claim (and fail) a run with nothing to read."""
    run_id, _ = _submit(dpr_pg)
    assert list_claimable(dpr_pg) == []
    _stage(dpr_pg, run_id)
    assert list_claimable(dpr_pg) == [run_id]


def test_list_claimable_excludes_attempts_exhausted_runs(dpr_pg):
    run_id, _ = _submit(dpr_pg)
    _stage(dpr_pg, run_id)
    for _ in range(4):
        claim(dpr_pg, run_id, lease_seconds=900)
        _expire(dpr_pg, run_id)

    assert list_claimable(dpr_pg) == []


def test_reap_exhausted_marks_stuck_runs_failed(dpr_pg):
    run_id, _ = _submit(dpr_pg)
    for _ in range(4):
        claim(dpr_pg, run_id, lease_seconds=900)
        _expire(dpr_pg, run_id)

    reaped = reap_exhausted(dpr_pg)

    assert reaped == [run_id]
    row = get_run(dpr_pg, run_id)
    assert row["status"] == "FAILED"
    assert row["error_code"] == "ATTEMPTS_EXHAUSTED"


def test_reap_exhausted_leaves_runs_with_attempts_left_alone(dpr_pg):
    run_id, _ = _submit(dpr_pg)
    claim(dpr_pg, run_id, lease_seconds=900)
    _expire(dpr_pg, run_id)  # stale, but only 1 attempt so far

    assert reap_exhausted(dpr_pg) == []
    assert get_run(dpr_pg, run_id)["status"] == "RUNNING"


_CAP = dict(cap_prefix="wallet-person-custom-field:9000000013:%", limit=2)


def _since():
    return datetime.now(timezone.utc) - timedelta(hours=24)


def test_submit_capped_refuses_past_the_limit(dpr_pg):
    assert submit_capped(dpr_pg, since=_since(), **_CAP, **_defaults("a")) is not None
    assert submit_capped(dpr_pg, since=_since(), **_CAP, **_defaults("b")) is not None
    assert submit_capped(dpr_pg, since=_since(), **_CAP, **_defaults("c")) is None


def test_submit_capped_holds_the_cap_under_concurrent_uploads(dpr_pg):
    """Count and insert are one transaction under an advisory lock: eight
    simultaneous uploads for one customer cannot all see "under the cap"."""

    def upload(i: int):
        return submit_capped(dpr_pg, since=_since(), **_CAP, **_defaults(str(i)))

    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(upload, range(8)))

    assert sum(r is not None for r in results) == 2
    with dpr_pg.connect() as conn:
        assert (
            conn.execute(text("SELECT COUNT(*) FROM dpr_analysis_runs")).scalar() == 2
        )


def _defaults(seed: str) -> dict:
    return dict(
        service_request_id="SR-1",
        document_sha256=(seed * 64)[:64],
        source_reference="wallet-person-custom-field:9000000013:DPR_ANALYSIS",
    )


def test_requeue_failed_gives_a_failed_run_a_fresh_start(dpr_pg):
    run_id, _ = _submit(dpr_pg)
    token = claim(dpr_pg, run_id)
    finish(dpr_pg, run_id, token, success=False, error_code="GeminiTransportError")

    assert requeue_failed(dpr_pg, run_id) is True

    row = get_run(dpr_pg, run_id)
    assert row["status"] == "QUEUED"
    assert row["attempts"] == 0 and row["error_code"] is None


def test_requeue_failed_never_touches_a_completed_run(dpr_pg):
    run_id, _ = _submit(dpr_pg)
    token = claim(dpr_pg, run_id)
    finish(dpr_pg, run_id, token, success=True, artifact_ref="report-1")
    assert requeue_failed(dpr_pg, run_id) is False
    assert get_run(dpr_pg, run_id)["status"] == "COMPLETED"


def test_release_hands_the_run_back_without_spending_an_attempt(dpr_pg):
    run_id, _ = _submit(dpr_pg)
    token = claim(dpr_pg, run_id)
    assert get_run(dpr_pg, run_id)["attempts"] == 1

    assert release(dpr_pg, run_id, token) is True

    row = get_run(dpr_pg, run_id)
    assert row["status"] == "QUEUED" and row["attempts"] == 0
    assert claim(dpr_pg, run_id) is not None  # claimable again at once


def test_release_refuses_a_token_that_no_longer_holds_the_run(dpr_pg):
    run_id, _ = _submit(dpr_pg)
    claim(dpr_pg, run_id)
    assert release(dpr_pg, run_id, "00000000-0000-0000-0000-000000000000") is False
    assert get_run(dpr_pg, run_id)["status"] == "RUNNING"


def test_record_token_usage_adds_every_attempt_together(dpr_pg):
    """A run handed back on shutdown, or reclaimed, takes more than one
    attempt; every attempt's calls were billed, so they add up."""
    run_id, _ = _submit(dpr_pg)
    for cost in ("0.010", "0.005"):
        record_token_usage(
            dpr_pg,
            run_id,
            gemini_calls=2,
            prompt_tokens=100,
            completion_tokens=10,
            total_tokens=120,
            thinking_tokens=5,
            cost_usd=Decimal(cost),
            usage_by_role={"finance": {"calls": 2, "cost_usd": cost}},
        )
    row = get_run(dpr_pg, run_id)
    assert (row["gemini_calls"], row["total_tokens"], row["thinking_tokens"]) == (
        4,
        240,
        10,
    )
    assert row["cost_usd"] == Decimal("0.015")
    with dpr_pg.connect() as conn:
        by_role = conn.execute(
            text("SELECT usage_by_role FROM dpr_analysis_runs WHERE run_id=:id"),
            {"id": run_id},
        ).scalar_one()
    assert by_role == {"finance": {"calls": 4, "cost_usd": "0.015"}}


# --- the report branch follows a failed run (2026-12-01) -------------------------


def _report_status(engine, run_id: str) -> str:
    with engine.connect() as conn:
        return conn.execute(
            text(
                "SELECT report_status FROM dpr_analysis_branch_status WHERE run_id=:id"
            ),
            {"id": run_id},
        ).scalar_one()


def _submit_with_branch(engine):
    run_id, _ = _submit(engine)
    init_branches(engine, run_id)
    return run_id


def test_finish_failure_marks_the_report_branch_failed(dpr_pg):
    """A failed run used to leave its report branch QUEUED, so the report gate
    still read "in progress" for a run that was over."""
    run_id = _submit_with_branch(dpr_pg)
    token = claim(dpr_pg, run_id)
    finish(dpr_pg, run_id, token, success=False, error_code="RuntimeError")
    assert _report_status(dpr_pg, run_id) == "FAILED"


def test_finish_success_leaves_the_report_branch_to_the_artifact_writer(dpr_pg):
    run_id = _submit_with_branch(dpr_pg)
    token = claim(dpr_pg, run_id)
    finish(dpr_pg, run_id, token, success=True, artifact_ref="report-1")
    assert _report_status(dpr_pg, run_id) == "QUEUED"


def test_fail_stuck_run_marks_the_report_branch_failed(dpr_pg):
    run_id = _submit_with_branch(dpr_pg)
    fail_stuck_run(dpr_pg, run_id, "AttributeError")
    assert _report_status(dpr_pg, run_id) == "FAILED"


def test_reap_exhausted_marks_the_report_branch_failed(dpr_pg):
    run_id = _submit_with_branch(dpr_pg)
    for _ in range(4):
        claim(dpr_pg, run_id, lease_seconds=900)
        _expire(dpr_pg, run_id)
    reap_exhausted(dpr_pg)
    assert _report_status(dpr_pg, run_id) == "FAILED"


def test_requeue_failed_puts_the_report_branch_back_in_the_queue(dpr_pg):
    run_id = _submit_with_branch(dpr_pg)
    token = claim(dpr_pg, run_id)
    finish(dpr_pg, run_id, token, success=False, error_code="RuntimeError")
    assert requeue_failed(dpr_pg, run_id) is True
    assert _report_status(dpr_pg, run_id) == "QUEUED"


def test_a_failure_never_overwrites_a_completed_report_branch(dpr_pg):
    run_id = _submit_with_branch(dpr_pg)
    token = claim(dpr_pg, run_id)
    mark_report_completed(dpr_pg, run_id, run_id)
    finish(dpr_pg, run_id, token, success=False, error_code="RuntimeError")
    assert _report_status(dpr_pg, run_id) == "COMPLETED"


# --- failure_origin: where a run failed, never what it said ---------------------


def _raise_here():
    raise RuntimeError("SECRET page text that must never be logged")


def test_failure_origin_names_the_raise_site_but_not_the_message():
    try:
        _raise_here()
    except RuntimeError as exc:
        origin = failure_origin(exc)
    assert origin.startswith("RuntimeError@tests/test_dpr_jobs.py:")
    assert ":_raise_here" in origin
    assert "SECRET" not in origin


def test_failure_origin_follows_the_cause_chain():
    try:
        try:
            _raise_here()
        except RuntimeError as inner:
            raise ValueError("also SECRET") from inner
    except ValueError as exc:
        origin = failure_origin(exc)
    assert origin.startswith("ValueError@")
    assert " <- RuntimeError@tests/test_dpr_jobs.py:" in origin
    assert "SECRET" not in origin
