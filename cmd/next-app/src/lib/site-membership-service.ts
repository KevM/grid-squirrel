import { isArchiveErasurePending } from './history-archive/paused-alias';
import type { Importer } from './importer';
import type { EnergySiteInfo, FleetProduct } from './tesla-fleet-contract';
import type { TeslaClient } from './tesla-client';
import { createTeslaClientForUser } from './tesla-client-factory';
import { logEvent } from './observability';
import { SiteMembershipJoinRepo, type HardwareMember } from './site-membership-join-repo';
import { SiteRepo } from './site-repo';

type LoginClient = Pick<TeslaClient, 'getEnergySiteInfo'>;
type LoginImporter = Pick<Importer, 'ensureSite'>;

function usable(member: HardwareMember): boolean {
    return member.is_active === true && Boolean(member.refresh_token)
        && member.auth_status !== 'revoked'
        && member.tesla_refresh_state !== 'uncertain'
        && member.tesla_refresh_state !== 'reconnect_required';
}

/** Reconcile one successful getProducts result. Tesla calls finish before membership writes. */
export class SiteMembershipService {
    constructor(
        private client: LoginClient,
        private importer: LoginImporter,
        private members = new SiteMembershipJoinRepo(),
        private sites = new SiteRepo(),
        private clientForUser = createTeslaClientForUser,
    ) {}

    async syncLogin(userId: string, products: FleetProduct[], fetchedAt: Date, onPaused?: () => void, onBlocked?: () => void): Promise<string[]> {
        const listedIds = new Set(products.flatMap(product => product.energy_site_id ? [String(product.energy_site_id)] : []));
        const initial = await this.members.membersForUser(userId, [...listedIds]);
        // A successful list is evidence even if a subsequent hardware lookup fails.
        // Record omissions before verification can release the home-wide pause.
        const provisional = new Map<string, string>();
        for (const member of initial) {
            if (member.paused && !member.listed_alias && !listedIds.has(member.tesla_energy_site_id)) {
                if (await this.sites.suspendMember(member.site_id, userId, member.tesla_energy_site_id, fetchedAt)) {
                    provisional.set(member.site_id, member.tesla_energy_site_id);
                }
            }
        }
        const mapped = new Map(initial.map(member => [member.tesla_energy_site_id, member]));
        const siteIds = new Set<string>();

        let uncertainReplacement = false;
        let pausedReplacement = false;
        for (const teslaId of listedIds) {
            let importing: string | undefined;
            try {
                const mapping = mapped.get(teslaId);
                if (mapping?.paused) {
                    if (mapping.missing_hardware) uncertainReplacement = true;
                    pausedReplacement = true;
                    onPaused?.();
                    continue;
                }
                const known = mapping?.site_id;
                let siteId: string;
                let fresh = false;
                if (known && await this.sites.touchMember(known, userId, teslaId, fetchedAt)) {
                    // A completed tariff import does not prove Tesla provided a hardware ID.
                    if (mapping.missing_hardware) {
                        const productInfo = await this.lookupAvailableProduct(this.client, teslaId, () => { uncertainReplacement = true; });
                        if (!productInfo) {
                            pausedReplacement = true;
                            onPaused?.();
                            continue;
                        }
                        if (!productInfo.hardwareId) uncertainReplacement = true;
                        else {
                            await this.members.recordMissingHardware(known, userId, teslaId, productInfo.hardwareId);
                        }
                    }
                    siteId = known;
                } else {
                    const productInfo = await this.lookupAvailableProduct(this.client, teslaId, () => { uncertainReplacement = true; });
                    if (!productInfo) {
                        pausedReplacement = true;
                        onPaused?.();
                        continue;
                    }
                    const { info, hardwareId } = productInfo;
                    if (!hardwareId) uncertainReplacement = true;
                    if (!hardwareId) logEvent('warn', 'site.member.hardware-missing', { teslaId });
                    const result = await this.resolveProduct(userId, teslaId, info, hardwareId, fetchedAt);
                    if (result.kind === 'blocked') {
                        onBlocked?.();
                        continue;
                    }
                    siteId = result.siteId;
                    fresh = result.kind === 'fresh';
                }
                const separate = siteId.startsWith('setup-');
                if (fresh || ((separate || siteId === teslaId) && await this.sites.needsInitialImport(siteId))) {
                    // The import can be the first Tesla response containing a hardware ID.
                    importing = siteId;
                    if (separate) await this.importer.ensureSite(siteId, undefined, teslaId);
                    else await this.importer.ensureSite(teslaId);
                }
                siteIds.add(siteId);
            } catch (error) {
                if (!isArchiveErasurePending(error)) {
                    // A failed sibling import cannot undo a successful product list.
                    // Keep omitted mappings for a possible re-invite, but deny access now.
                    for (const member of initial) {
                        if (!member.listed_alias && !listedIds.has(member.tesla_energy_site_id)) {
                            await this.sites.suspendMember(member.site_id, userId, member.tesla_energy_site_id, fetchedAt);
                        }
                    }
                    throw error;
                }
                uncertainReplacement = true;
                if (importing && importing !== teslaId) await this.sites.removePausedPlaceholder(importing, userId, fetchedAt, teslaId);
                else if (importing) await this.sites.removePausedPlaceholder(importing, userId, fetchedAt);
                onPaused?.();
            }
        }

        // A changed ID was already handled as a re-invite above. Each removal
        // still checks the old ID and timestamp, so a newer login wins.
        for (const member of await this.members.membersForUser(userId, [...listedIds])) {
            // A later product may have just identified an earlier home.
            if (member.paused) {
                // Verification releases the home-wide pause. It cannot authorize an omitted member.
                if (member.listed_alias || listedIds.has(member.tesla_energy_site_id)) {
                    // Only hardware proof from this list can undo its own provisional suspension.
                    const confirmed = member.listed_alias && provisional.get(member.site_id) === member.tesla_energy_site_id;
                    await this.sites.touchMember(member.site_id, userId, member.tesla_energy_site_id, fetchedAt, confirmed);
                } else {
                    await this.sites.suspendMember(member.site_id, userId, member.tesla_energy_site_id, fetchedAt);
                }
                if (siteIds.delete(member.site_id)) onPaused?.();
                continue;
            }
            if (member.suspended && siteIds.delete(member.site_id)) onPaused?.();
            if (!listedIds.has(member.tesla_energy_site_id)) {
                // A late hardware match must not cancel a live hold as a last-member removal.
                // Keep the old mapping suspended without redirecting commands to the duplicate.
                if (member.held_replacement || uncertainReplacement || (pausedReplacement && member.missing_hardware)) {
                    await this.sites.suspendMember(member.site_id, userId, member.tesla_energy_site_id, fetchedAt);
                    continue;
                }
                await this.sites.removeMemberIfMissing(member.site_id, userId,
                    member.tesla_energy_site_id, fetchedAt);
            }
        }
        for (const siteId of siteIds) await this.sites.repairConnection(siteId);
        await this.members.markChecked(userId, fetchedAt);
        return [...siteIds];
    }

