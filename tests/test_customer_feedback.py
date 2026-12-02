"""Customer feedback and grievances (user, 2026-12-02).

Stored in our Postgres (the dpr_pg fixture; skipped without one), the vendor
profile read mocked with respx, mail captured by a fake mailer.
"""

import base64
from datetime import datetime, timedelta, timezone

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

from app.main import create_app
from app.schemas.customer import CustomerProfile
from app.services import feedback
from app.services.mailer import MailSendError
from tests.conftest import bd_jwt, customer_jwt
from tests.test_bd import BY_PERSON_ID, REAL_PERSON

PID = "9000000013"
ME = {"Authorization": f"Bearer {customer_jwt(PID)}"}
URL = "/api/v1/customer/feedback"
PDF = b"%PDF-1.4\n% test\n"


class FakeMailer:
    configured = True

    def __init__(self, fail: bool = False) -> None:
        self.sent = []
        self.fail = fail

    async def send(self, mail):
        if self.fail:
            raise MailSendError("SMTPServerDisconnected")
        self.sent.append(mail)
        return "<id@test>"


@pytest.fixture
def mailer():
    return FakeMailer()


def _client(settings, engine, mailer):
    c = TestClient(create_app(settings))
    c.__enter__()
    c.app.state.dpr_engine = engine
    c.app.state.mailer = mailer
    return c


@pytest.fixture
def fb_client(settings, dpr_pg, mailer):
    s = settings.model_copy(update={"support_center_email": "support@example.com"})
    c = _client(s, dpr_pg, mailer)
    yield c
    c.__exit__(None, None, None)


@pytest.fixture
def person(vendor):
    return vendor.post(BY_PERSON_ID).mock(
        return_value=httpx.Response(200, json=REAL_PERSON)
    )


def _grievance(**over):
    body = {
        "kind": "grievance",
        "category": "PAYMENT",
        "subject": "Charged twice",
        "message": "I was charged twice for Geo Check last week.",
        "preferred_contact": "phone",
        "confirm_accurate": True,
    }
    return {**body, **over}


def _row(engine, ticket):
    with engine.connect() as conn:
        return (
            conn.execute(
                text("SELECT * FROM customer_feedback WHERE ticket_ref = :t"),
                {"t": ticket},
            )
            .mappings()
            .one()
        )


# --- rules --------------------------------------------------------------


@pytest.mark.parametrize(
    ("category", "blocking", "expected"),
    [
        ("SERVICE_DELAY", False, "NORMAL"),
        ("SERVICE_DELAY", True, "HIGH"),
        ("PAYMENT", False, "HIGH"),
        ("PAYMENT", True, "URGENT"),
        ("BA_CONDUCT", True, "URGENT"),
    ],
)
def test_priority_comes_from_the_category_and_blocking(category, blocking, expected):
    assert feedback.priority_for(category, blocking) == expected


def test_the_support_mail_escapes_and_tags_the_priority():
    rec = feedback.Record(
        kind="GRIEVANCE",
        person_id=PID,
        broker_id="97315",
        category="PAYMENT",
        service_code=None,
        rating=None,
        subject="<b>bad</b>",
        message="<script>x</script>",
        priority="URGENT",
        blocking=True,
        preferred_contact="email",
        attachment=None,
        due_at=datetime(2026, 12, 2, 10, 0, tzinfo=timezone.utc),
    )
    profile = CustomerProfile(
        person_id=PID, first_name="Kunal", mobile_number=PID, email_address="NA"
    )
    mail = feedback.support_mail("s@x.com", "GRV-2026-000001", rec, profile, None)
    assert mail.subject.startswith("[URGENT] Grievance GRV-2026-000001")
    assert "<script>" not in mail.html and "&lt;script&gt;" in mail.html
    assert "<b>bad</b>" not in mail.html
    assert mail.reply_to is None  # "NA" is no address
    assert "03:30 PM IST" in mail.text  # 10:00 UTC, in IST


# --- submitting ----------------------------------------------------------


