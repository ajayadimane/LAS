"""Upload-time DPR check (app/services/dpr_agentic/ownership.py): a DPR is
stored and queued only if it reads as a DPR and names the customer;
otherwise 409 with a reason, and nothing is written or queued."""

import httpx
import pymupdf
import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient
from sqlalchemy import text

from app.core.config import Settings
from app.main import create_app
from app.services.dpr_agentic.document_pipeline.liteparse_client import (
    LiteParseClient,
    LiteParseUnavailable,
)
from app.services.dpr_agentic.gemini import GeminiAgentClient
from app.services.dpr_agentic.ownership import name_in_document
from tests.conftest import DPR_TEST_DSN, ack, bd_jwt, customer_jwt
from tests.dpr_fixtures import dpr_pdf
from tests.test_bd import BD_ID, BY_PERSON_ID, REAL_PERSON
from tests.test_dpr_report_access import VENDOR_BASE
from tests.test_enrolment import FIELDS, PAID_TWO

PID = "9000000013"  # REAL_PERSON: Kunal B
ME = {"Authorization": f"Bearer {customer_jwt(PID)}"}
BD = {"Authorization": f"Bearer {bd_jwt(BD_ID)}"}
PDF = {"Content-Type": "application/pdf"}
CUSTOMER_URL = "/api/v1/customer/services/DPR_ANALYSIS/document-with-analysis"
BD_URL = f"/api/v1/bd/customers/{PID}/services/DPR_ANALYSIS/document-with-analysis"


# --- the name rule -------------------------------------------------------------


def _found(first, last, text_):
    return name_in_document(first, last, [{"page": 1, "text": text_}]).found


@pytest.mark.parametrize(
    "first,last,text_",
    [
        ("Ramesh", "Kumar", "Applicant: Mr. RAMESH KUMAR, Mandya"),
        ("Ramesh", "Kumar", "Kumar Ramesh"),
        ("Ramesh", "Kumar", "KUMAR, RAMESH"),  # surname, first name
        ("Ramesh", "Kumar", "Ramesh Babu Kumar"),  # middle name
        ("Ramesh", "Kumar", "Ramesh B. Kumar"),
        ("Ramesh", "Kumar", "R. Kumar"),  # initial + full surname
        ("Ramesh", "Kumar", "Ramesh K."),
        ("Ramesh", "Kumar", "RAMESH\nKUMAR"),  # wrapped in a table cell
        ("Smt. Lakshmi", "Devi", "Proprietor: Lakshmi Devi"),  # title dropped
        ("Kunal", "B", "Promoter: Kunal Bhat"),  # registered initial
        ("Kunal", "NA", "Proprietor Kunal"),  # no last name registered
        ("Shivakumar", "Gowda", "Shivakumr Gowda"),  # one OCR slip, long word
    ],
)
def test_the_registered_name_is_found(first, last, text_):
    assert _found(first, last, text_)


@pytest.mark.parametrize(
    "first,last,text_",
    [
        ("Ramesh", "Kumar", "Applicant: Suresh Kumar"),  # someone else
        ("Ramesh", "Kumar", "Ramesh and others, Kumar Agro"),
        ("Ramesh", "Kumar", "Ramesh S/o Kumar"),  # Kumar's son, not Kumar
        ("Ramesh", "Kumar", "Ramesh, Kumar"),
        ("Ramesh", "Kumar", "Rameshkumar Traders"),
        ("Ravi", "Kumar", "Ravi Kumaar"),  # short words must match exactly
        ("Kunal", "B", "K. B. Enterprises"),  # initials alone never match
        ("Al", "NA", "Al"),  # a first name alone must be 3+ letters
        ("NA", "NA", "anything"),
    ],
)
def test_another_name_is_not_found(first, last, text_):
    assert not _found(first, last, text_)


# --- the upload routes ----------------------------------------------------------


def _settings(**over) -> Settings:
    return Settings(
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
        **over,
    )


