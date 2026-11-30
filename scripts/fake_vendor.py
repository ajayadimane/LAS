"""A fake iWallet sandbox with dummy data, for working off the office network.

LOCAL USE ONLY. It accepts any token it issued, holds everything in memory
(restart = back to the seed data) and moves no money. Point the backend at it:

    python scripts/fake_vendor.py                      # listens on :9090
    VENDOR_BASE_URL=http://127.0.0.1:9090 VENDOR_VERIFY_SSL=false \
      DPR_DATABASE_URL= INTAKE_ENABLED=false OTP_REQUIRED=false SMTP_PASSWORD= \
      uvicorn app.main:app --reload --port 9000

The overrides matter: the office Postgres is unreachable from home (blank
DPR_DATABASE_URL turns the DPR jobs and email intake off), and a blank
SMTP_PASSWORD stops "add customer" from sending real mail.

Sign in on the dashboard with (password for all: demo123):
    BD        97315          (8 customers in assorted states)
    BD        97316          (2 customers)
    customer  9000000001 ... 9000000008

Shapes follow the captured sandbox responses (flattened person bodies, the
eight-field error envelope, bare JSON arrays for lists).
"""

from __future__ import annotations

import argparse
import base64
import json
import random
import time
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

import uvicorn
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, PlainTextResponse

PM = "LAS"
PASSWORD = "demo123"
BD_GROUP = "LAS.admin"
CUSTOMER_GROUP = "LAS.enduser"

SERVICE_FIELDS = [
    "DPR_Creation",
    "DPR_Analysis",
    "GeoCheck",
    "Doc_Verification",
    # Follow-ups to a ready DPR Analysis report (user, 2026-11-30): seeded as
    # if the fields were created and backfilled on every person.
    "DPR_Reanalysis",
    "DPR_Correction",
]
SUFFIXES = ["_Payment", "_PayMode", "_TxnId", "_Doc"]
EXTRA_FIELDS = [
    "Doc_Status",
    "Payment_Status",
    "Payment_Mode",
    "BankName",
    "Project_Name",
    "DPR_ANALYSIS_Report",
    "DPR_Reanalysis_Report",
    "DPR_Reanalysis_Round",
    "DPR_Correction_Round",
]
ALL_FIELDS = (
    SERVICE_FIELDS + [f + s for f in SERVICE_FIELDS for s in SUFFIXES] + EXTRA_FIELDS
)

# --------------------------------------------------------------------------
# State
# --------------------------------------------------------------------------

users: dict[str, dict[str, Any]] = {
    "97315": {"password": PASSWORD, "group": BD_GROUP},
    "97316": {"password": PASSWORD, "group": BD_GROUP},
}
persons: dict[str, dict[str, Any]] = {}
wallets: dict[str, float] = {"97315": 25000.0, "97316": 4200.0}


def _txn() -> str:
    return str(random.randint(7_500_000_000_000_000_000, 7_599_999_999_999_999_999))


def _now_iso(days_ago: int = 0) -> str:
    t = datetime.now(timezone.utc) - timedelta(days=days_ago)
    return t.isoformat().replace("+00:00", "Z")


def _doc(name: str) -> str:
    # A tiny but valid PDF, as the middleware stores documents (JSON, base64).
    pdf = (
        b"%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
        b"2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF"
    )
    return json.dumps(
        {
            "name": name,
            "contentType": "application/pdf",
            "data": base64.b64encode(pdf).decode(),
        }
    )


def _add_person(
    person_id: str,
    first: str,
    last: str,
    broker: str,
    city: str,
    state: str,
    days_ago: int,
    fields: dict[str, str] | None = None,
) -> None:
    body: dict[str, Any] = {
        "personId": person_id,
        "firstName": first,
        "lastName": last,
        "mobileNumber": person_id,
        "contactInformation.mobileNumber.countryCode": "91",
        "emailAddress": f"{first.lower()}.{last.lower()}@example.com",
        "contactInformation.postalAddress.streetAddress": (
            f"{random.randint(1, 99)}, MG Road"
        ),
        "contactInformation.postalAddress.city": city,
        "contactInformation.postalAddress.stateProvince": state,
        "contactInformation.postalAddress.postalCode": "560001",
        "contactInformation.postalAddress.countryCode": "IN",
        "groupId": "group1",
        "programManagerId": PM,
        "brokerId.id": broker,
        "currentStatus.personStatus": "ACTIVE",
        "createdAt": _now_iso(days_ago),
        "cifNumber": str(uuid.uuid4()),
        "settlementAccount.accountNumber": "1234567890",
        "settlementAccount.ifscCode": "ICIC0001010",
        **{f"searchKeyValues.SK{i}": "NA" for i in range(1, 9)},
    }
    for f in ALL_FIELDS:
        body[f"customFields.{f}"] = "NA"
    for k, v in (fields or {}).items():
        body[f"customFields.{k}"] = v
    persons[person_id] = body
    users[person_id] = {"password": PASSWORD, "group": CUSTOMER_GROUP}
    wallets[person_id] = 0.0


