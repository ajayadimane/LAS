# LAS Dashboard Middleware (FastAPI)

## What this project is
A FastAPI middleware (Backend-for-Frontend) between our LAS dashboard and a
third-party application's REST APIs. The third party owns the database and all
CRUD logic. **We hold no customer, wallet or payment records**: every such operation is a
call to their API. (Our own Postgres, `DPR_DATABASE_URL`, holds only DPR analysis jobs/reports
and email-intake events.)

**Database layout (user, 2026-11-17, for UAT/prod):** one database per environment shared with
LAS_Email -- Core in schema `core` (`DB_SCHEMA`), LAS_Email in `email`, extensions in `public`;
app roles `core_app`/`email_app` may only read and write rows, owners `core_owner`/`email_owner`
run migrations (`python scripts/migrate.py`, `DB_MIGRATE_ON_STARTUP=false` in UAT/prod). Still
two services talking over HTTP: never read the other schema. `deploy/db/setup.sql` +
`deploy/db/README.md`; local merge: `scripts/merge_email_db.py`. Never name a schema in SQL
(`search_path` decides); constraint guards in migrations filter on `current_schema()`.

Dashboard -> this FastAPI app -> third-party LAS APIs

## Responsibilities of this service
- Expose clean, dashboard-friendly endpoints (our own request/response schemas).
- Call the third-party APIs and handle their authentication (keep secrets server-side).
- Map third-party errors to consistent HTTP errors for the dashboard.
- Apply timeouts, retries (read-only vendor endpoints only -- see Rules), and logging.
- Optionally cache read-heavy endpoints (short TTL).
- Aggregate multiple vendor calls into one endpoint where the dashboard needs it.

## Third-party API details
The vendor product is **iWallet**. There is no OpenAPI spec; the contract is 13 PDFs.

- Docs: `api_docs/` (13 PDFs, one per endpoint). `api_docs/ENDPOINTS.md` is the
  generated index -- read that first; the PDFs are the source of truth.
- Auth method: **Bearer JWT**. `POST /IdentityAccessMgmt/user/login` with
  `{userId, programMngrId, password}` returns `accessToken`, which goes in
  `Authorization: Bearer <token>` on every other endpoint. The login call itself
  sends no `Authorization` header. The sample token is RS256-signed.
  Token lifetime: **10 hours** (`exp - iat = 36000` on a real sandbox token,
  2026-10-26). It is a Keycloak token (realm `ewallet`); `preferred_username`
  is the userId, and **`groupId` tells a BD from a customer** (verified
  2026-10-28): `["LAS.admin"]` = BD, `["LAS.enduser"]` = customer
  (`BD_IAM_GROUP_NAME` / `CUSTOMER_IAM_GROUP_NAME`, `app/core/roles.py`).
  Login returns `role`, and refuses any other account (403
  `NOT_A_DASHBOARD_USER`); `/bd/*`, `/persons/*`, `/custom-fields*` and
  `/identity/users` need a BD token (`BD_ONLY`), `/customer/*` a customer
  token (`CUSTOMER_ONLY`). The claims are read unverified -- safe only because
  every such route also forwards the token to the vendor, which verifies it.
  Login also returns the `exp` claim as `expires_at`.
  The dashboard stores the token plus the userId (BD id or customer id).
  Refresh endpoint: **UNKNOWN - ask user** (none documented).
  Logout / revocation: **UNKNOWN - ask user** (none documented).
- Base URLs: sandbox vs production split is **UNKNOWN - ask user**. The sandbox
  moved to `https://10.10.20.153:8080` on 2026-10-27 (user); the docs and the
  captured payloads name the earlier `https://10.10.11.54:8080`. Both are
  office-network addresses.
  **TLS does not verify against an IP, and `VENDOR_VERIFY_SSL=false` is the wrong
  fix.** The host presents a genuine Sectigo-issued certificate for
  `CN=*.workflo.ai` (SANs `*.workflo.ai`, `workflo.ai`, valid to 2027-02-07), so:
  (a) connecting by IP can never match the SAN, and (b) the server sends only the
  leaf, omitting the Sectigo intermediate, so the chain fails to build
  (`verify return code 21`). Ask the vendor for the **hostname** under
  `workflo.ai` we should be calling, and ask them to serve the full chain. Until
  then local runs need `VENDOR_VERIFY_SSL=false`, which must not reach production.
- Rate limits: the vendor sits behind a **KrakenD gateway** (`x-krakend` response
  header) and **does** return 429. Verified 2026-10-14: omitting
  `X-Original-Forwarded-For` produces an immediate `429` with an empty body,
  reproducibly. The header is what partitions rate-limit buckets, so if we ever
  fail to forward the real end-user IP, every dashboard user shares one bucket.
  No `Retry-After` or `X-RateLimit-*` headers are sent. The actual quota is still
  **UNKNOWN - ask user**.
