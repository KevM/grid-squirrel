# Grid Squirrel rename — step 1 design

**Status:** draft for review · 2026-12-13

## Goal

Ship the Grid Squirrel name and identity in the web app, the iOS app, the widgets, TRMNL and the
App Store listing, on the current domain and with the current Tesla sign-in. Nobody signs in
again, and no saved setting changes.

Step 2 is separate and comes later, before the public App Store launch: our own accounts, the move
to `gridsquirrel.app`, and Tesla as a connected data source.

The visual identity is the Horizon / Voltage brand kit in `docs/grid-squirrel/` (PR #618). This doc
says where the kit goes. It does not restate the kit.

## Name and voice

- In everything users read, the name is **Grid Squirrel**: two words, both capitalized.
  `GridSquirrel` is only for domains and handles.
- The headline and App Store subtitle are **"Use power when it costs less."** "Store sunshine. Spend
  wisely." is kept for solar campaigns.
- Tesla and Powerwall wording stays where it is accurate. Tesla is the main integration, and
  Enphase is unlikely for now.
- Smart Shift, Battery Saver and the rest of the word list keep their names.
- `docs/voice-and-terms.md` becomes the Grid Squirrel voice guide:
  - Replace "pwusage" with "Grid Squirrel".
  - Replace the inferred **Calm** principle with something closer to the product: plain and a
    little playful. Whimsy belongs in brand surfaces, never in alerts or battery controls (the
    kit's acorn rule).
  - Add the naming rule above.

## In scope

### iOS
- `CFBundleDisplayName`: `pwusage` → `Grid Squirrel` (`PWUsage/Info.plist`). Check that the
  Home Screen label isn't cut off; if it is, fall back to `GridSquirrel`.
- App icon: replace `PWUsage/AppIcon.icon` with the kit's `Grid Squirrel.icon`. Remove the legacy
  `AppIcon.appiconset` if the `.icon` covers every deployment target.
- The welcome and sign-in screen carries the identity: Horizon artwork in light mode and Voltage in
  dark mode, the wordmark, and the headline. Screens after sign-in keep the current power colors
  (the kit says the same).
- Visible strings that say pwusage or PWUsage. Examples: the widget's "Open pwusage to refresh…",
  and the Live Activity's "Stopped in pwusage", "Backup reserve changed outside pwusage" and "Open
  pwusage for details". The plan lists every one, found by grep.
- The widget gallery name "Today's Energy" stays.
- App Store screenshots: regenerate them with the `PWUsageScreenshots` target, using the kit's
  three captions.

### App Store Connect (approved)
- App name "Grid Squirrel", subtitle "Use power when it costs less", plus the description,
  keywords and screenshots. Set with `asc`; they go live with the next build that is submitted.
- TestFlight "What to Test" text for that build mentions the new name.

### Web (`cmd/next-app`)
- `social-metadata.ts`: `SITE_NAME` and `APP_TITLE` become `Grid Squirrel` (keep the preview
  suffix). Page `title` metadata that says "Powerwall Usage" uses the shared constant.
- The header wordmark (`GlobalHeader`), the footer, and the home, about, iOS, support, privacy,
  terms, no-sites, account-delete, MCP and TRMNL pages.
- Icons and social images:
  - `app/icon.png`, `app/apple-icon.png`, `public/favicon.ico` and `public/apple-touch-icon*.png`
    come from the kit mark.
  - The `og` route and `public/social` use the Horizon / Voltage social artwork.
  - Update `public/mcp-icon.png` and `public/trmnl-icon*.png` too.
- The landing and about pages use the kit's website concept: the hero, the "Now or later?" Smart
  Shift sample, and the battery section. The dashboard is not restyled.
- Copy strings, for example:
  - "This changes the rates PWUsage uses…" and "Sent to Tesla… PWUsage will check again."
  - "PWUsage is free, and loading years of Tesla data…"
  - "Update PWUsage to continue."
  - The text of the AI rate-plan handoff prompt.
  - The MCP server `title` (`'PWUsage'` → `'Grid Squirrel'`). The MCP server `name` stays.

### TRMNL
- The page titles and "Add the Powerwall Usage plugin in TRMNL…" text, plus the plugin icon
  files we serve.
- The marketplace listing name and icon are changed by hand in the TRMNL account, outside the
  code.

### Domains
- `gridsquirrel.app` and `getgridsquirrel.com` (Cloudflare) get a 302 redirect to
  `https://pwusage.fm.rodeo`, keeping the path and adding `?via=gridsquirrel`. Use 302, not 301:
  browsers cache a 301 for a long time, and in step 2 the redirect reverses direction. Use Cloudflare redirect rules. No Vercel project
  domain yet, so cookies, OAuth and Tesla registration don't change.

### Transition copy (until step 2)
These lines tell people they are in the right place even though the address and Tesla's
screen still say pwusage. They come from one shared constant per app, so step 2 can delete them in
one change.

- **Sign-in, web and iOS**, under "Log in with Tesla": "Tesla will ask you to allow **pwusage**.
  That's us, Grid Squirrel's earlier name." This matters most, because Tesla's consent screen
  shows the old name.
- **Web footer:** "Grid Squirrel was called PWUsage. Same app, same account, and the same
  address for now."
- **Support page FAQ:** "Why does the address say pwusage?" The answer: "Grid Squirrel used to be
  called PWUsage. We're keeping pwusage.fm.rodeo for now so your sign-in, TRMNL display and
  connected apps keep working. When we move to gridsquirrel.app, the old links will still work."
- **Arriving from the new domain:** the Cloudflare redirect adds `?via=gridsquirrel`. Pages that
  see it show a banner people can close: "You're in the right place. Grid Squirrel lives at
  pwusage.fm.rodeo while we finish the move." The banner removes the parameter from the address
  and doesn't show again after it is closed. Only marketing pages show it; sign-in, OAuth and API
  routes ignore the parameter.

## Out of scope (unchanged on purpose)

- **Domain:** `pwusage.fm.rodeo`, along with Tesla partner registration, OAuth issuer, cookies
  and TRMNL URLs. These move in step 2.
- **Tesla developer app name.** Tesla doesn't allow renaming it, so the Tesla consent screen keeps
  showing the old name until step 2 registers a new app (if that turns out to be needed).
- **Internal identifiers:**
  - bundle IDs (`fm.rodeo.pwusage…`) and the BGTask identifier
  - the URL scheme `pwusage://` and the logger subsystem
  - the `X-PWUsage-App-Version` header and `urn:pwusage:integrations:v1`
  - the `pwusage-rate-plan-handoff/v1` schema
  - env vars, the database, the Axiom dataset, the Xcode targets, and the `PWUsageCore` /
    `pwusage-core` names
  - repo docs that describe code (`AGENTS.md` and others). These get a single note: "Grid Squirrel
    (code name PWUsage)".
- **Support and contact email:** moves in step 2.
- **Announcement:** no news post, release email or marketing. A separate marketing pass happens
  once everything is ready.
- **Sign-in:** the provider stays the same. Sign-in only gets the new artwork.

## Guard against misses

Add one web test and one iOS test that fail if a user-visible string contains `pwusage`,
`PWUsage` or `Powerwall Usage`. Each test has an explicit allowlist for the identifiers above
(scheme, header, URN, schema, domain). This keeps the old name from creeping back in new copy.

## Rollout

1. Merge the brand kit (PR #618).
2. Web PR: name, copy, icons, social images and landing-page hero, plus the guard test. Deploy to
   beta, then production.
3. iOS PR: display name, icon, welcome screen, strings, guard test and screenshots. Then a
   TestFlight build, and the `asc` metadata update with it.
4. Cloudflare redirects for both domains, done any time.
5. Manual work: the TRMNL listing.

Web and iOS can ship independently. For a beta user, seeing the new name on one before the other
is fine.

## Open questions

- Is "Grid Squirrel" cut off under the iOS Home Screen icon? Check on a device. The fallback is
  `GridSquirrel`.
- Does the kit's `.icon` need a separate widget or Live Activity glyph (`pwusage-glyph`)? Yes.
  The sunburst battery was the old PWUsage logo, so `squirrel-glyph` replaced it on 2026-12-29.
