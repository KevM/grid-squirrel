import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import { sharedQuota } from '../../cmd/next-app/src/lib/email/shared-quota.ts';

const now = new Date('2030-12-20T12:00:00Z');
const asOfMs = now.getTime();
const usage = {
    source: 'split', asOfMs,
    production: { day: 50, month: 2000 },
    beta: { day: 5, month: 100 },
    other: { day: 5, month: 50 },
};

// Drill policy only. Demand includes today's remaining sends in the monthly estimate.
function forecast(snapshot, demand) {
    const current = sharedQuota(snapshot, now);
    if (current.status === 'unknown') return current;
    const additional = sharedQuota({ source: 'provider', asOfMs, total: demand }, now);
    if (additional.status === 'unknown') return additional;
    return sharedQuota({ source: 'provider', asOfMs, total: {
        day: current.day.used + demand.day,
        month: current.month.used + demand.month,
    } }, now);
}

test('shared forecast holds at either warning, exhaustion or incomplete coverage', () => {
    const clear = forecast(usage, { day: 19, month: 249 });
    assert.ok(!clear.warn && clear.day.remaining === 21 && clear.month.remaining === 601);
    for (const [day, month, window, status] of [
        [20, 249, 'day', 'warning'], [19, 250, 'month', 'warning'],
        [40, 250, 'day', 'exhausted'], [19, 850, 'month', 'exhausted'],
    ]) {
        const result = forecast(usage, { day, month });
        assert.ok(result.warn && result[window].status === status);
    }
    for (const snapshot of [null, { ...usage, beta: undefined },
        { ...usage, asOfMs: asOfMs - 900001 }, { ...usage, asOfMs: asOfMs + 1 }]) {
        assert.equal(forecast(snapshot, { day: 0, month: 0 }).status, 'unknown');
    }
    assert.equal(forecast(usage, { day: 1, month: 0 }).status, 'unknown');
});

test('simulated independent sink records warning, loss of coverage and confirmed recovery', () => {
    const sink = [];
    let previous = 'ok/ok';
    for (const [day, month] of [[79, 2398], [80, 2399], [80, 2399], [100, 2419],
        [null], [0, 2419], [0, 0]]) {
        // Advance through a missed poll, midnight and then the next month.
        const at = day !== 0 ? now : new Date(month ? '2030-12-21T00:00Z' : '2031-01-01T00:00Z');
        const sample = sharedQuota(day === null ? null : {
            source: 'provider', asOfMs: at.getTime(), total: { day, month },
        }, at);
        const state = sample.status === 'unknown' ? 'unknown'
            : [sample.day.status, sample.month.status].join('/');
        if (state !== previous) sink.push(state);
        previous = state;
    }
    assert.equal(sink.join(','), 'warning/ok,exhausted/warning,unknown,ok/warning,ok/ok');
});