@pytest.fixture
def routes(vendor):
    person = vendor.post(BY_PERSON_ID).mock(
        return_value=httpx.Response(
            200,
            json={
                **REAL_PERSON,
                **{f"customFields.{k}": v for k, v in PAID_TWO.items()},
            },
        )
    )
    fields = vendor.put(FIELDS).mock(return_value=httpx.Response(200, json=ack()))
    return {"person": person, "fields": fields}


def _client(dpr_pg, **over):
    return TestClient(create_app(_settings(**over)))


def _runs(engine) -> int:
    with engine.connect() as conn:
        return conn.execute(text("SELECT count(*) FROM dpr_analysis_runs")).scalar()


def _scanned_pdf() -> bytes:
    """One page that is only an image: no text layer, nothing to OCR locally."""
    pix = pymupdf.Pixmap(pymupdf.csRGB, pymupdf.IRect(0, 0, 200, 200), 0)
    pix.clear_with(255)
    doc = pymupdf.open()
    page = doc.new_page()
    page.insert_image(pymupdf.Rect(72, 72, 272, 272), stream=pix.tobytes("png"))
    data = doc.tobytes()
    doc.close()
    return data


def _refused(response, code: str) -> str:
    assert response.status_code == 409, response.text
    error = response.json()["error"]
    assert error["code"] == code
    return error["message"]


def test_the_customers_own_dpr_is_accepted_and_queued(dpr_pg, routes):
    with _client(dpr_pg) as client:
        response = client.put(
            f"{CUSTOMER_URL}?filename=dpr.pdf", content=dpr_pdf(), headers={**ME, **PDF}
        )
    assert response.status_code == 202, response.text
    assert response.json()["analysis_status"] == "QUEUED"
    assert routes["fields"].called
    assert _runs(dpr_pg) == 1


def test_while_queued_the_report_says_when_the_analysis_started(dpr_pg, routes):
    """The dashboard counts down DPR_REPORT_ETA_MINUTES from `started_at`."""
    from datetime import datetime, timedelta, timezone

    with _client(dpr_pg, dpr_report_eta_minutes=30) as client:
        client.put(
            f"{CUSTOMER_URL}?filename=dpr.pdf", content=dpr_pdf(), headers={**ME, **PDF}
        )
        report = client.get("/api/v1/customer/services/DPR_ANALYSIS/report", headers=ME)
        catalog = client.get("/api/v1/services").json()
    assert report.status_code == 403
    detail = report.json()["detail"]
    assert detail["status"] == "QUEUED"
    started = datetime.fromisoformat(detail["started_at"])
    assert abs(datetime.now(timezone.utc) - started) < timedelta(minutes=1)
    assert catalog["report_eta_minutes"] == 30


@pytest.mark.parametrize("url,auth", [(CUSTOMER_URL, ME), (BD_URL, BD)])
def test_another_persons_dpr_is_refused_and_nothing_is_stored(
    dpr_pg, routes, url, auth
):
    with _client(dpr_pg) as client:
        response = client.put(
            f"{url}?filename=dpr.pdf",
            content=dpr_pdf(applicant="Suresh Patil"),
            headers={**auth, **PDF},
        )
    message = _refused(response, "DPR_NAME_MISMATCH")
    assert "Kunal B" in message and "registered name" in message
    assert not routes["fields"].called  # not written to the wallet
    assert _runs(dpr_pg) == 0  # not queued, no daily slot used


def test_a_file_that_is_not_a_dpr_is_refused(dpr_pg, routes):
    doc = pymupdf.open()
    doc.new_page().insert_text(
        (72, 72), "INCOME TAX DEPARTMENT\nPermanent Account Number\nKunal B"
    )
    pan = doc.tobytes()
    with _client(dpr_pg) as client:
        response = client.put(
            f"{CUSTOMER_URL}?filename=pan.pdf", content=pan, headers={**ME, **PDF}
        )
    assert "looks like a PAN card" in _refused(response, "DPR_NOT_A_DPR")
    assert not routes["fields"].called and _runs(dpr_pg) == 0


