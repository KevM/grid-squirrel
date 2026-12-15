import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ logEvent: vi.fn() }));
vi.mock('../observability', () => ({ logEvent: mocks.logEvent }));

import { logDeliveryEvent } from './delivery-events';

describe('logDeliveryEvent', () => {
    beforeEach(() => mocks.logEvent.mockReset());

    it('logs a bounce as warn with category, Resend id and bounce type', () => {
        const handled = logDeliveryEvent({
            type: 'email.bounced',
            data: {
                email_id: 'em_1',
                tags: { category: 'sign_in' },
                bounce: { type: 'Permanent', subType: 'General' },
                to: ['tester@example.com'],
                subject: 'Your code is 123456',
                from: 'Grid Squirrel <hello@example.com>',
            },
        });
        expect(handled).toBe(true);
        expect(mocks.logEvent).toHaveBeenCalledTimes(1);
        expect(mocks.logEvent).toHaveBeenCalledWith('warn', 'email.delivery.bounced', {
            category: 'sign_in',
            resendId: 'em_1',
            bounceType: 'Permanent',
            bounceSubType: 'General',
        });
    });

    it.each([
        ['email.delivered', 'info', 'email.delivery.delivered'],
        ['email.delivery_delayed', 'info', 'email.delivery.delayed'],
        ['email.complained', 'warn', 'email.delivery.complained'],
        ['email.failed', 'warn', 'email.delivery.failed'],
        ['email.suppressed', 'warn', 'email.delivery.suppressed'],
    ])('%s is logged as %s %s', (type, level, name) => {
        expect(logDeliveryEvent({ type, data: { email_id: 'em_2', tags: { category: 'test' } } })).toBe(true);
        expect(mocks.logEvent).toHaveBeenCalledWith(level, name, { category: 'test', resendId: 'em_2' });
    });

    it("broadcast events carry broadcastId and category 'broadcast'", () => {
        logDeliveryEvent({ type: 'email.delivered', data: { email_id: 'em_3', broadcast_id: 'bc_1' } });
        expect(mocks.logEvent).toHaveBeenCalledWith('info', 'email.delivery.delivered', {
            category: 'broadcast',
            resendId: 'em_3',
            broadcastId: 'bc_1',
        });
    });

    it("an unknown category tag is logged as 'unknown'", () => {
        logDeliveryEvent({ type: 'email.delivered', data: { email_id: 'em_4', tags: { category: 'tester@example.com' } } });
        expect(mocks.logEvent).toHaveBeenCalledWith('info', 'email.delivery.delivered', {
            category: 'unknown',
            resendId: 'em_4',
        });
    });

    it.each(['email.opened', 'email.clicked', 'email.sent', 'contact.created', 'toString', 'constructor', '__proto__', 'hasOwnProperty'])(
        'ignored type %s returns false and logs nothing',
        type => {
            expect(logDeliveryEvent({ type, data: { email_id: 'em_5' } })).toBe(false);
            expect(mocks.logEvent).not.toHaveBeenCalled();
        },
    );
});
