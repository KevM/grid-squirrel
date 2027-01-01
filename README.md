# Grid Squirrel

Grid Squirrel helps you time heavy energy use for when grid power is cheapest and save your Tesla Powerwall charge for when rates spike. Rooftop solar is optional.

A Time of Use rate plan splits the day into periods such as Peak and Off-Peak. Your utility may pay a different rate for exported solar than it charges for grid power. Grid Squirrel shows your imports, exports and estimated costs by rate period so you can see when it makes sense to run a job or use stored energy.

- **Live and History** show how your home, Powerwall, grid and solar exchange energy.
- **Bill estimates** show your bill so far and what you might pay at the end of the billing cycle.
- **Smart Shift** estimates the cheapest time to start a job, such as charging your car or running the dishwasher. You can add a calendar to plan charging around upcoming drives.
- **Battery Saver** spares your Powerwall during a big job by raising its backup reserve, then restores your previous reserve.
- **Solar System** shows how your panels are performing and estimates savings and payback.

[Open the web app](https://gridsquirrel.app/) · [Join the iPhone and iPad beta](https://gridsquirrel.app/ios) · [Set up a TRMNL display](https://gridsquirrel.app/trmnl) · [Get support](https://gridsquirrel.app/support)

## Developers

See [`AGENTS.md`](./AGENTS.md) for repo-wide guidance, [`cmd/next-app/AGENTS.md`](./cmd/next-app/AGENTS.md)
for the web app, and [`cmd/ios-app/AGENTS.md`](./cmd/ios-app/AGENTS.md) for the native app.

### Running Grid Squirrel locally

- **Web app**. Follow the [local database and device setup](./cmd/next-app/README.md#testing-on-a-device). The sandbox uses PostgreSQL with the Supabase extensions required by this project.
- **iPhone and iPad app**. Follow the [iOS setup instructions](./cmd/ios-app/README.md).

UptimeRobot checks production every five minutes. The manual [production uptime check](.github/workflows/uptime.yml) uses no secrets. See the [monitoring runbook](docs/operations/observability.md#auth-abuse-and-production-health).

### GitHub Actions CI/CD Configuration

The GitHub Actions workflow (`.github/workflows/ci.yml`) automates building, testing, database backups, migrations, and deployments to Vercel.

[PR checks](.github/workflows/pr.yml) calls CI for new commits, opened or reopened PRs, base branch changes and the `preview` label. Other labels and metadata edits skip the caller and leave existing checks alone.

For PRs targeting `main` directly, **Verify Migrations (Prod -> Dev)** accepts an advance during CI if the tested merge used the event’s base and GitHub confirms a forward move with no migration or verification input changes. This includes checking both sides of renames. Changes to migration directories, web scripts, package manifests or verification workflows require fresh checks. Missing or ambiguous comparisons, including 300 or more files, fail closed. Stacked PRs still need the live parent chain. The required rehearsal outcome and branch protection rules are unchanged.

Add the `preview` label to a same-repository web PR to rerun CI and deploy it to both shared beta hostnames after checks pass. Further pushes refresh beta while the label stays on. Remove the label to stop future deployments. This leaves the current beta online. Anyone testing another labelled PR can replace it, so coordinate shared beta testing. PR migration checks use [disposable PostgreSQL](docs/dev-database-copy.md). Before deploying, CI [updates the shared Preview database](docs/dev-database-copy.md#update-preview-or-local-dev) from main. PRs with unmerged migration changes must test them locally. See [production migrations and rollback](cmd/next-app/README.md#production-migrations) before dispatching CI on `main`.

To configure CI/CD, set the following secrets in your GitHub repository (**Settings > Secrets and variables > Actions**):

| Secret Name | Required For | Description |
|---|---|---|
| `DATABASE_URL` | Production Migrations & Backups | The production PostgreSQL database connection string. Used to run migrations and perform backups before migrations. |
| `DEV_DATABASE_URL` | Development & Previews | Shared Dev Supabase connection for the Preview migration step. Ordinary PR checks use disposable PostgreSQL. |
| `DEV_CRON_SECRET`, `PROD_CRON_SECRET` | Manual cron provisioning | Scope each to its own GitHub environment. Follow the [cron rollout instructions](cmd/next-app/README.md#cron-authorization) before changing either value. |
| `BACKUP_BLOB_READ_WRITE_TOKEN` | Database Backups | Read-write token for a **private** Vercel Blob store. Used to upload database backups before migrations run. Never use a public store: backups contain user data and Tesla tokens. |
| `VERCEL_TOKEN` | Vercel Deployment | Vercel Personal Access Token used to authenticate deployments. |
| `VERCEL_ORG_ID` | Vercel Deployment | Vercel Organization ID. |
| `VERCEL_PROJECT_ID` | Vercel Deployment | Vercel Project ID. |
| `DISCORD_WEBHOOK` | Notifications | Discord webhook URL used to send deployment status notifications. |
| `DISCORD_EGRESS_WEBHOOK_URL` | Notifications | Discord webhook URL for the weekly egress check report (#egress channel). |

## License

Grid Squirrel is source-available under the [Functional Source License, Version 1.1, ALv2 Future License](LICENSE.md)
(FSL-1.1-ALv2), copyright Kevin Miller. You may use, modify and self-host it for any purpose except a
Competing Use, such as offering it, or a substitute for it, as a commercial product or service. Each
version becomes available under the Apache License 2.0 two years after it is released.

The license grants no rights to the Grid Squirrel name, logo or app icon. Tesla and Powerwall are
trademarks of Tesla, Inc. Grid Squirrel is not affiliated with Tesla.
