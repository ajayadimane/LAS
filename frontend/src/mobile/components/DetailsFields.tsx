import type { CatalogService, ServiceDetails, ServiceDetailValue } from '@/api/services';
import { given } from '@/lib/serviceDetails';

/**
 * What a chosen service asks for (CatalogService.details), e.g. DPR Analysis:
 * bank and project name. Wording comes from the middleware config; the
 * payment / request is refused without them (lib/serviceDetails.detailsComplete).
 */
export function DetailsFields({ service, values, onChange, disabled }: {
  service: CatalogService;
  values: ServiceDetails;
  onChange: (next: ServiceDetails) => void;
  disabled?: boolean;
}) {
  if (!service.details.length) return null;
  const mine = values[service.code] ?? {};
  return (
    <fieldset disabled={disabled} style={{ border: 0, display: 'flex', flexDirection: 'column', gap: 12 }}>
      <legend style={{ fontSize: 13, fontWeight: 700, color: '#111827', marginBottom: 2 }}>
        {service.details_title || `A few details for ${service.name}`}
      </legend>
      {service.details_intro && <p style={{ fontSize: 12, color: '#6b7280', lineHeight: 1.5 }}>{service.details_intro}</p>}
      {service.details.map((d) => {
        const id = `m-detail-${service.code}-${d.key}`;
        const value = mine[d.key] ?? '';
        return (
          <label key={d.key} className="m-field" htmlFor={id}>
            <span>{d.question || d.label} <b style={{ color: '#dc2626' }}>*</b>{given(value) && ' ✓'}</span>
            <input id={id} className="m-input" maxLength={d.max_length} autoComplete="off"
              placeholder={d.placeholder || `Enter ${d.label.toLowerCase()}`} value={value}
              onChange={(e) => onChange({ ...values, [service.code]: { ...mine, [d.key]: e.target.value } })} />
            {d.hint && <small>{d.hint}</small>}
          </label>
        );
      })}
    </fieldset>
  );
}

/** "Bank name: SBI · Project name: Dairy unit"; nothing when none is given. */
export function DetailsSummary({ details, className }: { details: ServiceDetailValue[] | undefined; className?: string }) {
  const shown = (details ?? []).filter((d) => d.value);
  if (!shown.length) return null;
  return (
    <p className={className} style={className ? undefined : { fontSize: 12, color: '#4b5563', marginTop: 4 }}>
      {shown.map((d, i) => (
        <span key={d.key}>
          {i > 0 && ' · '}
          {d.label}: <b style={{ fontWeight: 600, color: '#111827' }}>{d.value}</b>
        </span>
      ))}
    </p>
  );
}
