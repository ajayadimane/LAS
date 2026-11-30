# ruff: noqa: F811 (fixtures imported from test_dpr_report_access)
"""DPR Reanalysis and DPR Correction, follow-ups to a ready DPR Analysis
report (user, 2026-11-30): app/services/sub_services.py, its routes, the
Pay later lock on their results, and the LAS team's corrected-DPR upload."""

import hashlib
import json

import httpx
import pytest
from pydantic import SecretStr
from sqlalchemy import text

from app.services.dpr_agentic.branch_status import mark_report_completed
from app.services.dpr_agentic.jobs import claim, finish
from app.services.dpr_agentic.report_store import list_report_versions, store_report
from app.services.dues import is_settled
from tests.conftest import bd_jwt, error_envelope
from tests.test_bd import BY_BROKER_ID, BY_PERSON_ID, REAL_PERSON
from tests.test_dpr_report_access import (  # noqa: F401 - fixtures
    BD_AUTH,
    ME,
    PID,
    _report,
    _submit_completed_run,
    dpr_client,
    dpr_settings,
)
from tests.test_enrolment import TRANSFER, TRANSFER_ACK

BD = f"/api/v1/bd/customers/{PID}/sub-services"
MINE = "/api/v1/customer/sub-services"
REF = f"wallet-person-custom-field:{PID}:DPR_ANALYSIS"
REPORT = "/api/v1/customer/services/DPR_ANALYSIS/report"
ORIGINAL = b"%PDF-1.4 original DPR"
REVISED = b"%PDF-1.4 revised DPR"
PDF = {"Content-Type": "application/pdf"}
BOTH = {"bd_consent": True, "customer_consent": True}


def _person(vendor, status: str = "Report ready"):
    """The customer's DPR Analysis: paid now, its report `status`."""
    return vendor.post(BY_PERSON_ID).mock(
        return_value=httpx.Response(
            200,
            json={
                **REAL_PERSON,
                "customFields.DPR_Analysis": status,
                "customFields.DPR_Analysis_Payment": "Paid",
                "customFields.DPR_Analysis_PayMode": "Pay now",
            },
        )
    )


def _transfer(vendor, response=None):
    return vendor.put(TRANSFER).mock(
        return_value=response or httpx.Response(200, json=TRANSFER_ACK)
    )


@pytest.fixture
def ready(dpr_pg, vendor):
    """DPR Analysis report v1 is ready."""
    _person(vendor)
    _submit_completed_run(
        dpr_pg, source_reference=REF, sha=hashlib.sha256(ORIGINAL).hexdigest()
    )
    return dpr_pg


def _order(client, code="DPR_REANALYSIS", mode="pay_now", **consent):
    return client.post(
        f"{BD}/orders",
        json={"code": code, "mode": mode, **consent},
        headers=BD_AUTH,
    )


def _complete(dpr_pg, run_id: str, data: bytes) -> None:
    """The worker finished the reanalysis run."""
    token = claim(dpr_pg, run_id)
    store_report(dpr_pg, run_id, _report(hashlib.sha256(data).hexdigest()))
    mark_report_completed(dpr_pg, run_id, run_id)
    finish(dpr_pg, run_id, token, success=True, artifact_ref=run_id)


# --- offered once the report is ready -----------------------------------------


def test_not_offered_before_the_report_is_ready(dpr_client, dpr_pg, vendor):
    _person(vendor, status="Docs uploaded")
    body = dpr_client.get(BD, headers=BD_AUTH).json()
    assert body["available"] is False
    assert "DPR Analysis report is ready" in body["reason"]
    assert [o["code"] for o in body["offers"]] == ["DPR_REANALYSIS", "DPR_CORRECTION"]
    assert [o["fee"] for o in body["offers"]] == [500, 1500]
    response = _order(dpr_client)
    assert response.status_code == 409


def test_offered_once_ready(dpr_client, ready):
    body = dpr_client.get(BD, headers=BD_AUTH).json()
    assert body["available"] is True
    assert body["orders"] == []


def test_another_bds_customer_is_not_found(dpr_client, ready):
    other = {"Authorization": f"Bearer {bd_jwt('11111')}"}
    assert dpr_client.get(BD, headers=other).status_code == 404


def test_an_unknown_sub_service_is_404(dpr_client, ready):
    assert _order(dpr_client, code="GEO_CHECK").status_code == 404


# --- paying -------------------------------------------------------------------


def test_pay_now_needs_no_transfer_and_waits_for_the_revised_dpr(
    dpr_client, ready, vendor
):
    transfer = _transfer(vendor)
    response = _order(dpr_client)
    assert response.status_code == 200
    order = response.json()["order"]
    assert order["status"] == "PAID"
    assert order["amount"] == 500
    assert order["can_upload"] is True
    assert not transfer.called
    # One open order at a time.
    again = _order(dpr_client)
    assert again.status_code == 409
    assert "already an open DPR Reanalysis" in again.json()["detail"]