def test_a_grievance_is_stored_mailed_and_acknowledged(
    fb_client, person, mailer, dpr_pg
):
    before = datetime.now(timezone.utc)
    response = fb_client.post(
        URL, json=_grievance(service_code="GEO_CHECK"), headers=ME
    )

    assert response.status_code == 201, response.text
    body = response.json()
    assert body["ticket_ref"].startswith(f"GRV-{datetime.now().year}-")
    assert body["priority"] == "HIGH"
    assert body["support_notified"] is True
    assert body["acknowledgement_emailed"] is True
    due = datetime.fromisoformat(body["due_at"])
    assert before + timedelta(hours=23) < due < before + timedelta(hours=25)

    row = _row(dpr_pg, body["ticket_ref"])
    assert row["kind"] == "GRIEVANCE" and row["status"] == "OPEN"
    assert row["person_id"] == PID and row["broker_id"] == "97315"
    assert row["support_notified"] and row["ack_sent"]

    support, ack = mailer.sent
    assert support.to == "support@example.com"
    assert support.subject.startswith(f"[HIGH] Grievance {body['ticket_ref']}")
    assert support.reply_to == "email@nomail.com"
    assert "Kunal" in support.text and "Geo" in support.text
    assert ack.to == "email@nomail.com"
    assert body["ticket_ref"] in ack.subject


def test_blocking_raises_the_priority(fb_client, person):
    response = fb_client.post(URL, json=_grievance(blocking=True), headers=ME)
    assert response.json()["priority"] == "URGENT"


def test_the_attachment_is_stored_and_sent_to_support(
    fb_client, person, mailer, dpr_pg
):
    attachment = {
        "filename": "../receipt.pdf",
        "content_type": "application/pdf",
        "data_base64": base64.b64encode(PDF).decode(),
    }
    response = fb_client.post(URL, json=_grievance(attachment=attachment), headers=ME)

    assert response.status_code == 201
    row = _row(dpr_pg, response.json()["ticket_ref"])
    assert bytes(row["attachment"]) == PDF
    assert row["attachment_name"] == "receipt.pdf"
    assert mailer.sent[0].attachments == (("receipt.pdf", "application/pdf", PDF),)


def test_feedback_is_stored_without_mail(fb_client, person, mailer, dpr_pg):
    response = fb_client.post(
        URL,
        json={
            "kind": "feedback",
            "category": "DASHBOARD",
            "rating": 5,
            "message": "Nice",
        },
        headers=ME,
    )

    assert response.status_code == 201
    body = response.json()
    assert body["ticket_ref"].startswith("FBK-")
    assert body["priority"] is None and body["due_at"] is None
    assert mailer.sent == []
    assert _row(dpr_pg, body["ticket_ref"])["rating"] == 5


def test_without_a_support_address_the_grievance_is_still_stored(
    settings, dpr_pg, person, mailer
):
    c = _client(settings, dpr_pg, mailer)  # support_center_email unset
    try:
        response = c.post(URL, json=_grievance(), headers=ME)
    finally:
        c.__exit__(None, None, None)

    assert response.status_code == 201
    body = response.json()
    assert body["support_notified"] is False
    assert body["acknowledgement_emailed"] is True
    assert not _row(dpr_pg, body["ticket_ref"])["support_notified"]


def test_a_failed_mail_never_loses_the_grievance(settings, dpr_pg, person):
    s = settings.model_copy(update={"support_center_email": "support@example.com"})
    c = _client(s, dpr_pg, FakeMailer(fail=True))
    try:
        response = c.post(URL, json=_grievance(), headers=ME)
    finally:
        c.__exit__(None, None, None)

    assert response.status_code == 201
    assert response.json()["support_notified"] is False
    assert _row(dpr_pg, response.json()["ticket_ref"])["status"] == "OPEN"


# --- refusals ------------------------------------------------------------


@pytest.mark.parametrize(
    "body",
    [
        _grievance(subject=""),
        _grievance(message="too short"),
        _grievance(confirm_accurate=False),
        {"kind": "feedback", "category": "SERVICES", "message": "x"},  # no rating
        {"kind": "feedback", "category": "SERVICES", "rating": 6, "message": "x"},
    ],
)
def test_incomplete_submissions_are_refused(fb_client, person, body):
    assert fb_client.post(URL, json=body, headers=ME).status_code == 422


