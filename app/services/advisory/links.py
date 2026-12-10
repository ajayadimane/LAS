"""The signed links in advisor mails: one token per assignment, used for the
invitation page (/advisory/invite/...) and the form (/advisory/form/...).

The token only names the assignment (its random `token_id`); what the link
may do is decided by the assignment's state in the database, so a link of a
declined, lapsed or withdrawn assignment does nothing.
"""

from app.core.config import Settings
from app.core.signed_tokens import sign, unsign
from app.services.advisory.store import link_secret

TOKEN_TYPE = "advisory"  # noqa: S105 -- a token discriminator, not a credential


def make_token(settings: Settings, token_id: str) -> str:
    return sign(
        {"tid": token_id},
        link_secret(settings),
        TOKEN_TYPE,
        int(settings.advisory_link_hours * 3600),
    )


def url(settings: Settings, token: str, page: str) -> str | None:
    """`page`: "invite" or "form". None without INTAKE_PUBLIC_BASE_URL."""
    if not settings.intake_public_base_url:
        return None
    base = settings.intake_public_base_url.rstrip("/")
    return f"{base}{settings.context_path}/advisory/{page}/{token}"


def read_token(settings: Settings, token: str) -> str | None:
    """The assignment's token_id, or None if the link is forged or expired."""
    try:
        secret = link_secret(settings)
    except RuntimeError:
        return None
    claims = unsign(token, secret, TOKEN_TYPE)
    tid = claims.get("tid") if claims else None
    return tid if isinstance(tid, str) and tid else None
