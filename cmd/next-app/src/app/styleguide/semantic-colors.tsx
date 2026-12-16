import { Alert, AlertDescription, AlertTitle } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { H2, H3, P } from '@/components/ui/Typography';

// Force both appearances side by side, independent of the reader's system theme.
// Each pair mirrors the background and text of the shared Alert and Badge.
const states = [
    {
        variant: 'danger', name: 'Danger', badge: 'Error', action: 'Try again',
        usage: 'Explain what failed and how to recover. Keep retry actions neutral.',
        title: 'Couldn’t save your settings', message: 'Check your connection and try again.',
        light: ['bg-red-50! border-red-200! text-red-900!', 'bg-red-100! text-red-800!'],
        dark: ['bg-red-950/40! border-red-900! text-red-200!', 'bg-red-900! text-red-200!'],
    },
    {
        variant: 'warning', name: 'Warning', badge: 'Needs attention', action: 'Check connection',
        usage: 'Flag a condition that needs attention before the next step.',
        title: 'Battery reading may be out of date', message: 'The last update was 30 minutes ago.',
        light: ['bg-yellow-50! border-yellow-200! text-yellow-900!', 'bg-yellow-100! text-yellow-800!'],
        dark: ['bg-yellow-950/40! border-yellow-900! text-yellow-200!', 'bg-yellow-900! text-yellow-200!'],
    },
    {
        variant: 'success', name: 'Success', badge: 'Scheduled', action: 'View job',
        usage: 'Confirm a completed action and tell the reader what happens next.',
        title: 'Job scheduled', message: 'Charging starts at 10 PM.',
        light: ['bg-green-50! border-green-200! text-green-900!', 'bg-green-100! text-green-800!'],
        dark: ['bg-green-950/40! border-green-900! text-green-200!', 'bg-green-900! text-green-200!'],
    },
    {
        variant: 'info', name: 'Information', badge: 'Estimated', action: 'View estimate',
        usage: 'Add context when no action is required.',
        title: 'Estimated bill', message: 'Your utility may include additional fees.',
        light: ['bg-blue-50! border-blue-200! text-blue-900!', 'bg-blue-100! text-blue-800!'],
        dark: ['bg-blue-950/40! border-blue-900! text-blue-200!', 'bg-blue-900! text-blue-200!'],
    },
] as const;

// Account action palette from PR #640. Keep the preview scoped to this guide.
const burgundy = {
    danger: '#AB536B',
    'danger-hover': '#9F4C62',
    'danger-light': '#EBADBE',
};

const appearances = ['light', 'dark'] as const;
const surfaces = {
    light: 'bg-white text-gray-900 border-gray-200',
    dark: 'bg-[#1a1a1a] text-white border-slate-700',
};

export function SemanticColors() {
    return (
        <section id="semantic-colors" className="scroll-mt-24 space-y-8">
            <div>
                <H2>Semantic colors</H2>
                <P className="mt-1">Use a badge for a short status and an alert for the explanation. Name the state in words so the message works without color. The button examples below are for reference only.</P>
            </div>
            {states.map(state => (
                <div key={state.variant} className="space-y-2">
                    <H3>{state.name}</H3>
                    <P>{state.usage}</P>
                    <div className="grid gap-3 sm:grid-cols-2">
                        {appearances.map(mode => (
                            <div key={mode} className={`space-y-3 rounded-xl border p-4 ${surfaces[mode]}`}>
                                <div className="flex items-center justify-between gap-2">
                                    <span className="text-sm font-medium capitalize">{mode}</span>
                                    <Badge variant={state.variant} className={state[mode][1]}>{state.badge}</Badge>
                                </div>
                                <Alert role="group" variant={state.variant} className={state[mode][0]}>
                                    <AlertTitle>{state.title}</AlertTitle>
                                    <AlertDescription>{state.message}</AlertDescription>
                                </Alert>
                                <Button renderAs="span" variant="outline" size="sm" className="border-current/60! text-inherit! hover:bg-transparent!">
                                    {state.action}
                                </Button>
                            </div>
                        ))}
                    </div>
                </div>
            ))}
            <div className="space-y-4">
                <H3>Destructive actions</H3>
                <P>Reserve burgundy for actions such as disconnecting Tesla or deleting an account. Use an outline to open the review step. Explain the consequences, then use a solid button for the final confirmation and offer Cancel.</P>
                <dl className="grid gap-3 sm:grid-cols-3">
                    {Object.entries(burgundy).map(([token, color]) => (
                        <div key={token} className="grid grid-cols-[auto_1fr] items-center gap-x-3 font-mono text-sm">
                            <dt className="col-start-2">{token}</dt>
                            <dd className="contents">
                                <span className="col-start-1 row-start-1 row-span-2 size-10 rounded-lg" style={{ backgroundColor: color }} />
                                <span className="col-start-2 select-all">{color}</span>
                            </dd>
                        </div>
                    ))}
                </dl>
                <div className="grid gap-3 sm:grid-cols-2">
                    {appearances.map(mode => {
                        const previewColors = {
                            '--preview-outline': mode === 'light' ? burgundy.danger : burgundy['danger-light'],
                            '--preview-fill': burgundy.danger,
                            '--preview-hover': burgundy['danger-hover'],
                        } as React.CSSProperties;
                        return (
                            <div key={mode} style={previewColors} className={`space-y-3 rounded-xl border p-4 text-sm ${surfaces[mode]}`}>
                                <p className="font-medium capitalize">{mode}</p>
                                <Button renderAs="span" variant="outline" className="border-(--preview-outline)! text-(color:--preview-outline)! hover:bg-transparent!">
                                    Delete account…
                                </Button>
                                <div className="space-y-3 border-t border-current/20 pt-3">
                                    <p>Deleting your account removes your calendars and upcoming trips.</p>
                                    <div className="flex flex-wrap gap-2">
                                        <Button renderAs="span" variant="outline" className="border-current/60! text-inherit! hover:bg-transparent!">Cancel</Button>
                                        <Button renderAs="span" variant="danger" className="bg-(--preview-fill)! hover:bg-(--preview-hover)!">
                                            Delete account
                                        </Button>
                                    </div>
                                </div>
                            </div>
                        );
                    })}
                </div>
            </div>
        </section>
    );
}
