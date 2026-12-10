"""Upload-time check that a DPR is the customer's own (user, 2026-12-01).

Before a DPR is stored in the wallet or queued for analysis, it must (1) be
readable, (2) classify as a DPR, and (3) mention the customer's registered
name (first + last name from iWallet). Otherwise the upload is refused with a
reason the BD or customer can act on (`DprNotAcceptedError`, 409).

The name rule is deliberately "name only" (user's choice): a matching mobile
number or address is not enough. Known cost: a DPR written only in a firm's
name, or with the name only in a regional script, is refused.

A name mismatch on a dashboard upload is not final (user, 2026-12-10): a
customer who paid now (or settled a Pay later) may confirm they want this DPR
analysed anyway (`allow_name_mismatch`); the caller decides who may, and the
run records it. Unreadable / not-a-DPR refusals are always final.

Reading reuses document_input.prepare_document() -- the same parse, targeted
Gemini-vision OCR and classification the worker runs -- with the worker's OCR
cache, so a scanned DPR is OCR'd once, here, and the worker reuses the text.
"""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass

from app.core.logging import get_logger
from app.services.enrolment import DprCheckUnavailableError, DprNotAcceptedError

logger = get_logger(__name__)

# Titles dropped from the registered name before matching.
_TITLES = {"mr", "mrs", "ms", "miss", "smt", "shri", "sri", "shree", "dr"}
# A name word this long or longer may differ by one letter (OCR misreads).
_FUZZY_MIN_LEN = 6
# Words allowed between first and last name ("Ramesh Babu Kumar").
_MAX_MIDDLE_WORDS = 2
# A first name alone (no last name registered) must be at least this long.
_FIRST_NAME_ONLY_MIN_LEN = 3

_NOT_SET = {"", "na", "n a", "none", "null"}

# Readable labels for the classifier's document classes, for the message.
_CLASS_LABELS = {
    "PAN": "a PAN card",
    "AADHAAR": "an Aadhaar card",
    "UDYAM": "an Udyam registration",
    "LAND_RECORD": "a land record",
    "QUOTATION": "a quotation",
    "BANK_STATEMENT": "a bank statement",
    "PAYMENT_PROOF": "a payment receipt",
    "CONSENT_FORM": "a consent form",
    "BATCH_SHEET": "a spreadsheet",
}


# A break token: the middle-name gap never crosses a comma, bracket, "and",
# or S/o-D/o-W/o ("Ramesh S/o Kumar" is Kumar's son). Line breaks are not
# breaks: table cells wrap names. "Kumar, Ramesh" is the one comma allowed.
_BREAK = "|"
_BREAK_RE = re.compile(r"\b[sdwc]\s*/\s*o\b|[,;:()\[\]&|]", re.IGNORECASE)
_NOT_MIDDLE = {
    "and",
    "or",
    "of",
    "the",
    "for",
    "to",
    "by",
    "with",
    "son",
    "daughter",
    "wife",
    "late",
}


def document_words(text: str) -> list[str]:
    """The DPR's words, with _BREAK where a name cannot continue."""
    text = _BREAK_RE.sub(f" {_BREAK} ", unicodedata.normalize("NFKC", text or ""))
    return [
        w for chunk in text.split(_BREAK) for w in normalize(chunk).split() + [_BREAK]
    ][:-1]


def normalize(text: str) -> str:
    """NFKC, casefold, every non-letter/digit run -> one space."""
    text = unicodedata.normalize("NFKC", text or "").casefold()
    return " ".join(re.sub(r"[\W_]+", " ", text).split())


def _name_words(value: str | None) -> list[str]:
    words = normalize(value or "")
    if words in _NOT_SET:
        return []
    return [w for w in words.split() if w not in _TITLES]


def _close(word: str, target: str) -> bool:
    """`word` (from the DPR) is the name word `target`.

    A one-letter target is an initial and matches any word starting with it.
    A long target tolerates one edit (insert, delete or substitute)."""
    if len(target) == 1:
        return word.startswith(target)
    if word == target:
        return True
    if len(target) < _FUZZY_MIN_LEN or abs(len(word) - len(target)) > 1:
        return False
    return _edit_distance_at_most_one(word, target)


