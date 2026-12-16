# One account page, and disconnecting Tesla — design

Status: approved 2026-12-16. Accounts step 2, a follow-up before piece 6 (launch).

## Why

Today two pages split one job. `/profile` holds the Tesla profile, member since, user ID, a
"Sign-in and email" card that only links to `/account`, and Delete account. `/account` holds
change email, passkeys and Sign out. People have to bounce between them. The "Sign-in and email"
card is a duplicate. And when Tesla can't be reached, `/profile` shows a "Tesla Profile Error"
alert with no way to fix it.

There is also no way to disconnect Tesla, on the web or on iOS. Today the only ways out are
deleting the account or revoking the app on Tesla's side.

## Goals

- One page, `/account`, with four sections in this order: **Account**, **Security**,
  **Connections**, **Danger zone**.
- Show Tesla details only when Tesla is connected; otherwise show a **Connect Tesla Powerwall**
  button. When Tesla can't be reached, offer **Reconnect** instead of the dead-end alert.
- **Disconnect Tesla** removes only the stored Tesla credentials. Sites, history and settings
  stay, so reconnecting picks up where it left off (user decision, 2026-12-16).
- **Sign out everywhere** sits next to Sign out.
- iOS gets all of this through its existing Settings → Account row, which opens `/account`.

## Non-goals

- No native iOS account screen. The app keeps opening the web page.
- No data deletion from Disconnect. Deleting data stays the job of Delete account.
- No retention purge yet. Discarding data for disconnected or revoked Tesla accounts after a
  set period is later work, tracked in `TODO.md`.
- No support for several Tesla accounts per account (decided in piece 4a).

## Anti-goals

- Disconnect must never leave sites half-fetched or throw errors on later visits. Afterwards
  the account looks exactly like one Tesla has revoked: the existing cron, membership and
  battery-hold paths already skip it.
- Production (accounts switch off until launch) must not change: `/profile` stays exactly as it
  is there, and the new page is never shown.

## Approaches

1. **Merge into `/account` and redirect `/profile` (picked).** One page and one URL. The iOS row
   already opens `/account`, and the gate's links already point there.
2. Keep `/profile` as the page and fold the `/account` parts into it. This keeps an old URL, but
   `/account` is the name the app, emails and gate already use. Two URLs would survive either way.
3. A native iOS account screen. It would duplicate every web flow (email change, passkeys, Tesla
   OAuth) for little gain while the app is in beta. Ruled out above.

## The page

```
Account
  Sign-in email   owner@example.com        [Change]
  Member since    March 2024
  User ID         …                         Admin →        (admins)

Security
  Passkeys        list, Add, Remove
  [Sign out]  — this browser only
  [Sign out everywhere]  — every browser, the app and connected apps

Connections
  Tesla
    connected:      photo, name, Tesla email  [Reconnect] [Disconnect]
    unreachable:    "We couldn't reach Tesla." [Reconnect]
    not connected:  [Connect Tesla Powerwall]
  (the existing connect notice alert from readConnectNotice shows here)

Danger zone
  [Delete account…]  → /account-delete (unchanged)
```

- **One mode only: switch on.** If signed out, show `SignInRequired` as today. With the switch
  off, `/account` keeps its current behaviour (user decision 2026-12-16: no switch-off variant).
- **`/profile` while the switch is off** stays exactly as it is now, including its no-sites
  redirect. Piece 6 deletes it.
- Remove the "Sign-in and email" card.
- The new page has no redirect for users with no sites. An account with no sites still needs it,
  to connect Tesla, sign out or delete itself.
- With the switch on, `/profile` redirects (temporary, since it depends on the switch) to
  `/account`. The `GlobalHeader` links keep `href="/profile"`, because the header is a client
  component and can't read the switch, but they are labelled "Account".
- Sign out stays local to the browser. Answering the earlier question: web Sign out does not sign
  the app out. Sign out everywhere does, the next time the app comes to the foreground. Reuse
  `SignOutEverywhere` from `components/site/`.

## Disconnect Tesla

`POST /api/account/tesla/disconnect` needs a signed-in session, the accounts switch on (404 when
off), and the
same same-origin check as the other account POSTs. In one statement on the `User` row it:

- sets `access_token`, `refresh_token` and `refresh_token_fp` to `NULL`;
- sets `tesla_refresh_state = 'reconnect_required'` and `auth_status = 'revoked'`, the state a
  Tesla-side revoke already produces (`tesla-token-repo.ts:259`);
- clears any refresh lease (`is_refreshing = 0`, `refresh_lock_expires = 0`);
- bumps `tesla_credential_generation`, so an in-flight refresh can't write tokens back;
- sets a new `tesla_disconnected_at timestamptz`, cleared on the next successful connect. The
  later retention purge keys off it.
- keeps `tesla_subject`, so the account stays tied to its Tesla identity. Reconnecting works only
  with the same Tesla account, which keeps today's one-Tesla-account rule (my call).

It answers 204, and 409 if Tesla is already disconnected. The browser then shows a confirmation
that links to Tesla's revoke page, `https://auth.tesla.com/user/revoke/consent?revoke_client_id=…`,
for the account's `connection_client` app. Share one helper with `account-delete/done/page.tsx`;
this also closes the `TODO.md` entry about that page using the wrong client ID.

After Disconnect, the gate (`reauth.ts`) answers `tesla-reconnect`, because the subject is kept
and the tokens are gone. Site pages show the existing Reconnect Tesla screen. The iOS app sees
the same answer on its next foreground and lands on its Connect Tesla screen, so no app change
is needed.

A confirm step comes before the POST: "Disconnect Tesla? Grid Squirrel stops updating your homes.
Your history and settings stay, and reconnecting picks up where you left off." Follow
`docs/voice-and-terms.md`.

**Shared homes:** a site fetches with `Site.tesla_connection_user_id`. `SiteRepo.repairConnections`
already moves a site off a member with no `refresh_token` or `auth_status = 'revoked'` before
cron selection, so a shared home keeps updating through another member. A sole member's homes
show the existing "not updating" state.

## iOS

- No new native UI. Settings → Account already opens `/account`. Disconnect and Sign out
  everywhere come through the page.
- Demo mode keeps hiding the Account row (`AccountSettingsPresentation`). A separate check, not
  part of this spec, walks the demo and Settings end to end in the simulator.

## Also in this branch

- With the switch on, copy and links that say "profile" (header, support page) say "Account".
- Piece 6 (launch) deletes `/profile` and makes the redirect permanent. Add that to its list.
- Add a `TODO.md` entry for the retention purge of disconnected or revoked Tesla accounts, keyed
  on `tesla_disconnected_at` and, for older revokes, `auth_status = 'revoked'`.
- Update `Authentication.md` (Disconnect, sign-out scopes) and the privacy page (what Disconnect
  keeps).

## Observability

- `account.page.viewed` via `observePage('/account')`. The `/profile` redirect logs nothing extra.
- `account.tesla.disconnect` with `outcome: 'disconnected' | 'already_disconnected' | 'failed'`
  and `connectionClient`. No user ID, email or Tesla subject.
- An Axiom monitor on `account.tesla.disconnect outcome=failed`: alert on any failure in 1 hour.
- **Operator first check:** for an account whose disconnect failed, look at the `User` row's
  `tesla_refresh_state`, `auth_status` and `tesla_disconnected_at`.

## Left to the builder

- The confirm UI: inline panel or dialog. Match `SignOutEverywherePanel`.
- Splitting the page into section components under `components/account/`.
- The migration name. Generate it with `npm run db:migration:create`.