@pytest.mark.parametrize(
    ("over", "code"),
    [
        ({"category": "NOPE"}, "UNKNOWN_CATEGORY"),
        ({"service_code": "NOPE"}, "UNKNOWN_SERVICE"),
        (
            {
                "attachment": {
                    "filename": "x.exe",
                    "content_type": "application/x-msdownload",
                    "data_base64": "TVo=",
                }
            },
            "ATTACHMENT_TYPE_NOT_ALLOWED",
        ),
        (
            {
                "attachment": {
                    "filename": "fake.pdf",
                    "content_type": "application/pdf",
                    "data_base64": base64.b64encode(b"MZ not a pdf").decode(),
                }
            },
            "ATTACHMENT_TYPE_NOT_ALLOWED",
        ),
    ],
)
def test_bad_choices_and_files_are_refused(fb_client, person, over, code):
    response = fb_client.post(URL, json=_grievance(**over), headers=ME)
    assert response.status_code == 400
    assert response.json()["error"]["code"] == code


def test_an_oversized_attachment_is_refused(settings, dpr_pg, person, mailer):
    s = settings.model_copy(update={"feedback_attachment_max_bytes": 10})
    c = _client(s, dpr_pg, mailer)
    try:
        attachment = {
            "filename": "big.pdf",
            "content_type": "application/pdf",
            "data_base64": base64.b64encode(PDF * 10).decode(),
        }
        response = c.post(URL, json=_grievance(attachment=attachment), headers=ME)
    finally:
        c.__exit__(None, None, None)
    assert response.json()["error"]["code"] == "ATTACHMENT_TOO_LARGE"


def test_the_daily_limit_is_enforced(settings, dpr_pg, person, mailer):
    s = settings.model_copy(update={"feedback_daily_limit": 1})
    c = _client(s, dpr_pg, mailer)
    try:
        first = c.post(URL, json=_grievance(), headers=ME)
        second = c.post(URL, json=_grievance(), headers=ME)
    finally:
        c.__exit__(None, None, None)
    assert first.status_code == 201
    assert second.status_code == 429
    assert second.json()["error"]["code"] == "FEEDBACK_LIMIT_REACHED"


def test_a_bd_cannot_use_the_customer_form(fb_client):
    response = fb_client.post(
        URL, json=_grievance(), headers={"Authorization": f"Bearer {bd_jwt()}"}
    )
    assert response.status_code == 403
    assert response.json()["error"]["code"] == "CUSTOMER_ONLY"


def test_without_a_database_feedback_is_unavailable(client, person):
    response = client.post(URL, json=_grievance(), headers=ME)
    assert response.status_code == 503


# --- reading back ----------------------------------------------------------


def test_the_list_shows_only_my_own_submissions(fb_client, person, dpr_pg):
    mine = fb_client.post(URL, json=_grievance(), headers=ME).json()["ticket_ref"]
    other = feedback.Record(
        kind="FEEDBACK",
        person_id="9999999999",
        broker_id=None,
        category="OTHER",
        service_code=None,
        rating=3,
        subject=None,
        message="someone else",
        priority=None,
        blocking=False,
        preferred_contact=None,
        attachment=None,
        due_at=None,
    )
    feedback.save(dpr_pg, other)

    items = fb_client.get(URL, headers=ME).json()["items"]

    assert [i["ticket_ref"] for i in items] == [mine]
    assert items[0]["category_label"] == "Payment or refund"
    assert items[0]["status"] == "OPEN"
    assert "attachment" not in items[0]


def test_the_options_name_categories_and_slas(fb_client):
    body = fb_client.get(f"{URL}/options", headers=ME).json()
    assert body["sla_hours"] == {"URGENT": 4.0, "HIGH": 24.0, "NORMAL": 72.0}
    codes = {c["code"]: c["priority"] for c in body["grievance_categories"]}
    assert codes["PAYMENT"] == "HIGH"
    assert "application/pdf" in body["attachment_types"]
