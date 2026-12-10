"""Application settings. Everything the app needs comes from here or .env."""

from datetime import datetime
from functools import lru_cache
from typing import Literal
from urllib.parse import urlsplit, urlunsplit

from pydantic import BaseModel, Field, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class ServiceDetail(BaseModel):
    """Something the customer must tell us when choosing a service, e.g. the
    bank and project for a DPR Analysis. Stored in its own person custom
    field (`field_id`), one value per customer."""

    key: str = Field(pattern=r"^[a-z][a-z0-9_]*$")
    # Short name, for summaries, error messages and emails ("Bank name").
    label: str
    field_id: str
    max_length: int = Field(default=100, ge=1, le=500)
    # What the form asks (user, 2026-12-01); empty = the label.
    question: str = ""
    # An example inside the empty field, and a line of help under it.
    placeholder: str = ""
    hint: str = ""


class ServiceConfig(BaseModel):
    """One LAS service the dashboard sells. Fees are whole rupees.

    An in-house service is a set of person custom fields named after
    `field_id`; see app/services/service_fields.py. Adding a service = an entry
    here + `python scripts/setup_custom_fields.py --apply`.
    """

    code: str = Field(pattern=r"^[A-Z][A-Z0-9_]*$")
    name: str
    fee: int = Field(ge=0)
    description: str = ""
    # Handled on a partner portal: documents and payment happen there.
    external: bool = False
    portal_url: str | None = None
    # The vendor custom field that records this service on a person. "NA" or
    # empty means not opted. None for portal services, which have no field.
    field_id: str | None = None
    # Asked for when the service is chosen (user, 2026-11-05).
    details: list[ServiceDetail] = Field(default_factory=list)
    # Heading and one line of context above those questions.
    details_title: str = ""
    details_intro: str = ""
    # Produces a report (DPR analysis): the finished report PDF is written
    # back to this person custom field and the service status becomes
    # "Report ready" (user, 2026-11-16). None = no report.
    report_field_id: str | None = None
    # A follow-up to `parent`'s ready report (user, 2026-11-30): offered only
    # once the parent is "Report ready", never in the normal service list.
    # "reanalysis": a revised DPR is analysed again (its own report series).
    # "correction": the LAS team corrects the DPR and delivers it in F_Doc.
    parent: str | None = None
    follow_up: Literal["reanalysis", "correction"] | None = None
    # Repeatable: may be ordered again once done. Each order is a round,
    # counted in this field; the other fields describe the latest round.
    round_field_id: str | None = None

    @property
    def reports(self) -> bool:
        return bool(self.field_id and self.report_field_id)

    @property
    def repeatable(self) -> bool:
        return bool(self.round_field_id)


