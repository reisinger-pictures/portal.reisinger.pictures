import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import useSWR from 'swr';
import { formatEuro } from '../../../logic/formatCurrency';
import {
    eaProjectionKey,
    fetchEaProjection,
    type EaDepreciationDraft,
} from '../../../logic/eaAssetProjection';
import type { EaAssetComparison } from '../../../logic/useEa';

const cents = (value: number): string => formatEuro(value / 100);

type EaAssetScope = 'business' | 'nutzungseinlage';

export interface EaDepreciationPanelProps {
    /** AN-12: Nutzungseinlagen erhalten dieselbe Projektion linear-only. */
    scope: EaAssetScope;
    /** D-93: used goods are linear-only, so the degressive columns are hidden. */
    isUsed: boolean;
    /** `null` while the acquisition facts are incomplete — then nothing is fetched. */
    draft: EaDepreciationDraft | null;
    /**
     * Kalenderjahr der Anschaffung. `GET /ea/assets/compare` liefert die
     * Nutzungsjahre relativ (1 … Nutzungsdauer); für die Anzeige werden sie
     * auf Kalenderjahre ab dem Anschaffungsjahr abgebildet.
     */
    startYear: number;
}

/**
 * D-93 / #90: an informational view of the depreciation history, not a
 * calculator. It has no input fields and no calculate action of its own; it
 * renders the plan the API derives from the acquisition facts and shows linear
 * and degressive side by side — per year the amounts, the difference, the
 * degressive and the linear book value, with the last year marked as the
 * remaining 1 cent (Erinnerungswert). Degressive is only offered for new
 * business goods; Nutzungseinlage goods are always linear, so AN-12 shows
 * them the same projection without the degressive columns — an impact
 * preview before saving, never a booking.
 */
export default function EaDepreciationPanel({ scope, isUsed, draft, startYear }: EaDepreciationPanelProps) {
    const usableDraft = draft;
    const degressiveAllowed = scope === 'business' && !isUsed;
    const usefulLife = draft?.usefulLifeYears ?? 0;
    const degressivePercent = Math.round((draft?.degressiveRateBasisPoints ?? 3000) / 100);

    const projection = useSWR<EaAssetComparison>(
        usableDraft === null ? null : eaProjectionKey(usableDraft),
        () => {
            if (usableDraft === null) {
                throw new Error('The depreciation projection needs the acquisition facts.');
            }

            return fetchEaProjection(usableDraft);
        },
        // #468: keep the previous plan visible while the facts change and the
        // new key loads, so the dialog height does not jump; a failed fetch
        // still surfaces via `projection.error` below.
        {keepPreviousData: true},
    );

    const linearRows = projection.data?.linear ?? [];
    const degressiveByYear = new Map(
        (projection.data?.degressive ?? []).map((row) => [row.year, row]),
    );
    // Die API zählt die Nutzungsjahre ab 1; sichtbar ist das Kalenderjahr.
    const calendarYear = (relativeYear: number): number => startYear + relativeYear - 1;
    const lastLinearYear = linearRows.length > 0 ? linearRows[linearRows.length - 1].year : null;
    const completedRelativeYear = linearRows.find((row) => row.book_value_cents === 0)?.year ?? lastLinearYear;
    const completedYear = completedRelativeYear === null ? null : calendarYear(completedRelativeYear);

    return (
        <section className="rounded-box border border-base-300 bg-base-100 p-4" data-testid="ea-depreciation-panel">
            <div data-testid="ea-depreciation-projection">
                <h4 className="font-semibold"><Trans>Abschreibungsverlauf</Trans></h4>
                <p className="text-sm opacity-70">
                    {degressiveAllowed ? (
                        <Trans>Orientierung nach den gepinnten AfA-Regeln: lineare Abschreibung über {usefulLife} Jahre gegenüber degressiver Abschreibung. Degressiv sind es jedes Jahr {degressivePercent} % des Restbuchwerts; die degressive Reihe läuft weiter, bis der Restbuchwert den Erinnerungswert von 0,01 € erreicht. Die Werte aktualisieren sich mit Ihren Angaben; es wird nichts gebucht.</Trans>
                    ) : (
                        <Trans>Orientierung nach den gepinnten AfA-Regeln: lineare Abschreibung über {usefulLife} Jahre. Die Werte aktualisieren sich mit Ihren Angaben; es wird nichts gebucht.</Trans>
                    )}
                </p>

                {projection.error && (
                    <p className="text-sm text-warning-strong mt-2" role="status">
                        <Trans>Der Abschreibungsverlauf ist derzeit nicht verfügbar.</Trans>
                    </p>
                )}

                {projection.data && linearRows.length > 0 && (
                    // AN-20: die Scrollregion ist per Tastatur erreichbar und benannt.
                    <div className="mt-2 w-full overflow-x-auto" data-testid="ea-depreciation-scroll"
                         tabIndex={0} role="region" aria-label={t`Abschreibungsverlauf (horizontal scrollbar)`}>
                        <table className="table table-sm min-w-max">
                            <thead>
                                <tr>
                                    <th><Trans>Jahr</Trans></th>
                                    <th className="text-right"><Trans>Linear</Trans></th>
                                    {degressiveAllowed && (
                                        <th className="text-right"><Trans>Degressiv</Trans></th>
                                    )}
                                    {degressiveAllowed && (
                                        <th className="text-right"><Trans>Differenz</Trans></th>
                                    )}
                                    {degressiveAllowed && (
                                        <th className="text-right"><Trans>Rest degressiv</Trans></th>
                                    )}
                                    <th className="text-right"><Trans>Restbuchwert linear</Trans></th>
                                </tr>
                            </thead>
                            <tbody>
                                {linearRows.map((row) => {
                                    const degressiveRow = degressiveByYear.get(row.year);
                                    return (
                                        <tr key={row.year}>
                                            <td>{calendarYear(row.year)}</td>
                                            <td className="text-right">{cents(row.depreciation_cents)}</td>
                                            {degressiveAllowed && (
                                                <td className="text-right">
                                                    {degressiveRow ? cents(degressiveRow.depreciation_cents) : '—'}
                                                </td>
                                            )}
                                            {degressiveAllowed && (
                                                <td className="text-right">
                                                    {degressiveRow
                                                        ? cents(row.depreciation_cents - degressiveRow.depreciation_cents)
                                                        : '—'}
                                                </td>
                                            )}
                                            {degressiveAllowed && (
                                                <td className="text-right">
                                                    {degressiveRow
                                                        ? (degressiveRow.book_value_cents <= 1
                                                            ? <Trans>0,01 € (Erinnerungswert)</Trans>
                                                            : cents(degressiveRow.book_value_cents))
                                                        : '—'}
                                                </td>
                                            )}
                                            <td className="text-right">{cents(row.book_value_cents)}</td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                )}

                {projection.data && completedYear !== null && (
                    <p className="text-sm mt-2" data-testid="ea-projection-completed">
                        <Trans>Linear vollständig abgeschrieben im Jahr {completedYear}.</Trans>
                    </p>
                )}

                {isUsed && scope === 'business' && (
                    <p className="text-sm opacity-70 mt-2">
                        <Trans>Gebrauchte Güter werden linear abgeschrieben; degressive AfA ist ausgeschlossen.</Trans>
                    </p>
                )}
            </div>
        </section>
    );
}
