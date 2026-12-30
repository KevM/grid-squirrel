# Utility settings page

Issue [#797](https://github.com/gridsquirrel/grid-squirrel/issues/797). Size: small change. Design approved 2026-12-30.

**Why.** Billing start day and rate plans both describe the bill from your utility. iOS gives them separate settings rows; the web already puts them on one page. One Utility page removes an iOS row and gives both apps the same hierarchy. It also fits the Utility Service direction in #893.

**Goals**

- iOS Settings has one **Utility** row in place of Bill start day and Rate Plans. It is the default page on iPad.
- The page has a **Billing Cycle** section, then **Rate Plans**. Bill start day shows its value ("Day 14") and opens the existing picker in a sheet.
- Bill start day stays usable while rate plans load and after they fail to load.
- Web: "Billing and Rate Plans" becomes **Utility**, with sections **Billing Cycle** and **Rate Plans**.
- The support page, READMEs and voice guide use the new names.

**Non-goals.** API or database changes, the rest of #893, and changes to the rate plan editor.

**Constraints**

- The web URL stays `section=billing`, so existing links work.
- The first-run billing day prompt and the Rate Plans sheets opened from Bill and Solar System stay as they are, with no Billing Cycle section.

**Approaches**

1. One page with both sections. **Picked:** fewest taps, and it matches the web.
2. A Utility page linking to two subpages. Smaller code change, but adds a tap to reach rate plans.
3. Move the day picker into Rate Plans and keep that title. Smallest change, but the title hides the setting.

**Observability.** This moves existing screens and adds no server work, so there are no new events or monitors. Saves use the same endpoints and server action as before.

**Builder's calls**

- The iOS Utility row shows no value; the day appears on the page.
- The web field label changes from "Billing Cycle Start Day" to "Bill start day", matching iOS.
