# Health

The API route checks administrator access and maps public outages to HTTP 503. The
[service](server/check-health.ts) returns either one public status or administrator diagnostics.
Only administrators request exact counts. Both paths run the Battery Saver watchdog when the
database responds. Its private events never affect the public status.

The [response contract](contracts/health.ts) is shared with the health page. A valid public 503
is an outage report. Malformed responses and network failures offer a retry.
