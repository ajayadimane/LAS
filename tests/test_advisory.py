"""Advisory review (app/services/advisory/): a finished report waits for an
external advisor's opinion, lasa@ invites the best advisor (a reserve after
a decline or timeout), the advisor accepts and fills the form, and the report
and the opinion are released together.

Needs the throwaway Postgres (tests/conftest.py); skipped without it. Vendor
calls are mocked with respx; mail goes to fake mailers.
"""

import hashlib
import json
import re
from datetime import date, datetime, timedelta, timezone

import httpx
import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient
from sqlalchemy import text

from app.clients.vendor_client import VendorClient
from app.core.config import Settings
from app.main import create_app
from app.services.admin_session import AdminSession
from app.services.advisory import desk as desk_module
from app.services.advisory import store
from app.services.advisory.desk import AdvisoryDesk
from app.services.documents import StoredFile, encode_file
from app.services.intake import reports as report_sync
from app.services.intake.processor import IntakeProcessor
from tests.conftest import DPR_TEST_DSN, VENDOR_BASE, ack, bd_jwt
from tests.test_bd import BY_PERSON_ID, REAL_PERSON
from tests.test_dpr_report_access import (
    BD_AUTH,
    ME,
    _paid_person,
    _submit_completed_run,
)
from tests.test_intake_processor import REPORT_PDF, FakeMailer, _finished_report

PID = "9000000013"  # REAL_PERSON (Kunal B), customer of BD 97315
BD_ID = "97315"
BD_EMAIL = "bd.one@example.com"
OPS = "ops@example.com"
DPR_BYTES = b"%PDF-1.4 the customer's own DPR"
LOGIN = "/IdentityAccessMgmt/user/login"
BASE = "https://las.test"
FAKE_PDF = b"%PDF-1.4 expert review"


def _settings(**over) -> Settings:
    values = dict(
        vendor_base_url=VENDOR_BASE,
        vendor_program_manager_id="LAS",
        default_geo_latitude="12.9716",
        default_geo_longitude="77.5946",
        environment="test",
        context_path="",
        smtp_password=None,
        vendor_admin_user_id="test-admin",
        vendor_admin_password="test-admin-password",
        dpr_agentic_enabled=True,
        dpr_database_url=DPR_TEST_DSN,
        dpr_agentic_gemini_api_key="test-gemini-key",
        dpr_staging_encryption_key=Fernet.generate_key().decode(),
        intake_encryption_key=Fernet.generate_key().decode(),
        intake_public_base_url=BASE,
        intake_vendor_user_id=BD_ID,
        intake_vendor_password="bd-password",
        intake_bd_senders={BD_EMAIL: BD_ID},
        advisory_enabled=True,
        advisory_required_from=datetime.now(timezone.utc) - timedelta(days=1),
        advisory_services=["DPR_ANALYSIS"],
        advisory_ops_email=OPS,
    )
    values.update(over)
    return Settings(**values)


@pytest.fixture
def s() -> Settings:
    return _settings()


@pytest.fixture
def lasa() -> FakeMailer:
    return FakeMailer()


@pytest.fixture
def wallet(vendor):
    """The intake account signs in; the customer's record holds the DPR."""
    vendor.post(LOGIN).mock(
        return_value=httpx.Response(200, json=ack(accessToken=bd_jwt(BD_ID)))
    )
    doc = encode_file(StoredFile("dpr.pdf", "application/pdf", DPR_BYTES))
    return vendor.post(BY_PERSON_ID).mock(
        return_value=httpx.Response(
            200,
            json={
                **REAL_PERSON,
                "brokerId.id": BD_ID,
                "customFields.DPR_Analysis_Doc": doc,
            },
        )
    )


@pytest.fixture
async def desk(dpr_pg, s, lasa, wallet, monkeypatch):
    # Rendering is tested once, below; elsewhere a stand-in PDF keeps it fast.
    monkeypatch.setattr(desk_module, "render_pdf", lambda html: FAKE_PDF)
    async with httpx.AsyncClient(base_url=VENDOR_BASE) as http:
        yield AdvisoryDesk(dpr_pg, s, VendorClient(http, s), lasa)