def _seed() -> None:
    random.seed(7)
    # Nothing opted yet.
    _add_person("9000000001", "Kunal", "Bhat", "97315", "Bengaluru", "Karnataka", 1)
    # Opted + paid now, awaiting documents.
    _add_person(
        "9000000002",
        "Priya",
        "Sharma",
        "97315",
        "Mysuru",
        "Karnataka",
        3,
        {
            "GeoCheck": "Opted",
            "GeoCheck_Payment": "Paid",
            "GeoCheck_PayMode": "Pay now",
            "Payment_Status": "Paid",
            "Payment_Mode": "Pay now",
        },
    )
    # DPR Analysis paid later, documents uploaded.
    _add_person(
        "9000000003",
        "Rahul",
        "Verma",
        "97315",
        "Pune",
        "Maharashtra",
        5,
        {
            "DPR_Analysis": "Docs uploaded",
            "DPR_Analysis_Payment": "Paid",
            "DPR_Analysis_PayMode": "Pay later",
            "DPR_Analysis_TxnId": _txn(),
            "DPR_Analysis_Doc": _doc("rahul_dpr.pdf"),
            "BankName": "State Bank of India",
            "Project_Name": "Dairy unit expansion",
            "Payment_Status": "Paid",
            "Payment_Mode": "Pay later",
            "Doc_Status": "Uploaded",
        },
    )
    # Two services, mixed payment, one approved one report ready.
    _add_person(
        "9000000004",
        "Anita",
        "Desai",
        "97315",
        "Hubballi",
        "Karnataka",
        9,
        {
            "DPR_Creation": "Report ready",
            "DPR_Creation_Payment": "Paid",
            "DPR_Creation_PayMode": "Pay now",
            "DPR_Creation_Doc": _doc("anita_docs.pdf"),
            "Doc_Verification": "Approved",
            "Doc_Verification_Payment": "Paid",
            "Doc_Verification_PayMode": "Pay later",
            "Doc_Verification_TxnId": _txn(),
            "Doc_Verification_Doc": _doc("anita_kyc.pdf"),
            "Payment_Status": "Paid",
            "Payment_Mode": "Mixed",
            "Doc_Status": "Uploaded",
        },
    )
    # Customer asked for a service themselves: waiting for the BD.
    _add_person(
        "9000000005",
        "Suresh",
        "Patil",
        "97315",
        "Belagavi",
        "Karnataka",
        2,
        {"GeoCheck": "Awaiting BD", "GeoCheck_PayMode": "Pay later"},
    )
    # Payment stuck in Processing (outcome unknown).
    _add_person(
        "9000000006",
        "Meena",
        "Iyer",
        "97315",
        "Chennai",
        "Tamil Nadu",
        4,
        {
            "Doc_Verification": "Opted",
            "Doc_Verification_Payment": "Processing",
            "Doc_Verification_PayMode": "Pay later",
            "Payment_Status": "Processing",
            "Payment_Mode": "Pay later",
        },
    )
    # Rejected documents.
    _add_person(
        "9000000007",
        "Arjun",
        "Reddy",
        "97315",
        "Hyderabad",
        "Telangana",
        12,
        {
            "GeoCheck": "Rejected",
            "GeoCheck_Payment": "Paid",
            "GeoCheck_PayMode": "Pay now",
            "GeoCheck_Doc": _doc("arjun_geo.pdf"),
            "Payment_Status": "Paid",
            "Payment_Mode": "Pay now",
            "Doc_Status": "Uploaded",
        },
    )
    # Brand new.
    _add_person("9000000008", "Fatima", "Khan", "97315", "Mangaluru", "Karnataka", 0)
    # DPR Analysis finished: the report itself is seeded into the local
    # database by scripts/seed_fake_dpr_report.py. Pay now, so not locked.
    _add_person(
        "9000000011",
        "Deepak",
        "Yadav",
        "97315",
        "Tikamgarh",
        "Madhya Pradesh",
        7,
        {
            "DPR_Analysis": "Report ready",
            "DPR_Analysis_Payment": "Paid",
            "DPR_Analysis_PayMode": "Pay now",
            "DPR_Analysis_Doc": _doc("deepak_harvester_dpr.pdf"),
            "BankName": "State Bank of India",
            "Project_Name": "Custom Hiring Centre - AS-930 combine harvester",
            "Payment_Status": "Paid",
            "Payment_Mode": "Pay now",
            "Doc_Status": "Uploaded",
        },
    )
    # The other BD's customers (must never show for 97315).
    _add_person(
        "9000000009",
        "Vikram",
        "Joshi",
        "97316",
        "Nagpur",
        "Maharashtra",
        6,
        {
            "DPR_Creation": "Opted",
            "DPR_Creation_Payment": "Paid",
            "DPR_Creation_PayMode": "Pay now",
            "Payment_Status": "Paid",
            "Payment_Mode": "Pay now",
        },
    )
    _add_person("9000000010", "Lakshmi", "Nair", "97316", "Kochi", "Kerala", 8)


