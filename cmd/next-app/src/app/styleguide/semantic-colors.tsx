import { Alert, AlertDescription, AlertTitle } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { H2, H3, P } from '@/components/ui/Typography';
import styles from './semantic-colors.module.css';

const states = [
    {
        variant: 'danger', name: 'Danger', badge: 'Error', action: 'Try again',
        usage: 'Explain what failed and how to recover. Keep retry actions neutral.',
        title: 'Couldn’t save your settings', message: 'Check your connection and try again.',
    },
    {
        variant: 'warning', name: 'Warning', badge: 'Needs attention', action: 'Check connection',
        usage: 'Flag a condition that needs attention before the next step.',
        title: 'Battery reading may be out of date', message: 'The last update was 30 minutes ago.',
    },
    {
        variant: 'success', name: 'Success', badge: 'Scheduled', action: 'View job',
        usage: 'Confirm a completed action and tell the reader what happens next.',
        title: 'Job scheduled', message: 'Charging starts at 10 PM.',
    },
    {
        variant: 'info', name: 'Information', badge: 'Estimated', action: 'View estimate',
        usage: 'Add context when no action is required.',
        title: 'Estimated bill', message: 'Your utility may include additional fees.',
    },
] as const;

// Account action palette from PR #640. Keep the preview scoped to this guide.
const burgundy = {
    danger: '#AB536B',
    'danger-hover': '#9F4C62',
    'danger-light': '#EBADBE',
};

const appearances = ['light', 'dark'] as const;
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
                            <div key={mode} className={`space-y-3 rounded-xl border p-4 ${styles[mode]}`}>
                                <div className="flex items-center justify-between gap-2">
                                    <span className="text-sm font-medium capitalize">{mode}</span>
                                    <Badge variant={state.variant} className={styles[`${state.variant}Badge`]}>{state.badge}</Badge>
                                </div>
                                <Alert role="group" variant={state.variant} className={styles[`${state.variant}Alert`]}>
                                    <AlertTitle>{state.title}</AlertTitle>
                                    <AlertDescription>{state.message}</AlertDescription>
                                </Alert>
                                <Button renderAs="span" variant="outline" size="sm" className={styles.neutral}>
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
                <ul className="flex flex-wrap gap-x-8 gap-y-3">
                    {Object.entries(burgundy).map(([token, color]) => (
                        <li key={token} className="flex items-center gap-3 text-sm">
                            <span className={styles.swatch} style={{ backgroundColor: color }} />
                            <div>
                                <code className="block">{token}</code>
                                <code className="select-all text-gray-600 dark:text-gray-300">{color}</code>
                            </div>
                        </li>
                    ))}
                </ul>
                <div className="grid gap-3 sm:grid-cols-2">
                    {appearances.map(mode => {
                        const previewColors = {
                            '--preview-outline': mode === 'light' ? burgundy.danger : burgundy['danger-light'],
                            '--preview-fill': burgundy.danger,
                            '--preview-hover': burgundy['danger-hover'],
                        } as React.CSSProperties;
                        return (
                            <div key={mode} style={previewColors} className={`space-y-3 rounded-xl border p-4 text-sm ${styles[mode]}`}>
                                <p className="font-medium capitalize">{mode}</p>
                                <Button renderAs="span" variant="outline" className={styles.review}>
                                    Delete account…
                                </Button>
                                <div className="space-y-3 border-t border-current/20 pt-3">
                                    <p>Deleting your account removes your calendars and upcoming trips.</p>
                                    <div className="flex flex-wrap gap-2">
                                        <Button renderAs="span" variant="outline" className={styles.neutral}>Cancel</Button>
                                        <Button renderAs="span" variant="danger" className={styles.confirm}>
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
