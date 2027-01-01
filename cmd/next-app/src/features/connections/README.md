# Connections

[Connections](components/Connections.tsx) displays grants for one home. Changing homes resets the panel, including any token shown once after creation. [Sign out everywhere](components/SignOutEverywhere.tsx) is also used by the account page.

[Browser requests](connections-client.ts) use the [OAuth contract](../../lib/oauth/types.ts). Keep authorization and grant persistence in the existing OAuth routes and repository. The [page origin](use-page-origin.ts) supplies both billing examples and the MCP address.