// Load only these sources. No app bootstrap, SDK, real config, logger or repository.
async function exercise(responses, allowed = true, support = false) {
    const events = [];
    const waits = [];
    let attempts = 0;
    let routed = true;
    let timer;
    const steps = [];
    const failures = [];
    const outcomes = [];
    const recipient = 'pilot@example.invalid';
    const context = vm.createContext({
        URL, AbortController,
        setTimeout(fn, ms) {
            assert.equal(ms, 8000);
            timer = fn;
            return 1;
        },
        clearTimeout() { timer = undefined; },
        process: { env: { RESEND_API_KEY: 'synthetic', EMAIL_ALLOWLIST: allowed ? recipient : '' } },
    });
    function source(path) {
        const file = new URL('../../cmd/next-app/src/lib/' + path + '.ts', import.meta.url);
        return new vm.SourceTextModule(stripTypeScriptTypes(readFileSync(file, 'utf8')), { context });
    }
    function stub(exports) {
        return new vm.SyntheticModule(Object.keys(exports), function () {
            for (const [name, value] of Object.entries(exports)) this.setExport(name, value);
        }, { context });
    }
    const sender = source('email/send-email');
    const delivery = source('email/delivery-events');
    const signin = source('accounts/email-sign-in-service');
    const brand = source('brand');
    const config = source('email/email-config');
    const audit = source('support-access/audit');
    const grants = source('support-access/grants');
    const db = stub({ pool: { async query(sql) {
        if (sql.includes('INSERT INTO "SupportAccessGrant"')) {
            steps.push('pending');
            return { rows: [{ grantId: 'fixture', siteId: 'home', customerId: 'member',
                adminId: 'agent', reason: 'history', createdAt: now }] };
        }
        if (sql.includes('INSERT INTO "SupportAccessAudit"')) {
            steps.push('audit');
            return { rows: [{ email: recipient }] };
        }
        if (sql.includes('SET notified = true')) steps.push('notified');
        else if (sql.includes('SET started = true')) steps.push('active');
        else if (sql.includes('DELETE FROM "SupportAccessGrant"') && sql.includes('NOT started')) {
            steps.push('discard');
        } else throw new Error('Unexpected support query');
        return { rowCount: 1 };
    } } });
    const logger = stub({ errorFields: () => ({}), logEvent(_, name, fields) {
        events.push(name);
        if (name === 'email.send.failed') failures.push(fields.errorName);
        if (name.startsWith('email.delivery.')) outcomes.push(
            fields.category === 'support_access' && fields.resendId === 'fixture');
    } });
    const modules = new Map([
        ['./membership', source('support-access/membership')],
        ['@/lib/brand', brand], ['./audit', audit], ['@/lib/db', db], ['../db', db],
        ['../history-archive/paused-alias', stub({ PAUSED_SITE_IDS: '' })],
        ['@/lib/site-membership-flag', stub({ siteMembershipEnabled: () => true })],
        ['../observability', logger], ['@/lib/observability', logger],
        ['./email-config', config], ['@/lib/email/email-config', config],
        ['./send-email', sender],
        ['resend', stub({ Resend: class {
            emails = { send: async (payload, options) => {
                steps.push('send');
                routed &&= payload.to === recipient && payload.replyTo === 'support@gridsquirrel.app'
                    && payload.tags[0].value === (support ? 'support_access' : 'sign_in');
                const response = responses[attempts++];
                if (response === 'offline') throw new Error('Offline');
                if (response === 'stall') {
                    timer();
                    if (options.signal.aborted) return { error: { name: 'application_error' } };
                }
                return response;
            } };
        } })],
        ['@/lib/auth-rate-limit', stub({ checkAuthRateLimit: () => ({ allowed: true }) })],
        ['./email-challenge-repo', stub({ createEmailChallenge: () => ({ challengeId: 'fixture' }) })],
        ['./sign-in-email', stub({ buildChallengeEmail: () => ({ subject: 'Drill' }) })],
        ['@/lib/email/send-email', stub({
            sendEmail: message => sender.namespace.sendEmail(message, now, ms => waits.push(ms)),
        })],
    ]);
    for (const module of [brand, config, sender, delivery, signin, audit, grants]) {
        await module.link(name => modules.get(name));
        await module.evaluate();
    }
    const trace = { waits, events, delivery: delivery.namespace, steps, failures, outcomes };
    if (support) {
        const active = await grants.namespace.startGrant('home', 'member', 'agent', 'history')
            .then(Boolean, () => false);
        return { ...trace, attempts, routed, active };
    }
    const result = await signin.namespace.startEmailChallenge({
        purpose: 'sign_in', email: 'pilot@example.invalid', ip: '192.0.2.1', appUrl: 'https://example.invalid',
    });
    return { ...trace, result, attempts, routed };
}

const throttle = { error: { name: 'rate_limit_exceeded' } };
test('one retry, one acceptance, bounce recorded separately', async () => {
    const run = await exercise([throttle, { data: { id: 'fixture' } }]);
    assert.ok(run.routed && run.attempts === 2);
    assert.equal(run.waits.join(','), '1100');
    assert.equal(run.result.status, 'sent');
    run.delivery.logDeliveryEvent({ type: 'email.bounced' });
    assert.equal(run.events.join(','), 'email.send.sent,auth.email.requested,email.delivery.bounced');
});