- Pagination style: **none documented**. List endpoints return a bare JSON array with
  no envelope and accept no page / limit / offset / cursor parameter. Behaviour on
  large result sets (truncation? hard cap?) is **UNKNOWN - ask user**.
- Error format: every documented error returns the same envelope --
  `timestamp`, `transactionId`, `correlationId`, `definedErrorCode`, `status`,
  `errorCode`, `errorMessage`, `debugMessage`.
  Verified against the live sandbox on 2026-10-14: `errorCode`,
  `definedErrorCode`, `errorMessage` and `debugMessage` all carry the **same
  SCREAMING_SNAKE machine code** (e.g. `INVALID_CREDENTIALS_TO_AUTHENTICATE_USER`,
  `PM_NOT_FOUND`, `PROGRAM_MANAGER_ID_CAN_NOT_BE_EMPTY`) - *not* the English prose
  the PDFs show. `exceptions.py` still maps on the **HTTP status**, which is
  accurate and sufficient; the codes are a bonus that make a code -> friendly
  message layer possible. Note `errorMessage` is therefore **not fit to show an end
  user as-is** - it is a code, not a sentence.
  Not every failure carries the envelope: a missing geolocation header returns
  `500` with a zero-length body, a rate-limited call returns `429` with a
  zero-length body, and an unrouted path returns plain text `404 page not found`.
  The client handles all three.
- Correlation: success bodies carry `transactionId` and `correlationId`, which the
  vendor says to retain for support and reconciliation. Log both on every call.

### Vendor conventions
- **Four headers are mandatory on every call**, including login:
  `Content-Type: application/json`, `X-Original-Forwarded-For` (the end user's client
  IP, forwarded from the dashboard request), `X-Geolocation-Latitude`,
  `X-Geolocation-Longitude`. Set these in `vendor_client.py`, not per call site.
  Where the dashboard gets the geolocation values is **UNKNOWN - ask user**.
- **Field-name trap:** the program manager id is spelled `programMngrId` on login,
  forgot-password, and open-wallet, but `programManagerId` everywhere else. Same
  value, two spellings -- the vendor's own docs flag this. Our schemas use one name;
  `vendor_client.py` maps to the right spelling per endpoint.
- **Two different "group" concepts.** IAM `groupName` is `<programManagerId>.admin`
  or `<programManagerId>.enduser`. Person `groupId` is a business group such as
  `Merchant`. They are not interchangeable.
- **Every read is a POST with a JSON body.** The vendor exposes no GET at all.
- **Person details come back flattened.** Verified 2026-10-27 on
  `getPersonDetailsByBrokerId` and `getPersonDetailsByPersonId` (the by-id body is
  identical to a list element, `brokerId.id` included): nested values arrive as dotted keys --
  `"customFields.GeoCheck"`, `"contactInformation.postalAddress.city"`,
  `"brokerId.id"`, `"currentStatus.personStatus"`. `vendor_value()` in
  `app/schemas/person.py` and `custom_field_values()` read both flat and nested.
  The body also carries `settlementAccount.*` and `searchKeyValues.SK1-8`; never
  pass those to the dashboard.
- **The real custom-field model (user, 2026-10-27).** One field per service --
  `DPR_Creation`, `DPR_Analysis`, `GeoCheck`, `Doc_Verification`
  (`ServiceConfig.field_id`; Value Addition has none) -- plus three **per
  customer**, not per service: `Doc_Status`, `Payment_Status`, `Payment_Mode`.
  One status per customer is deliberate (user-confirmed). `"NA"` (any case) or
  empty means not set; on a service field it means **not opted** (confirmed).
  Only `"NA"` has been seen live; the other values are unconfirmed (frontend:
  `src/lib/customerStatus.ts`). Used by `app/services/bd.py`
  (`GET /api/v1/bd/customers`).
