"""DPR Correction for the LAS team: list the paid corrections waiting for a
corrected DPR, or deliver one (app/services/corrections.py).

    python scripts/deliver_dpr_correction.py --list [--bd 97315 ...]
    python scripts/deliver_dpr_correction.py PERSON_ID path/to/corrected.pdf

--list checks the customers of every BD in INTAKE_BD_SENDERS, or of the BDs
given with --bd. Delivering writes the file to the customer's
DPR_Correction_Doc field in iWallet (PDF, JPEG or PNG, within the usual
document size), marks the round "Delivered", and emails the customer and
their BD (best effort). Signs in to iWallet as INTAKE_VENDOR_USER_ID; the
same as PUT /internal/v1/dpr-corrections/{person_id}/deliverable.
"""

import argparse
import asyncio
import mimetypes
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.clients.vendor_client import VendorClient  # noqa: E402
from app.core.config import get_settings  # noqa: E402
from app.core.exceptions import VendorError  # noqa: E402
from app.main import build_http_client  # noqa: E402
from app.services.bd import CustomerNotFoundError  # noqa: E402
from app.services.corrections import CorrectionDesk  # noqa: E402
from app.services.documents import StoredFile  # noqa: E402
from app.services.enrolment import DocumentNotAllowedError  # noqa: E402
from app.services.intake.vendor_session import IntakeNotConfiguredError  # noqa: E402
from app.services.mailer import Mailer  # noqa: E402


async def run(args) -> int:
    settings = get_settings()
    engine = None
    if settings.dpr_database_url is not None:
        from app.services.dpr_agentic.jobs import engine_for

        engine = engine_for(
            settings.dpr_database_url.get_secret_value(), settings.db_schema
        )
    async with build_http_client(settings) as http:
        desk = CorrectionDesk(
            VendorClient(http, settings), settings, Mailer(settings), dues_engine=engine
        )
        try:
            if args.list:
                bds = args.bd or sorted(set(settings.intake_bd_senders.values()))
                if not bds:
                    sys.exit("deliver: give --bd, or set INTAKE_BD_SENDERS")
                waiting = await desk.waiting(bds)
                if not waiting:
                    print("No corrections waiting.")
                for w in waiting:
                    print(f"customer {w.person_id}  {w.name or '-'}  BD {w.broker_id}")
                return 0

            content_type = mimetypes.guess_type(args.file.name)[0]
            if content_type not in settings.document_allowed_types:
                sys.exit(
                    f"deliver: {args.file.name} must be one of "
                    + ", ".join(settings.document_allowed_types)
                )
            data = args.file.read_bytes()
            if not data or len(data) > settings.document_max_bytes:
                sys.exit(
                    "deliver: the file is empty or over "
                    f"{settings.document_max_bytes} bytes"
                )
            file = StoredFile(name=args.file.name, content_type=content_type, data=data)
            view, sent = await desk.deliver(args.person_id, file)
            print(
                f"customer {args.person_id}: round {view.round} {view.status}; "
                f"{sent} email(s) sent"
            )
            return 0
        except (CustomerNotFoundError, DocumentNotAllowedError) as exc:
            sys.exit(f"deliver: {exc or 'customer not found'}")
        except IntakeNotConfiguredError as exc:
            sys.exit(f"deliver: {exc}")
        except VendorError as exc:
            sys.exit(f"deliver: iWallet refused ({exc.http_status} {exc.error_code})")
        finally:
            if engine is not None:
                engine.dispose()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--list", action="store_true", help="corrections waiting")
    parser.add_argument("--bd", action="append", help="a BD id to check (repeatable)")
    parser.add_argument("person_id", nargs="?")
    parser.add_argument("file", nargs="?", type=Path)
    args = parser.parse_args()
    if not args.list and (args.person_id is None or args.file is None):
        parser.error("give PERSON_ID and FILE, or --list")
    return asyncio.run(run(args))


if __name__ == "__main__":
    sys.exit(main())