def _edit_distance_at_most_one(a: str, b: str) -> bool:
    if len(a) > len(b):
        a, b = b, a
    i = j = 0
    edits = 0
    while i < len(a) and j < len(b):
        if a[i] == b[j]:
            i += 1
            j += 1
            continue
        edits += 1
        if edits > 1:
            return False
        if len(a) == len(b):
            i += 1
        j += 1
    return edits + (len(b) - j) + (len(a) - i) <= 1


def _initial_of(word: str, target: str) -> bool:
    """`word` is the single-letter initial of the name word `target`."""
    return len(word) == 1 and len(target) > 1 and target.startswith(word)


@dataclass(frozen=True)
class NameMatch:
    found: bool
    # Which form matched (for logs; never the name itself).
    variant: str | None = None


def _seq_match(
    words: list[str], i: int, first: list[str], last: list[str]
) -> str | None:
    """Does the registered name start at words[i]? Returns the variant.

    Order "first [up to 2 middle words] last" or "last first". A side may be
    written as its initial ("r kumar", "ramesh k"), but at least one name word
    of two letters or more must appear in full -- "k b" alone never matches."""

    def match_part(pos: int, part: list[str]) -> tuple[int, bool, bool] | None:
        """(end index, used an initial, matched a full word >= 2 letters)."""
        initial = full = False
        for k, target in enumerate(part):
            if pos + k >= len(words):
                return None
            w = words[pos + k]
            if _close(w, target):
                full = full or len(target) > 1
            elif _initial_of(w, target):
                initial = True
            else:
                return None
        return pos + len(part), initial, full

    for order, a, b in (("first_last", first, last), ("last_first", last, first)):
        got_a = match_part(i, a)
        if got_a is None:
            continue
        end_a, a_initial, a_full = got_a
        for gap in range(_MAX_MIDDLE_WORDS + 1):
            got_b = match_part(end_a + gap, b)
            if got_b is None:
                continue
            _, b_initial, b_full = got_b
            middle = words[end_a : end_a + gap]
            surname_comma = order == "last_first" and middle == [_BREAK]
            if not surname_comma and any(
                w == _BREAK or w in _NOT_MIDDLE for w in middle
            ):
                continue
            if not (a_full or b_full):
                continue
            variant = order + ("_middle" if gap and not surname_comma else "")
            if a_initial or b_initial:
                variant += "_initial"
            return variant
    return None


def name_in_document(
    first_name: str | None, last_name: str | None, pages: list[dict]
) -> NameMatch:
    """Whether the registered name appears anywhere in the DPR's pages."""
    first, last = _name_words(first_name), _name_words(last_name)
    if not first and last:
        first, last = last, []
    if not first:
        return NameMatch(False)
    words = document_words("\n".join(p.get("text") or "" for p in pages))
    if not last:
        target = " ".join(first)
        if len(target.replace(" ", "")) < _FIRST_NAME_ONLY_MIN_LEN:
            return NameMatch(False)
        n = len(first)
        for i in range(len(words) - n + 1):
            if all(_close(words[i + k], t) for k, t in enumerate(first)):
                return NameMatch(True, "first_only")
        return NameMatch(False)
    for i in range(len(words)):
        variant = _seq_match(words, i, first, last)
        if variant:
            return NameMatch(True, variant)
    return NameMatch(False)


def registered_name(first_name: str | None, last_name: str | None) -> str:
    """The name as shown in the refusal message."""
    parts = [
        (v or "").strip()
        for v in (first_name, last_name)
        if normalize(v or "") not in _NOT_SET
    ]
    return " ".join(p for p in parts if p)


