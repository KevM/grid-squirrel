union
(['pwusage']
| where _time >= ago(10m) and environment == 'production' and event in ('history-archive.erasure.blocked', 'history-archive.erasure.overdue', 'history-archive.erasure.check-failed', 'history-archive.erasure.verified-late')
| summarize blocked = count()
| project rule = 'Archive erasure blocked', hit = iff(blocked > 0, 1, 0)),
(['pwusage']
| where _time >= ago(10m) and environment == 'production' and event == 'emergency.read-failed'
| summarize failures = count()
| project rule = 'Emergency control unavailable', hit = iff(failures > 0, 1, 0)),
(['pwusage']
| where _time >= ago(15m) and environment == 'production'
| where event in ('battery-hold.reserve-unconfirmed', 'battery-hold.verification-failed')
| summarize failures = count()
| project rule = 'Battery Saver reserve unconfirmed or verification failed', hit = iff(failures > 0, 1, 0)),
(['pwusage']
| where _time >= ago(10m) and environment == 'production' and event == 'battery-hold.reserve-command'
| summarize commands = count()
| project rule = 'Battery Saver command burst', hit = iff(commands >= 10, 1, 0)),
(['pwusage']
| where _time >= ago(15m)
| where environment == 'production' and route == '/api/health'
| where event in ('battery-hold.watchdog.ok', 'battery-hold.watchdog.overdue', 'battery-hold.watchdog.failed')
| summarize samples = count(), latest = max(_time), healthy = maxif(_time, event == 'battery-hold.watchdog.ok')
| project rule = 'Battery Saver overdue or check unavailable', hit = iff(samples > 0 and healthy == latest, 0, 1)),
(['pwusage']
| where _time >= ago(10m) | where event == 'mobile.bill-shadow.mismatch' | summarize mismatches = count()
| project rule = 'Bill shadow mismatch', hit = iff(mismatches >= 1, 1, 0)),
(['pwusage']
| where _time >= ago(10m)
| where environment == 'production' and route startswith '/api/cron/'
| where event == 'request.failed'
    or (event == 'request.completed' and (toint(status) >= 500 or toint(status) == 401))
    or (event in ('cron.restore-reserve.site', 'cron.heal-gaps.site') and level == 'warn')
| summarize failedRequests = dcount(requestId) by route
| project rule = strcat('Cron job failures / ', tostring(route)), hit = iff(failedRequests >= 1, 1, 0)),
(['pwusage']
| where _time >= ago(10m) and environment == 'production'
| where event in ('support.audit.failed', 'support-access.end-audit.failed', 'support-access.purge.failed', 'support-access.purge.missed', 'support-access.purge.overdue')
| summarize failures = count()
| project rule = 'Support access audit failed', hit = iff(failures > 0, 1, 0)),
(['pwusage']
| where _time >= ago(15m)
| where environment == 'production' and event == 'email.send.quota-exceeded'
| summarize quotaHits = count()
| project rule = 'Email quota exceeded', hit = iff(quotaHits >= 1, 1, 0)),
(['pwusage']
| where _time >= ago(15m)
| where environment == 'production'
| where event in ('email.send.failed', 'email.send.unconfigured')
| summarize failures = count()
| project rule = 'Email send failures', hit = iff(failures >= 1, 1, 0)),
(['pwusage']
| where _time >= ago(15m)
| where environment == 'production'
| where event in ('email.webhook.rejected', 'email.webhook.unconfigured')
| summarize rejected = count()
| project rule = 'Email webhook rejected', hit = iff(rejected >= 1, 1, 0)),
(['pwusage']
| where _time >= ago(45m)
| where environment == 'production' and route == '/api/trmnl/markup'
| where event in ('trmnl.markup.failed', 'trmnl.background-refresh.failed', 'trmnl.live-refresh.threw', 'request.failed')
    or (event == 'trmnl.live-refresh.no-fresh-data' and level == 'warn')
    or (event == 'request.completed' and toint(status) >= 500)
| summarize failedRequests = dcount(requestId) by siteId
| project rule = strcat('Repeated TRMNL failures / ', tostring(siteId)), hit = iff(failedRequests >= 3, 1, 0)),
(['pwusage']
| where _time >= ago(15m)
| where environment == 'production'
| where event == 'tesla.auth.revoked'
    or (event == 'tesla.refresh.state-changed' and toState == 'reconnect_required')
    or (event == 'tesla.refresh.failed' and outcome == 'credential_rejected')
| extend target = coalesce(siteId, accountId)
| summarize affectedAccounts = dcount(target)
| project rule = 'Tesla auth revocation burst', hit = iff(affectedAccounts >= 2, 1, 0)),
(['pwusage']
| where _time >= ago(30m)
| where environment == 'production' and event == 'tesla.refresh.lease-expired'
| summarize expiredLeases = count()
| project rule = 'Tesla dead refresh lease', hit = iff(expiredLeases >= 2, 1, 0)),
(['pwusage']
| where _time >= ago(15m)
| where environment == 'production'
| where event in ('tesla.refresh.outcome-write-deferred', 'tesla.refresh.cleanup-deferred')
| summarize deferredWrites = count()
| project rule = 'Tesla refresh persistence failure', hit = iff(deferredWrites >= 1, 1, 0)),
(['pwusage']
| where _time >= ago(5m)
| where environment == 'production' and event == 'tesla.sign-in.misconfigured'
| summarize misconfigured = count()
| project rule = 'Tesla sign-in misconfigured', hit = iff(misconfigured >= 1, 1, 0))
| summarize breached = max(hit) by rule