test('persistent throttle and suppression give the same generic sign-in answer', async () => {
    const failed = await exercise([throttle, throttle]);
    const suppressed = await exercise([], false);
    assert.ok(failed.attempts === 2 && failed.waits.length === 1 && suppressed.attempts === 0);
    assert.ok(failed.events.includes('email.send.failed') && suppressed.events.includes('email.send.suppressed'));
    assert.ok(failed.result.status === 'sent' && suppressed.result.status === 'sent');
});

test('quota stops immediately and returns the correct UTC retry boundary', async () => {
    for (const [period, date] of [['daily', '2030-12-21'], ['monthly', '2031-01-01']]) {
        const run = await exercise([{ error: { name: period + '_quota_exceeded' } }]);
        assert.ok(run.attempts === 1 && !run.waits.length && run.events.includes('email.send.quota-exceeded'));
        assert.ok(run.result.status === 'retry_later' && run.result.reason === 'quota');
        assert.equal(run.result.retryAfter.toISOString(), date + 'T00:00:00.000Z');
    }
});

test('provider loss, timeout after throttle and incomplete acceptance keep sign-in generic', async () => {
    for (const responses of [['offline'], [throttle, 'stall'], [{ data: {} }]]) {
        const run = await exercise(responses);
        assert.ok(run.attempts === responses.length && run.result.status === 'sent');
        assert.ok(run.events.includes('email.send.failed') && !run.events.includes('email.send.sent'));
        if (responses.length === 2) assert.ok(run.failures[0] === 'timeout' && run.waits.length === 1);
        if (responses[0]?.data) assert.ok(run.failures[0] === 'missing_id');
    }
});

test('support cannot activate on suppression, quota, persistent throttling or provider loss', async () => {
    for (const responses of [[], [{ error: { name: 'daily_quota_exceeded' } }],
        [throttle, throttle], ['offline'], ['stall']]) {
        const run = await exercise(responses, responses.length > 0, true);
        assert.ok(!run.active && run.attempts === responses.length && run.events.includes('support.audit.failed'));
        assert.ok(run.steps.join() === ['pending', 'audit', ...responses.map(() => 'send'), 'discard'].join());
    }
});

test('support activation follows acceptance, later delivery failures are separate signals', async () => {
    const run = await exercise([throttle, { data: { id: 'fixture' } }], true, true);
    assert.ok(run.active && run.routed && run.steps.join() === 'pending,audit,send,send,notified,active');
    for (const kind of ['bounced', 'failed', 'suppressed', 'complained']) {
        run.delivery.logDeliveryEvent({ type: 'email.' + kind,
            data: { email_id: 'fixture', tags: { category: 'support_access' } } });
        assert.ok(run.events.at(-1) === 'email.delivery.' + kind && run.outcomes.at(-1));
    }
});

// Tabletop only. The primary mailbox is unavailable throughout, including recovery.
test('backup must acknowledge the outage and clear separately, with release owner fallback', async () => {
    const outage = await exercise(['offline']);
    const retry = await exercise([{ data: { id: 'fixture' } }]);
    const receipts = [];
    function handoff(signal, available) {
        for (const owner of ['backup', 'release']) {
            if (!available.includes(owner)) continue;
            receipts.push([owner, signal].join('/'));
            return true;
        }
        return false;
    }
    if (outage.events.includes('email.send.failed')) {
        assert.ok(!handoff('warning', []));
        assert.ok(handoff('warning', ['backup', 'release']));
    }
    function reviewRecovery() {
        return retry.events.includes('email.delivery.delivered') && handoff('clear', ['release']);
    }
    assert.ok(!reviewRecovery());
    retry.delivery.logDeliveryEvent({ type: 'email.delivered', data: { email_id: 'fixture' } });
    assert.ok(reviewRecovery());
    assert.equal(receipts.join(), 'backup/warning,release/clear');
});
