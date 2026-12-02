# ruff: noqa: F811 (fixtures imported from test_dpr_report_access)
"""DPR Reanalysis and DPR Correction: follow-ups to a ready DPR Analysis
report, tracked in iWallet fields like any service (user, 2026-11-30) --
F, F_Payment, F_PayMode, F_TxnId, F_Doc, F_Round (+ DPR_Reanalysis_Report).
Repeatable: each order is a round, owed on its own when paid later."""

import hashlib
import json

import httpx
import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr

from app.main import create_app
from app.services.dpr_agentic.jobs import claim, finish, get_run, list_claimable
from app.services.dues import due_status, record_dues, settle
from tests.conftest import ack, bd_jwt
from tests.dpr_fixtures import dpr_pdf
from tests.test_bd import BY_PERSON_ID, REAL_PERSON
from tests.test_dpr_report_access import (  # noqa: F401 - fixtures
    BD_AUTH,
    ME,
    PID,
    _report,
    _submit_completed_run,
    dpr_client,
    dpr_settings,
)
from tests.test_enrolment import FIELDS, TRANSFER, TRANSFER_ACK

BASE = f"/api/v1/bd/customers/{PID}"
LOGIN = "/IdentityAccessMgmt/user/login"
ORIGINAL = dpr_pdf(tag="original DPR")
REVISED = dpr_pdf(tag="revised DPR")
PDF = {"Content-Type": "application/pdf"}
READY = {"DPR_Analysis": "Report ready", "DPR_Analysis_Payment": "Paid"}
CORRECTED = json.dumps(
    {"name": "corrected.pdf", "contentType": "application/pdf", "data": "JVBERi0="}
)


@pytest.fixture
def person(vendor):
    def set_fields(**fields: str):
        return vendor.post(BY_PERSON_ID).mock(
            return_value=httpx.Response(
                200,
                json={
                    **REAL_PERSON,
                    **{f"customFields.{k}": v for k, v in fields.items()},
                },
            )
        )

    return set_fields


@pytest.fixture
def fields(vendor):
    return vendor.put(FIELDS).mock(return_value=httpx.Response(200, json=ack()))


@pytest.fixture
def transfer(vendor):
    return vendor.put(TRANSFER).mock(
        return_value=httpx.Response(200, json=TRANSFER_ACK)
    )


def _written(route, n: int = 0) -> dict:
    return json.loads(route.calls[n].request.read())["customFields"]


def _pay(client, code="DPR_REANALYSIS", mode="pay_now"):
    body = {"services": [code], "mode": mode}
    if mode == "pay_later":
        body |= {"bd_consent": True, "customer_consent": True}
    return client.post(f"{BASE}/payment", json=body, headers=BD_AUTH)


# --- ordering ----------------------------------------------------------------


def test_not_offered_until_the_dpr_analysis_report_is_ready(dpr_client, person, fields):
    person(DPR_Analysis="Docs uploaded", DPR_Analysis_Payment="Paid")
    response = _pay(dpr_client)
    assert response.status_code == 409
    assert "once the DPR Analysis report is ready" in response.json()["detail"]
    assert not fields.called


def test_pay_now_starts_round_one(dpr_client, person, fields, transfer):
    person(**READY)
    response = _pay(dpr_client)
    assert response.status_code == 200
    assert response.json()["amount"] == 500  # never a joining fee here
    written = _written(fields)
    assert written["DPR_Reanalysis"] == "Opted"
    assert written["DPR_Reanalysis_Payment"] == "Paid"
    assert written["DPR_Reanalysis_PayMode"] == "Pay now"
    assert written["DPR_Reanalysis_Round"] == "1"
    assert written["DPR_Reanalysis_Doc"] == "NA"
    # Follow-ups stay out of the customer-level summary.
    # (DPR Analysis has no pay mode here; counting the follow-up would make
    # it "Pay now".)
    assert written["Payment_Mode"] == "NA"
    assert not transfer.called


def test_pay_later_owes_the_round(dpr_client, dpr_pg, person, fields, transfer):
    person(**READY)
    assert _pay(dpr_client, mode="pay_later").status_code == 200
    assert json.loads(transfer.calls.last.request.read())["amount"] == 500
    assert _written(fields, 0)["DPR_Reanalysis_Payment"] == "Processing"
    assert _written(fields, 1)["DPR_Reanalysis_Payment"] == "Paid"
    assert due_status(dpr_pg, PID, "DPR_REANALYSIS#1") == "DUE"

    person(
        **READY,
        DPR_Reanalysis="Opted",
        DPR_Reanalysis_Payment="Paid",
        DPR_Reanalysis_PayMode="Pay later",
        DPR_Reanalysis_Round="1",
    )
    dues = dpr_client.get(f"{BASE}/dues", headers=BD_AUTH).json()
    assert dues["dues"] == [
        {"code": "DPR_REANALYSIS#1", "name": "DPR Reanalysis", "amount": 500}
    ]


