// Keep this fallback identical to the protect_battery_start_identity trigger.
// Multiple site records can refer to one Powerwall after hardware discovery.
export function startClaimKeySql(alias?: 's' | 'candidate') {
  const prefix = alias ? `${alias}.` : '';
  return `COALESCE(${prefix}tesla_hardware_id, 'site:' || ${prefix}id)`;
}
