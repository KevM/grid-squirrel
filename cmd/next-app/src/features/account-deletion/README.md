# Account deletion

The [review page](../../app/account-delete/page.tsx) loads the signed-in user's sites through `server/account-deletion-service.ts`. The form sends the confirmation through `components/account-deletion-request.ts`. Only the [route](../../app/api/user/route.ts) handles the session, origin, HTTP response and cookies.

- `contracts/deletion.ts` defines confirmation, legacy selection validation and the response that acknowledges primary removal. Pending archive work remains a separate state.
- The service checks Battery Saver before removal. The repository rechecks under transaction locks so a newly started hold or an outstanding reserve readback can still prevent deletion.
- Keep the legacy selection guard in the route, service and repository. Older clients may send an empty list. A caller cannot select another member's home for deletion.
- [The removal transaction](server/account-deletion-repo.ts) checks [reserve readback](server/deletion-readback.ts) before [personal data and membership removal](server/remove-account-data.ts). [Site classification](server/deletion-sites.ts) shares the retained member rule between review and locked deletion. Archive verification and surviving-site connection repair run after commit.

Run `npm run test:hold:postgres` from the web app to exercise deletion and reserve safety with disposable databases.