@pytest.fixture
def web(s, wallet):
    with TestClient(create_app(s)) as client:
        yield client


def _advisor(engine, code: str, **over) -> int:
    fields = dict(
        name=f"Advisor {code}",
        email=f"{code.lower()}@example.com",
        tier="PRIMARY",
        sectors=["GENERAL"],
        fee_inr=1500,
        former_bank="SBI",
        years_experience=30,
    )
    fields.update(over)
    advisor_id, _ = store.upsert_advisor(engine, code, fields)
    return advisor_id


def _panel(engine) -> None:
    _advisor(engine, "PRI", rating_avg=4.5)
    _advisor(engine, "PRI2", rating_avg=3.0)
    _advisor(engine, "RES", tier="RESERVE")


def _review(engine) -> store.Review:
    (review,) = store.list_reviews(engine)
    return review


def _link(mail, page: str) -> str:
    match = re.search(rf"{BASE}(/advisory/{page}/[A-Za-z0-9._-]+)", mail.text)
    assert match, mail.text
    return match.group(1)


def _assignments(engine) -> list[tuple[str, str]]:
    with engine.connect() as conn:
        return [
            tuple(r)
            for r in conn.execute(
                text(
                    "SELECT a.code, x.status FROM advisory_assignments x "
                    "JOIN advisors a USING (advisor_id) ORDER BY x.assignment_id"
                )
            ).all()
        ]


def _form(**over) -> dict:
    data = {
        "no_conflict": "1",
        "confidential": "1",
        "accuracy": "MOSTLY_CORRECT",
        "finding_F1_verdict": "AGREE",
        "finding_F2_verdict": "DISAGREE",
        "finding_F2_comment": "Not material for this ticket size",
        "missed_issues": "Working capital cycle is not shown.",
        "likelihood_as_is": "LOW",
        "likelihood_after_fixes": "HIGH",
        "sanctionable_amount_inr": "15,00,000",
        "key_risks": "Milk price volatility.",
        "imp_0_area": "DPR",
        "imp_0_priority": "MUST",
        "imp_0_text": "Add a month-wise cash flow for year one.",
        "suitable_banks": ["SBI", "CANARA"],
        "best_bank": "SBI",
        "best_bank_reason": "PMEGP experience in the district.",
        "suitable_schemes": ["PMEGP"],
        "customer_note": "Fix the cash flow and apply to SBI under PMEGP.",
        "internal_note": "LAS overstated the subsidy finding.",
        "confidence": "HIGH",
        "hours_spent": "2.5",
    }
    data.update(over)
    return data


async def _invited(desk, dpr_pg, lasa):
    _panel(dpr_pg)
    _finished_report(dpr_pg, PID)
    counts = await desk.tick()
    assert counts == {"ADVISORY_NEW": 1, "ADVISORY_INVITED": 1}
    return lasa.sent[-1]


# --- discovery and invitation ---------------------------------------------------


async def test_a_new_report_is_held_and_the_best_primary_invited(desk, dpr_pg, lasa, s):
    invite = await _invited(desk, dpr_pg, lasa)
    review = _review(dpr_pg)
    assert review.state == "INVITED"
    assert invite.to == "pri@example.com"
    assert invite.subject.startswith(f"[{review.ref}] Review request: DPR Analysis")
    # Anonymised: nothing that identifies the customer.
    for secret in (PID, "Kunal", REAL_PERSON["emailAddress"]):
        assert secret not in invite.text
        assert secret not in invite.html
    assert "Rs 1,500" in invite.text
    assert invite.attachments == ()
    assert store.held_for_review(dpr_pg, s, review.source_reference, None)
    # The wallet sync does not pick the report up while it is held.
    assert (
        report_sync.discover(
            dpr_pg,
            72,
            advisory_services=s.advisory_services,
            advisory_from=s.advisory_required_from,
        )
        == 0
    )
    # Once per report version.
    assert await desk.tick() == {}


