'use client';

import { useState } from 'react';
import { Button } from './ui/Button';

// Never include the raw user agent, even for an unrecognized browser.
function browserFamily(agent: string) {
    if (/Edg(A|iOS)?\//.test(agent)) return 'Edge';
    if (/Firefox\/|FxiOS\//.test(agent)) return 'Firefox';
    if (/OPR\//.test(agent)) return 'Opera';
    if (/Chrome\/|CriOS\//.test(agent)) return 'Chrome';
    if (/Safari\//.test(agent)) return 'Safari';
    return 'Unknown';
}

function preview() {
    const connection = navigator.onLine ? 'Online' : 'Offline';
    return `Grid Squirrel web\nBrowser: ${browserFamily(navigator.userAgent)}\nBrowser reports: ${connection}`;
}

function CopyReport({ report }: { report: string }) {
    const [message, setMessage] = useState('');

    async function copy() {
        try {
            await navigator.clipboard.writeText(report);
            setMessage('Copied to clipboard.');
        } catch {
            setMessage('Select the text above and copy it manually.');
        }
    }

    return (
        <>
            <Button type="button" onClick={copy}>Copy diagnostics</Button>
            <span role="status">{message}</span>
        </>
    );
}

export function SupportDiagnostics() {
    const [report, setReport] = useState<string | null>(null);

    return (
        <div className="space-y-3">
            <p>Preview your browser and connection status on this device. Nothing is sent. You can copy the text into a support email.</p>
            <Button type="button" variant="outline" aria-expanded={report !== null}
                onClick={() => setReport(report === null ? preview() : null)}>
                {report === null ? 'Preview diagnostics' : 'Cancel'}
            </Button>
            {report !== null && (
                <>
                    <pre className="whitespace-pre-wrap select-text text-sm">{report}</pre>
                    <div className="flex flex-wrap items-center gap-3">
                        <CopyReport report={report} />
                    </div>
                </>
            )}
        </div>
    );
}
