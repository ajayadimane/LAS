import type { CatalogService, ServiceDetails, ServiceDetailValue } from "@/api/services";
import { Icon, type IconName } from "@/components/ui/Icon";
import { Input } from "@/components/ui/Input";

/**
 * What a service asks for when it is chosen (CatalogService.details), e.g.
 * DPR Analysis: the bank applied to and the project name. The wording
 * (question, example, help line, heading) comes from the middleware config. The middleware refuses a payment
 * or request without them, so the forms block until they are filled in.
 */

const clean = (v: string | undefined) => (v ?? "").replace(/\s+/g, " ").trim();
/** "NA" is how the vendor says "not set", so it is no answer. */
const given = (v: string | undefined) => clean(v) !== "" && clean(v).toUpperCase() !== "NA";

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

/** A leading icon per detail key; anything new gets a pencil. */
const DETAIL_ICONS: Record<string, IconName> = { bank_name: "bank", project_name: "clipboard" };

export function ServiceDetailsFields({ service, values, onChange, disabled }: {
  service: CatalogService;
  values: ServiceDetails;
  onChange: (next: ServiceDetails) => void;
  disabled?: boolean;
}) {
  if (!service.details.length) return null;
  const mine = values[service.code] ?? {};
  const title = service.details_title || `A few details for ${service.name}`;
  return (
    <fieldset className="overflow-hidden rounded-xl border border-primary/20 bg-card" disabled={disabled}>
      <legend className="sr-only">{title}</legend>
      <div className="flex items-start gap-3 border-b border-primary/15 bg-accent/50 px-4 py-3">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-primary/15 bg-card text-accent-foreground">
          <Icon name="info" className="h-4 w-4" />
        </span>
        <div className="min-w-0">
          <p className="text-sm font-bold">{title}</p>
          {service.details_intro && <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{service.details_intro}</p>}
        </div>
      </div>
      <div className="space-y-4 p-4">
        {service.details.map((d) => {
          const id = `detail-${service.code}-${d.key}`;
          const hintId = `${id}-hint`;
          const value = mine[d.key] ?? "";
          const done = given(value);
          return (
            <div key={d.key}>
              <label htmlFor={id} className="flex items-center gap-1.5 text-sm font-semibold">
                {d.question || d.label}
                <span className="text-destructive" aria-hidden="true">*</span>
                {done && <Icon name="checkcircle" className="ml-auto h-4 w-4 text-success-foreground" aria-label="Filled in" />}
              </label>
              <Input id={id} icon={DETAIL_ICONS[d.key] ?? "pencil"} className="mt-1.5 h-11" maxLength={d.max_length}
                autoComplete="off" required aria-describedby={d.hint ? hintId : undefined}
                placeholder={d.placeholder || `Enter ${d.label.toLowerCase()}`} value={value}
                onChange={(e) => onChange({ ...values, [service.code]: { ...mine, [d.key]: e.target.value } })} />
              <div className="mt-1 flex justify-between gap-3 text-[11px] text-muted-foreground">
                <span id={hintId}>{d.hint}</span>
                {value.length > d.max_length * 0.8 && (
                  <span className="shrink-0 tabular-nums">{value.length}/{d.max_length}</span>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </fieldset>
  );
}

/** "Bank name: SBI · Project name: Dairy unit"; nothing when none is given. */
export function DetailsSummary({ details, className }: { details: ServiceDetailValue[] | undefined; className?: string }) {
  const shown = (details ?? []).filter((d) => d.value);
  if (!shown.length) return null;
  return (
    <p className={className ?? "mt-0.5 text-xs text-muted-foreground"}>
      {shown.map((d, i) => (
        <span key={d.key}>
          {i > 0 && " · "}
          {d.label}: <span className="font-medium text-foreground">{d.value}</span>
        </span>
      ))}
    </p>
  );
}