async def validate_dpr_upload(
    data: bytes,
    filename: str,
    *,
    person_id: str,
    first_name: str | None,
    last_name: str | None,
    settings,
    gemini,
    engine=None,
    liteparse=None,
    allow_name_mismatch: bool = False,
) -> NameMatch | None:
    """Refuse (DprNotAcceptedError) a DPR that cannot be read, is not a DPR,
    or does not mention the customer's registered name. Returns how the name
    matched when the DPR is accepted (None when the check is turned off);
    `found=False` only when `allow_name_mismatch` let a mismatch through.
    DprCheckUnavailableError (503) when the check itself cannot run (reader
    or OCR down): not the file's fault, and never a pass."""
    import hashlib

    from .document_input import (
        ClassificationReviewRequired,
        NeedsVisionFallback,
        prepare_document,
    )
    from .document_pipeline.pipeline import DocumentProcessingError
    from .gemini import GeminiAgentError

    if not settings.dpr_upload_ownership_check:
        return None
    if gemini is None:
        gemini = _NoOcr()
    sha = hashlib.sha256(data).hexdigest()
    cache = None
    key = settings.dpr_staging_encryption_key
    if engine is not None and key is not None and settings.dpr_ocr_cache_ttl_days > 0:
        from .ocr_cache import PostgresOcrCache

        cache = PostgresOcrCache(
            engine, key.get_secret_value().encode(), settings.dpr_ocr_cache_ttl_days
        )
    if liteparse is None:
        from .document_pipeline.liteparse_client import LiteParseClient

        liteparse = LiteParseClient(
            cli_path=settings.dpr_agentic_liteparse_cli_path,
            ocr_language=settings.dpr_agentic_liteparse_ocr_language,
            timeout=settings.dpr_agentic_liteparse_timeout_seconds,
        )

    def refuse(reason: str, message: str, **log) -> DprNotAcceptedError:
        logger.info(
            "dpr_upload_rejected person_id=%s reason=%s %s",
            person_id,
            reason,
            " ".join(f"{k}={v}" for k, v in log.items()),
        )
        return DprNotAcceptedError(reason, message)

    try:
        prepared = await prepare_document(
            data,
            filename,
            settings=settings,
            gemini=gemini,
            liteparse=liteparse,
            document_sha256=sha,
            ocr_cache=cache,
        )
    except GeminiAgentError:
        logger.error("dpr_upload_check_unavailable person_id=%s reason=OCR", person_id)
        raise DprCheckUnavailableError() from None
    except NeedsVisionFallback as exc:
        if exc.parser_unavailable:
            # Our reader is down, not the file's fault. Fail closed: the DPR
            # is neither stored nor queued unchecked; the person retries.
            logger.error(
                "dpr_upload_check_unavailable person_id=%s reason=PARSER", person_id
            )
            raise DprCheckUnavailableError() from None
        raise refuse(
            "UNREADABLE",
            "We could not read the text of this DPR (it looks like a scan). "
            "Upload a clearer copy, or the PDF the DPR was written in.",
            detail=type(exc).__name__,
        ) from None
    except ClassificationReviewRequired as exc:
        cause = exc.__cause__
        if isinstance(cause, DocumentProcessingError):
            raise refuse(
                "UNREADABLE",
                f"This DPR could not be opened ({_processing_reason(str(cause))}).",
                detail=str(cause).replace(" ", "_"),
            ) from None
        doc_class = getattr(exc, "doc_class", None)
        label = _CLASS_LABELS.get(doc_class or "")
        looks_like = f" (it looks like {label})" if label else ""
        raise refuse(
            "NOT_A_DPR",
            f"This file does not look like a Detailed Project Report{looks_like}. "
            "Upload the DPR.",
            doc_class=doc_class,
            confidence=getattr(exc, "confidence", None),
        ) from None

    match = name_in_document(first_name, last_name, prepared.pages)
    if not match.found and allow_name_mismatch:
        logger.info(
            "dpr_upload_name_override person_id=%s confidence=%.2f",
            person_id,
            prepared.confidence,
        )
        return NameMatch(False, "override")
    if not match.found:
        name = registered_name(first_name, last_name)
        raise refuse(
            "NAME_MISMATCH",
            f"This DPR does not mention {name or 'the customer'}, the customer's "
            "registered name. Upload the DPR prepared for this customer.",
            confidence=f"{prepared.confidence:.2f}",
        )
    logger.info(
        "dpr_upload_accepted person_id=%s name_match=%s confidence=%.2f "
        "vision_pages=%d",
        person_id,
        match.variant,
        prepared.confidence,
        len(prepared.vision_pages),
    )
    return match


class _NoOcr:
    """Stands in when the caller has no Gemini client: a text DPR is checked
    as usual; a scan needing OCR answers "check unavailable" (503)."""

    model = "unavailable"

    async def ocr_page(self, image_bytes: bytes, mime_type: str = "image/png") -> str:
        from .gemini import GeminiAgentError

        raise GeminiAgentError("no Gemini client for the upload check")


def _processing_reason(message: str) -> str:
    return {
        "Password-protected PDF": "it is password-protected; upload an unlocked PDF",
        "Too many pages": "it has too many pages",
        "Malformed PDF": "the PDF is damaged",
        "Unsupported document type": "only PDF, JPG or PNG are accepted",
        "Empty or oversized document": "the file is empty or too large",
    }.get(message, message.lower())