def test_a_paid_correction_goes_to_the_las_team(dpr_client, ready):
    order = _order(dpr_client, code="DPR_CORRECTION").json()["order"]
    assert order["status"] == "IN_PROGRESS"
    assert order["amount"] == 1500
    assert order["can_download"] is False


def test_pay_later_needs_both_consents(dpr_client, ready):
    response = _order(dpr_client, mode="pay_later", bd_consent=True)
    assert response.status_code == 422


def test_pay_later_transfers_the_fee_and_records_the_due(dpr_client, ready, vendor):
    transfer = _transfer(vendor)
    response = _order(dpr_client, mode="pay_later", **BOTH)
    assert response.status_code == 200
    order = response.json()["order"]
    assert order["status"] == "PAID"
    assert order["transaction_id"] == TRANSFER_ACK["transactionId"]
    assert order["payment_due"] is True
    sent = json.loads(transfer.calls.last.request.read())
    assert sent["amount"] == 500  # no joining fee
    dues = dpr_client.get(f"/api/v1/bd/customers/{PID}/dues", headers=BD_AUTH).json()
    code = f"DPR_REANALYSIS#{order['order_id']}"
    assert {"code": code, "name": "DPR Reanalysis", "amount": 500} in dues["dues"]
    confirmed = dpr_client.post(
        f"/api/v1/bd/customers/{PID}/dues/confirm",
        json={"services": [code]},
        headers=BD_AUTH,
    )
    assert confirmed.json()["settled"] == [code]
    assert is_settled(ready, PID, code)


def test_a_refused_transfer_leaves_nothing_behind(dpr_client, ready, vendor):
    _transfer(vendor, httpx.Response(400, json=error_envelope("INSUFFICIENT_BALANCE")))
    response = _order(dpr_client, mode="pay_later", **BOTH)
    assert response.status_code == 400
    assert dpr_client.get(BD, headers=BD_AUTH).json()["orders"] == []
    # Free to try again.
    _transfer(vendor)
    assert _order(dpr_client, mode="pay_later", **BOTH).status_code == 200


def test_an_unknown_outcome_blocks_further_payment(dpr_client, ready, vendor):
    _transfer(vendor, httpx.Response(500))
    response = _order(dpr_client, mode="pay_later", **BOTH)
    assert response.status_code == 502
    assert response.json()["error"]["code"] == "PAYMENT_OUTCOME_UNKNOWN"
    orders = dpr_client.get(BD, headers=BD_AUTH).json()["orders"]
    assert [o["status"] for o in orders] == ["PROCESSING"]
    blocked = _order(dpr_client, code="DPR_CORRECTION")
    assert blocked.status_code == 409
    assert "still being processed" in blocked.json()["detail"]


# --- the customer asks, the BD authorizes -------------------------------------


def test_a_customer_request_waits_for_the_bd(dpr_client, ready, vendor):
    response = dpr_client.post(
        f"{MINE}/orders",
        json={"code": "DPR_CORRECTION", "mode": "pay_later", "customer_consent": True},
        headers=ME,
    )
    assert response.status_code == 200
    order = response.json()["order"]
    assert order["status"] == "AWAITING_BD"
    assert order["requested_by"] == "CUSTOMER"

    # It is listed as a request on the BD's customer list.
    vendor.post(BY_BROKER_ID).mock(
        return_value=httpx.Response(200, json=[{**REAL_PERSON, "personId": PID}])
    )
    listing = dpr_client.get("/api/v1/bd/customers", headers=BD_AUTH).json()
    requests = [r["code"] for c in listing["customers"] for r in c["requests"]]
    assert "DPR_CORRECTION" in requests

    oid = order["order_id"]
    no_consent = dpr_client.post(
        f"{BD}/orders/{oid}/authorize", json={"bd_consent": False}, headers=BD_AUTH
    )
    assert no_consent.status_code == 422
    transfer = _transfer(vendor)
    done = dpr_client.post(
        f"{BD}/orders/{oid}/authorize", json={"bd_consent": True}, headers=BD_AUTH
    )
    assert done.status_code == 200
    assert done.json()["order"]["status"] == "IN_PROGRESS"
    assert transfer.called


def test_the_bd_can_decline(dpr_client, ready):
    oid = dpr_client.post(
        f"{MINE}/orders", json={"code": "DPR_REANALYSIS", "mode": "pay_now"}, headers=ME
    ).json()["order"]["order_id"]
    response = dpr_client.post(f"{BD}/orders/{oid}/decline", headers=BD_AUTH)
    assert response.status_code == 200
    assert response.json()["status"] == "DECLINED"
    # A declined order frees the slot.
    assert _order(dpr_client).status_code == 200


# --- reanalysis ---------------------------------------------------------------


