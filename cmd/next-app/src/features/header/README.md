# Header

[GlobalHeader](components/GlobalHeader.tsx) owns the responsive navigation. Keep the root layout cacheable. The browser checks session presence before starting [news checks](use-header-news.ts). Desktop and mobile links share the same read timestamp and three-hour timer.

Both layouts render [AccountControls](components/AccountControls.tsx). [Session presence](use-session-presence.ts) uses the shared auth response classifier. Only explicit sign-out hides the controls. Expired sessions retain the logout action.
