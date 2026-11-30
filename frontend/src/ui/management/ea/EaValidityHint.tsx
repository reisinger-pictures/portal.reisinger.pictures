import { Trans } from '@lingui/react/macro';

interface Props {
    /** `last_pinned_year` aus `/ea/years` — das letzte Jahr mit gepinnter Regelbasis. */
    lastPinnedYear: number;
    testId: string;
}

/**
 * #200: Der globale Hinweis „serverseitig gepinnt" sagt nicht, ab wann eine
 * Änderung gilt. Direkt an den editierbaren Super-Admin-Feldern steht deshalb
 * die echte Regel: Einstellungen und Arten sind brand-scoped und werden sofort
 * gespeichert, wirken aber nur auf neue Buchungen. `last_pinned_year` ist
 * nicht der Zeitpunkt einer Änderung, sondern die Regelbasis, mit der
 * `EaYear::effective()` Buchungsjahre ohne eigene gepinnte Regeln rechnet.
 */
export default function EaValidityHint({lastPinnedYear, testId}: Props) {
    return (
        <p className="text-sm opacity-70" role="note" data-testid={testId}>
            <Trans>Änderungen gelten für neue Buchungen; bestehende Buchungen behalten ihre gespeicherten Werte. {lastPinnedYear} ist die gepinnte Regelbasis für die Buchungsjahre.</Trans>
        </p>
    );
}