async def test_reports_from_before_the_cut_off_are_not_held(dpr_pg, lasa, wallet):
    s = _settings(
        advisory_required_from=datetime.now(timezone.utc) + timedelta(hours=1)
    )
    _finished_report(dpr_pg, PID)
    async with httpx.AsyncClient(base_url=VENDOR_BASE) as http:
        desk = AdvisoryDesk(dpr_pg, s, VendorClient(http, s), lasa)
        assert await desk.tick() == {}
    ref = f"wallet-person-custom-field:{PID}:DPR_ANALYSIS"
    assert not store.held_for_review(dpr_pg, s, ref, None)
    assert (
        report_sync.discover(
            dpr_pg,
            72,
            advisory_services=s.advisory_services,
            advisory_from=s.advisory_required_from,
        )
        == 1
    )


async def test_without_lasa_mail_nobody_is_invited(desk, dpr_pg, lasa):
    lasa.configured = False
    _panel(dpr_pg)
    _finished_report(dpr_pg, PID)
    assert await desk.tick() == {"ADVISORY_NEW": 1}
    assert _review(dpr_pg).state == "PENDING_MATCH"
    assert lasa.sent == []


async def test_a_failed_invitation_is_undone(desk, dpr_pg, lasa):
    from app.services.mailer import MailSendError

    async def refuse(mail):
        raise MailSendError("SMTPServerDisconnected")

    lasa.send = refuse
    _panel(dpr_pg)
    _finished_report(dpr_pg, PID)
    assert await desk.tick() == {"ADVISORY_NEW": 1}
    review = _review(dpr_pg)
    assert (review.state, review.attempts) == ("PENDING_MATCH", 0)
    assert _assignments(dpr_pg) == []


async def test_no_matching_advisor_alerts_ops(desk, dpr_pg, lasa):
    _advisor(dpr_pg, "AWAY", unavailable_from=date(2020, 1, 1))
    _finished_report(dpr_pg, PID)
    counts = await desk.tick()
    assert counts == {"ADVISORY_NEW": 1, "ADVISORY_OPS_ALERTED": 1}
    review = _review(dpr_pg)
    assert review.state == "NEEDS_ATTENTION"
    (alert,) = lasa.to(OPS)
    assert "no available advisor" in alert.text
    assert f"scripts/advisory.py waive {review.ref}" in alert.text
    assert await desk.tick() == {}  # alerted once


# --- decline, timeouts, reserve -----------------------------------------------------


async def test_decline_puts_the_advisor_on_leave_and_asks_a_reserve(
    desk, dpr_pg, lasa, web
):
    invite = await _invited(desk, dpr_pg, lasa)
    path = _link(invite, "invite")
    page = web.get(path)
    assert page.status_code == 200
    assert "Accept this review" in page.text
    assert page.headers["cache-control"] == "no-store"
    until = (date.today() + timedelta(days=10)).isoformat()
    declined = web.post(
        f"{path}/decline", data={"reason": "Travelling", "until": until}
    )
    assert declined.status_code == 200
    assert "Request declined" in declined.text
    pri = store.get_advisor(dpr_pg, "PRI")
    assert pri.unavailable_until == date.fromisoformat(until)
    assert _review(dpr_pg).state == "PENDING_MATCH"
    # The same link now does nothing.
    assert web.get(path).status_code == 404
    assert web.post(f"{path}/accept").status_code == 404

    assert await desk.tick() == {"ADVISORY_INVITED": 1}
    assert lasa.sent[-1].to == "res@example.com"
    assert _assignments(dpr_pg) == [("PRI", "DECLINED"), ("RES", "INVITED")]


async def test_an_unanswered_invitation_lapses_to_a_reserve(desk, dpr_pg, lasa):
    await _invited(desk, dpr_pg, lasa)
    with dpr_pg.begin() as conn:
        conn.execute(
            text(
                "UPDATE advisory_assignments "
                "SET accept_by = now() - interval '1 minute'"
            )
        )
    assert await desk.tick() == {"ADVISORY_LAPSED": 1, "ADVISORY_INVITED": 1}
    withdrawn = lasa.to("pri@example.com")[-1]
    assert "Review reassigned" in withdrawn.subject
    assert _assignments(dpr_pg) == [("PRI", "ACCEPT_TIMEOUT"), ("RES", "INVITED")]
    assert store.get_advisor(dpr_pg, "PRI").timeouts == 1