# --------------------------------------------------------------------------
# Helpers
# --------------------------------------------------------------------------


def _jwt(user_id: str, group: str) -> str:
    now = int(time.time())
    claims = {
        "iat": now,
        "exp": now + 36000,
        "preferred_username": user_id,
        "groupId": [group],
        "iss": "fake-vendor",
    }

    def seg(obj: dict) -> str:
        return base64.urlsafe_b64encode(json.dumps(obj).encode()).rstrip(b"=").decode()

    return f"{seg({'alg': 'RS256', 'typ': 'JWT'})}.{seg(claims)}.ZmFrZQ"


def _ack(**extra: Any) -> dict:
    return {
        "transactionId": _txn(),
        "correlationId": str(uuid.uuid4()),
        "timestamp": _now_iso(),
        **extra,
    }


def _error(status: int, code: str) -> JSONResponse:
    return JSONResponse(
        status_code=status,
        content={
            "timestamp": _now_iso(),
            "transactionId": _txn(),
            "correlationId": str(uuid.uuid4()),
            "definedErrorCode": code,
            "status": status,
            "errorCode": code,
            "errorMessage": code,
            "debugMessage": code,
        },
    )


def _authed(request: Request) -> bool:
    auth = request.headers.get("authorization", "")
    return auth.startswith("Bearer ") and len(auth) > 20


async def _body(request: Request) -> dict:
    try:
        data = await request.json()
    except ValueError:
        return {}
    return data if isinstance(data, dict) else {}


# --------------------------------------------------------------------------
# App
# --------------------------------------------------------------------------

app = FastAPI(title="Fake iWallet (local only)")


@app.middleware("http")
async def mandatory_headers(request: Request, call_next):
    # The real gateway answers 429 with an empty body without this header.
    if not request.headers.get("x-original-forwarded-for"):
        return PlainTextResponse("", status_code=429)
    return await call_next(request)


@app.post("/IdentityAccessMgmt/user/login")
async def login(request: Request):
    b = await _body(request)
    uid = str(b.get("userId", ""))
    user = users.get(uid)
    if not user or user["password"] != b.get("password"):
        return _error(400, "INVALID_CREDENTIALS_TO_AUTHENTICATE_USER")
    return {"accessToken": _jwt(uid, user["group"]), **_ack()}


@app.post("/IdentityAccessMgmt/user/superadmin")
async def superadmin(request: Request):
    if not _authed(request):
        return PlainTextResponse("", status_code=401)
    return {
        "accessToken": _jwt("service-account-ewallet-cli-client", "admin"),
        **_ack(),
    }


@app.post("/IdentityAccessMgmt/user/")
async def add_user(request: Request):
    b = await _body(request)
    uid = str(b.get("userName", ""))
    if uid in users:
        return _error(409, "USER_ALREADY_EXISTS")
    group = CUSTOMER_GROUP if "enduser" in str(b.get("groupName", "")) else BD_GROUP
    users[uid] = {"password": b.get("password", PASSWORD), "group": group}
    print(f"[fake-vendor] login created: {uid}")
    return _ack()


@app.post("/IdentityAccessMgmt/user/password/forgot")
async def forgot(request: Request):
    return _ack()


@app.post("/walletInfoRetrieval/customerMgmtService/customFields")
async def custom_fields(request: Request):
    return [
        {
            "customFieldId": f,
            "programManagerId": PM,
            "description": f,
            "isSearchable": f in SERVICE_FIELDS,
            "isUnique": False,
        }
        for f in ALL_FIELDS
    ]


@app.post("/walletInfoRetrieval/customerMgmtService/getPersonDetailsByBrokerId")
async def by_broker(request: Request):
    b = await _body(request)
    broker = str(b.get("brokerId", ""))
    return [p for p in persons.values() if p["brokerId.id"] == broker]


@app.post("/walletInfoRetrieval/customerMgmtService/getPersonDetailsByPersonId")
async def by_person(request: Request):
    b = await _body(request)
    p = persons.get(str(b.get("personId", "")))
    return p if p else _error(404, "PERSON_NOT_FOUND")


