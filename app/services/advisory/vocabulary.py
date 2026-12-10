"""The fixed tags advisors are matched on (sector, scheme, bank, state).

The advisor table stores only these tags, and scripts/advisors.py refuses
anything else: a misspelt tag would silently stop an advisor from ever being
matched. A report's free text (CAM snapshot: business sector, scheme, bank,
location) is mapped onto the same tags by keyword here.
"""

import re

GENERAL = "GENERAL"

# tag -> keywords found in a report's sector / subsector / purpose text.
SECTORS: dict[str, tuple[str, ...]] = {
    "AGRICULTURE": (
        "agri",
        "farm",
        "crop",
        "horticulture",
        "polyhouse",
        "greenhouse",
        "harvester",
        "tractor",
        "irrigation",
        "seed",
        "plantation",
        "nursery",
    ),
    "DAIRY": ("dairy", "milk", "cattle", "buffalo", "cow"),
    "POULTRY": ("poultry", "broiler", "layer", "hatchery", "chicken", "egg"),
    "FISHERIES": ("fish", "aqua", "shrimp", "prawn"),
    "ANIMAL_HUSBANDRY": ("goat", "sheep", "piggery", "livestock", "animal husbandry"),
    "FOOD_PROCESSING": (
        "food",
        "processing",
        "flour",
        "rice mill",
        "oil mill",
        "bakery",
        "spice",
        "pulse",
        "beverage",
        "cold storage",
        "warehouse",
    ),
    "MANUFACTURING": (
        "manufactur",
        "fabricat",
        "engineering",
        "plastic",
        "packaging",
        "chemical",
        "steel",
        "furniture",
        "printing",
        "brick",
        "cement",
    ),
    "TEXTILES": ("textile", "garment", "apparel", "weaving", "handloom", "spinning"),
    "SERVICES": ("service", "repair", "salon", "laundry", "consult"),
    "TRADING": ("trading", "retail", "wholesale", "shop", "store", "distribution"),
    "HEALTHCARE": ("health", "hospital", "clinic", "diagnostic", "pharma", "medical"),
    "EDUCATION": ("education", "school", "college", "training", "coaching"),
    "HOSPITALITY": ("hotel", "restaurant", "resort", "tourism", "hospitality", "cafe"),
    "TRANSPORT": ("transport", "logistics", "vehicle", "truck", "taxi", "fleet"),
    "RENEWABLE_ENERGY": ("solar", "renewable", "biogas", "wind", "energy"),
    "CONSTRUCTION": ("construction", "real estate", "infrastructure", "building"),
    "IT": ("software", "information technology", "digital", "electronics"),
    GENERAL: (),
}

SCHEMES: dict[str, tuple[str, ...]] = {
    "PMEGP": (
        "pmegp",
        "prime minister's employment generation",
        "employment generation programme",
    ),
    "CGTMSE": ("cgtmse", "credit guarantee"),
    "MUDRA": ("mudra", "pmmy"),
    "STAND_UP_INDIA": ("stand-up india", "stand up india", "standup india"),
    "PMFME": ("pmfme", "formalisation of micro food", "formalization of micro food"),
    "AIF": ("aif", "agriculture infrastructure fund", "agri infra"),
    "NABARD": ("nabard",),
    "AHIDF": ("ahidf", "animal husbandry infrastructure"),
    "PMMSY": ("pmmsy", "matsya sampada"),
    "CLCSS": ("clcss", "capital linked"),
    "STATE_SUBSIDY": ("state subsidy", "state scheme", "state government scheme"),
    "OTHER": (),
}

BANKS: dict[str, tuple[str, ...]] = {
    "SBI": ("sbi", "state bank of india", "state bank"),
    "PNB": ("pnb", "punjab national"),
    "BOB": ("bob", "bank of baroda", "baroda"),
    "CANARA": ("canara",),
    "UNION": ("union bank",),
    "BOI": ("boi", "bank of india"),
    "INDIAN_BANK": ("indian bank",),
    "CENTRAL": ("central bank",),
    "IOB": ("iob", "indian overseas"),
    "UCO": ("uco",),
    "BOM": ("bank of maharashtra",),
    "PSB": ("punjab & sind", "punjab and sind"),
    "HDFC": ("hdfc",),
    "ICICI": ("icici",),
    "AXIS": ("axis",),
    "KOTAK": ("kotak",),
    "IDBI": ("idbi",),
    "FEDERAL": ("federal bank",),
    "KARNATAKA_BANK": ("karnataka bank",),
    "RRB": ("gramin", "grameena", "rrb", "regional rural"),
    "COOPERATIVE": ("co-operative", "cooperative", "dccb"),
    "SIDBI": ("sidbi",),
    "NBFC": ("nbfc", "finance ltd", "finance limited"),
    "OTHER": (),
}

