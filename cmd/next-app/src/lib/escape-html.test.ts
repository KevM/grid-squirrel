import { expect, it } from 'vitest';
import { escapeHtml } from './escape-html';

it('escapes text and quoted attribute delimiters without escaping its own replacements', () => {
    expect(escapeHtml(`A & B <"solar"> '☀' &amp;`))
        .toBe('A &amp; B &lt;&quot;solar&quot;&gt; &#39;☀&#39; &amp;amp;');
});
