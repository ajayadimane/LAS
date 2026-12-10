import type { BdCustomer } from "@/api/bd";
import { fullName } from "@/lib/customer";
import { readCustomerPayment, readDocsColumn } from "@/lib/customerStatus";

/** The BA's customer-list filters, shared by the web list and the mobile directory. */
export type CustomerFilter = "all" | "awaiting" | "not-uploaded" | "pending" | "no-services";
export type CustomerFilterTone = "navy" | "info" | "warning" | "danger" | "violet";

export const CUSTOMER_FILTERS: Array<[CustomerFilter, string, CustomerFilterTone]> = [
  ["all", "All", "navy"],
  ["awaiting", "Docs awaiting report", "info"],
  ["not-uploaded", "Docs not uploaded", "warning"],
  ["pending", "Payment pending", "danger"],
  ["no-services", "No services opted", "violet"],
];

export const matchesFilter = (c: BdCustomer, filter: CustomerFilter) =>
  filter === "all" ||
  (filter === "awaiting" && readDocsColumn(c.doc_status, c.services).bucket === "awaiting") ||
  (filter === "not-uploaded" && readDocsColumn(c.doc_status, c.services).bucket === "not-uploaded") ||
  (filter === "pending" && readCustomerPayment(c).bucket === "pending") ||
  (filter === "no-services" && c.services.length === 0);

/** Name, or mobile digits (typed with or without spaces). */
export function matchesSearch(c: BdCustomer, search: string) {
  const q = search.trim().toLowerCase();
  const qDigits = q.replace(/\D/g, "");
  return !q || fullName(c).toLowerCase().includes(q) || (qDigits !== "" && (c.mobile_number ?? "").includes(qDigits));
}

export function filterCounts(customers: BdCustomer[]): Record<CustomerFilter, number> {
  const counts = { all: 0, awaiting: 0, "not-uploaded": 0, pending: 0, "no-services": 0 };
  for (const c of customers) for (const [f] of CUSTOMER_FILTERS) if (matchesFilter(c, f)) counts[f] += 1;
  return counts;
}
