# TRMNL displays

[Screen configuration](domain/trmnl-component-config.ts) normalizes stored selections and rotation. [Rendering](presentation/renderer.ts) uses a [render context](presentation/types.ts) for full, half and quadrant layouts. Keep rendering independent of database access, requests and Tesla refreshes.

The [preview document](presentation/trmnl-preview-document.ts) wraps the same markup for the [live preview](components/TrmnlLivePreview.tsx) and [demo](presentation/demo-screen.ts). Run the renderer tests and compare the full-screen snapshot when changing markup.
