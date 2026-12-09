import type { CatalogService, ServiceDetails } from "@/api/services";

/**
 * What a service asks for when chosen (CatalogService.details), e.g. DPR
 * Analysis: bank and project name. The middleware refuses a payment or
 * request without them, so both layouts block until they are filled in.
 */

export const clean = (v: string | undefined) => (v ?? "").replace(/\s+/g, " ").trim();
/** "NA" is how the vendor says "not set", so it is no answer. */
export const given = (v: string | undefined) => clean(v) !== "" && clean(v).toUpperCase() !== "NA";

/** Every detail of every chosen service is filled in. */
export const detailsComplete = (services: CatalogService[], values: ServiceDetails) =>
  services.every((s) => s.details.every((d) => given(values[s.code]?.[d.key])));

/** The request's `details`: only chosen services that ask for any, trimmed. */
export const detailsPayload = (services: CatalogService[], values: ServiceDetails): ServiceDetails =>
  Object.fromEntries(
    services
      .filter((s) => s.details.length)
      .map((s) => [s.code, Object.fromEntries(s.details.map((d) => [d.key, clean(values[s.code]?.[d.key])]))]),
  );