- **Adding a customer** (`POST /api/v1/bd/customers`, user spec 2026-10-27) is
  person registration (`POST /customermgmt/person/`), wallet creation
  (`POST /regularWallet/`, `tagId` from config), then login creation
  (`POST /IdentityAccessMgmt/user/`: userName = mobileNumber = the mobile,
  email and names from the form, lastName `"NA"` if blank, groupName
  `CUSTOMER_IAM_GROUP_NAME`). The login's password is **generated by us**
  (`app/core/passwords.py`), stored nowhere, and **never sent to the
  dashboard** (user, 2026-12-02: the BA must not see it; `temporary_password`
  is `exclude=True` on the response schemas). It is **emailed** to
  the customer right after the login is created (and on the login retry):
  `app/services/mailer.py` (Zoho SMTP, `smtp.zoho.in:465`, from
  `las@integramicro.co.in`, `SMTP_PASSWORD` in `.env`, a Zoho app password)
  and `app/services/credentials_mail.py`. A failed or unconfigured send never
  fails the request: the response says `credentials_emailed` /
  `credentials_email_error`. It cannot be resent later (the password is gone).
  Tests force `smtp_password=None` so they never send real mail. SMS is
  future work. A login 409 means one exists and its password is unknown to us.
  **Login creation uses a super-admin token, not the BD's** (verified live
  2026-10-27). With a BD token the vendor returns `500` wrapping Keycloak's
  `403` (the IAM calls Keycloak's admin API with the caller's token). So
  `app/services/admin_session.py` signs in via
  `POST /IdentityAccessMgmt/user/superadmin` `{userId, password}`
  (`VENDOR_ADMIN_USER_ID/PASSWORD`, server-side only), caches the token
  in memory until shortly before `exp` (10 h; `service-account-ewallet-cli-client`
  with `manage-users`), and renews it once on a 401. **The superadmin call
  itself needs a signed-in user's bearer** -- without one the gateway returns
  401 with an empty body -- so it carries the BD's token. Admin failures are
  `502 ADMIN_*`, never 401 (that would sign the BD out). The full flow,
  including the customer signing in with the generated password, works live.
  `POST /api/v1/bd/customers/{id}/login` retries just that step. personId = the mobile number;
  brokerId = the signed-in BD; program manager, group, tag and country code come
  from config; every service and status custom field is sent as `"NA"` and
  updated after payment. **The settlement account and IFSC are a placeholder
  from config, the same for every customer** (user's instruction) -- replace
  before production. No write is retried; if the wallet or login fails the customer
  is still registered, the response says `wallet_opened` / `login_created: false`, and
  `POST /api/v1/bd/customers/{id}/wallet` retries just that step (409 = already
  open = success).
- **Trailing slashes matter.** Verified live 2026-10-27: `POST /customermgmt/person`
  returns **307** redirecting to `/customermgmt/person/`. Postman follows 307
  silently, so its slash-less paths look fine; httpx does not follow, and we
  deliberately never do (a redirected POST re-sends body and token). Use the
  PDFs' spelling: `/customermgmt/person/`, `/regularWallet/`,
  `/IdentityAccessMgmt/user/`, `/customermgmt/customField/programManager/`.
  Login and `/walletInfoRetrieval/...` reads take no slash. A redirect is logged
  as `vendor_redirect ... location=<path>`.
- **Editing a customer** (user spec 2026-10-28, verified live): one vendor
  `PUT` per detail, no trailing slash -- `/customermgmt/person/emailAddress`
  `{programManagerId, personId, emailAddress}` and `/customermgmt/person/address`
  (all five `address*` fields; the vendor replaces the whole address). Ours:
  `PUT /api/v1/bd/customers/{id}/email` and `/address`, ownership-checked,
  never retried; the dashboard sends only what changed. The email change is
  on the person record only, not the customer's login. Name and mobile have
  no update API yet (more APIs to come from the user).
- **A wallet's id is its owner's userId** (user, 2026-10-27): the BD id for a
  BD, the customer id for a customer. `GET /api/v1/wallet/balance` reads
  `…/walletTransferService/wallet/walletBalance` with that id and the config
  `tagId`; the middleware rejects any `wallet_id` other than the token's user
  (403), since the vendor does not check. Amounts are vendor floats; a missing
  one is null, never 0. This unblocks the walletBalance row in `ENDPOINTS.md`.
- **The BD id is the broker id.** A BD signs in with the same id their
  customers carry as `brokerId.id` (e.g. `97315`); the dashboard saves the login
  userId and sends it as `brokerId`.
- **Opting, payment and documents** (user 2026-10-27/28,
  `app/services/enrolment.py`, routes under `/api/v1/bd/customers/{id}/`).
  **Per-service fields** (`app/services/service_fields.py`): for service field
  `F` -- `F` lifecycle (`Opted` -> `Docs uploaded` -> `Approved`/`Rejected` ->
  `Report ready`, searchable), `F_Payment` (`Processing`/`Paid`), `F_PayMode`,
  `F_TxnId`, `F_Doc` -- the last four non-searchable, non-unique, created by
  `scripts/setup_custom_fields.py` (done on the sandbox 2026-10-28). The
  customer-level `Payment_Status`/`Payment_Mode`(`Mixed`)/`Doc_Status` are a
  searchable **summary recomputed on every write**. A new service = config
  entry + `setup_custom_fields.py --apply` (ask first: it changes the program
  manager's setup). All writes use `PUT /customermgmt/person/customFields`,
  which is all-or-nothing (verified). Amount = services + joining fee on the
  first payment only; services can be added later (Edit customer).
  **Pay now** (dummy QR): BD confirms receipt, no money moves. **Pay later**:
  both consents, claim (`Processing`) -> `PUT /transfer/systemAccountPayment`
  (pool -> `IntegraMain`, `pool_to_main`; never retried) -> `Paid` + `F_TxnId`.
  4xx releases the claim; 5xx/timeout leaves `Processing` and blocks payments
  (`PAYMENT_OUTCOME_UNKNOWN`). Documents: per service, once paid, until
  approved; a DPR (service with a report) is refused at upload unless it reads as
  a DPR and names the customer's registered name -- 409 `DPR_NAME_MISMATCH` /
  `DPR_NOT_A_DPR` / `DPR_UNREADABLE`, nothing stored or queued; dashboard and
  email intake alike (`app/services/dpr_agentic/ownership.py`, user 2026-12-01);
  on the dashboards a `DPR_NAME_MISMATCH` is a question, not a dead end (user 2026-12-10):
  `error.details.override` = `CONFIRM` (Pay now, or Pay later settled: "analyse anyway?",
  yes = re-send with `accept_name_mismatch=true`) or `PAY_NOW_REQUIRED` (Pay later still owed:
  settle the dues by QR, BA confirms via `dues/confirm` on `due_service`, then re-send);
  the server enforces it, the run records who (`name_override_by`, migration
  `019_dpr_name_override`), and the report (summary + PDF cover) says so; email intake still
  refuses; `src/lib/dprMismatch.ts`;
  once queued, the dashboard counts down the catalog's `report_eta_minutes` from the
  report 403's `started_at` (`DPR_REPORT_ETA_MINUTES`, 30, plus `ADVISORY_ETA_HOURS`,
  48, when advisory review is on), and the intake mail says "ready in about N"
  (user 2026-12-02, 2026-12-09);
  base64 JSON in `F_Doc`, 15 MB cap (`DOCUMENT_MAX_BYTES`, user 2026-12-01; sent to the UI as `catalog.uploads`). **Every customer-list call
  returns all custom fields, documents included: move documents to object
  storage (e.g. MinIO) before many customers have them** (only
  `app/services/documents.py` changes). The ₹795 test
  transfer (txn `7520906027847049216`) **arrived in IntegraMain** (user,
  2026-10-28), though its balance is not readable via walletBalance
  (`WALLET_DO_NOT_EXISTS` with tag1: likely a system account).
  **A customer opting in themselves** (`/api/v1/customer/...`, person id =
  the token's user, user 2026-10-28): the service goes to `Awaiting BD` (not
  opted, not in the summary, listed as `requests` on the BD list). Pay later:
  the customer promises to pay; the BD authorizes = stands guarantor
  (`bd_consent`), and the pool transfer runs then; or declines. Pay now: no BD
  approval in principle, but while the QR is a placeholder the BD confirms
  receipt (`CUSTOMER_PAY_NOW_NEEDS_CONFIRMATION=true`; turn off with a real
  payment confirmation). A refused transfer puts the request back.
  **Vendor gap, verified 2026-10-28:** a person only has the custom fields that
  existed when they were registered; updating a newer field returns
  `400 CUSTOM_FIELD_ID_NOT_EXISTS` (nothing written). So customers registered
  before 2026-10-28, and everyone when a future service is added, cannot use
  new fields until the vendor backfills or upserts them -- raise with vendor.
- **Pricing** (user, 2026-11-30, `app/services/pricing.py`): config fees are before tax.
  Per line (each service, the joining fee): Pay now takes `PAY_NOW_DISCOUNT_PERCENT` (10) off
  the fee, then `GST_PERCENT` (18) is added; Pay later = fee + GST. Rounded half up to whole
  rupees per line; a payment is the sum of lines, and that total is what the pool transfer
  moves, the dues record and the emails quote. The joining fee is discounted only if
  `PAY_NOW_DISCOUNT_ON_JOINING_FEE`. The API sends ready-made `prices` (catalog, customer
  services); the UI never computes tax itself. Payments made before 2026-11-30 were fee only.
  **Third option, first payment only** (user, 2026-12-01): mode `joining_now` -- joining fee by
  QR now (Pay now price, BA confirms), services from the pool (Pay later price, both consents);
  the transfer and the dues cover the services only; the services are stored as `Pay later`. A
  customer's own request waits as `Joining fee now` (`PAYMENT_MODE_JOINING_NOW`). Not offered in
  the intake emails (Pay now / Pay later only).
- **Service details** (user, 2026-11-05): choosing DPR Analysis asks for the
  bank name and project name, stored per customer in custom fields
  `BankName` (searchable, SK6) and `Project_Name`, written one each with
  `PUT /customermgmt/person/customField/value` (the user's choice), before
  anything is opted or charged; never retried. Config-driven
  (`ServiceConfig.details`), sent as `details` on the BD payment and the
  customer request, shown as `CustomerService.details`. Registration now sends
  both as `"NA"`. **No customer registered before 2026-11-05 has them**
  (verified: all 12 sandbox customers; the single-value API also returns
  `CUSTOM_FIELD_ID_NOT_EXISTS`), so they cannot choose DPR Analysis until the
  vendor backfills -- raise with vendor.
  **Which bank the analysis uses** (user, 2026-11-16): the DPR's own
  verified, non-contradictory `bank_name` first, then `BankName`, then
  `DPR_DEFAULT_LENDING_BANK` (SBI) -- `grounding.resolve_lending_bank`, shared
  by the policy search and the report (`lending_bank_source`). A DPR/dashboard
  mismatch adds a `BANK_MISMATCH:` clarification; the DPR's bank still wins.
- **OTP verification** (user, 2026-11-04) of the customer's mobile (SMS) and
  email, on registration and when a detail changes. A **separate service**,
  not iWallet: `POST /ibc/v1/otp/generate` `{identifier, channel: text|email}`
  -> `response_code`; `POST /ibc/v1/otp/verify` `{response_code, otp}`. Auth
  is an `api-key` header (`OTP_API_KEY`, `.env` only), none of iWallet's
  headers. Host `OTP_BASE_URL` (given as `https://0.0.0.0:8003`, i.e. a local
  placeholder; real host **UNKNOWN - ask user**). The verify response body is
  **unconfirmed**: we accept `success: true` (or `verified: true`); a 4xx or
  `success: false` is a wrong code. `app/clients/otp_client.py`,
  `app/services/otp.py`, routes `/api/v1/otp/{settings,send,verify}`.
  No database, so state travels as HMAC-signed tokens (`OTP_TOKEN_SECRET`,
  `app/core/signed_tokens.py`): send returns an `otp_session` (wraps the
  response_code, never exposed bare); verify returns a `verification_token`
  bound to channel + value + purpose (`register`/`update`) + person id +
  caller. `POST /bd/customers` needs `mobile_otp_token` + `email_otp_token`
  (person id = the mobile); `PUT /bd/customers/{id}/email` needs
  `email_otp_token` -- 400 `OTP_VERIFICATION_REQUIRED` otherwise, unless
  `OTP_REQUIRED=false` (local only; tests default it off, `tests/test_otp.py`
  turns it on). We enforce 6 digits, 3 wrong codes per OTP, 30 s resend
  cooldown, in memory (fine for the one worker the Dockerfile runs).
  Register = BD only; update = the customer's BD, or the customer themselves.
  `send` first reads the person from iWallet with the caller's token: that
  proves the token (the OTP service never sees it, so claims would otherwise
  be trusted unverified) and 409s an already-registered mobile. Never retried.
  Mobile change: OTP side ready, but no vendor update API yet.
  The OTP step tells the customer where the code comes from (user, 2026-12-02):
  SMS from `TM-INTPDS-S`, email from `noreply.report@integramicro.co.in`
  (`OTP_SMS_SENDER` / `OTP_EMAIL_SENDER`, display only, via `/otp/settings`).
- **Email intake** (user, 2026-11-16; plan `~/.claude/plans/i-have-one-new-goofy-bachman.md`).
  BDs email customer details + documents to `las@integramicro.co.in`. **LAS_Email** (teammate's
  project, a separate service living in `LAS_Email/` of this repo, its own venv and `.env`) runs in
  `CORE_HANDOFF_MODE`: it only reads the mailbox, checks the sender (SPF/DKIM/DMARC + its BD
  list), extracts with Gemini (grounded) and classifies attachments, then POSTs one JSON event
  per email to `POST /internal/v1/intake/events` (`X-Intake-Key` = `INTAKE_API_KEY`; contract
  `app/schemas/intake.py`; attachments base64 inside the JSON, no multipart). **Everything else
  is ours**: registration, services, payment (Pay now / Pay later reply mail to the BD),
  documents and every email. Events are validated and stored encrypted
  (`INTAKE_ENCRYPTION_KEY`, `migrations/010-011`), 202 / 409 on a repeat Message-ID.
  **Phase 1 done** (`app/services/intake/processor.py`, worker loop in the lifespan): sender
  must be in `INTAKE_BD_SENDERS` with DKIM/DMARC pass; each customer becomes a case
  (`[LAS-IN-<ref>]` in every subject, replies matched by In-Reply-To/References or the ref);
  missing details are asked for (one reminder at 24 h, closed at 72 h); then
  `BdService.create_customer` (OTP skipped, customer verifies later), signed in as
  `INTAKE_VENDOR_USER_ID` (a BD account; the super-admin sign-in needs a user bearer too); a
  vendor 409 continues only if the person is this BD's; 5xx = NEEDS_ATTENTION, never retried.
  Ends in AWAITING_PAYMENT with a "Pay now / Pay later" mailto mail, which also carries the
  customer's user id + temporary password (user, 2026-11-16; never stored with the case). An
  authenticated sender not in `INTAKE_BD_SENDERS` gets the old LAS_Email lead-capture reply
  (what LAS does, services + fees, "Connect me with a Business Associate Executive" button to
  a signed, single-use form page of ours, `app/api/leads_web.py` + `services/intake/leads.py`; mobile, state,
  district, PIN, consent; saved in `intake_leads` (migration 016) and emailed to `INTAKE_LEAD_NOTIFY_EMAIL`;
  needs `INTAKE_PUBLIC_BASE_URL`, unset = no button; no BD routing, the admin routes by hand; user 2026-11-18) at most once a day; LAS_Email forwards such mail
  without extraction, and never forwards a sender failing SPF/DKIM/DMARC. **Phase 2 done** (verified live
  2026-11-16: Pay later reply -> Rs 1,295 pool transfer, txn 7528005146682114048, test
  customer 9531477342): the choice is read deterministically
  (`app/services/intake/payment_reply.py`: the button's `LAS-PAY <ref> PAY_NOW|PAY_LATER`
  subject, else exactly one of "pay now"/"pay later" in the reply's own text, quotes cut;
  unclear = asked again; never the LLM). PAYING is set before `EnrolmentService.pay` (single
  use); pay later passes both consents (the button's wording). Refusal = back to
  AWAITING_PAYMENT, nothing charged; unknown outcome / paid-but-not-recorded =
  NEEDS_ATTENTION, never retried. Then one document per paid service
  (`INTAKE_DOC_CLASS_SERVICE_MAP`, single service = all files), DONE, "Payment recorded" mail.
  A reply to a FAILED case with changed details reopens it; replies in any other state get a
  status mail.
  **Phase 3** (existing customers, user 2026-11-16): a mail with no new customer is handled by
  `_existing_customer` -- documents for a paid service (uploaded; a DPR also queues its analysis,
  see below), "add service X for <mobile>" (a new case straight to payment, no re-registration,
  no second joining fee), status questions, always this BD's own customer (else "not one of your
  customers"), a help text for anything else; refused attachments are listed to the BD.
  **DPR analysis for emailed DPRs**: `queue_analysis()` in `dpr_agentic/document_queue.py` (shared
  with the dashboard upload; same staging, 5/day/customer cap, bank + project from the first
  email); `INTAKE_ANALYSE_SERVICES`.
  **Finished reports -> wallet** (migration 014, `processor._sync_reports`, once per report
  version, reports < `INTAKE_REPORT_SYNC_LOOKBACK_HOURS` old): the service becomes "Report ready",
  the PDF goes to the service's `report_field_id` (DPR Analysis: `DPR_ANALYSIS_Report`, created on
  the sandbox 2026-11-16; only customers registered after that have the field -- vendor gap, the
  others get status only), and the BD is emailed (in the intake thread if the customer came by
  email, else to the `INTAKE_BD_SENDERS` address). The DPR worker itself never calls the vendor.
  **Pay later locks the report** (migration 015, `app/services/dues.py`, user 2026-11-16): the
  pool pays at once with the BD as guarantor but the customer still owes it. `pay_later_dues`
  rows (DUE until the BD confirms receipt) make the report gate answer `CUSTOMER_PAYMENT_DUE` for
  the customer AND the BD (JSON, PDF, findings, annexures alike); a Pay later service with no row
  counts as due (fail closed). While due, only "Report ready" is written to the wallet (PDF held
  back), the BD gets a "payment due" mail with a `LAS-PAID <ref>` button, and the customer a
  "pay to view" mail. Unlock: BD replies `LAS-PAID <ref>` / "customer paid", or dashboard
  `POST /bd/customers/{id}/dues/confirm`; `GET /bd/customers/{id}/dues` and `GET /customer/dues`
  show what is owed. The held PDF is then written on the next worker pass.
  The BD's customer list and one-customer read carry `amount_due` (same rule,
  `dues.owed`, one query for the list): the BA dashboard shows those customers
  as red "Payment pending" (home card, customer list filter, billing, customer
  page), although Payment_Status says Paid (user 2026-12-02).
  **Pay now QR in emails** (`app/services/intake/upi.py`): the same `upi://pay` link as the
  dashboards (`UpiQr.tsx`), drawn as an inline PNG (`Mail.inline_images`, `cid:upiqr`) in the
  "registered" mail and both report-due mails; id = `INTAKE_PAY_NOW_UPI_ID` (placeholder
  `lasservices@upi`, same as the frontend's `UPI_ID` -- change both together). No money moves on
  confirmation (the QR is still a placeholder). Never re-enable LAS_Email's own business jobs or
  outbox: its `partner_onboarding` registers customers in iWallet directly with random
  address/bank values.
- **Advisory review (LASA)** (user, 2026-12-09; plan
  `~/.claude/plans/in-the-current-implementation-functional-backus.md`). Every DPR
  report of `ADVISORY_SERVICES` stored since `ADVISORY_REQUIRED_FROM` is reviewed by an
  external advisor (retired banker) before **the customer and the BD** see it; both get
  the report and the opinion together. `app/services/advisory/`, migration `019_advisory_review`, behind
  `ADVISORY_ENABLED` (off = old behaviour). Gate: reason `ADVISORY_REVIEW_PENDING`
  (`store.held_for_review`, fails closed), and `reports.discover` holds the wallet sync
  ("Report ready" + PDF) until the review is RELEASED/WAIVED. The desk runs in the intake
  worker loop: picks the advisor (`matching.py`: hard filters, then expertise/rating/
  turnaround/fee/capacity score; PRIMARY first, an equivalent RESERVE after a decline or
  timeout), mails an anonymised invite from **lasa@integramicro.co.in** (own SMTP login,
  `ADVISORY_SMTP_*`), and after the advisor accepts on our page sends the DPR (read from
  the wallet `F_Doc`) + LAS report PDF + form link. The form is a signed single-use page
  (`app/api/advisory_web.py`, like the lead form); **no mailbox is read** (user chose a
  web form). Accept 4 h, submit 24 h, reminder halfway; max 4 advisors, then
  NEEDS_ATTENTION + `ADVISORY_OPS_EMAIL`. Opinions stored encrypted (key derived from
  `INTAKE_ENCRYPTION_KEY`); the customer/BD view (`/advisory` routes) never carries the
  internal note or, unless `ADVISORY_SHOW_ADVISOR_NAME`, the advisor's name. The panel
  lives in the `advisors` table, edited **only via `scripts/advisors.py`** (validates
  tags against `vocabulary.py`; CSV import/export); ops: `scripts/advisory.py`
  (list/show/reassign/waive/payouts). Open: customer consent text for sharing the DPR,
  how advisors are paid, a person reading lasa@ replies, advisory PDF in the wallet.
- Service prefixes: `/IdentityAccessMgmt` (identity), `/customermgmt` (persons and
  custom field definitions), `/regularWallet` (wallet creation),
  `/walletInfoRetrieval` (all reads).

## Tech stack
- Python 3.10 (the venv, the lock and the Docker image; keep code 3.10-compatible), FastAPI, Uvicorn
- httpx.AsyncClient (one shared client created in app lifespan, not per request)
- Pydantic v2 + pydantic-settings for config from `.env`
- tenacity for retries
- pytest + pytest-asyncio + respx (mock vendor HTTP calls in tests)
- ruff for lint/format

## Project structure
```
app/
  main.py              # app factory, lifespan (create/close httpx client), routers
  core/
    config.py          # Settings (env vars)
    logging.py
    exceptions.py      # VendorError -> HTTPException mapping, exception handlers
  clients/
    vendor_client.py   # low-level HTTP wrapper: auth, timeouts, retries, error parsing
  services/            # business logic per domain; calls vendor_client, reshapes data
  schemas/             # Pydantic models: our API contracts (separate from vendor shapes)
  api/
    deps.py            # dependencies (get client, dashboard auth)
    v1/                # routers, one file per resource
tests/
.env.example
```

## Rules
- Before starting or resuming any CAM report milestone, read
  `docs/CAM_REPORT_SPEC.md` and `PROGRESS.md`.
- Routers stay thin: validate input, call a service, return a schema.
- Never return raw vendor JSON to the dashboard; map it into our schemas.
- Never hardcode secrets or URLs; everything comes from `config.py`.
- All vendor calls go through `vendor_client.py` (the OTP service through
  `otp_client.py`); no httpx calls elsewhere.
- Every endpoint gets a test with the vendor mocked via respx.
- Log every vendor call with method, path, status, and duration. Never log secrets.
  Log `transactionId` and `correlationId` from the response body too.
- **Live vendor calls: standing permission (user, 2026-10-27), with limits.**
  Claude may call the sandbox at `10.10.20.153` (formerly `10.10.11.54`) to
  verify integrations -- including `scripts/sandbox_smoke.py` -- without asking
  each time:
  - **Reads and login:** go ahead. Stop after one failed login and report it;
    repeated failures may lock a real account (lockout policy undocumented).
  - **Writes that create or change records** (registration, wallet, custom
    field updates): test data only, and say exactly what was created.
  - **Sending a real OTP** (SMS or email): ask first, every time (user,
    2026-11-04), and say which number or address.
  - **Anything that moves money** (transfers, payments, top-ups): still ask
    first, every time.
  Never print or commit credentials or tokens; they live in `.env`
  (`VENDOR_SMOKE_*`). Unit tests still mock the vendor with respx; captured
  real responses go in `tests/test_real_vendor_payloads.py` (or the test file
  for that feature).
- Retries: the vendor has no GET endpoints, so "idempotent GETs only" does not apply.
  Retry **only** endpoints under `/walletInfoRetrieval` -- they are POST but are
  read-only and side-effect free. Never retry `/customermgmt`, `/regularWallet`, or
  `/IdentityAccessMgmt` writes; the vendor documents no idempotency key.

## Dependencies
`pyproject.toml` declares version *ranges*; it is not what you install from.
`requirements.txt` (runtime) and `requirements-dev.txt` (runtime + dev) are the
locks: every package pinned to one version, each carrying the sha256 of every
artifact published for that version, so the lock is valid on any platform.
Installing from them is reproducible and pip verifies each download.
**Never hand-edit a lock file** -- regenerate it (see Commands).

To change a dependency: edit the range in `pyproject.toml`, re-lock, commit both.

## Commands
- Set up:
  ```
  python3 -m venv .venv && source .venv/bin/activate
  pip install -r requirements-dev.txt   # or requirements.txt for runtime only
  pip install -e . --no-deps            # the app itself; deps are pinned above
  ```
  `--no-deps` stops pip re-resolving against the ranges in `pyproject.toml`,
  which could pull a version the lock does not name. Add `--require-hashes` to
  the first command in CI to make a tampered or unpinned package a hard error.
- Run: `uvicorn app.main:app --reload`
- Test: `pytest -q`
- Lint: `ruff check . && ruff format .`
- Re-lock (after editing dependencies in `pyproject.toml`):
  ```
  python scripts/lock_dependencies.py
  ```
  By default it reuses the versions installed in the current environment, so
  the lock matches the set the tests are green on. `--fresh` resolves from
  scratch. (`pip-compile --generate-hashes` produces an equivalent file and is
  the more standard tool, but its resolver did not finish in a reasonable time
  against these ranges, so the script is the supported path here.)
- Live vendor smoke test: `python scripts/sandbox_smoke.py` -- see Rules
  for what may be run without asking.

## Frontend (`frontend/`)
React port of the colleague's demo (`LAS — Customer - BD portal.html`). Vite 5,
React 18, TypeScript, Tailwind 3.4 (theme tokens in `src/index.css`), React
Router, TanStack Query. Exact versions pinned in `package.json`; `package-lock.json`
is the lock.
- All network calls go through `src/api/client.ts` to our middleware at `/api/v1`,
  never to the vendor. In dev, Vite proxies `/api` and `/health` to
  `VITE_API_PROXY_TARGET` (default `http://localhost:8000`).
- `src/data/catalog.ts` (services, fees, UPI id) is placeholder data from the demo.
- **Context paths** (for the demo deployment): the backend's `CONTEXT_PATH`
  prefixes every route, `/docs` and `/openapi.json` included (empty = root).
  The UI's `VITE_BASE_PATH` sets Vite `base` and the router `basename`;
  `VITE_API_BASE_PATH` must equal the backend's `CONTEXT_PATH`. Both are
  build-time, so changing one needs a rebuild.
- **Mobile layout** (user, 2026-12-08; the colleague's phone design, `LAS_mobile_ui`): a second
  component tree in `src/mobile/` (own per-component CSS, no Tailwind, no `src/components/ui`),
  sharing `src/api`, `src/auth`, `src/lib` and the URLs. `App.tsx` wraps each route in
  `<Responsive web mobile>`; phones (`max-width: 767px`) get the lazy mobile page, overridable
  with `?layout=mobile|web|auto` (saved in localStorage `las.layout`). Mobile CSS is scoped under
  `.m-app` with `--m-*` tokens, and Tailwind's content globs leave `src/mobile` out. Logic both
  layouts need lives in `src/lib` (`otpFlow`, `reportState`, `serviceProgress`, `payments`,
  `customerFilters`, `feedback`, `serviceDetails`): a feature change goes there, then into both
  trees. No backend = a "Coming soon" badge (`ui/States.tsx` `Soon`).
- Commands (run in `frontend/`): `npm install`, `npm run dev` (port 5173),
  `npm run build` (type-checks first), `npm run typecheck`.