async def test_after_max_attempts_ops_take_over(dpr_pg, lasa, wallet, monkeypatch):
    s = _settings(advisory_max_attempts=2)
    _panel(dpr_pg)
    _finished_report(dpr_pg, PID)
    async with httpx.AsyncClient(base_url=VENDOR_BASE) as http:
        desk = AdvisoryDesk(dpr_pg, s, VendorClient(http, s), lasa)
        await desk.tick()
        for _ in range(2):
            with dpr_pg.begin() as conn:
                conn.execute(
                    text(
                        "UPDATE advisory_assignments "
                        "SET accept_by = now() - interval '1 minute' "
                        "WHERE status = 'INVITED'"
                    )
                )
            await desk.tick()
    review = _review(dpr_pg)
    assert review.state == "NEEDS_ATTENTION"
    assert "2 advisors asked" in review.attention_reason
    assert lasa.to(OPS)


# --- accept, documents, form, release ----------------------------------------------


async def test_the_full_review_releases_report_and_opinion_together(
    desk, dpr_pg, lasa, web, s
):
    invite = await _invited(desk, dpr_pg, lasa)
    path = _link(invite, "invite")
    token = path.rsplit("/", 1)[1]
    # The form stays shut until they accept.
    assert "Please accept the review first" in web.get(f"/advisory/form/{token}").text

    accepted = web.post(f"{path}/accept")
    assert accepted.status_code == 200
    assert "Thank you for accepting" in accepted.text
    assert web.post(f"{path}/accept").status_code == 200  # a second click is fine
    assert _review(dpr_pg).state == "ACCEPTED"

    assert await desk.tick() == {"ADVISORY_DOCUMENTS_SENT": 1}
    docs = lasa.sent[-1]
    assert docs.to == "pri@example.com"
    names = {name: data for name, _, data in docs.attachments}
    review = _review(dpr_pg)
    assert names[f"LAS-report-{review.ref}.pdf"] == REPORT_PDF
    assert names["dpr.pdf"] == DPR_BYTES
    form_path = _link(docs, "form")

    form = web.get(form_path)
    assert form.status_code == 200
    assert "Project cost does not add up" in form.text  # the LAS findings
    assert web.get(f"{form_path}/report.pdf").content == REPORT_PDF
    assert web.get(f"{form_path}/dpr").content == DPR_BYTES

    incomplete = web.post(form_path, data=_form(accuracy="", no_conflict=""))
    assert incomplete.status_code == 422
    assert "Please confirm both statements" in incomplete.text
    # What they typed is kept.
    assert "Working capital cycle is not shown." in incomplete.text

    done = web.post(form_path, data=_form())
    assert done.status_code == 200, done.text
    assert "submitted" in done.text
    assert "Opinion received" in web.post(form_path, data=_form()).text
    assert _review(dpr_pg).state == "SUBMITTED"
    assert store.held_for_review(dpr_pg, s, review.source_reference, None)

    assert await desk.tick() == {"ADVISORY_RELEASED": 1}
    assert _review(dpr_pg).state == "RELEASED"
    assert not store.held_for_review(dpr_pg, s, review.source_reference, None)
    assert "Opinion received" in lasa.sent[-1].subject
    advisor = store.get_advisor(dpr_pg, "PRI")
    assert advisor.reviews_completed == 1
    assert advisor.avg_turnaround_hours is not None
    record = store.released_opinion(dpr_pg, review.source_reference)
    assert record.pdf == FAKE_PDF
    assert (record.accuracy, record.likelihood) == ("MOSTLY_CORRECT", "LOW")
    # The form is stored encrypted, not in the clear.
    with dpr_pg.connect() as conn:
        raw = conn.execute(
            text("SELECT form_ciphertext FROM advisory_opinions")
        ).scalar()
    assert b"cash flow" not in bytes(raw)
    # The wallet sync now picks the report up.
    assert (
        report_sync.discover(
            dpr_pg,
            72,
            advisory_services=s.advisory_services,
            advisory_from=s.advisory_required_from,
        )
        == 1
    )


