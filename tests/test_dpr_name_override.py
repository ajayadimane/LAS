"""A DPR that does not name the customer (user, 2026-12-10): a customer who
paid now (or settled a Pay later) may confirm it should be analysed anyway;
a Pay later customer still owing must pay now first. The override is
recorded on the run and printed on the report."""

import httpx
import pytest
from sqlalchemy import text

from app.services.dpr_agentic.cam_render_v2 import name_override_note
from app.services.dpr_agentic.jobs import get_name_override
from app.services.dpr_agentic.schemas import AnalysisResult
from app.services.dues import record_dues, settle
from tests.conftest import ack
from tests.dpr_fixtures import dpr_pdf
from tests.test_bd import BY_PERSON_ID, REAL_PERSON
from tests.test_dpr_ownership import (
    BD,
    BD_URL,
    CUSTOMER_URL,
    ME,
    PDF,
    PID,
    _client,
    _refused,
    _runs,
)
from tests.test_enrolment import FIELDS, PAID_TWO

PAY_LATER = {**PAID_TWO, "DPR_Analysis_PayMode": "Pay later"}
OTHER = dict(applicant="Suresh Patil")


def _person(vendor, fields: dict):
    vendor.post(BY_PERSON_ID).mock(
        return_value=httpx.Response(
            200,
            json={**REAL_PERSON, **{f"customFields.{k}": v for k, v in fields.items()}},
        )
    )
    return vendor.put(FIELDS).mock(return_value=httpx.Response(200, json=ack()))


def _upload(client, url, auth, *, accept=False, applicant="Suresh Patil"):
    flag = "&accept_name_mismatch=true" if accept else ""
    return client.put(
        f"{url}?filename=dpr.pdf{flag}",
        content=dpr_pdf(applicant=applicant),
        headers={**auth, **PDF},
    )


def _details(response) -> dict:
    return response.json()["error"]["details"]


def _override_of_only_run(engine):
    with engine.connect() as conn:
        run_id = conn.execute(text("SELECT run_id FROM dpr_analysis_runs")).scalar_one()
        by = conn.execute(
            text("SELECT name_override_by FROM dpr_analysis_runs WHERE run_id=:id"),
            {"id": run_id},
        ).scalar_one()
        return by, get_name_override(conn, run_id)


@pytest.mark.parametrize("url,auth", [(CUSTOMER_URL, ME), (BD_URL, BD)])
def test_pay_now_is_asked_to_confirm(dpr_pg, vendor, url, auth):
    fields = _person(vendor, PAID_TWO)
    with _client(dpr_pg) as client:
        response = _upload(client, url, auth)
    message = _refused(response, "DPR_NAME_MISMATCH")
    assert "Kunal B" in message and "go ahead" in message
    assert _details(response) == {
        "override": "CONFIRM",
        "amount_due": None,
        "due_service": "DPR_ANALYSIS",
    }
    assert not fields.called
    assert _runs(dpr_pg) == 0


@pytest.mark.parametrize(
    "url,auth,by", [(CUSTOMER_URL, ME, "customer"), (BD_URL, BD, "bd:97315")]
)
def test_pay_now_confirmed_is_stored_queued_and_recorded(dpr_pg, vendor, url, auth, by):
    fields = _person(vendor, PAID_TWO)
    with _client(dpr_pg) as client:
        response = _upload(client, url, auth, accept=True)
    assert response.status_code == 202, response.text
    assert response.json()["analysis_status"] == "QUEUED"
    assert fields.called
    stored_by, override = _override_of_only_run(dpr_pg)
    assert stored_by.split(":")[0] == by.split(":")[0]
    assert override["by_role"] == by.split(":")[0]
    assert override["at"]


def test_the_customers_own_dpr_records_no_override(dpr_pg, vendor):
    _person(vendor, PAID_TWO)
    with _client(dpr_pg) as client:
        response = _upload(client, CUSTOMER_URL, ME, accept=True, applicant="Kunal B")
    assert response.status_code == 202, response.text
    assert _override_of_only_run(dpr_pg) == (None, None)


