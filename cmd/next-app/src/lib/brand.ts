/** Single source for the product name and the temporary "formerly PWUsage" copy. */
export const BRAND_NAME = 'Grid Squirrel';
export const BRAND_TAGLINE = 'Use power when it costs less.';
export const FORMER_NAME = 'PWUsage';

/** Where people write for help; also the reply-to on every email we send. */
export const SUPPORT_EMAIL = 'support@gridsquirrel.app';

/** Query parameter marking links shared under the new name. */
export const VIA_PARAM = 'via';
export const VIA_VALUE = 'gridsquirrel';

/** Transition copy, deleted in one change once the domain moves (step 2). */
export const TRANSITION_COPY = {
  signInNote: 'Tesla will ask you to allow “pwusage”, our earlier name.',
  footer: 'Grid Squirrel was called PWUsage. Same app, same account, and the same address for now.',
  supportQuestion: 'Why does the address say pwusage?',
  supportAnswer:
    'Grid Squirrel used to be called PWUsage. We’re keeping pwusage.fm.rodeo for now so your sign-in, TRMNL display and connected apps keep working. When we move to gridsquirrel.app, the old links will still work.',
  redirectBanner:
    'You’re in the right place. Grid Squirrel lives at pwusage.fm.rodeo while we finish the move.',
  teslaAppListing: 'Tesla lists us as “pwusage”.',
} as const;