async def test_a_reminder_goes_halfway_through(desk, dpr_pg, lasa, web):
    invite = await _invited(desk, dpr_pg, lasa)
    web.post(f"{_link(invite, 'invite')}/accept")
    await desk.tick()  # documents
    with dpr_pg.begin() as conn:
        conn.execute(
            text(
                "UPDATE advisory_assignments "
                "SET accepted_at = now() - interval '13 hours',"
                " submit_by = now() + interval '11 hours'"
            )
        )
    assert await desk.tick() == {"ADVISORY_REMINDED": 1}
    assert "Reminder" in lasa.sent[-1].subject
    assert await desk.tick() == {}


async def test_an_incorrect_analysis_alerts_ops(desk, dpr_pg, lasa, web):
    invite = await _invited(desk, dpr_pg, lasa)
    web.post(f"{_link(invite, 'invite')}/accept")
    await desk.tick()
    web.post(_link(lasa.sent[-1], "form"), data=_form(accuracy="INCORRECT"))
    await desk.tick()
    (alert,) = lasa.to(OPS)
    assert "Incorrect" in alert.text


def test_a_forged_or_foreign_link_is_closed(web, dpr_pg):
    assert web.get("/advisory/invite/not-a-token").status_code == 404
    assert web.get("/advisory/form/x.y").status_code == 404


def test_the_opinion_pdf_really_renders():
    from app.schemas.advisory import AdvisoryOpinionView, AdvisoryReviewer, Improvement
    from app.services.advisory.render import opinion_html, render_pdf

    view = AdvisoryOpinionView(
        reference="LASA-0123456789",
        version=1,
        reviewed_at=datetime.now(timezone.utc),
        reviewer=AdvisoryReviewer(label="An LAS Expert Panel banker, ex-SBI, 30 years"),
        accuracy="MOSTLY_CORRECT",
        accuracy_label="Mostly correct",
        finding_reviews=[],
        missed_issues="",
        likelihood_as_is="LOW",
        likelihood_after_fixes="HIGH",
        sanctionable_amount_inr=1500000,
        key_risks="Milk prices <b>vary</b>.",
        improvements=[Improvement(area="DPR", priority="MUST", text="Cash flow")],
        suitable_banks=["State Bank of India"],
        best_bank="State Bank of India",
        best_bank_reason="",
        suitable_schemes=["PMEGP"],
        banks_to_avoid="",
        customer_note="Apply to SBI.",
        confidence="HIGH",
        has_pdf=False,
    )
    html = opinion_html(view, service_name="DPR Analysis", customer="Kunal B")
    assert "Milk prices &lt;b&gt;vary&lt;/b&gt;." in html  # escaped
    pdf = render_pdf(html)
    assert pdf is not None and pdf.startswith(b"%PDF-")


# --- the dashboard: report gate and the opinion endpoint -----------------------------


@pytest.fixture
def geo_client(dpr_pg):
    s = _settings(advisory_services=["GEO_CHECK"])
    with TestClient(create_app(s)) as client:
        yield client


def _geo_report(dpr_pg) -> str:
    sha = hashlib.sha256(b"doc").hexdigest()
    ref = f"wallet-person-custom-field:{PID}:GEO_CHECK"
    _submit_completed_run(dpr_pg, source_reference=ref, sha=sha)
    return ref


def _release_with_opinion(dpr_pg, s, ref: str) -> None:
    """A released review of version 1 with a submitted opinion."""
    from app.services.advisory.form import parse
    from app.services.advisory.opinion import encrypt

    opinion, errors, _ = parse(
        {k: v if isinstance(v, list) else [v] for k, v in _form().items()}, []
    )
    assert not errors
    advisor_id = _advisor(dpr_pg, "PRI")
    with dpr_pg.begin() as conn:
        run_id = conn.execute(
            text("SELECT run_id FROM dpr_report_artifacts WHERE source_reference = :r"),
            {"r": ref},
        ).scalar_one()
        review_id = conn.execute(
            text("""
                INSERT INTO advisory_reviews (ref, run_id, source_reference, version,
                    person_id, service_code, state, released_at)
                VALUES ('LASA-00000000AA', :run, :ref, 1, :pid, 'GEO_CHECK',
                    'RELEASED', now()) RETURNING review_id
            """),
            {"run": run_id, "ref": ref, "pid": PID},
        ).scalar_one()
        assignment_id = conn.execute(
            text("""
                INSERT INTO advisory_assignments (review_id, advisor_id, tier, score,
                    status, token_id, accept_by)
                VALUES (:r, :a, 'PRIMARY', 80, 'SUBMITTED', 't1', now())
                RETURNING assignment_id
            """),
            {"r": review_id, "a": advisor_id},
        ).scalar_one()
        conn.execute(
            text("""
                INSERT INTO advisory_opinions (review_id, assignment_id, accuracy,
                    likelihood, form_ciphertext, pdf)
                VALUES (:r, :x, 'MOSTLY_CORRECT', 'LOW', :c, :pdf)
            """),
            {
                "r": review_id,
                "x": assignment_id,
                "c": encrypt(s, opinion),
                "pdf": FAKE_PDF,
            },
        )