def test_the_revised_dpr_becomes_the_next_report_version(dpr_client, ready):
    oid = _order(dpr_client).json()["order"]["order_id"]
    url = f"{BD}/orders/{oid}/document?filename=revised.pdf"

    same = dpr_client.put(url, content=ORIGINAL, headers={**BD_AUTH, **PDF})
    assert same.status_code == 409  # the very DPR analysed already

    response = dpr_client.put(url, content=REVISED, headers={**BD_AUTH, **PDF})
    assert response.status_code == 202
    order = response.json()["order"]
    assert order["status"] == "ANALYSING"
    assert order["file_name"] == "revised.pdf"

    with ready.connect() as conn:
        run_id = conn.execute(
            text("SELECT run_id::text FROM dpr_sub_service_orders WHERE order_id=:i"),
            {"i": oid},
        ).scalar_one()
    _complete(ready, run_id, REVISED)

    orders = dpr_client.get(BD, headers=BD_AUTH).json()["orders"]
    assert orders[0]["status"] == "COMPLETED"
    assert list_report_versions(ready, REF) == [1, 2]
    report = dpr_client.get(REPORT, headers=ME)
    assert report.status_code == 200
    assert report.json()["document_sha256"] == hashlib.sha256(REVISED).hexdigest()


def test_an_unpaid_pay_later_reanalysis_locks_its_version_only(
    dpr_client, ready, vendor
):
    _transfer(vendor)
    oid = _order(dpr_client, mode="pay_later", **BOTH).json()["order"]["order_id"]
    dpr_client.put(
        f"{BD}/orders/{oid}/document?filename=revised.pdf",
        content=REVISED,
        headers={**BD_AUTH, **PDF},
    )
    with ready.connect() as conn:
        run_id = conn.execute(
            text("SELECT run_id::text FROM dpr_sub_service_orders WHERE order_id=:i"),
            {"i": oid},
        ).scalar_one()
    _complete(ready, run_id, REVISED)

    locked = dpr_client.get(REPORT, headers=ME)
    assert locked.status_code == 403
    assert "CUSTOMER_PAYMENT_DUE" in locked.json()["detail"]["reasons"]
    # The version paid for before stays readable.
    assert dpr_client.get(REPORT + "?version=1", headers=ME).status_code == 200

    dpr_client.post(
        f"/api/v1/bd/customers/{PID}/dues/confirm", json={}, headers=BD_AUTH
    )
    assert dpr_client.get(REPORT, headers=ME).status_code == 200


def test_a_correction_order_takes_no_upload(dpr_client, ready):
    oid = _order(dpr_client, code="DPR_CORRECTION").json()["order"]["order_id"]
    response = dpr_client.put(
        f"{BD}/orders/{oid}/document?filename=x.pdf",
        content=REVISED,
        headers={**BD_AUTH, **PDF},
    )
    assert response.status_code == 409


# --- correction: the LAS team delivers ----------------------------------------


@pytest.fixture
def keyed_client(dpr_settings):
    from fastapi.testclient import TestClient

    from app.main import create_app

    key = SecretStr("team-key")
    settings = dpr_settings.model_copy(update={"dpr_correction_api_key": key})
    with TestClient(create_app(settings)) as c:
        yield c


def _deliver(client, oid, key="team-key", data=b"%PDF-1.4 corrected"):
    return client.put(
        f"/internal/v1/dpr-corrections/{oid}/deliverable?filename=corrected.pdf",
        content=data,
        headers={**PDF, "X-Correction-Key": key},
    )


def test_the_delivery_route_is_off_without_a_key(dpr_client, ready):
    oid = _order(dpr_client, code="DPR_CORRECTION").json()["order"]["order_id"]
    assert _deliver(dpr_client, oid).status_code == 404


def test_the_team_delivers_and_both_can_download(keyed_client, ready):
    oid = _order(keyed_client, code="DPR_CORRECTION").json()["order"]["order_id"]
    early = keyed_client.get(f"{BD}/orders/{oid}/document", headers=BD_AUTH)
    assert early.status_code == 409

    assert _deliver(keyed_client, oid, key="wrong").status_code == 403
    response = _deliver(keyed_client, oid)
    assert response.status_code == 200
    assert response.json()["status"] == "COMPLETED"
    assert _deliver(keyed_client, oid).status_code == 409  # delivered already

    for url, auth in (
        (f"{BD}/orders/{oid}/document", BD_AUTH),
        (f"{MINE}/orders/{oid}/document", ME),
    ):
        file = keyed_client.get(url, headers=auth)
        assert file.status_code == 200, url
        assert file.content == b"%PDF-1.4 corrected"
    offer = keyed_client.get(MINE, headers=ME).json()["orders"][0]
    assert offer["can_download"] is True


def test_an_unpaid_pay_later_correction_is_locked(keyed_client, ready, vendor):
    _transfer(vendor)
    oid = _order(keyed_client, code="DPR_CORRECTION", mode="pay_later", **BOTH).json()[
        "order"
    ]["order_id"]
    _deliver(keyed_client, oid)
    locked = keyed_client.get(f"{MINE}/orders/{oid}/document", headers=ME)
    assert locked.status_code == 403
    keyed_client.post(
        f"/api/v1/bd/customers/{PID}/dues/confirm", json={}, headers=BD_AUTH
    )
    assert (
        keyed_client.get(f"{MINE}/orders/{oid}/document", headers=ME).status_code == 200
    )