@pytest.mark.parametrize("accept", [False, True])
@pytest.mark.parametrize("url,auth", [(CUSTOMER_URL, ME), (BD_URL, BD)])
def test_pay_later_owing_must_pay_now_first(dpr_pg, vendor, url, auth, accept):
    fields = _person(vendor, PAY_LATER)
    record_dues(dpr_pg, PID, {"DPR_ANALYSIS": 1180}, "txn-1")
    with _client(dpr_pg) as client:
        response = _upload(client, url, auth, accept=accept)
    message = _refused(response, "DPR_NAME_MISMATCH")
    assert "only with Pay now" in message and "₹1,180" in message
    assert _details(response) == {
        "override": "PAY_NOW_REQUIRED",
        "amount_due": 1180,
        "due_service": "DPR_ANALYSIS",
    }
    assert not fields.called
    assert _runs(dpr_pg) == 0


def test_pay_later_with_no_dues_row_fails_closed(dpr_pg, vendor):
    _person(vendor, PAY_LATER)
    with _client(dpr_pg) as client:
        response = _upload(client, BD_URL, BD, accept=True)
    _refused(response, "DPR_NAME_MISMATCH")
    assert _details(response) == {
        "override": "PAY_NOW_REQUIRED",
        "amount_due": None,
        "due_service": "DPR_ANALYSIS",
    }


def test_pay_later_settled_may_confirm(dpr_pg, vendor):
    _person(vendor, PAY_LATER)
    record_dues(dpr_pg, PID, {"DPR_ANALYSIS": 1180}, "txn-1")
    settle(dpr_pg, PID, ["DPR_ANALYSIS"], "bd:97315")
    with _client(dpr_pg) as client:
        asked = _upload(client, BD_URL, BD)
        response = _upload(client, BD_URL, BD, accept=True)
    assert _details(asked)["override"] == "CONFIRM"
    assert response.status_code == 202, response.text


def test_not_a_dpr_cannot_be_overridden(dpr_pg, vendor):
    import pymupdf

    _person(vendor, PAID_TWO)
    doc = pymupdf.open()
    doc.new_page().insert_text((72, 72), "PERMANENT ACCOUNT NUMBER CARD " * 3)
    with _client(dpr_pg) as client:
        response = client.put(
            f"{CUSTOMER_URL}?filename=pan.pdf&accept_name_mismatch=true",
            content=doc.tobytes(),
            headers={**ME, **PDF},
        )
    assert response.status_code == 409
    error = response.json()["error"]
    assert error["code"] != "DPR_NAME_MISMATCH"
    assert "details" not in error
    assert _runs(dpr_pg) == 0


def test_the_report_cover_says_the_name_did_not_match():
    result = AnalysisResult.model_construct(
        name_override={"by_role": "bd", "at": "2026-12-10T10:00:00+05:30"}
    )
    note = name_override_note(result)
    assert "does not mention the registered customer" in note
    assert "Business Associate" in note and "10 Dec 2026" in note
    assert (
        name_override_note(AnalysisResult.model_construct(name_override=None)) is None
    )


def test_the_stored_report_carries_the_override(dpr_pg):
    from app.services.dpr_agentic.jobs import set_name_override, submit
    from app.services.dpr_agentic.report_store import get_report, store_report
    from tests.test_dpr_report_store import _report

    run_id, _ = submit(
        dpr_pg,
        service_request_id="SR-1",
        document_sha256="a" * 64,
        source_reference="svc:override",
    )
    set_name_override(dpr_pg, run_id, "customer")
    store_report(dpr_pg, run_id, _report("a" * 64))
    stored = get_report(dpr_pg, "svc:override")
    assert stored.name_override["by_role"] == "customer"

    set_name_override(dpr_pg, run_id, None)
    with dpr_pg.connect() as conn:
        assert get_name_override(conn, run_id) is None
