/** Single source for the product name and the temporary "formerly PWUsage" copy. */
export const BRAND_NAME = 'Grid Squirrel';
export const BRAND_TAGLINE = 'Use power when it costs less.';
export const FORMER_NAME = 'PWUsage';

/** Where people write for help; also the reply-to on every email we send. */
export const SUPPORT_EMAIL = 'support@gridsquirrel.app';

/** Query parameter marking links shared under the new name. */
export const VIA_PARAM = 'via';
export const VIA_VALUE = 'gridsquirrel';

/** The former name still appears in Tesla’s list of connected apps. */
export const TRANSITION_COPY = {
  signInNote: 'Tesla will ask you to allow “pwusage”, our earlier name.',
  footer: 'PWUsage is now Grid Squirrel. Your account stays the same.',
  supportQuestion: 'Why does Tesla call the app “pwusage”?',
  supportAnswer:
    'PWUsage was our original name. You may still see it when you connect your Tesla account or review your connected apps.',
  redirectBanner:
    'PWUsage has moved to gridsquirrel.app.',
  teslaAppListing: 'Tesla lists us as “pwusage”.',
} as const;
