/**
 * The colleague's artwork and card copy per service, keyed by the backend
 * service code (app/core/config.py SERVICES). Name, fee, description and
 * prices always come from the API catalog; this file is looks only.
 */
import dprGenerationIcon from "./images/dpr_generation_icon.png";
import dprAnalysisIcon from "./images/dpr_analysis_icon.png";
import geoCheckIcon from "./images/geo_check_icon.png";
import valueAdditionIcon from "./images/value_addition_icon.png";
import docVerificationIcon from "./images/doc_verification_icon.png";
import custDprAnalysisIcon from "./images/dpr_analysis_profile_icon.png";
import custDprGenIcon from "./images/customer_dpr_gen_icon.png";
import custGeoCheckIcon from "./images/customer_geo_check_icon.png";
import custValueAdditionIcon from "./images/customer_value_addition_icon.png";
import custDocVerificationIcon from "./images/doc-verification_icon.png";
import documentIcon from "./images/document_icon.png";

export type ServiceTone = "green" | "purple" | "blue" | "teal" | "amber";

interface Art {
  /** BA screens. */
  icon: string;
  tone: ServiceTone;
  subtitle: string;
  /** Customer dashboard. */
  customerIcon: string;
  customerTone: ServiceTone;
  billing: "Workflow" | "One-time" | "Partner";
  blurb: string;
}

const ART: Record<string, Art> = {
  DPR_GENERATION: {
    icon: dprGenerationIcon, tone: "green", subtitle: "Detailed Project Report Preparation",
    customerIcon: custDprGenIcon, customerTone: "green", billing: "One-time",
    blurb: "Bank-ready Detailed Project Report for your loan application.",
  },
  DPR_ANALYSIS: {
    icon: dprAnalysisIcon, tone: "purple", subtitle: "Detailed Project Report Evaluation",
    customerIcon: custDprAnalysisIcon, customerTone: "blue", billing: "Workflow",
    blurb: "Review Project Report and flag compliance gaps.",
  },
  GEO_CHECK: {
    icon: geoCheckIcon, tone: "blue", subtitle: "Location-based Requirement Check",
    customerIcon: custGeoCheckIcon, customerTone: "purple", billing: "One-time",
    blurb: "Location coordinates and zoning verification.",
  },
  VALUE_ADDITION: {
    icon: valueAdditionIcon, tone: "teal", subtitle: "KYC, Credit Score & Short-term Loans",
    customerIcon: custValueAdditionIcon, customerTone: "teal", billing: "Partner",
    blurb: "Verify KYC, credit scores, and short-term loan facilities.",
  },
  DOC_VERIFICATION: {
    icon: docVerificationIcon, tone: "amber", subtitle: "Third-party Quotation Validation",
    customerIcon: custDocVerificationIcon, customerTone: "amber", billing: "One-time",
    blurb: "Validate quotation integrity, tax & supplier details.",
  },
  DPR_REANALYSIS: {
    icon: dprAnalysisIcon, tone: "purple", subtitle: "Analyse the revised DPR again",
    customerIcon: custDprAnalysisIcon, customerTone: "blue", billing: "Workflow",
    blurb: "Upload the revised DPR and we analyse it again, with its own report.",
  },
  DPR_CORRECTION: {
    icon: dprAnalysisIcon, tone: "purple", subtitle: "Corrected DPR from our team",
    customerIcon: custDprAnalysisIcon, customerTone: "blue", billing: "Workflow",
    blurb: "Our team corrects the DPR against the report's findings.",
  },
};

const FALLBACK: Art = {
  icon: documentIcon, tone: "green", subtitle: "", customerIcon: documentIcon, customerTone: "green",
  billing: "One-time", blurb: "",
};

/** A service unknown to this build (a new config entry) still gets a card. */
export const serviceArt = (code: string): Art => ART[code] ?? FALLBACK;

/** Display order on the customer dashboard; anything else follows in catalog order. */
export const CUSTOMER_ORDER = ["DPR_ANALYSIS", "DPR_GENERATION", "GEO_CHECK", "VALUE_ADDITION", "DOC_VERIFICATION"];
export const byCustomerOrder = <T extends { code: string }>(list: T[]) =>
  [...list].sort((a, b) => rank(a.code) - rank(b.code));
const rank = (code: string) => {
  const i = CUSTOMER_ORDER.indexOf(code);
  return i < 0 ? CUSTOMER_ORDER.length : i;
};