def test_the_report_waits_for_the_opinion_then_both_are_released(
    geo_client, dpr_pg, vendor
):
    _paid_person(vendor)
    ref = _geo_report(dpr_pg)
    for headers, url in (
        (ME, "/api/v1/customer/services/GEO_CHECK/report"),
        (BD_AUTH, f"/api/v1/bd/customers/{PID}/services/GEO_CHECK/report"),
        (ME, "/api/v1/customer/services/GEO_CHECK/advisory"),
    ):
        locked = geo_client.get(url, headers=headers)
        assert locked.status_code == 403, url
        assert "ADVISORY_REVIEW_PENDING" in json.dumps(locked.json())
        assert "started_at" in json.dumps(locked.json())

    s = geo_client.app.state.settings
    _release_with_opinion(dpr_pg, s, ref)
    assert (
        geo_client.get(
            "/api/v1/customer/services/GEO_CHECK/report", headers=ME
        ).status_code
        == 200
    )
    opinion = geo_client.get("/api/v1/customer/services/GEO_CHECK/advisory", headers=ME)
    assert opinion.status_code == 200
    body = opinion.json()
    assert body["accuracy_label"] == "Mostly correct"
    assert body["suitable_banks"] == ["State Bank of India", "Canara Bank"]
    assert body["reviewer"]["label"] == "An LAS Expert Panel banker, ex-SBI, 30 years"
    assert "internal_note" not in body
    assert "LAS overstated" not in opinion.text
    assert opinion.headers["cache-control"] == "private, no-store"
    pdf = geo_client.get(
        f"/api/v1/bd/customers/{PID}/services/GEO_CHECK/advisory?format=pdf",
        headers=BD_AUTH,
    )
    assert pdf.status_code == 200 and pdf.content == FAKE_PDF


def test_a_waived_report_is_released_without_an_opinion(geo_client, dpr_pg, vendor):
    _paid_person(vendor)
    ref = _geo_report(dpr_pg)
    with dpr_pg.begin() as conn:
        run_id = conn.execute(
            text("SELECT run_id FROM dpr_report_artifacts WHERE source_reference = :r"),
            {"r": ref},
        ).scalar_one()
        conn.execute(
            text("""
                INSERT INTO advisory_reviews (ref, run_id, source_reference, version,
                    person_id, service_code, state)
                VALUES ('LASA-00000000BB', :run, :ref, 1, :pid, 'GEO_CHECK', 'INVITED')
            """),
            {"run": run_id, "ref": ref, "pid": PID},
        )
    review = store.review_by_ref(dpr_pg, "LASA-00000000BB")
    assert store.waive(dpr_pg, review.review_id)
    assert (
        geo_client.get(
            "/api/v1/customer/services/GEO_CHECK/report", headers=ME
        ).status_code
        == 200
    )
    assert (
        geo_client.get(
            "/api/v1/customer/services/GEO_CHECK/advisory", headers=ME
        ).status_code
        == 404
    )


def test_the_catalog_eta_includes_the_expert_review(geo_client):
    catalog = geo_client.get("/api/v1/services")
    assert catalog.status_code == 200, catalog.text
    assert catalog.json()["report_eta_minutes"] == 30 + 48 * 60


def test_advisory_needs_a_cut_off():
    with pytest.raises(ValueError, match="advisory_required_from"):
        _settings(advisory_required_from=None)


# --- the wallet sync sends both reports -------------------------------------------


