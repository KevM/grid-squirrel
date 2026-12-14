// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { TRANSITION_COPY } from '@/lib/brand';
import { TeslaConsentNote } from './TeslaConsentNote';

describe('TeslaConsentNote', () => {
    afterEach(cleanup);

    it('renders the sign-in note text', () => {
        render(<TeslaConsentNote />);
        expect(screen.getByText(TRANSITION_COPY.signInNote).textContent).toBe(TRANSITION_COPY.signInNote);
    });
});
