// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { SystemAnnouncementsManager } from './SystemAnnouncementsManager';

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

async function start() {
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>(resolve => { finish = resolve; });
    const rows = ['First', 'Second'].map(title => ({
        id: title, title, content: title + ' text', created_at: '2026-11-01T12:00:00Z',
    }));
    vi.stubGlobal('fetch', vi.fn(async (_path: string, options: RequestInit) =>
        options.method ? pending : Response.json(rows)));
    const { container } = render(<SystemAnnouncementsManager />);
    fireEvent.click(await screen.findByLabelText('Edit First'));
    return { container, finish };
}

it('inserts the image at the current selection without losing new text', async () => {
    const { container, finish } = await start();
    fireEvent.change(container.querySelector('input[type=file]')!, {
        target: { files: [new File(['photo'], 'map.png')] },
    });
    const editor = screen.getByLabelText('Content') as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: 'New text here' } });
    editor.setSelectionRange(9, 13);
    await act(async () => finish(Response.json({ url: '/photo' })));
    expect(editor.value).toBe('New text \n![map.png](/photo)');
});

it('keeps the second draft intact when the first save finishes', async () => {
    const { container, finish } = await start();
    fireEvent.submit(container.querySelector('form')!);
    fireEvent.click(screen.getByLabelText('Edit Second'));
    fireEvent.change(screen.getByLabelText('Content'), { target: { value: 'Still editing' } });
    await act(async () => finish(Response.json({})));
    expect(screen.getByDisplayValue('Still editing')).toBeTruthy();
});
