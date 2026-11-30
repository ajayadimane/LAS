"""DPR Correction for the LAS team: list the orders waiting for a corrected
DPR, or deliver one (app/services/sub_services.py).

    python scripts/deliver_dpr_correction.py --list
    python scripts/deliver_dpr_correction.py ORDER_ID path/to/corrected.pdf

Delivering stores the file, marks the order done, and emails the customer
and their BD (best effort). Uses DPR_DATABASE_URL and the SMTP settings from
.env. The same as PUT /internal/v1/dpr-corrections/{order_id}/deliverable.
"""

import argparse
import asyncio
import mimetypes
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from sqlalchemy import text  # noqa: E402

from app.api.v1.dpr_corrections import CORRECTED_DPR_TYPES  # noqa: E402
from app.core.config import get_settings  # noqa: E402
from app.services.documents import StoredFile  # noqa: E402
from app.services.dpr_agentic.jobs import engine_for  # noqa: E402
from app.services.mailer import Mailer  # noqa: E402
from app.services.sub_services import (  # noqa: E402
    OrderNotFoundError,
    OrderNotReadyError,
    deliver_correction,
    send_correction_ready,
)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--list", action="store_true", help="orders waiting")
    parser.add_argument("order_id", nargs="?", type=int)
    parser.add_argument("file", nargs="?", type=Path)
    args = parser.parse_args()

    settings = get_settings()
    if settings.dpr_database_url is None:
        sys.exit("deliver: set DPR_DATABASE_URL")
    engine = engine_for(
        settings.dpr_database_url.get_secret_value(), settings.db_schema
    )
    try:
        if args.list:
            with engine.connect() as conn:
                codes = [
                    s.code for s in settings.sub_services if s.kind == "correction"
                ]
                rows = conn.execute(
                    text(
                        "SELECT order_id, person_id, broker_id, pay_mode, created_at "
                        "FROM dpr_sub_service_orders WHERE code = ANY(:codes) "
                        "AND status = 'IN_PROGRESS' ORDER BY created_at"
                    ),
                    {"codes": codes},
                ).all()
            if not rows:
                print("No corrections waiting.")
            for r in rows:
                print(
                    f"order {r[0]}  customer {r[1]}  BD {r[2]}  {r[3]}  "
                    f"since {r[4]:%Y-%m-%d %H:%M}"
                )
            return 0

        if args.order_id is None or args.file is None:
            parser.error("give ORDER_ID and FILE, or --list")
        content_type = mimetypes.guess_type(args.file.name)[0]
        if content_type not in CORRECTED_DPR_TYPES:
            sys.exit(f"deliver: {args.file.name} must be a PDF or a Word (.docx) file")
        data = args.file.read_bytes()
        if not data or len(data) > settings.dpr_correction_max_bytes:
            sys.exit(
                "deliver: the file is empty or over "
                f"{settings.dpr_correction_max_bytes} bytes"
            )
        try:
            order = deliver_correction(
                engine,
                args.order_id,
                StoredFile(name=args.file.name, content_type=content_type, data=data),
            )
        except (OrderNotFoundError, OrderNotReadyError) as exc:
            sys.exit(f"deliver: {exc}")
        sent = asyncio.run(send_correction_ready(Mailer(settings), settings, order))
        print(f"order {order.order_id} delivered; {sent} email(s) sent")
        return 0
    finally:
        engine.dispose()


if __name__ == "__main__":
    sys.exit(main())
