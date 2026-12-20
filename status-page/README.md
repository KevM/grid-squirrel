# Grid Squirrel service status

The [pilot runbook](../docs/operations/pilot-monitoring.md) covers verification, escalation and notices.
Only the two files in `public/` belong on the independent static host. No build,
app account, network API, tracking or deployment workflow is required. Open
`public/index.html` locally to preview. The checked-in copy intentionally has no live claims.

## Prepare a public update

Work in a private staging copy of the two public files. In `notices.js`, replace
the empty object with entries for verified components only. Synthetic example for a drill:

```js
window.notices = {
  readings: {
    state: "maintenance",
    message: "We’re updating energy history. Check the time of your last reading.",
    updated: "2030-01-01T12:00:00Z",
    until: "2030-01-01T13:00:00Z"
  }
};
```

- Use `app`, `signin`, `tesla`, `readings`, `battery` or `integrations` once each.
  Preserve unrelated current updates. States are `maintenance`, `outage`,
  `recovered` and `operational`. Remove an entry to withdraw it.
- Only trusted publishers may edit this executable file. Write plain public copy,
  using JSON string escaping. Never paste reports, logs or customer data.
- Use UTC to the minute with seconds set to 00. Set `updated` to the last check
  and `until` to the next required review. Include the next public update time
  in active incident copy. Renew only after checking again.
- Missing, disabled, future, malformed or expired updates leave the affected
  service unverified. Expiry uses the viewer’s clock, checked every 30 seconds
  and on return. Reload to pick up new notices. A clock error can skew validity.
- Run `node --check public/notices.js` on the staging copy. Preview all six rows
  before release. The repository check `node --test status.test.mjs` expects
  the empty default and exercises synthetic updates with a simulated clock and DOM.
