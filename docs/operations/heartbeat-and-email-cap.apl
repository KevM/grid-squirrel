union
(['pwusage']
| where _time >= ago(1560m)
| where environment == 'production' and event == 'request.completed'
| where route in ('/api/cron/heal-gaps', '/api/cron/archive-history', '/api/cron/check-users')
| summarize last = max(_time) by route
| extend maxAge = case(route == '/api/cron/heal-gaps', 5h, 26h)
| summarize healthyJobs = countif(now() - last <= maxAge)
| project rule = 'Cron heartbeat missing', hit = iff(healthyJobs < 3, 1, 0)),
(['pwusage']
| where _time >= ago(1440m)
| where _time >= startofday(now())
| where environment == 'production' and event == 'email.send.sent'
| summarize sentToday = count()
| project rule = 'Email near daily cap', hit = iff(sentToday >= 80, 1, 0))
| summarize breached = max(hit) by rule
