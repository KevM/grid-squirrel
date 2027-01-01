# EV calendar routes

[Calendar HTTP helpers](calendar-http.ts) keep JSON responses private, check the signed-in member’s site access and reject cross-origin writes before reading the body. Manual sync and deletes accept empty requests. Timeline keeps its own rejection codes and logging. MapKit token issuance uses site access directly.

Keep route paths and request validation here. [EV calendar](../../../../../features/ev-calendar/README.md) owns scheduling, storage and feed processing.

Pass the request’s background scheduler to [edit refresh](../../../../../features/ev-calendar/server/calendar-edit-refresh.ts). Routes decide whether a sync is needed and which extra fields to include in the response.
