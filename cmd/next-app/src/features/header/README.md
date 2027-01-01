# Header

[GlobalHeader](components/GlobalHeader.tsx) owns the responsive navigation. Keep the root layout cacheable. The browser checks session presence before starting [news checks](use-header-news.ts). Desktop and mobile links share the same read timestamp and three-hour timer.

Both layouts render [AccountControls](components/AccountControls.tsx). [Session presence](use-session-presence.ts) uses the shared auth response classifier. Only explicit sign-out hides the controls. Expired sessions retain the logout action.

[HeaderLiveStats](components/HeaderLiveStats.tsx) owns expansion and the [site store](../site-state/README.md) subscription. [Header metrics](presentation/header-metrics.ts) converts watts to display values and applies the same 100 W activity threshold to grid and battery. [HeaderMetricsStrip](components/HeaderMetricsStrip.tsx) pairs each reading with its sparkline and scale. Only the grid series uses signed strokes.
