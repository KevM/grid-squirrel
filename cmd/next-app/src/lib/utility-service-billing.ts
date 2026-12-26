/** Legacy is the rollback reader until historical bills have been compared.
 * Only the already authorized system ID crosses the repository boundary. */
export function serviceBillingReads(): boolean {
    return process.env.UTILITY_SERVICE_BILLING_READS === 'service';
}

/** Both arguments are internal SQL references. Never accept a service ID from a client. */
export function billingOwnerSql(alias = '', system = '$1'): string {
    const prefix = alias ? `${alias}.` : '';
    if (!serviceBillingReads()) return `${prefix}site_id = ${system}`;
    return `${prefix}utility_service_id = (SELECT owner_site.utility_service_id FROM "Site" owner_site WHERE owner_site.id = ${system})`;
}

export function billingColumnSql(column: 'billing_start_day' | 'billing_start_day_confirmed_at', alias = ''): string {
    if (!serviceBillingReads()) return alias ? `${alias}.${column}` : column;
    return `(SELECT service.${column} FROM "UtilityService" service
        WHERE service.id = ${alias || '"Site"'}.utility_service_id) AS ${column}`;
}