def test_an_open_round_cannot_be_ordered_twice(dpr_client, person, fields):
    person(**READY, DPR_Reanalysis="Opted", DPR_Reanalysis_Round="1")
    response = _pay(dpr_client)
    assert response.status_code == 409
    assert "Already opted" in response.json()["detail"]


def test_a_finished_round_can_be_ordered_again(dpr_client, person, fields):
    person(
        **READY,
        DPR_Reanalysis="Report ready",
        DPR_Reanalysis_Payment="Paid",
        DPR_Reanalysis_PayMode="Pay now",
        DPR_Reanalysis_Round="1",
        DPR_Reanalysis_Doc=CORRECTED,
    )
    assert _pay(dpr_client).status_code == 200
    written = _written(fields)
    assert written["DPR_Reanalysis_Round"] == "2"
    assert written["DPR_Reanalysis"] == "Opted"
    assert written["DPR_Reanalysis_Doc"] == "NA"  # the new round's own DPR


def test_not_again_while_the_last_round_is_owed(dpr_client, dpr_pg, person, fields):
    person(
        **READY,
        DPR_Reanalysis="Report ready",
        DPR_Reanalysis_Payment="Paid",
        DPR_Reanalysis_PayMode="Pay later",
        DPR_Reanalysis_Round="1",
    )
    record_dues(dpr_pg, PID, {"DPR_REANALYSIS#1": 500}, "txn")
    response = _pay(dpr_client)
    assert response.status_code == 409
    assert "not paid for the last DPR Reanalysis" in response.json()["detail"]
    settle(dpr_pg, PID, ["DPR_REANALYSIS#1"], "97315")
    assert _pay(dpr_client).status_code == 200


def test_a_declined_request_returns_to_the_finished_round(dpr_client, person, fields):
    person(
        **READY,
        DPR_Reanalysis="Awaiting BD",
        DPR_Reanalysis_PayMode="Pay now",
        DPR_Reanalysis_Round="1",
    )
    response = dpr_client.post(
        f"{BASE}/services/DPR_REANALYSIS/decline", headers=BD_AUTH
    )
    assert response.status_code == 200
    assert _written(fields)["DPR_Reanalysis"] == "Report ready"


# --- reanalysis: the revised DPR, its own report -----------------------------------


def test_the_revised_dpr_is_analysed_as_its_own_report(
    dpr_client, dpr_pg, person, fields
):
    person(
        **READY,
        DPR_Reanalysis="Opted",
        DPR_Reanalysis_Payment="Paid",
        DPR_Reanalysis_PayMode="Pay now",
        DPR_Reanalysis_Round="1",
    )
    _submit_completed_run(
        dpr_pg,
        source_reference=f"wallet-person-custom-field:{PID}:DPR_ANALYSIS",
        sha=hashlib.sha256(ORIGINAL).hexdigest(),
    )
    url = f"{BASE}/services/DPR_REANALYSIS/document-with-analysis?filename=r.pdf"
    same = dpr_client.put(url, content=ORIGINAL, headers={**BD_AUTH, **PDF})
    assert same.status_code == 409  # the DPR analysed already
    assert not fields.called

    response = dpr_client.put(url, content=REVISED, headers={**BD_AUTH, **PDF})
    assert response.status_code == 202
    assert response.json()["analysis_status"] == "QUEUED"
    assert _written(fields)["DPR_Reanalysis"] == "Docs uploaded"
    with dpr_pg.connect() as conn:
        refs = [
            r[0]
            for r in conn.exec_driver_sql(
                "SELECT source_reference FROM dpr_analysis_runs ORDER BY created_at"
            )
        ]
    assert refs[-1] == f"wallet-person-custom-field:{PID}:DPR_REANALYSIS"


def test_a_failed_analysis_is_retried_by_uploading_the_same_dpr_again(
    dpr_client, dpr_pg, person, fields
):
    """A FAILED run must not count as "analysed already" (customer
    9963156659, 2026-12-01: the worker failed the run in 0.25 s and the same
    file was then refused). The re-upload requeues the very same run."""
    person(
        **READY,
        DPR_Reanalysis="Opted",
        DPR_Reanalysis_Payment="Paid",
        DPR_Reanalysis_PayMode="Pay now",
        DPR_Reanalysis_Round="1",
    )
    url = f"{BASE}/services/DPR_REANALYSIS/document-with-analysis?filename=r.pdf"
    first = dpr_client.put(url, content=REVISED, headers={**BD_AUTH, **PDF})
    assert first.status_code == 202
    run_id = first.json()["run_id"]
    token = claim(dpr_pg, run_id)
    finish(dpr_pg, run_id, token, success=False, error_code="RuntimeError")

    again = dpr_client.put(url, content=REVISED, headers={**BD_AUTH, **PDF})

    assert again.status_code == 202
    assert again.json()["analysis_status"] == "QUEUED"
    assert again.json()["run_id"] == run_id
    assert get_run(dpr_pg, run_id)["status"] == "QUEUED"
    assert list_claimable(dpr_pg) == [run_id]  # restaged, a worker can take it