def test_a_damaged_file_is_refused_as_unreadable(dpr_pg, routes):
    with _client(dpr_pg) as client:
        response = client.put(
            f"{CUSTOMER_URL}?filename=dpr.pdf",
            content=b"%PDF-1.4 not really a pdf",
            headers={**ME, **PDF},
        )
    _refused(response, "DPR_UNREADABLE")
    assert not routes["fields"].called and _runs(dpr_pg) == 0


def test_a_scan_is_refused_as_unreadable_when_vision_is_off(dpr_pg, routes):
    with _client(dpr_pg) as client:
        response = client.put(
            f"{CUSTOMER_URL}?filename=scan.pdf",
            content=_scanned_pdf(),
            headers={**ME, **PDF},
        )
    assert "scan" in _refused(response, "DPR_UNREADABLE")
    assert not routes["fields"].called and _runs(dpr_pg) == 0


def test_a_scan_is_read_with_vision_and_its_text_cached_for_the_worker(
    dpr_pg, routes, monkeypatch
):
    calls = []

    async def ocr_page(self, image_bytes, mime_type="image/png"):
        calls.append(1)
        return (
            "DETAILED PROJECT REPORT Applicant: Kunal B "
            "Cost of the project Rs 30,00,000 Means of finance term loan"
        )

    monkeypatch.setattr(GeminiAgentClient, "ocr_page", ocr_page)
    with _client(dpr_pg, dpr_agentic_vision_enabled=True) as client:
        response = client.put(
            f"{CUSTOMER_URL}?filename=scan.pdf",
            content=_scanned_pdf(),
            headers={**ME, **PDF},
        )
    assert response.status_code == 202, response.text
    assert response.json()["analysis_status"] == "QUEUED"
    assert calls == [1]
    with dpr_pg.connect() as conn:  # the worker reuses this page text
        assert conn.execute(text("SELECT count(*) FROM dpr_ocr_cache")).scalar() == 1


def test_a_scan_naming_someone_else_is_refused(dpr_pg, routes, monkeypatch):
    async def ocr_page(self, image_bytes, mime_type="image/png"):
        return "DETAILED PROJECT REPORT Applicant: Suresh Patil cost of the project"

    monkeypatch.setattr(GeminiAgentClient, "ocr_page", ocr_page)
    with _client(dpr_pg, dpr_agentic_vision_enabled=True) as client:
        response = client.put(
            f"{CUSTOMER_URL}?filename=scan.pdf",
            content=_scanned_pdf(),
            headers={**ME, **PDF},
        )
    _refused(response, "DPR_NAME_MISMATCH")
    assert not routes["fields"].called and _runs(dpr_pg) == 0


def test_when_the_reader_is_down_the_upload_fails_closed(dpr_pg, routes, monkeypatch):
    def down(self, data, *, max_pages):
        raise LiteParseUnavailable("CLI missing")

    monkeypatch.setattr(LiteParseClient, "parse", down)
    with _client(dpr_pg) as client:
        response = client.put(
            f"{CUSTOMER_URL}?filename=dpr.pdf", content=dpr_pdf(), headers={**ME, **PDF}
        )
    assert response.status_code == 503, response.text
    assert response.json()["error"]["code"] == "DPR_CHECK_UNAVAILABLE"
    assert not routes["fields"].called and _runs(dpr_pg) == 0


def test_a_service_without_a_dpr_report_is_not_checked(dpr_pg, routes):
    """GeoCheck / Doc Verification uploads also come through this route from
    the BD dashboard; their documents are not DPRs."""
    with _client(dpr_pg) as client:
        response = client.put(
            f"/api/v1/bd/customers/{PID}/services/GEO_CHECK/document-with-analysis"
            "?filename=quote.pdf",
            content=b"%PDF-1.4 a quotation",
            headers={**BD, **PDF},
        )
    assert response.status_code == 202, response.text


def test_the_check_can_be_switched_off(dpr_pg, routes):
    with _client(dpr_pg, dpr_upload_ownership_check=False) as client:
        response = client.put(
            f"{CUSTOMER_URL}?filename=dpr.pdf",
            content=dpr_pdf(applicant="Suresh Patil"),
            headers={**ME, **PDF},
        )
    assert response.status_code == 202, response.text
    assert response.json()["analysis_status"] == "QUEUED"
