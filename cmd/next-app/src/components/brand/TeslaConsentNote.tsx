import { TRANSITION_COPY } from '@/lib/brand';

/**
 * Tells people what Tesla's consent screen will call the app. Place it under every "Sign in with
 * Tesla" action. Inherits the text colour (and dims it) so it reads on the hero artwork too.
 */
export function TeslaConsentNote({ className = '', id }: { className?: string; id?: string }) {
    return <p id={id} className={`text-sm opacity-80 ${className}`.trim()}>{TRANSITION_COPY.signInNote}</p>;
}