DEFAULT_SERVICES = [
    ServiceConfig(
        code="DPR_GENERATION",
        name="DPR Generation",
        fee=2000,
        description="We prepare a bank-ready Detailed Project Report for your "
        "loan application.",
        field_id="DPR_Creation",
    ),
    ServiceConfig(
        code="DPR_ANALYSIS",
        name="DPR Analysis",
        fee=1000,
        description="Review your existing Project Report and flag gaps before "
        "you submit it.",
        field_id="DPR_Analysis",
        # Created on the sandbox by the user, 2026-11-16, with this spelling
        # (the other DPR Analysis fields are DPR_Analysis_*).
        report_field_id="DPR_ANALYSIS_Report",
        details_title="About the loan application",
        details_intro="We review the DPR against the lending rules of the bank "
        "you are applying to, so please tell us which bank it is.",
        details=[
            ServiceDetail(
                key="bank_name",
                label="Bank name",
                field_id="BankName",
                question="Please enter the name of the bank you want to apply to",
                placeholder="e.g. State Bank of India",
                hint="Write the bank's full name. We check the DPR against this "
                "bank's loan rules.",
            ),
            ServiceDetail(
                key="project_name",
                label="Project name",
                field_id="Project_Name",
                question="Please enter the name of your project",
                placeholder="e.g. Sri Lakshmi Dairy Farm",
                hint="As written in the DPR, or the name you call your project "
                "or business.",
            ),
        ],
    ),
    ServiceConfig(
        code="GEO_CHECK",
        name="Geo Check",
        fee=500,
        description="Based on location, we analyse whether the loan requirement "
        "is valid.",
        field_id="GeoCheck",
    ),
    ServiceConfig(
        code="VALUE_ADDITION",
        name="Value Addition",
        fee=500,
        description="Verify KYC and credit scores, avail short-term loan "
        "facilities, and lend short-term loans.",
        external=True,
        portal_url="https://if-p2p.com/login",
    ),
    ServiceConfig(
        code="DOC_VERIFICATION",
        name="Doc Verification",
        fee=500,
        description="Validate the third-party quotation.",
        field_id="Doc_Verification",
    ),
    # Follow-ups to a ready DPR Analysis report (user, 2026-11-30). Their
    # iWallet fields are created by the user: F, F_Payment, F_PayMode,
    # F_TxnId, F_Doc, F_Round, and DPR_Reanalysis_Report.
    ServiceConfig(
        code="DPR_REANALYSIS",
        name="DPR Reanalysis",
        fee=1000,
        description="Upload the revised DPR and we analyse it again, with its "
        "own report.",
        field_id="DPR_Reanalysis",
        report_field_id="DPR_Reanalysis_Report",
        round_field_id="DPR_Reanalysis_Round",
        parent="DPR_ANALYSIS",
        follow_up="reanalysis",
    ),
    ServiceConfig(
        code="DPR_CORRECTION",
        name="DPR Correction",
        fee=1500,
        description="Our team corrects the DPR against the report's findings "
        "and sends you the corrected DPR.",
        field_id="DPR_Correction",
        round_field_id="DPR_Correction_Round",
        parent="DPR_ANALYSIS",
        follow_up="correction",
    ),
]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env", env_file_encoding="utf-8", extra="ignore"
    )

    app_name: str = "LAS Dashboard Middleware"
    environment: str = "local"
    log_level: str = "INFO"
    # Path the app is served under, e.g. "/las-api" -> /las-api/api/v1/...,
    # /las-api/health, /las-api/docs. Empty = served at the root. Use this when
    # the reverse proxy forwards the full path; if it strips the prefix, leave
    # this empty and start uvicorn with --root-path instead.
    context_path: str = "/las-api"

    # --- Feature-gated internal DPR agentic preview (no customer-facing access) ---
    dpr_agentic_enabled: bool = False
    dpr_agentic_internal_token: SecretStr | None = None
    # Set during a rotation: both the new (dpr_agentic_internal_token) and
    # this old secret are accepted until every caller is confirmed switched
    # over, then unset this one. Lets the token be rotated without a
    # window where every caller is rejected at once.
    dpr_agentic_internal_token_previous: SecretStr | None = None
    # A failed internal-token attempt is logged and counted per client IP
    # (app/api/v1/dpr_analysis.py); past this many rejections in the
    # window below, further attempts from that IP get 429 without even
    # comparing the token, to blunt an online guessing attempt against a
    # route with no network-level isolation.
    dpr_agentic_internal_token_max_rejections: int = Field(default=10, ge=1)
    dpr_agentic_internal_token_rejection_window_seconds: float = Field(
        default=60.0, gt=0
    )
    dpr_agentic_gemini_api_key: SecretStr | None = None
    dpr_agentic_gemini_model: str = "gemini-2.5-flash"
    # Bounded Gemini reasoning budget for the supported 2.5 family.
    # Controls hidden thinking tokens separately from response size.
    dpr_agentic_thinking_budget: int = Field(default=512, ge=0, le=4096)
    dpr_agentic_thinking_level: str | None = (
        None  # Opt-in for compatible Gemini 3 models
    )
    dpr_agentic_max_output_tokens: int = Field(default=6144, ge=512, le=16384)
    # Gemini rates for DPR_AGENTIC_GEMINI_MODEL, in USD (run_cost.py). Each
    # analysis run stores its cost at the rates set when it ran; the cost is
    # left NULL unless all four are set. Google changes these (gemini-3.8-
    # flash doubles on 2027-01-01), so update them with the model.
    dpr_gemini_price_input_per_mtok_usd: float | None = Field(default=None, ge=0)
    dpr_gemini_price_output_per_mtok_usd: float | None = Field(default=None, ge=0)
    dpr_gemini_price_cached_input_per_mtok_usd: float | None = Field(default=None, ge=0)
    dpr_gemini_price_search_per_1k_usd: float | None = Field(default=None, ge=0)
    # Each run's cost in rupees too (app/clients/fx_client.py): the live
    # USD->INR reference rate from this feed (empty = off), refreshed every
    # REFRESH_HOURS by the DPR worker; if the feed has not answered for
    # MAX_AGE_HOURS, the fixed DPR_USD_TO_INR (unset = no rupee cost).
    dpr_usd_to_inr_source_url: str = ""
    dpr_usd_to_inr_refresh_hours: float = Field(default=24.0, gt=0)
    dpr_usd_to_inr_max_age_hours: float = Field(default=72.0, gt=0)
    dpr_usd_to_inr: float | None = Field(default=None, gt=0)

    # Deterministic Section 9 financial engine (cam_financial_engine.py,
    # sector_feasibility.py) and CAM snapshot build/verify
    # (cam_adapter.py/cam_verification.py). On by default since the
    # 2026-11-05 CAM audit (DPR_CAM_FIXES_AND_COST_AUDIT.md): with it off the
    # CAM report's cost, funding and loan sections stay empty. Set
    # CAM_ENGINE_ENABLED=false to disable; see PROGRESS.md milestone 2b.
    cam_engine_enabled: bool = True
    # CAM report brand colors (Section 2.1): defaults are the original
    # design's own values. A future deployment can rebrand the report
    # without touching app/templates/cam/*.
    cam_brand_color: str = "#1F5E46"
    cam_accent_color: str = "#9A5408"
    # Core LAS-owned Postgres for the DPR job registry, branch status and
    # report artifacts (see app/services/dpr_agentic/jobs.py). Never the
    # vendor's data: Wallet remains the owner of customer/document/payment
    # records. Unset = durable tracking and report storage are disabled for
    # this run; /document-with-analysis still works (ephemeral, as before)
    # but /services/{code}/report always 503s.
    dpr_database_url: SecretStr | None = None
    # The Postgres schema Core's tables live in. UAT/prod share one database
    # with LAS_Email (schema "email"), so Core uses "core" there; "public"
    # (the default) keeps a local database as it was. The connection's
    # search_path becomes "<schema>, public" (extensions such as citext stay in
    # public). See deploy/db/setup.sql.
    db_schema: str = Field(default="public", pattern=r"^[a-z_][a-z0-9_]{0,62}$")
    # Apply migrations/*.sql when the API or the DPR worker starts. Needs a
    # role that owns the tables (the migrations recreate triggers), so UAT and
    # prod set this false, connect as the DML-only app role, and run
    # `python scripts/migrate.py` as the owner role on each deploy.
    db_migrate_on_startup: bool = True
    # The owner role's URL for scripts/migrate.py; unset = dpr_database_url.
    db_migration_url: SecretStr | None = None
    # Symmetric key encrypting a document's bytes at rest in
    # dpr_upload_staging while it waits for scripts/dpr_worker.py. Unset =
    # analysis is never queued; /document-with-analysis still records the
    # Wallet write but returns analysis_status "NOT_QUEUED".
    dpr_staging_encryption_key: SecretStr | None = None
    # Vision/OCR fallback for a scanned document (document_pipeline/vision.py).
    # Off by default: a separate decision from dpr_agentic_enabled, since
    # vision calls cost more per page than text and send page images (not
    # just extracted text) to Gemini. A scanned document still just fails
    # with NEEDSVISIONFALLBACK when this is off.
    dpr_agentic_vision_enabled: bool = False
    # Cap on pages rendered and sent for vision OCR, independent of the
    # ordinary text pipeline's page cap -- a scanned document longer than
    # this is only ever analyzed on its first N pages.
    dpr_agentic_vision_max_pages: int = Field(default=20, ge=1, le=100)
    # Days a document's Gemini-vision OCR text is kept (encrypted, table
    # dpr_ocr_cache, ocr_cache.py) so a re-analysis of the same file reads
    # identical text. 0 = never stored.
    dpr_ocr_cache_ttl_days: int = Field(default=30, ge=0, le=365)
    # Research and Policy agents search the web with Gemini's Google Search
    # grounding (grounding.py): two searches per DPR, billed per query. The
    # brief sent is built by code from non-identifying fields only.
    dpr_agentic_grounding_enabled: bool = True
    # Days a grounded result is reused for the same brief (bank, scheme,
    # sector, state, loan band); 0 = no cache.
    dpr_grounding_cache_ttl_days: int = Field(default=30, ge=0, le=90)
    # The bank a DPR is analysed for when neither the DPR (a verified,
    # consistent statement) nor the dashboard's BankName names one
    # (grounding.resolve_lending_bank). Empty = no default.
    dpr_default_lending_bank: str = "State Bank of India"
    # LiteParse (document_pipeline/liteparse_client.py) is the primary parser
    # for PDFs and images: local text extraction + local OCR (ImageMagick +
    # Tesseract), no network call. Gemini vision above is only the fallback
    # for whatever LiteParse itself can't recover. Needs Node.js,
    # @llamaindex/liteparse, imagemagick and tesseract-ocr on the worker host
    # -- see deploy/README.md. Unset cli_path = resolved from PATH/npx.
    dpr_agentic_liteparse_cli_path: str | None = None
    dpr_agentic_liteparse_ocr_language: str = "en"
    dpr_agentic_liteparse_timeout_seconds: float = Field(default=120.0, gt=0)
    # Below this many stripped characters, a page is still considered
    # unusable even after LiteParse's own OCR pass, and gets a targeted
    # Gemini-vision retry (see scripts/dpr_worker.py).
    dpr_agentic_liteparse_page_min_chars: int = Field(default=50, ge=1)
    # Per-customer cap on new analyses queued in a rolling 24h window, across
    # all their services -- caps Gemini spend from repeated uploads. The
    # Wallet document write is never blocked by this, only queuing analysis
    # of it (analysis_status becomes "RATE_LIMITED" instead of "QUEUED").
    dpr_agentic_daily_submission_limit: int = Field(default=5, ge=1)
    # Upload-time check (dpr_agentic/ownership.py, user 2026-12-01): a DPR is
    # stored and queued only if it is readable, classifies as a DPR, and
    # mentions the customer's registered name; otherwise 409 with a reason.
    # Scanned pages are OCR'd during the upload (needs
    # DPR_AGENTIC_VISION_ENABLED, else a scan is refused as unreadable).
    # Off = the old behaviour (emergency switch only).
    dpr_upload_ownership_check: bool = True
    # How long a DPR analysis usually takes, in minutes (user, 2026-12-02):
    # the dashboard counts down from the run's start (catalog
    # report_eta_minutes + the report's 403 started_at), and the intake mail
    # says "ready in about N minutes". A promise to people, not a timeout.
    dpr_report_eta_minutes: int = Field(default=30, ge=1, le=24 * 60)
    # Hard wall-clock cap on one CAM report's WeasyPrint render
    # (report_store.py), enforced by running it in a subprocess that is
    # killed on timeout -- a hang in WeasyPrint/cairo/pango (observed, not
    # hypothetical -- see PROGRESS.md milestone 5) must never stall the
    # worker process itself; it just becomes pdf_render_status='FAILED'.
    dpr_cam_pdf_render_timeout_seconds: float = Field(default=120.0, gt=0)
    # Start scripts/dpr_worker.py as a child process when the API starts, and
    # stop it with the API (app/services/dpr_agentic/worker_process.py).
    # Needs the same DPR_* settings as the worker; skipped with a warning
    # otherwise. Off = run the worker yourself (or via
    # deploy/las-dpr-worker.service).
    dpr_worker_autostart: bool = False
    # Fakes the vendor's money-moving transfer call (PUT
    # /transfer/systemAccountPayment) so dev/Playwright/local runs can click
    # through the full pay-later flow without real vendor credentials or
    # moving real money -- see app/services/stub_wallet_client.py. The
    # validator below is the hard rail: this can never be true for an
    # environment outside the explicitly allowed dev/test set, whatever a
    # misconfigured .env says.
    vendor_wallet_stub_enabled: bool = False

    @field_validator("dpr_agentic_liteparse_cli_path")
    @classmethod
    def _blank_liteparse_cli_path_means_unset(cls, v: str | None) -> str | None:
        """`DPR_AGENTIC_LITEPARSE_CLI_PATH=` (present, empty) is how .env files
        conventionally spell "unset" -- but an empty string is not None, so
        the liteparse library's own `if self._cli_path is None` auto-detect
        check would be skipped, and it would try to exec the literal string
        "parse" as a command. Treat blank the same as unset."""
        return v if v and v.strip() else None

    @field_validator("dpr_staging_encryption_key", "intake_encryption_key")
    @classmethod
    def _validate_fernet_key(cls, v: SecretStr | None, info) -> SecretStr | None:
        if v is None:
            return v
        from cryptography.fernet import Fernet

        try:
            Fernet(v.get_secret_value().encode())
        except Exception as exc:
            raise ValueError(
                f"{info.field_name} must be a valid Fernet key "
                '(python -c "from cryptography.fernet import Fernet; '
                'print(Fernet.generate_key().decode())")'
            ) from exc
        return v

    # --- Vendor (iWallet) -------------------------------------------------
    # Only one host appears in api_docs/. Sandbox vs production split is
    # UNKNOWN - ask user.
    vendor_base_url: str = "https://10.10.20.153:8080"
    vendor_timeout_seconds: float = 10.0
    vendor_connect_timeout_seconds: float = 5.0
    vendor_max_connections: int = 20

    # The vendor host is an RFC-1918 address and its certificate may be
    # self-signed. UNKNOWN - ask user. Kept True by default so that turning
    # verification off is always a deliberate, visible config change.
    vendor_verify_ssl: bool = True

    # Default program manager used when the dashboard does not send one.
    vendor_program_manager_id: str = "LAS"

    # Super admin, used server-side only, to create customer logins: the IAM
    # add-user call needs Keycloak's manage-users role, which a BD token lacks
    # (verified live 2026-10-27). Never sent to the dashboard. Unset = customer
    # login creation fails with ADMIN_NOT_CONFIGURED.
    vendor_admin_user_id: str | None = None
    vendor_admin_password: SecretStr | None = None

    # --- Outgoing mail (customer login details) ----------------------------
    # Zoho Mail over SMTP. Port 465 = implicit TLS, 587 = STARTTLS; TLS is
    # always verified. For a mailbox with 2-factor sign-in, the password is a
    # Zoho app password. Unset password = no mail is sent (reported, not an
    # error).
    smtp_host: str = "smtp.zoho.in"
    smtp_port: int = 465
    smtp_username: str | None = None  # defaults to mail_from
    smtp_password: SecretStr | None = None
    smtp_timeout_seconds: float = 15.0
    mail_from: str = "las@integramicro.co.in"
    mail_from_name: str = "LAS"
    # Where customers sign in; put in the login-details email.
    dashboard_sign_in_url: str = "https://demo.botaiml.com/las/signin"

    # --- OTP (IBC OTP service; user, 2026-11-04) ---------------------------
    # A separate service from iWallet: `api-key` header, no bearer.
    # POST /ibc/v1/otp/generate {identifier, channel: text|email} returns a
    # `response_code`; POST /ibc/v1/otp/verify {response_code, otp}.
    # Empty base URL or key = OTPs cannot be sent (503 OTP_NOT_CONFIGURED).
    otp_base_url: str = ""
    otp_api_key: SecretStr | None = None
    otp_verify_ssl: bool = False
    otp_timeout_seconds: float = 10.0
    # The one switch for OTP verification (OTP_REQUIRED in .env; restart to
    # apply). True: registering a customer needs a verified mobile and email,
    # and changing an email needs the new one verified. False: no OTP is asked
    # for or checked anywhere, and the dashboard hides the OTP steps (it reads
    # this from GET /api/v1/otp/settings).
    otp_required: bool = True
    # Signs the OTP session and proof tokens we hand the dashboard (we have no
    # database to keep them in). Unset = a random key per process: tokens die
    # on restart. Set it in every deployed environment.
    otp_token_secret: SecretStr | None = None
    otp_length: int = 6
    # Wrong codes allowed per OTP sent; then a new one must be sent.
    otp_max_attempts: int = 3
    # How long an OTP session (send -> verify) lasts. The service's own
    # expiry is undocumented; ours applies on top.
    otp_session_ttl_seconds: int = 600
    # How long a verified mobile/email stays good for the save that uses it.
    otp_proof_ttl_seconds: int = 1800
    # Minimum gap between two OTPs to the same mobile or email.
    otp_resend_cooldown_seconds: int = 30
    # Who the OTP comes from, shown next to the OTP step so the customer knows
    # which SMS / email to look for (user, 2026-12-02). Display only: the OTP
    # service picks the real sender. Empty = not shown.
    otp_sms_sender: str = "TM-INTPDS-S"
    otp_email_sender: str = "noreply.report@integramicro.co.in"

    # --- Customer onboarding (POST /api/v1/bd/customers) -------------------
    # The person's business group (not the IAM groupName) and the tag of the
    # wallet opened for them. One wallet per tag per person.
    vendor_group_id: str = "group1"
    vendor_wallet_tag_id: str = "tag1"
    customer_mobile_country_code: str = "91"
    # IAM groups ('<programManagerId>.enduser' / '.admin'), not the person's
    # groupId above. A customer's login is created in the first; the token's
    # `groupId` claim tells a customer from a BD at sign-in (app/core/roles.py).
    customer_iam_group_name: str = "LAS.enduser"
    bd_iam_group_name: str = "LAS.admin"
    # Length of the temporary password generated for a new customer login.
    # The vendor's password policy is undocumented.
    customer_password_length: int = Field(default=12, ge=6, le=64)
    # Digits only (user, 2026-12-01), so it is easy to type on a phone. False
    # = mixed upper, lower, digit and symbol, for a stricter Keycloak policy.
    customer_password_numeric: bool = True
    # The vendor requires a settlement account on every person. Until the
    # dashboard collects a real one, every customer gets this placeholder
    # (user, 2026-10-27). Replace before production.
    default_settlement_account_no: str = "1234567890"
    default_settlement_ifsc_code: str = "ICIC0001010"

    # --- Opting, payment, documents (user, 2026-10-27) -----------------------
    # Values written to the person's custom fields; registration writes "NA"
    # everywhere. Each in-house service has its own fields (see
    # app/services/service_fields.py); the three customer-level ones are a
    # summary recomputed on every write.
    #
    # Service lifecycle, in the service's own field (e.g. GeoCheck):
    # A customer's own request, waiting for their BD (user, 2026-10-28).
    service_requested_value: str = "Awaiting BD"
    service_opted_value: str = "Opted"
    service_docs_uploaded_value: str = "Docs uploaded"
    service_approved_value: str = "Approved"
    service_rejected_value: str = "Rejected"
    service_report_ready_value: str = "Report ready"
    # DPR Correction: the corrected DPR is in its F_Doc.
    service_delivered_value: str = "Delivered"
    # Payment, per service (<field>_Payment) and summarised in Payment_Status.
    payment_status_paid: str = "Paid"
    # Written before a pay-later transfer, so a second payment is refused
    # while the first one's outcome is unknown.
    payment_status_processing: str = "Processing"
    payment_mode_pay_now: str = "Pay now"
    payment_mode_pay_later: str = "Pay later"
    # A customer's own request to pay the joining fee now and the services
    # later, while it waits for the BA (user, 2026-12-01). Once paid, those
    # services read Pay later.
    payment_mode_joining_now: str = "Joining fee now"
    # Payment_Mode when a customer's services were paid in different ways.
    payment_mode_mixed: str = "Mixed"
    # A customer's own Pay later always needs their BD to authorize (stand
    # guarantor). Their Pay now does not -- but while the QR is a placeholder
    # nothing proves they paid, so until the real QR is integrated their BD
    # confirms receipt. Set False once a real payment confirmation exists.
    customer_pay_now_needs_confirmation: bool = True
    doc_status_uploaded: str = "Uploaded"
    doc_status_partial: str = "Partially uploaded"

    # Pay later moves the amount from the pool (a system account) to the main
    # account wallet: PUT /transfer/systemAccountPayment.
    vendor_pool_transfer_type_id: str = "pool_to_main"
    # Empty in the user's sample: the transfer type names the pool account.
    vendor_pool_debit_from: str = ""
    vendor_main_account_id: str = "IntegraMain"
    vendor_main_account_tag_id: str = "tag1"
    vendor_main_account_group_id: str = "group1"

    # Geolocation headers are mandatory on every vendor call. Whether the
    # dashboard supplies real end-user coordinates is UNKNOWN - ask user;
    # until then these are sent as a fallback.
    default_geo_latitude: str = "12.97"
    default_geo_longitude: str = "77.59"

    # Retries apply only to read-only /walletInfoRetrieval paths (see
    # VendorClient). The vendor documents no idempotency key, so writes are
    # never retried.
    vendor_retry_attempts: int = 3
    vendor_retry_backoff_seconds: float = 0.2

    # --- LAS services ------------------------------------------------------
    # The catalogue and its fees are ours, not the vendor's. Override with a
    # JSON list in the SERVICES env var.
    services: list[ServiceConfig] = Field(
        default_factory=lambda: [s.model_copy() for s in DEFAULT_SERVICES]
    )
    joining_fee: int = 250
    # Pricing (user, 2026-11-30). Fees above are before tax. GST is added to
    # every fee (joining fee included); Pay now gets a discount on the fee
    # before GST is worked out, Pay later pays the full amount. Each line is
    # rounded to whole rupees (half up). See app/services/pricing.py.
    gst_percent: float = Field(default=18, ge=0, le=100)
    gst_label: str = "GST"
    pay_now_discount_percent: float = Field(default=10, ge=0, le=100)
    # Whether the Pay now discount also applies to the one-time joining fee.
    pay_now_discount_on_joining_fee: bool = False
    # The LAS team's key for uploading a corrected DPR (DPR Correction):
    # PUT /internal/v1/dpr-corrections/{person_id}/deliverable. None = that
    # route is off; scripts/deliver_dpr_correction.py works without it.
    dpr_correction_api_key: SecretStr | None = None
    # Who verifies the borrower's documents (KYC, land records, credit
    # bureau) and under which of our services. The DPR analysis never does;
    # every CAM says so, with this provider, service and its fee.
    document_verification_provider: str = "IFPL"
    document_verification_service_code: str = "VALUE_ADDITION"
    # The vendor quotation is not IFPL's: our own service validates it.
    quotation_verification_service_code: str = "DOC_VERIFICATION"
    # The review asks for the corrected DPR within this many days.
    cam_re_review_days: int = 7

    # Documents are stored base64-encoded in the service's custom field (user
    # spec, 2026-10-27). The vendor's real limit on a field value is UNKNOWN -
    # ask user; this is our own cap. Base64 adds a third on top.
    # 15 MB (user, 2026-12-01; was 2 MB, then 5 MB). Documents still live in
    # vendor custom fields and every customer-list call returns them, so large
    # files make those calls heavy: move them to object storage (documents.py).
    document_max_bytes: int = 15 * 1024 * 1024
    document_allowed_types: list[str] = Field(
        default_factory=lambda: ["application/pdf", "image/jpeg", "image/png"]
    )

    # --- Email intake (LAS_Email -> us) -----------------------------------
    # LAS_Email is a separate service that only reads the mailbox and extracts
    # what a BD's email says; it pushes one event per email to
    # POST /internal/v1/intake/events and we own everything after that
    # (user decision, 2026-11-16). Off = the route 404s.
    intake_enabled: bool = False
    # Shared secret LAS_Email sends as X-Intake-Key. `_previous` is accepted
    # too during a rotation, then unset.
    intake_api_key: SecretStr | None = None
    intake_api_key_previous: SecretStr | None = None
    # Events and attachments are stored in the Core LAS Postgres
    # (dpr_database_url), encrypted with this Fernet key: they carry customer
    # PII and documents. Unset = the route 503s.
    intake_encryption_key: SecretStr | None = None
    # One request = one email. Attachments arrive base64-encoded inside the
    # JSON (no multipart dependency), and LAS_Email only includes the bytes of
    # files we can store (document_max_bytes / document_allowed_types).
    # Room for a few documents at DOCUMENT_MAX_BYTES each once base64-encoded
    # (LAS_Email caps an event's attachments at 45 MB raw).
    intake_max_request_bytes: int = Field(default=64 * 1024 * 1024, ge=1024)
    # LAS_Email walks at most 25 attachments per mail (attachment_max_count).
    intake_max_attachments: int = Field(default=25, ge=0, le=50)
    # Sender address (lower-case) -> BD id (= broker id). Only these senders'
    # mail is acted on; anything else is ignored without a reply.
    intake_bd_senders: dict[str, str] = Field(default_factory=dict)
    # The account the intake worker signs in as: a background job has no
    # dashboard user's token, and every vendor call (even the super-admin
    # sign-in) needs one. Must be a BD account (group LAS.admin).
    intake_vendor_user_id: str | None = None
    intake_vendor_password: SecretStr | None = None
    # Sent as X-Original-Forwarded-For on the worker's vendor calls (there is
    # no end user's IP); the gateway 429s without it.
    intake_client_ip: str = "127.0.0.1"
    # The background loop that acts on stored events (app/services/intake/).
    # Off = events are stored but nothing happens until it is turned on.
    intake_worker_enabled: bool = True
    # How often the worker looks for new events and due reminders.
    intake_poll_seconds: float = Field(default=10.0, gt=0)
    intake_max_customers_per_mail: int = Field(default=10, ge=1, le=50)
    # Asking the BD for missing details: one reminder, then the case expires.
    intake_info_reminder_hours: float = Field(default=24.0, gt=0)
    intake_info_expiry_hours: float = Field(default=72.0, gt=0)
    # The UPI id the Pay now QR in emails pays (app/services/intake/upi.py).
    # Same placeholder as the frontend's UPI_ID (src/data/catalog.ts): replace
    # both before production. None / empty = no QR in emails.
    intake_pay_now_upi_id: str | None = "lasservices@upi"
    # Which service an emailed attachment belongs to, by LAS_Email's document
    # class. With a single chosen service every attachment goes to it.
    intake_doc_class_service_map: dict[str, str] = Field(
        default_factory=lambda: {"DPR": "DPR_ANALYSIS", "QUOTATION": "DOC_VERIFICATION"}
    )
    # Services whose emailed document also gets its DPR analysis queued, as a
    # dashboard upload with analysis does (needs DPR_AGENTIC_ENABLED).
    intake_analyse_services: list[str] = Field(default_factory=lambda: ["DPR_ANALYSIS"])
    # Finished DPR reports younger than this are written back to the wallet
    # ("Report ready" + the PDF) and the BD is emailed, once per version.
    # Older reports (from before the feature) are left alone.
    intake_report_sync_lookback_hours: float = Field(default=72.0, gt=0)
    # How to reach the LAS Admin, added to the "you are not a registered BD"
    # reply if set (e.g. an email address or phone number).
    intake_admin_contact: str | None = None
    # The lead-capture reply ("not a registered BD") links to a details form
    # served by this app. The link needs the address the sender can reach us on
    # (e.g. https://las.example.com; the context path is added) and
    # INTAKE_ENCRYPTION_KEY to sign it. Unset = no button: the sender is asked
    # to reply with state, district and mobile.
    intake_public_base_url: str | None = None
    intake_lead_link_hours: float = Field(default=168.0, gt=0)
    # Submitted lead details are emailed here (the LAS Admin).
    intake_lead_notify_email: str | None = None

    # --- Feedback & grievance (customer dashboard; user, 2026-12-02) --------
    # Grievances are emailed here to be acted on. Unset = still stored, no
    # mail (a warning is logged).
    support_center_email: str | None = None
    # Resolve-by time per priority, in hours from submission.
    grievance_sla_hours_urgent: float = Field(default=4.0, gt=0)
    grievance_sla_hours_high: float = Field(default=24.0, gt=0)
    grievance_sla_hours_normal: float = Field(default=72.0, gt=0)
    # One optional attachment (PDF/PNG/JPG) per submission.
    feedback_attachment_max_bytes: int = Field(default=5 * 1024 * 1024, gt=0)
    # Submissions (feedback + grievances) one customer may make per day.
    feedback_daily_limit: int = Field(default=10, gt=0)

    # --- Advisory review (LASA; user, 2026-12-09) ---------------------------
    # Every DPR analysis report is reviewed by an external advisor (a retired
    # banker) before the customer or the BA sees it; both get the report and
    # the advisory opinion together (app/services/advisory/). Off = reports
    # are released as soon as they are stored, as before.
    advisory_enabled: bool = False
    # Reports stored before this moment are not held for review (they were
    # released already). Required when advisory_enabled. ISO 8601 with a
    # time zone, e.g. 2026-12-15T00:00:00+05:30.
    advisory_required_from: datetime | None = None
    # Services whose reports are reviewed.
    advisory_services: list[str] = Field(
        default_factory=lambda: ["DPR_ANALYSIS", "DPR_REANALYSIS"]
    )
    # The advisory mailbox (Zoho). Same SMTP host/port as smtp_*; its own
    # login. No password = no advisor mail is sent (reviews wait, ops alerted
    # in the log).
    advisory_mail_from: str = "lasa@integramicro.co.in"
    advisory_mail_from_name: str = "LAS Advisory"
    advisory_smtp_username: str | None = None  # defaults to advisory_mail_from
    advisory_smtp_password: SecretStr | None = None
    # How long an advisor has to accept an invitation, then to submit the
    # form once accepted; a reminder goes at this fraction of the latter.
    advisory_accept_hours: float = Field(default=4.0, gt=0)
    advisory_submit_hours: float = Field(default=24.0, gt=0)
    advisory_reminder_at_fraction: float = Field(default=0.5, gt=0, lt=1)
    # What the customer is told the expert review adds to the analysis time.
    advisory_eta_hours: float = Field(default=48.0, gt=0)
    # Advisors asked for one report before ops take over (primary + reserves).
    advisory_max_attempts: int = Field(default=4, ge=1, le=20)
    # Advisors charging more than this per review are never chosen. None = no cap.
    advisory_max_fee_inr: float | None = Field(default=None, ge=0)
    # Weights of the selection score (app/services/advisory/matching.py).
    advisory_score_weights: dict[str, float] = Field(
        default_factory=lambda: {
            "expertise": 35.0,
            "rating": 25.0,
            "turnaround": 20.0,
            "fee": 10.0,
            "capacity": 10.0,
        }
    )
    # The DPR is attached to the advisor's mail up to this size, else only
    # linked (the LAS report PDF is always attached).
    advisory_attach_max_bytes: int = Field(default=10 * 1024 * 1024, ge=0)
    # Reviews no advisor could take, and opinions saying the analysis is
    # wrong, are emailed here. None = logged only.
    advisory_ops_email: str | None = None
    # Show the advisor's name to the customer and BA. Off = "an LAS Expert
    # Panel banker, ex-<bank>, <n> years".
    advisory_show_advisor_name: bool = False
    # Lifetime of the links in advisor mails. The assignment's state is the
    # real gate; this only bounds a leaked link.
    advisory_link_hours: float = Field(default=96.0, gt=0)

    @field_validator(
        "advisory_max_fee_inr",
        "advisory_smtp_username",
        "advisory_ops_email",
        "advisory_required_from",
        mode="before",
    )
    @classmethod
    def _blank_advisory_means_unset(cls, v: object) -> object:
        """`ADVISORY_MAX_FEE_INR=` (present, empty) is how .env.example spells
        "unset"; without this an empty string fails float parsing at startup."""
        return None if isinstance(v, str) and not v.strip() else v

    @property
    def report_eta_minutes(self) -> int:
        """What the dashboard counts down and the mails promise: the analysis
        plus, when advisors review it, the expert review."""
        extra = int(self.advisory_eta_hours * 60) if self.advisory_enabled else 0
        return self.dpr_report_eta_minutes + extra

    @field_validator("intake_bd_senders")
    @classmethod
    def _lower_case_senders(cls, v: dict[str, str]) -> dict[str, str]:
        return {k.strip().lower(): str(bd).strip() for k, bd in v.items()}

    @field_validator("context_path")
    @classmethod
    def _normalise_context_path(cls, v: str) -> str:
        """Leading slash, no trailing one: "las-api/" -> "/las-api"; "/" -> ""."""
        v = v.strip().strip("/")
        return f"/{v}" if v else ""

    @field_validator("vendor_base_url", "otp_base_url")
    @classmethod
    def _normalise_base_url(cls, v: str) -> str:
        """Drop a trailing slash, and a trailing dot on the host.

        `https://10.10.20.153.:8080` (as the host has been written) does not
        resolve: an IP literal cannot end in a dot. Fails with "Name or service
        not known", which surfaces only as "Vendor is unreachable".
        """
        parts = urlsplit(v.rstrip("/"))
        host = parts.hostname or ""
        if host.endswith("."):
            netloc = parts.netloc.replace(host, host.rstrip("."), 1)
            parts = parts._replace(netloc=netloc)
        return urlunsplit(parts)

    @model_validator(mode="after")
    def _advisory_needs_a_start(self) -> "Settings":
        if self.advisory_enabled:
            if self.advisory_required_from is None:
                raise ValueError(
                    "advisory_enabled needs advisory_required_from: reports "
                    "stored before it were released already and must not be "
                    "locked again."
                )
            if self.advisory_required_from.tzinfo is None:
                raise ValueError("advisory_required_from needs a time zone")
        return self

    @model_validator(mode="after")
    def _wallet_stub_only_outside_production(self) -> "Settings":
        if self.vendor_wallet_stub_enabled and self.environment not in {
            "local",
            "dev",
            "test",
        }:
            raise ValueError(
                "vendor_wallet_stub_enabled is only allowed with "
                f"environment in {{local, dev, test}}, not {self.environment!r} "
                "-- it fakes a successful money transfer and must never run "
                "against a real deployment."
            )
        return self


@lru_cache
def get_settings() -> Settings:
    return Settings()
