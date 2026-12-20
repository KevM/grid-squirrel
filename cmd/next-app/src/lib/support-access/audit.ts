// Integration seam. Replace with the durable support audit and notification implementation.
export async function recordSupportAccess(event: {
    grantId: string;
    siteId: string;
    adminId: string;
    customerId: string;
    reason: string;
    action: 'started' | 'viewed' | 'ended';
    categories: string[];
    occurredAt: Date;
}): Promise<void> {
    void event;
    throw new Error('Support audit unavailable');
}
