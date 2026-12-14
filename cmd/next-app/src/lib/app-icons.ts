/**
 * Browser-tab icons, one per color scheme. Both carry a media query so a
 * browser never falls back to the last link and shows the dark icon in light
 * mode. An `app/icon.png` file would replace these links, so the 1024 px icon
 * lives at `public/icon.png` instead; the MCP server and share cards use it.
 * The Home Screen icon stays `app/apple-icon.png`: iOS has no dark web clip.
 */
export const APP_ICONS = {
    icon: [
        { url: '/brand/favicon-light.png', type: 'image/png', sizes: '512x512', media: '(prefers-color-scheme: light)' },
        { url: '/brand/favicon-dark.png', type: 'image/png', sizes: '512x512', media: '(prefers-color-scheme: dark)' },
    ],
};