STATES: tuple[str, ...] = (
    "Andhra Pradesh",
    "Arunachal Pradesh",
    "Assam",
    "Bihar",
    "Chhattisgarh",
    "Goa",
    "Gujarat",
    "Haryana",
    "Himachal Pradesh",
    "Jharkhand",
    "Karnataka",
    "Kerala",
    "Madhya Pradesh",
    "Maharashtra",
    "Manipur",
    "Meghalaya",
    "Mizoram",
    "Nagaland",
    "Odisha",
    "Punjab",
    "Rajasthan",
    "Sikkim",
    "Tamil Nadu",
    "Telangana",
    "Tripura",
    "Uttar Pradesh",
    "Uttarakhand",
    "West Bengal",
    "Andaman and Nicobar Islands",
    "Chandigarh",
    "Dadra and Nagar Haveli and Daman and Diu",
    "Delhi",
    "Jammu and Kashmir",
    "Ladakh",
    "Lakshadweep",
    "Puducherry",
)
# tag (upper snake) -> display name
STATE_TAGS: dict[str, str] = {re.sub(r"\W+", "_", s).upper(): s for s in STATES}
ALL_STATES = "ALL_INDIA"

VOCABULARY: dict[str, set[str]] = {
    "sectors": set(SECTORS),
    "schemes": set(SCHEMES),
    "banks": set(BANKS),
    "states": set(STATE_TAGS) | {ALL_STATES},
}


_NON_WORD = re.compile(r"[^a-z0-9&'-]+")


def _norm(text: str | None) -> str:
    return " " + _NON_WORD.sub(" ", (text or "").lower()) + " "


def _has(text: str, word: str) -> bool:
    """`word` starts at a word boundary in `text` ("manufactur" matches
    "manufacturing"; "uco" does not match "producodes")."""
    return re.search(r"(?<![a-z0-9])" + re.escape(word.strip()), text) is not None


def _tags(text: str | None, table: dict[str, tuple[str, ...]]) -> list[str]:
    t = _norm(text)
    if not t.strip():
        return []
    return [tag for tag, words in table.items() if any(_has(t, w) for w in words)]


def sector_tags(*texts: str | None) -> list[str]:
    """Every sector the texts mention, in vocabulary order."""
    found: list[str] = []
    for text in texts:
        for tag in _tags(text, SECTORS):
            if tag not in found:
                found.append(tag)
    return found


def scheme_tags(text: str | None) -> list[str]:
    return _tags(text, SCHEMES)


def bank_tag(text: str | None) -> str | None:
    """The first bank named, checking longer names first ("bank of india" is
    not "bank of baroda"; "punjab national" is not "punjab & sind")."""
    t = _norm(text)
    if not t.strip():
        return None
    best: tuple[int, str] | None = None
    for tag, words in BANKS.items():
        for w in words:
            if _has(t, w) and (best is None or len(w) > best[0]):
                best = (len(w), tag)
    return best[1] if best else None


def state_tag(text: str | None) -> str | None:
    """The state named in a location string ("Mysuru, Karnataka")."""
    t = _norm(text)
    if not t.strip():
        return None
    # Longest first: "Arunachal Pradesh" before "Pradesh"-less matches.
    for tag, name in sorted(STATE_TAGS.items(), key=lambda kv: -len(kv[1])):
        if _has(t, _norm(name).strip()):
            return tag
    return None


def invalid_tags(kind: str, tags: list[str]) -> list[str]:
    """Tags not in the vocabulary for `kind` (sectors/schemes/banks/states)."""
    allowed = VOCABULARY[kind]
    return [t for t in tags if t not in allowed]


BANK_LABELS: dict[str, str] = {
    "SBI": "State Bank of India",
    "PNB": "Punjab National Bank",
    "BOB": "Bank of Baroda",
    "CANARA": "Canara Bank",
    "UNION": "Union Bank of India",
    "BOI": "Bank of India",
    "INDIAN_BANK": "Indian Bank",
    "CENTRAL": "Central Bank of India",
    "IOB": "Indian Overseas Bank",
    "UCO": "UCO Bank",
    "BOM": "Bank of Maharashtra",
    "PSB": "Punjab & Sind Bank",
    "HDFC": "HDFC Bank",
    "ICICI": "ICICI Bank",
    "AXIS": "Axis Bank",
    "KOTAK": "Kotak Mahindra Bank",
    "IDBI": "IDBI Bank",
    "FEDERAL": "Federal Bank",
    "KARNATAKA_BANK": "Karnataka Bank",
    "RRB": "Regional Rural Bank",
    "COOPERATIVE": "Co-operative bank",
    "SIDBI": "SIDBI",
    "NBFC": "NBFC",
    "OTHER": "Other",
}

SCHEME_LABELS: dict[str, str] = {
    "PMEGP": "PMEGP",
    "CGTMSE": "CGTMSE",
    "MUDRA": "PM Mudra Yojana",
    "STAND_UP_INDIA": "Stand-Up India",
    "PMFME": "PMFME",
    "AIF": "Agriculture Infrastructure Fund",
    "NABARD": "NABARD refinance",
    "AHIDF": "AHIDF",
    "PMMSY": "PM Matsya Sampada Yojana",
    "CLCSS": "CLCSS",
    "STATE_SUBSIDY": "State government subsidy",
    "OTHER": "Other",
}

SECTOR_LABELS: dict[str, str] = {
    tag: tag.replace("_", " ").title().replace("It", "IT") for tag in SECTORS
}


def label(kind: str, tag: str | None) -> str:
    """Display name of a tag (the tag itself if unknown)."""
    if not tag:
        return ""
    table = {
        "banks": BANK_LABELS,
        "schemes": SCHEME_LABELS,
        "sectors": SECTOR_LABELS,
        "states": STATE_TAGS,
    }.get(kind, {})
    return table.get(tag, "All India" if tag == ALL_STATES else tag)