    // Both login and re-invite verification can discover a missing alias.
    // Only a confirmed pause makes a failed Tesla lookup safe to skip.
    private async lookupAvailableProduct(client: LoginClient, teslaId: string, onUnidentifiedPause?: () => void) {
        const info = await client.getEnergySiteInfo(teslaId).catch(async error => {
            if (await this.members.isPendingErasureId(teslaId)) return null;
            throw error;
        });
        if (!info) {
            onUnidentifiedPause?.();
            return null;
        }
        const hardwareId = typeof info.id === 'string' && info.id.trim() ? info.id : null;
        if (await this.members.isPendingErasureId(teslaId, hardwareId)) {
            if (!hardwareId) onUnidentifiedPause?.();
            return null;
        }
        return { info, hardwareId };
    }

    /** Only a definite absence permits removal. A confirmed match wins over another uncertain ID. */
    private async listsHardwareUnderNewId(client: Pick<TeslaClient, 'getEnergySiteInfo'>, memberUserId: string,
        products: FleetProduct[], hardwareId: string | null): Promise<'match' | 'unknown' | 'absent'> {
        if (!hardwareId) return 'absent';
        let uncertain = false;
        const mappedIds = new Set((await this.members.membersForUser(memberUserId)).filter(m => !m.missing_hardware).map(m => m.tesla_energy_site_id));
        for (const product of products) {
            if (!product.energy_site_id) continue;
            const id = String(product.energy_site_id);
            if (mappedIds.has(id)) continue;
            const info = await this.lookupAvailableProduct(client, id, () => { uncertain = true; });
            if (info && !info.hardwareId) uncertain = true;
            if (info?.hardwareId === hardwareId) return 'match';
        }
        return uncertain ? 'unknown' : 'absent';
    }

    private async resolveProduct(userId: string, teslaId: string, info: EnergySiteInfo,
        hardwareId: string | null, fetchedAt: Date) {
        for (let attempt = 0; attempt < 2; attempt++) {
            let observedMembers = hardwareId ? await this.members.membersForHardware(hardwareId) : [];
            let verifiedSiteId: string | null = null;
            let removedAny = false;
            let checked = 0;
            for (const member of observedMembers) {
                if (member.user_id === userId || !usable(member)) continue;
                if (checked >= 3) break;
                checked++;
                const client = await this.clientForUser(member.user_id);
                if (!client) throw new Error('Usable site member has no Tesla client');
                const checkedAt = new Date();
                const products = await client.getProducts();
                if (products.some(product => String(product.energy_site_id) === member.tesla_energy_site_id)) {
                    verifiedSiteId = member.site_id;
                    break;
                }
                // The hardware query already identified every mapped alias for this Powerwall.
                // A listed sibling for this user proves continued access regardless of row order.
                if (observedMembers.some(other => other.user_id === member.user_id &&
                    products.some(product => String(product.energy_site_id) === other.tesla_energy_site_id))) {
                    continue;
                }
                // A live list proves this member no longer has the Powerwall in Tesla, unless it
                // lists the same hardware under a new ID (a re-invite their own login will remap).
                const replacement = await this.listsHardwareUnderNewId(client, member.user_id, products, hardwareId)
                    .catch(async error => {
                        await this.sites.suspendMember(member.site_id, member.user_id, member.tesla_energy_site_id, checkedAt);
                        throw error;
                    });
                if (replacement === 'match') continue;
                if (replacement === 'unknown') {
                    await this.sites.suspendMember(member.site_id, member.user_id, member.tesla_energy_site_id, checkedAt);
                    continue;
                }
                if (await this.sites.removeMemberIfMissing(member.site_id, member.user_id,
                    member.tesla_energy_site_id, checkedAt)) removedAny = true;
            }
            if (!verifiedSiteId && removedAny && hardwareId) {
                observedMembers = await this.members.membersForHardware(hardwareId);
            }
            const decision = await this.members.commitDecision({ userId, teslaId, info,
                hardwareId, observedMembers, verifiedSiteId, fetchedAt });
            if (decision.kind !== 'retry') return decision;
        }
        throw new Error('Site membership changed during login');
    }
}
