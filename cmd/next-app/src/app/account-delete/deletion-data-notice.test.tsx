import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { DeletionDataNotice } from './deletion-data-notice';

it('warns about shared preferences, offline visibility and stale displays', () => {
    const html = renderToStaticMarkup(<DeletionDataNotice />);
    expect(html).toContain('calendars and ignored places you added');
    expect(html).not.toContain('can remain with the home');
    expect(html).toContain('seven days after the last successful check of home access');
    expect(html).toContain('Cleanup can fail');
    expect(html).toContain('widgets and Live Activities');
});