def test_an_owed_round_locks_its_report(dpr_client, dpr_pg, person):
    _submit_completed_run(
        dpr_pg,
        source_reference=f"wallet-person-custom-field:{PID}:DPR_REANALYSIS",
        sha=hashlib.sha256(REVISED).hexdigest(),
    )
    person(
        **READY,
        DPR_Reanalysis="Report ready",
        DPR_Reanalysis_Payment="Paid",
        DPR_Reanalysis_PayMode="Pay later",
        DPR_Reanalysis_Round="1",
    )
    record_dues(dpr_pg, PID, {"DPR_REANALYSIS#1": 500}, "txn")
    url = "/api/v1/customer/services/DPR_REANALYSIS/report"
    locked = dpr_client.get(url, headers=ME)
    assert locked.status_code == 403
    assert "CUSTOMER_PAYMENT_DUE" in locked.json()["detail"]["reasons"]
    confirm = dpr_client.post(f"{BASE}/dues/confirm", json={}, headers=BD_AUTH)
    assert confirm.json()["settled"] == ["DPR_REANALYSIS#1"]
    assert dpr_client.get(url, headers=ME).status_code == 200


# --- correction: delivered by the LAS team ---------------------------------------


def test_a_correction_takes_no_upload_from_the_dashboard(dpr_client, person, fields):
    person(
        **READY,
        DPR_Correction="Opted",
        DPR_Correction_Payment="Paid",
        DPR_Correction_Round="1",
    )
    response = dpr_client.put(
        f"{BASE}/services/DPR_CORRECTION/document?filename=x.pdf",
        content=REVISED,
        headers={**BD_AUTH, **PDF},
    )
    assert response.status_code == 409
    assert not fields.called


def test_an_owed_corrected_dpr_is_locked(dpr_client, dpr_pg, person):
    person(
        **READY,
        DPR_Correction="Delivered",
        DPR_Correction_Payment="Paid",
        DPR_Correction_PayMode="Pay later",
        DPR_Correction_Round="1",
        DPR_Correction_Doc=CORRECTED,
    )
    record_dues(dpr_pg, PID, {"DPR_CORRECTION#1": 1500}, "txn")
    for url, auth in (
        (f"{BASE}/services/DPR_CORRECTION/document", BD_AUTH),
        ("/api/v1/customer/services/DPR_CORRECTION/document", ME),
    ):
        locked = dpr_client.get(url, headers=auth)
        assert locked.status_code == 403, url
        assert locked.json()["detail"]["reasons"] == ["CUSTOMER_PAYMENT_DUE"]
    settle(dpr_pg, PID, ["DPR_CORRECTION#1"], "97315")
    file = dpr_client.get(
        "/api/v1/customer/services/DPR_CORRECTION/document", headers=ME
    )
    assert file.status_code == 200


@pytest.fixture
def team_client(dpr_settings, vendor):
    vendor.post(LOGIN).mock(
        return_value=httpx.Response(200, json=ack(accessToken=bd_jwt("97315")))
    )
    settings = dpr_settings.model_copy(
        update={
            "dpr_correction_api_key": SecretStr("team-key"),
            "intake_vendor_user_id": "97315",
            "intake_vendor_password": SecretStr("bd-password"),
        }
    )
    with TestClient(create_app(settings)) as c:
        yield c


def _deliver(client, key="team-key"):
    return client.put(
        f"/internal/v1/dpr-corrections/{PID}/deliverable?filename=corrected.pdf",
        content=b"%PDF-1.4 corrected",
        headers={**PDF, "X-Correction-Key": key},
    )


def test_the_delivery_route_is_off_without_a_key(dpr_client, person):
    assert _deliver(dpr_client).status_code == 404


def test_the_team_delivers_the_corrected_dpr(team_client, person, fields):
    person(
        **READY,
        DPR_Correction="Opted",
        DPR_Correction_Payment="Paid",
        DPR_Correction_PayMode="Pay now",
        DPR_Correction_Round="1",
    )
    assert _deliver(team_client, key="wrong").status_code == 403
    response = _deliver(team_client)
    assert response.status_code == 200
    written = _written(fields)
    assert written["DPR_Correction"] == "Delivered"
    assert json.loads(written["DPR_Correction_Doc"])["name"] == "corrected.pdf"


def test_only_a_paid_open_correction_can_be_delivered(team_client, person, fields):
    person(**READY, DPR_Correction="Delivered", DPR_Correction_Round="1")
    assert _deliver(team_client).status_code == 409
    assert not fields.called