@app.post("/walletInfoRetrieval/walletTransferService/wallet/walletBalance")
async def balance(request: Request):
    b = await _body(request)
    wid = str(b.get("walletId", b.get("userId", "")))
    if wid not in wallets:
        return _error(404, "WALLET_DO_NOT_EXISTS")
    amt = wallets[wid]
    return {"totalAmount": amt, "availableAmount": amt, "lockedAmount": 0.0, **_ack()}


@app.post("/customermgmt/person/")
async def register(request: Request):
    b = await _body(request)
    pid = str(b.get("personId") or b.get("mobileNumber") or "")
    if not pid:
        return _error(400, "PERSON_ID_CAN_NOT_BE_EMPTY")
    if pid in persons:
        return _error(409, "PERSON_ALREADY_EXISTS")
    _add_person(
        pid,
        b.get("firstName", ""),
        b.get("lastName", "NA"),
        str(b.get("brokerId", "")),
        b.get("addressCity", ""),
        b.get("addressStateProvince", ""),
        0,
        {k: str(v) for k, v in (b.get("customFields") or {}).items()},
    )
    p = persons[pid]
    p["emailAddress"] = b.get("emailAddress", p["emailAddress"])
    p["contactInformation.postalAddress.streetAddress"] = b.get(
        "addressStreetAddress", ""
    )
    p["contactInformation.postalAddress.postalCode"] = b.get("addressPostalCode", "")
    users.pop(pid, None)  # the login comes from /IdentityAccessMgmt/user/
    wallets.pop(pid, None)  # and the wallet from /regularWallet/
    return _ack()


@app.post("/regularWallet/")
async def open_wallet(request: Request):
    b = await _body(request)
    wid = str(b.get("userId") or b.get("personId") or b.get("walletId") or "")
    if wid in wallets:
        return _error(409, "WALLET_ALREADY_EXISTS")
    wallets[wid] = 0.0
    return _ack()


def _person_or_404(b: dict):
    return persons.get(str(b.get("personId", "")))


@app.put("/customermgmt/person/emailAddress")
async def update_email(request: Request):
    b = await _body(request)
    p = _person_or_404(b)
    if not p:
        return _error(404, "PERSON_NOT_FOUND")
    p["emailAddress"] = b.get("emailAddress", p["emailAddress"])
    return _ack()


@app.put("/customermgmt/person/address")
async def update_address(request: Request):
    b = await _body(request)
    p = _person_or_404(b)
    if not p:
        return _error(404, "PERSON_NOT_FOUND")
    for ours, theirs in [
        ("addressStreetAddress", "streetAddress"),
        ("addressCity", "city"),
        ("addressStateProvince", "stateProvince"),
        ("addressPostalCode", "postalCode"),
        ("addressCountryCode", "countryCode"),
    ]:
        p[f"contactInformation.postalAddress.{theirs}"] = b.get(ours, "")
    return _ack()


@app.put("/customermgmt/person/customFields")
async def update_fields(request: Request):
    b = await _body(request)
    p = _person_or_404(b)
    if not p:
        return _error(404, "PERSON_NOT_FOUND")
    values = b.get("customFields") or {}
    if any(f"customFields.{k}" not in p for k in values):
        return _error(400, "CUSTOM_FIELD_ID_NOT_EXISTS")  # all-or-nothing
    for k, v in values.items():
        p[f"customFields.{k}"] = str(v)
    return _ack()


@app.put("/customermgmt/person/customField/value")
async def update_field(request: Request):
    b = await _body(request)
    p = _person_or_404(b)
    if not p:
        return _error(404, "PERSON_NOT_FOUND")
    key = f"customFields.{b.get('customFieldId')}"
    if key not in p:
        return _error(400, "CUSTOM_FIELD_ID_NOT_EXISTS")
    p[key] = str(b.get("customFieldValue", ""))
    return _ack()


@app.post("/customermgmt/customField/programManager/")
async def create_field(request: Request):
    return _ack()


@app.put("/transfer/systemAccountPayment")
async def pool_transfer(request: Request):
    # Fake: no money moves anywhere.
    return _ack()


@app.api_route("/{path:path}", methods=["GET", "POST", "PUT", "DELETE"])
async def unrouted(path: str):
    return PlainTextResponse("404 page not found", status_code=404)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=9090)
    args = ap.parse_args()
    _seed()
    print(f"[fake-vendor] BD logins: 97315, 97316 / password {PASSWORD}")
    uvicorn.run(app, host=args.host, port=args.port, log_level="info")


if __name__ == "__main__":
    main()
