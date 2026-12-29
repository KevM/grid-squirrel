/** Single source for the product name and the temporary "formerly PWUsage" copy. */
export const BRAND_NAME = 'Grid Squirrel';
export const BRAND_TAGLINE = 'Use power when it costs less.';
export const FORMER_NAME = 'PWUsage';

/** Where people write for help; also the reply-to on every email we send. */
export const SUPPORT_EMAIL = 'support@gridsquirrel.app';

/** Query parameter marking links shared under the new name. */
export const VIA_PARAM = 'via';
export const VIA_VALUE = 'gridsquirrel';

/** New Tesla connections use the Grid Squirrel app. Older ones stay on “pwusage” until the person reconnects. */
export const TRANSITION_COPY = {
  signInNote: 'Tesla may ask you to allow Grid Squirrel.',
  footer: 'PWUsage is now Grid Squirrel. Your account stays the same.',
  supportQuestion: 'Why does Tesla list an app called “pwusage”?',
  supportAnswer:
    'PWUsage was our original name. Older Tesla connections may still appear as “pwusage” until you reconnect. New connections use Grid Squirrel.',
  redirectBanner:
    'PWUsage has moved to gridsquirrel.app.',
  teslaAppListing: 'Older connections may appear as “pwusage”.',
} as const;
