// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CodeField, normalizeCodeInput } from './CodeField';

afterEach(cleanup);

describe('CodeField', () => {
    it('renders one input with autocomplete one-time-code, inputmode numeric, pattern \\d{6}', () => {
        render(<CodeField label="Sign-in code" onComplete={vi.fn()} />);
        const input = screen.getByLabelText('Sign-in code');
        expect(screen.getAllByRole('textbox')).toHaveLength(1);
        expect(input.getAttribute('type')).toBe('text');
        expect(input.getAttribute('autocomplete')).toBe('one-time-code');
        expect(input.getAttribute('inputmode')).toBe('numeric');
        expect(input.getAttribute('pattern')).toBe('\\d{6}');
        expect(input.getAttribute('maxlength')).toBe('6');
        expect(input.hasAttribute('required')).toBe(true);
    });

    it('pasting \'123 456\' or \'123-456\' submits 123456 once', () => {
        const onComplete = vi.fn();
        render(<CodeField label="Sign-in code" onComplete={onComplete} />);
        const input = screen.getByLabelText('Sign-in code') as HTMLInputElement;

        fireEvent.paste(input, { clipboardData: { getData: () => '123 456' } });
        expect(input.value).toBe('123456');
        expect(onComplete).toHaveBeenCalledTimes(1);
        expect(onComplete).toHaveBeenCalledWith('123456');

        cleanup();
        const second = vi.fn();
        render(<CodeField label="Sign-in code" onComplete={second} />);
        fireEvent.paste(screen.getByLabelText('Sign-in code'), { clipboardData: { getData: () => '123-456' } });
        expect(second).toHaveBeenCalledTimes(1);
        expect(second).toHaveBeenCalledWith('123456');
    });

    it('typing six digits submits once, and strips non-digits as typed', () => {
        const onComplete = vi.fn();
        render(<CodeField label="Sign-in code" onComplete={onComplete} />);
        const input = screen.getByLabelText('Sign-in code') as HTMLInputElement;
        fireEvent.change(input, { target: { value: '12a3' } });
        expect(input.value).toBe('123');
        fireEvent.change(input, { target: { value: '123456' } });
        expect(onComplete).toHaveBeenCalledTimes(1);
        expect(onComplete).toHaveBeenCalledWith('123456');
    });
});

describe('normalizeCodeInput', () => {
    it('keeps digits and cuts to six', () => {
        expect(normalizeCodeInput('123 456')).toBe('123456');
        expect(normalizeCodeInput('12-34-56-78')).toBe('123456');
        expect(normalizeCodeInput('abc')).toBe('');
    });
});
