"""Seed one finished DPR Analysis report into a LOCAL database, for demos.

Pairs with scripts/fake_vendor.py, whose customer 9000000011 (BD 97315) has
DPR Analysis at "Report ready", paid by Pay now (so the report is not locked).
Runs the real analysis pipeline with the Tikamgarh fake LLM from
scripts/build_tikamgarh_fixture.py: no Gemini call, no vendor call. The CAM
PDF is rendered if WeasyPrint is installed.

    DPR_DATABASE_URL=postgresql+psycopg://las_local:las_local@localhost:5432/las_local \
      DB_SCHEMA=public python scripts/seed_fake_dpr_report.py

Refuses any database host other than localhost. Safe to run twice: a second
run sees the completed report and stops.
"""

from __future__ import annotations

import asyncio
import hashlib
import importlib.util
import sys
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.core.config import Settings  # noqa: E402
from app.services.dpr_agentic.branch_status import (  # noqa: E402
    init_branches,
    mark_report_completed,
    mark_wallet_stored,
)
from app.services.dpr_agentic.jobs import (  # noqa: E402
    claim,
    finish,
    latest_run_for,
    submit,
)
from app.services.dpr_agentic.migrate import core_engine  # noqa: E402
from app.services.dpr_agentic.orchestrator import analyze  # noqa: E402
from app.services.dpr_agentic.report_store import store_report  # noqa: E402
from app.services.dpr_agentic.schemas import AgentOutput, AnalysisInput  # noqa: E402

PERSON_ID = "9000000011"
CODE = "DPR_ANALYSIS"

_spec = importlib.util.spec_from_file_location(
    "build_tikamgarh_fixture", ROOT / "scripts" / "build_tikamgarh_fixture.py"
)
_fixture = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_fixture)


class FakeLLM:
    """The Tikamgarh golden figures and findings. Unlike the fixture's own
    fake, it does not match prompts by exact text (the prompts have moved
    on): the document agent gets the missing-quotation finding, every
    agent a capacity finding (consolidation merges them)."""

    async def extract(self, prompt: str, context: dict):
        return _fixture.TIKAMGARH_FINANCIALS

    async def generate(self, prompt: str, context: dict) -> AgentOutput:
        findings = [_fixture.CAPACITY_FINDING]
        if "normaliz" in prompt.lower():
            findings.append(_fixture.MISSING_QUOTATION_FINDING)
        return AgentOutput(summary="Reviewed.", findings=findings)


async def main() -> None:
    settings = Settings()
    if settings.dpr_database_url is None:
        sys.exit("Set DPR_DATABASE_URL to the local database.")
    host = urlsplit(settings.dpr_database_url.get_secret_value()).hostname
    if host not in {"localhost", "127.0.0.1"}:
        sys.exit(f"Refusing to seed fake data into {host}: localhost only.")

    engine = core_engine(settings, migrate=True)
    ref = f"wallet-person-custom-field:{PERSON_ID}:{CODE}"
    existing = latest_run_for(engine, ref)
    if existing and existing["status"] == "COMPLETED":
        print(f"Already seeded (run {existing['run_id']}).")
        return

    sha = hashlib.sha256(f"fake-dpr-{PERSON_ID}".encode()).hexdigest()
    result = await analyze(
        AnalysisInput(
            service_request_id=f"{PERSON_ID}:{CODE}",
            wallet_document_id=ref,
            document_sha256=sha,
            pages=[{"page": 1, "text": "Simulated DPR: AS-930 combine harvester."}],
        ),
        FakeLLM(),
        cam_engine_enabled=True,
    )

    run_id, _ = submit(
        engine,
        service_request_id=f"{PERSON_ID}:{CODE}",
        document_sha256=sha,
        source_reference=ref,
    )
    init_branches(engine, run_id)
    token = claim(engine, run_id)
    version = store_report(engine, run_id, result)
    mark_wallet_stored(engine, run_id, ref)
    mark_report_completed(engine, run_id, run_id)
    finish(engine, run_id, token, success=True, artifact_ref=run_id)
    print(f"Seeded report v{version} for {PERSON_ID} (run {run_id}).")


if __name__ == "__main__":
    asyncio.run(main())