async def test_a_released_report_reaches_the_bd_and_the_customer_with_both_pdfs(
    dpr_pg, s, lasa, vendor
):
    from tests.test_enrolment import FIELDS

    vendor.post(LOGIN).mock(
        return_value=httpx.Response(200, json=ack(accessToken=bd_jwt(BD_ID)))
    )
    vendor.post(BY_PERSON_ID).mock(
        return_value=httpx.Response(
            200,
            json={
                **REAL_PERSON,
                "brokerId.id": BD_ID,
                "customFields.DPR_Analysis": "Docs uploaded",
                "customFields.DPR_Analysis_Payment": "Paid",
                "customFields.DPR_Analysis_PayMode": "Pay now",
                "customFields.DPR_ANALYSIS_Report": "NA",
            },
        )
    )
    vendor.put(FIELDS).mock(return_value=httpx.Response(200, json=ack()))
    las = FakeMailer()
    _finished_report(dpr_pg, PID)
    async with httpx.AsyncClient(base_url=VENDOR_BASE) as http:
        client = VendorClient(http, s)
        processor = IntakeProcessor(
            dpr_pg, s, client, AdminSession(client, s), las, dpr_engine=dpr_pg
        )
        assert await processor.tick() == {}  # held for review
        assert las.sent == []

        ref = f"wallet-person-custom-field:{PID}:DPR_ANALYSIS"
        with dpr_pg.begin() as conn:
            conn.execute(text("UPDATE advisory_reviews SET state = 'RELEASED'"))
        # The desk has not created the review yet in this test: make one.
        _release_dpr_analysis(dpr_pg, s, ref)
        assert await processor.tick() == {"REPORT_REPORT_STORED": 1}

    bd_mail = las.to(BD_EMAIL)[-1]
    assert "Expert banker review:" in bd_mail.text
    assert "Mostly correct" in bd_mail.text
    assert {a[0] for a in bd_mail.attachments} == {
        f"DPR_ANALYSIS-report-{PID}-v1.pdf",
        f"DPR_ANALYSIS-expert-review-{PID}-v1.pdf",
    }
    customer = las.to(REAL_PERSON["emailAddress"])[-1]
    assert customer.subject == "Your DPR Analysis report and expert review are ready"
    assert "Fix the cash flow and apply to SBI under PMEGP." in customer.text
    assert len(customer.attachments) == 2
    assert "LAS overstated" not in customer.text + bd_mail.text


def _release_dpr_analysis(dpr_pg, s, ref: str) -> None:
    from app.services.advisory.form import parse
    from app.services.advisory.opinion import encrypt

    opinion, _, _ = parse(
        {k: v if isinstance(v, list) else [v] for k, v in _form().items()}, []
    )
    advisor_id = _advisor(dpr_pg, "PRI")
    with dpr_pg.begin() as conn:
        run_id = conn.execute(
            text("SELECT run_id FROM dpr_report_artifacts WHERE source_reference = :r"),
            {"r": ref},
        ).scalar_one()
        review_id = conn.execute(
            text("""
                INSERT INTO advisory_reviews (ref, run_id, source_reference, version,
                    person_id, service_code, state, released_at)
                VALUES ('LASA-00000000CC', :run, :ref, 1, :pid, 'DPR_ANALYSIS',
                    'RELEASED', now()) RETURNING review_id
            """),
            {"run": run_id, "ref": ref, "pid": PID},
        ).scalar_one()
        assignment_id = conn.execute(
            text("""
                INSERT INTO advisory_assignments (review_id, advisor_id, tier, score,
                    status, token_id, accept_by)
                VALUES (:r, :a, 'PRIMARY', 80, 'SUBMITTED', 't2', now())
                RETURNING assignment_id
            """),
            {"r": review_id, "a": advisor_id},
        ).scalar_one()
        conn.execute(
            text("""
                INSERT INTO advisory_opinions (review_id, assignment_id, accuracy,
                    likelihood, form_ciphertext, pdf)
                VALUES (:r, :x, 'MOSTLY_CORRECT', 'LOW', :c, :pdf)
            """),
            {
                "r": review_id,
                "x": assignment_id,
                "c": encrypt(s, opinion),
                "pdf": FAKE_PDF,
            },
        )
