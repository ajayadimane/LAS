"""A real, text-bearing DPR PDF for upload tests.

Uploads with analysis are checked before they are stored
(app/services/dpr_agentic/ownership.py): the file must read as a DPR and
name the customer. The mocked customer everywhere is tests.test_bd.REAL_PERSON
(Kunal B), so the default applicant is that name. `tag` makes the bytes (and
so the sha256) differ between otherwise identical uploads.
"""

import pymupdf

REAL_PERSON_NAME = "Kunal B"


def dpr_pdf(applicant: str = REAL_PERSON_NAME, tag: str = "") -> bytes:
    doc = pymupdf.open()
    page = doc.new_page()
    page.insert_text(
        (72, 72),
        "DETAILED PROJECT REPORT\n"
        f"Applicant: {applicant}\n"
        "Custom Hiring Center -- Harvester\n"
        "Cost of the project: Rs 30,00,000\n"
        "Means of finance: Term loan Rs 22,50,000, Margin Rs 7,50,000\n"
        f"{tag}",
    )
    data = doc.tobytes()
    doc.close()
    return data
