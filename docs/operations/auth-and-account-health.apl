union
(['pwusage']
| where _time >= ago(60m)
| where environment == 'production' and event == 'accounts.fold.failed'
| summarize failures = count()
| project rule = 'Account fold failures', hit = iff(failures >= 1, 1, 0)),
(['pwusage']
| where _time >= ago(60m)
| where environment == 'production' and event == 'accounts.mobile-connect-ticket.rejected'
| summarize rejected = count()
| project rule = 'App Tesla connect tickets rejected', hit = iff(rejected >= 5, 1, 0)),
(['pwusage']
| where _time >= ago(60m)
| where environment == 'production'
| extend auth = route startswith '/api/auth/' or route startswith '/api/account/' or route startswith '/api/oauth/' or route == '/api/mobile/connect-ticket'
| extend closed = event == 'request.completed', recent = _time >= ago(20m)
| extend failed = event in ('request.failed','page.failed') or (closed and toint(status) >= 500)
| summarize
    limited = countif(event == 'auth.email.requested' and outcome == 'rate_limited'),
    counters = countif(event == 'auth_rate_limit.error'),
    authErrors = countif(recent and auth and failed),
    appErrors = countif(recent and failed),
    burst = countif(recent and auth and closed),
    denied = countif(recent and auth and closed and toint(status) == 429),
    grants = countif(recent and event == 'oauth.token' and outcome == 'invalid_grant'),
    sent = countif(recent and event == 'auth.email.requested' and outcome == 'sent'),
    starts = countif(_time >= ago(45m) and _time < ago(15m) and event == 'auth.email.requested' and outcome == 'sent' and route == '/api/auth/email/start'),
    verified = countif(_time >= ago(45m) and event == 'auth.email.verified' and route == '/api/auth/email/verify'),
    events = count(),
    rejected = countif(recent and auth and closed and toint(status) in (400,403,404)),
    slow = countif(recent and auth and closed and durationMs > 5000)
| extend signal = strcat(
    iff(limited >= 20, 'email-limits ', ''), iff(counters > 0, 'counter-failure ', ''),
    iff(authErrors >= 3, 'auth-errors ', ''), iff(appErrors >= 5, 'app-errors ', ''),
    iff(burst >= 100, 'auth-volume ', ''), iff(denied >= 10, '429s ', ''),
    iff(grants >= 10, 'invalid-grants ', ''), iff(sent >= 20, 'mail-burst ', ''),
    iff(starts >= 10 and verified == 0, 'no-verifications ', ''),
    iff(events == 0, 'telemetry-silent ', ''), iff(rejected >= 20, 'rejections ', ''),
    iff(burst >= 20 and slow * 20 > burst, 'slow-auth ', ''))
| summarize breached = countif(isnotempty(signal)) by signal
| project rule = strcat('Auth abuse and production health / ', tostring(signal)), hit = iff(breached >= 1, 1, 0)),
(['pwusage']
| where _time >= ago(60m)
| where environment == 'production' and event == 'accounts.carryover.rejected' and reason in ('nonce_mismatch', 'stale_session', 'error')
| summarize rejected = count()
| project rule = 'Domain move carry-over rejected', hit = iff(rejected >= 5, 1, 0)),
(['pwusage']
| where _time >= ago(60m)
| where environment == 'production'
| where event == 'email.delivery.complained'
    or (event == 'email.delivery.bounced' and tostring(['data']['bounceType']) == 'Permanent')
| summarize badDeliveries = count()
| project rule = 'Email bounces and complaints', hit = iff(badDeliveries >= 1, 1, 0)),
(['pwusage']
| where _time >= ago(120m)
| where environment == 'production' and event in ('email.send.sent', 'email.delivery.delivered')
| extend resendId = tostring(['data']['resendId'])
| summarize sentAt = minif(_time, event == 'email.send.sent'), delivered = countif(event == 'email.delivery.delivered') by resendId
| where isnotnull(sentAt) and sentAt < ago(30m) and delivered == 0
| summarize undelivered = count()
| project rule = 'Email silent non-delivery', hit = iff(undelivered >= 1, 1, 0)),
(['pwusage']
| where _time >= ago(60m)
| where environment == 'production' and event == 'auth.passkey.failed'
| summarize failures = count() by stage = tostring(['data']['stage'])
| project rule = strcat('Passkey failures / ', tostring(stage)), hit = iff(failures >= 10, 1, 0)),
(['pwusage']
| where _time >= ago(60m)
| where environment == 'production' and event == 'auth.email.verify-failed' and reason == 'too_many_attempts'
| summarize lockedChallenges = count()
| project rule = 'Sign-in code guessing', hit = iff(lockedChallenges >= 10, 1, 0)),
(['pwusage']
| where _time >= ago(60m)
| where environment == 'production' and event == 'account.tesla.disconnect' and outcome == 'failed'
| summarize failures = count()
| project rule = 'Tesla disconnect failures', hit = iff(failures >= 1, 1, 0)),
(['pwusage']
| where _time >= ago(60m)
| where environment == 'production'
| where event == 'tesla.refresh.failed' and outcome in ('configuration_rejected', 'not_dispatched')
| summarize failures = count() by teslaApp
| project rule = strcat('Tesla refresh failures by app / ', tostring(teslaApp)), hit = iff(failures >= 1, 1, 0))
| summarize breached = max(hit) by rule
