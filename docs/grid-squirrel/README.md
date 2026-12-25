# Grid Squirrel

**Use power when it costs less**

Grid Squirrel helps you see what drives your electricity bill, find cheaper times to run everyday jobs and save stored solar energy for the evening peak.

![Horizon artwork with the squirrel on a power line over town](assets/horizon-hero.png)

## Review the proposal

Open [index.html](index.html) locally in a checkout of the repository. The presentation uses the web app’s existing fonts, artwork and screenshots. No server or build is needed.

- Switch between **Horizon** and **Voltage** to see the daytime and nighttime versions of the town.
- In **Website**, compare the dishwasher and EV charging examples. The rates and savings are illustrative.
- In **Identity**, select an appearance and click either icon to enlarge it. Check the power line, eye and lightning bolt in the tail at small sizes too.

| Horizon                      | Voltage                  | Purple tint                       | Teal tint                            | Clear                           |
| ---------------------------- | ------------------------ | --------------------------------- | ------------------------------------ | ------------------------------- |
| ![Light](assets/default.png) | ![Dark](assets/dark.png) | ![Purple](assets/tinted-dark.png) | ![Teal](assets/tinted-dark-teal.png) | ![Clear](assets/clear-dark.png) |

## Identity and copy

The **Fuller Cheek** profile keeps the squirrel facing right with fine ear tufts and a broad cheek that tapers toward the nose. The rising power line connects the icon to the town below. The [solar acorn](assets/solar-acorn.svg) is a secondary illustration.

Use “Use power when it costs less” for the App Store subtitle and the website headline. “Store sunshine. Spend wisely.” works for solar campaigns. Lead with the bill, solar and battery. Show EV charging as one job Smart Shift can schedule alongside everyday choices like running the dishwasher.

Use “battery” in brand copy. Reserve “Powerwall” for Tesla-specific screens. The welcome mockup reflects the current sign-in flow. Sign-in providers can change independently of the identity. Follow the [product vocabulary](../voice-and-terms.md) for Smart Shift and Battery Saver.

## Source files and scope

Open [Grid Squirrel.icon](Grid%20Squirrel.icon) in Icon Composer to edit the layered icon. The [assets folder](assets/) contains editable SVG artwork and PNG exports for the proposal, including social artwork and phone wallpapers.

The layers are grouped into three (eye, body, glow) because Xcode allows at most four groups; the app copy at `cmd/ios-app/PWUsage/AppIcon.icon` is identical.

This proposal leaves the shipping apps, sign-in flow, bundle identifiers and store listing unchanged. Confirm name and domain availability before launch.
