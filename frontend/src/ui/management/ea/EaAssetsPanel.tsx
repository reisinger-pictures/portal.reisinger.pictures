import { Fragment, useState } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useUI } from '../../components/UIContext';
import { formatEuro, formatEuroDecimal } from '../../../logic/formatCurrency';
import { gwgEligible } from '../../../logic/eaAssetGwg';
import { sortGerman } from '../../../logic/sortGerman';
import {
    attachEaAssetDocument,
    bookEaAssetDepreciation,
    carryOverEaAssets,
    deleteEaAsset,
    detachEaAssetDocument,
    simulateEaAssetShares,
    switchEaAssetDirectory,
    switchEaAssetToLinear,
    undoEaAssetDisposal,
    updateEaAsset,
    useEaAssets,
    useEaDocuments,
    useEaReference,
    type EaAsset,
    type EaAssetDisposalResult,
    type EaAssetDocument,
    type EaCreateAssetPayload,
    type EaPlanYear,
    type EaShareSimulation,
    type EaShareSimulationRow,
} from '../../../logic/useEa';
import EaAssetCreateDialog from './EaAssetCreateDialog';
import EaAssetDisposeDialog from './EaAssetDisposeDialog';
import EaAssetEditDialog from './EaAssetEditDialog';
import EaDocumentPreviewDialog from './EaDocumentPreviewDialog';
import EaNutzungseinlageBelegDetailDialog from './EaNutzungseinlageBelegDetailDialog';

const cents = (value: number): string => formatEuro(value / 100);

/**
 * #372/#377: the share simulation may still answer without the automatic
 * Nutzungseinlage fields while the backend rolls out. Read them as optional so
 * the preview never breaks on an older response; a missing amount means 0.
 */
interface NutzungseinlageSimulationFields {
    nutzungseinlage_cents?: number | null;
    nutzungseinlage_previous_cents?: number | null;
    nutzungseinlage_delta_cents?: number | null;
    booking_month?: number | null;
    nutzungseinlage_beleg_no?: string | null;
}

/**
 * D-128 (#151): Grund und Boden hat keine AfA; Gebäude nennen ihren festen
 * Jahressatz. Bewegliche Güter behalten die bisherige Jahresangabe.
 */
const depreciationLabel = (asset: EaAsset): string => {
    if (asset.asset_kind === 'land') return t`keine AfA`;
    if (asset.asset_kind === 'building') {
        return `${asset.building_rate_per_10000 === 150 ? '1,5' : '2,5'} %`;
    }

    return asset.method === 'degressive' ? t`degressiv` : `${asset.useful_life_years} ${t`Jahre`}`;
};

// Offline-Fallback, bis die Referenzantwort den gepinnten Katalogwert liefert.
// Die API ist authoritative (EUE-051); dieser Wert ist nur ein Anzeige-Fallback.
const GWG_LIMIT_FALLBACK_CENTS = 100000;

// EUE-051: wörtlich gepinnter Hinweis aus rules.json (AV!B3). Die Grenze selbst
// kommt aus der Referenz-API; der Text ist ein unveränderliches Artefakt und
// bleibt ausdrücklich nicht blockierend (asset-register.md: das Gut bleibt erfassbar).
const GWG_HINT = '• Unter GWG-Grenze (1000€) - evtl. sofort im A-Blatt erfassen';

// DEG-007: Anzeige der gepinnten Enum-Werte; die Zulässigkeit prüft die API
// gegen das DEG-Artefakt, nicht diese Übersetzung.
const EXCEPTION_LABELS: Record<string, string> = {
    digitalisation: 'Digitalisierung',
    eco: 'Ökologisierung',
    health: 'Gesundheit/Life-Science',
};

type EaAssetScope = 'business' | 'nutzungseinlage';

interface AssetsMessage {
    text: string;
    tone: 'info' | 'error';
}

export interface EaAssetsPanelProps {
    year: number;
    /** Directory: business => Anlagenverzeichnis, nutzungseinlage => Nutzungseinlagen. */
    scope: EaAssetScope;
    /** Forwards an entered draft to the other directory (tab switch in the view). */
    onSwitchScope?: (scope: EaAssetScope, draft: EaCreateAssetPayload) => void;
    /** Draft taken over from the other directory's form. */
    prefill?: Partial<EaCreateAssetPayload>;
    /** #304: intake file attached only after the create dialog is confirmed. */
    intakeFile?: File;
    /** #304: the owner drops the consumed draft so no later create reuses its file. */
    onIntakeConsumed?: () => void;
    /** #304: every terminal path of the create dialog hands back the intake draft. */
    onDraftHandled?: () => void;
}

/**
 * D-85: `scope` is authoritative; older cached rows only carry the legacy
 * `is_nutzungseinlage` flag and therefore still land in the right directory.
 */
const scopeOf = (asset: EaAsset): EaAssetScope =>
    asset.scope ?? (asset.is_nutzungseinlage === true ? 'nutzungseinlage' : 'business');

/** #84 fail closed: years that were booked are final and never rewritten. */
const hasBookedYear = (asset: EaAsset): boolean =>
    asset.years.some((year) => year.ea_entry_id != null || year.status === 'booked');

/**
 * #377/D-136: the first share change on a Nutzungseinlage creates its NE Beleg
 * and books the current year in the same write. From then on `hasBookedYear()`
 * is true although the backend still accepts a pure share change — every later
 * change writes the open December in place or, after closure, a new
 * Änderungsbeleg. Only that single current-year NE Beleg is not a final AfA
 * year; it must not block the share input, preview, status or actions. Booked
 * AfA years on business assets and every other booked state stay final.
 * This relaxes share gating only; every other field remains guarded (server-side
 * by `isPureShareChange`, client-side by the unchanged booking states below).
 */
const hasShareBlockingBookedYear = (asset: EaAsset, year: number): boolean => {
    if (!hasBookedYear(asset)) return false;
    if (scopeOf(asset) !== 'nutzungseinlage'
        || asset.status !== 'active'
        || asset.disposed_on != null
        || asset.ea_asset_group_id != null
        || asset.asset_kind === 'land') {
        return true;
    }

    const booked = asset.years.filter((row) => row.ea_entry_id != null || row.status === 'booked');
    const onlyCurrentYearNeBeleg = booked.length === 1
        && booked[0].year === year
        && (booked[0].nutzungseinlage_beleg_no != null
            || booked[0].nutzungseinlage_beleg_created_at != null);

    return !onlyCurrentYearNeBeleg;
};

/**
 * #217/#376: why no business share can be changed in this year. A missing year
 * row is a data fact, not an open input — except for a Nutzungseinlage (#376):
 * its row is created on apply, so the share can already be entered and previewed.
 * A group member follows its group's share.
 */
type ShareGapReason = 'booked' | 'group' | 'land' | 'missing-year';

const shareGapReason = (asset: EaAsset, year: number, booked: boolean): ShareGapReason | null => {
    if (booked) return 'booked';
    if (asset.ea_asset_group_id != null) return 'group';
    if (asset.asset_kind === 'land') return 'land';
    if (!asset.years.some((candidate) => candidate.year === year)) {
        return scopeOf(asset) === 'nutzungseinlage' ? null : 'missing-year';
    }
    return null;
};

/** #376: one German sentence for the share field and the preview row. */
const missingYearHintText = (): string =>
    t`Für dieses Jahr wird die Nutzungseinlage beim Übernehmen angelegt`;

const shareGapHint = (gap: ShareGapReason, selectedYear: number): string =>
    gap === 'booked'
        ? t`Gebuchte Jahre bleiben unverändert`
        : gap === 'group'
            ? t`Anteil folgt der Anlagegruppe`
            : gap === 'land'
                ? t`kein AfA-Plan – Grund und Boden`
                : t`keine AfA-Zeile für ${selectedYear}`;

/** #217: total costs, not the plan's year count, decide whether AfA remains. */
const remainingCostCents = (asset: EaAsset): number =>
    asset.years.reduce((remaining, row) => remaining - row.depreciation_cents, asset.cost_cents);

interface AssetActionsProps {
    asset: EaAsset;
    plan: EaPlanYear | undefined;
    istNutzungseinlage: boolean;
    booked: boolean;
    busy: boolean;
    switching: boolean;
    reason: string;
    idPrefix: string;
    onBook: (plan: EaPlanYear) => void;
    onEdit: () => void;
    onRemove: () => void;
    onStartSwitch: () => void;
    onReasonChange: (value: string) => void;
    onConfirmSwitch: () => void;
    onStartDirectorySwitch: () => void;
    onStartDispose: () => void;
    onUndoDispose: () => void;
}

/**
 * #166: a disabled control has to say why. `title` alone is a hover affordance
 * and therefore invisible on touch, so the same sentence is rendered as text
 * and referenced through `aria-describedby` by the controls it explains.
 */
function DisabledReason({busy, booked, id, wide = false}: {busy: boolean, booked: boolean, id?: string, wide?: boolean}) {
    const busyText = t`Wird gespeichert …`;
    const bookedText = t`Gebuchte Jahre bleiben unverändert`;
    if (!busy && !booked) return null;
    return (
        <span id={id} className={wide ? 'block basis-full text-xs opacity-70' : 'block text-xs opacity-70'}
            data-testid="ea-disabled-reason">
            {busy ? busyText : bookedText}
        </span>
    );
}

/**
 * #153: the action cell must never clip its labels. A two-column grid squeezed
 * both buttons into a 90 px cell while daisyUI's `btn` keeps its text on one
 * line (`flex-wrap: nowrap`), so the label drew outside the button. A single
 * column lets the widest label define the cell's min-content instead of
 * summing two columns, which keeps its width below the former grid.
 * #377: receipt controls live in a full-width sub-row and the remaining action
 * labels fit on one line. Do NOT add `whitespace-nowrap` to the table stack:
 * with `table-layout: auto` its inherited nowrap inflated the column from 103 px
 * to 206 px, pushing the table from 918 px to 1029 px and clipping the buttons
 * inside the 918 px scroll container. The cells' own `whitespace-normal` keeps
 * every whole label visible without that overflow.
 * `min-h-11` gives phones a 44 px tap target; `md` resets it to the compact
 * table height. #373: the card keeps the single column only where it is narrow;
 * at half width its wider body lays the same buttons out in a wrapping row.
 */
function AssetActions({
    asset, plan, istNutzungseinlage, booked, busy, switching, reason, idPrefix,
    onBook, onEdit, onRemove, onStartSwitch, onReasonChange, onConfirmSwitch,
    onStartDirectorySwitch, onStartDispose, onUndoDispose,
}: AssetActionsProps) {
    const reasonLabel = t`Begründung`;
    const reasonPlaceholder = t`Mindestens 5 Zeichen`;
    const reasonHint = t`Mindestens 5 Zeichen; der Wechsel ist einmalig und dauerhaft.`;
    const bookedTitle = booked ? t`Gebuchte Jahre bleiben unverändert` : undefined;
    // #377: only the business directory keeps the explicit booking action; the
    // private directory's Beleg and 31.12. booking are created automatically.
    const bookLabel = t`AfA buchen`;
    const switched = asset.switched_to_linear_at != null;
    // Table and card share this markup; the id must stay unique per copy.
    const reasonId = `reason-${idPrefix}-${asset.id}`;
    const reasonHintId = `${reasonId}-hint`;
    // #166: the same id the visible reason renders with; `undefined` when the
    // buttons are enabled, so the description is not attached to nothing.
    const disabledReasonId = `disabled-reason-${idPrefix}-${asset.id}`;
    const disabledDescription = booked || busy ? disabledReasonId : undefined;

    return (
        <div className={idPrefix === 'card'
            ? 'flex flex-row flex-wrap items-stretch gap-1 hyphens-auto'
            : 'flex flex-col items-stretch gap-1'}
            data-testid="ea-asset-actions">
            <DisabledReason busy={busy} booked={booked} id={disabledReasonId} wide={idPrefix === 'card'} />
            {!istNutzungseinlage && plan && plan.ea_entry_id == null && (
                <button type="button" className="btn btn-primary btn-xs whitespace-normal h-auto min-h-11 md:min-h-0"
                    disabled={busy}
                    aria-describedby={disabledDescription}
                    onClick={() => onBook(plan)}>
                    {bookLabel}
                </button>
            )}
            <button type="button" className="btn btn-outline btn-xs whitespace-normal h-auto min-h-11 md:min-h-0"
                disabled={booked || busy}
                title={bookedTitle}
                aria-describedby={disabledDescription}
                onClick={onEdit}>
                <Trans>Bearbeiten</Trans>
            </button>
            <button type="button" className="btn btn-outline btn-xs text-error-strong whitespace-normal h-auto min-h-11 md:min-h-0"
                disabled={booked || busy}
                title={bookedTitle}
                aria-describedby={disabledDescription}
                onClick={onRemove}>
                <Trans>Löschen</Trans>
            </button>
            {/* #348: Ausscheiden und Rücknahme sind eigene Aktionen; das
                endgültige Löschen bleibt davon getrennt und bestätigungspflichtig. */}
            {asset.status !== 'disposed' ? (
                <button type="button" className="btn btn-outline btn-xs whitespace-normal h-auto min-h-11 md:min-h-0"
                    disabled={busy} onClick={onStartDispose} data-testid="ea-asset-dispose-open">
                    <Trans>Ausscheiden</Trans>
                </button>
            ) : asset.disposal_can_undo === true ? (
                <button type="button" className="btn btn-outline btn-xs whitespace-normal h-auto min-h-11 md:min-h-0"
                    disabled={busy} onClick={onUndoDispose} data-testid="ea-asset-dispose-undo">
                    <Trans>Ausscheidung zurücknehmen</Trans>
                </button>
            ) : (
                <span className="block text-xs opacity-70" data-testid="ea-dispose-locked-hint">
                    <Trans>Rücknahme nach Jahresabschluss nicht möglich - nur Korrekturbeleg</Trans>
                </span>
            )}
            {/* D-131/#289: bei genau 50 % darf das Gut in beiden Verzeichnissen
                liegen; der Wechsel ist bewusst eine eigene, begründete Aktion.
                Gruppenmitglieder haben keinen eigenen Scope (D-89). Gebuchte
                Jahre bleiben byte-identisch und sperren den Wechsel nicht —
                nur offene Jahre werden für das Ziel neu geplant. */}
            {asset.business_share === 50 && asset.ea_asset_group_id == null && (
                <button type="button" className="btn btn-outline btn-xs whitespace-normal h-auto min-h-11 md:min-h-0"
                    disabled={busy}
                    title={bookedTitle}
                    aria-describedby={busy ? disabledReasonId : undefined}
                    onClick={onStartDirectorySwitch}
                    data-testid="ea-asset-directory-switch-open">
                    <Trans>Verzeichnis wechseln</Trans>
                </button>
            )}
            {!istNutzungseinlage && asset.method === 'degressive' && !switched && (
                switching ? (
                    <div className={idPrefix === 'card' ? 'flex w-full flex-col gap-1' : 'flex flex-col gap-1'}>
                        {/* #162: the label and the five-character rule used to be
                            invisible, so the disabled button had no explanation. */}
                        <label className="label-text text-xs" htmlFor={reasonId}>{reasonLabel}</label>
                        <input id={reasonId} className="input input-bordered input-xs w-full"
                            placeholder={reasonPlaceholder}
                            aria-describedby={reasonHintId}
                            value={reason} onChange={(event) => onReasonChange(event.target.value)} />
                        <span id={reasonHintId} className="text-xs opacity-70" data-testid="ea-asset-switch-reason-hint">
                            {reasonHint}
                        </span>
                        <button type="button" className="btn btn-primary btn-xs whitespace-normal h-auto min-h-11 md:min-h-0"
                            disabled={busy || reason.trim().length < 5}
                            onClick={onConfirmSwitch}>
                            <Trans>Bestätigen</Trans>
                        </button>
                    </div>
                ) : (
                    <button type="button" className="btn btn-outline btn-xs whitespace-normal h-auto min-h-11 md:min-h-0"
                        disabled={busy}
                        onClick={onStartSwitch}>
                        <Trans>Zu linear wechseln</Trans>
                    </button>
                )
            )}
        </div>
    );
}

interface AssetFlagsProps {
    asset: EaAsset;
    scope: EaAssetScope;
    isGwg: boolean;
}

/** Name-cell flags and warnings, shared by the desktop table and the mobile card. */
function AssetFlags({ asset, scope, isGwg }: AssetFlagsProps) {
    const istNutzungseinlage = scopeOf(asset) === 'nutzungseinlage';
    const hint = asset.switch_hint;
    const hintYear = hint?.year ?? 0;
    const hintAdvantage = hint ? cents(hint.advantage_cents) : '';
    const exceptionLabel = asset.immaterial_exception
        ? EXCEPTION_LABELS[asset.immaterial_exception] ?? asset.immaterial_exception
        : '';

    return (
        <>
            {isGwg && <span className="badge badge-info badge-outline ml-2"><Trans>GWG</Trans></span>}
            {isGwg && <span className="ml-2 text-xs text-info" data-testid="ea-gwg-hint">{GWG_HINT}</span>}
            {scope === 'business' && istNutzungseinlage && <span className="badge badge-warning ml-2"><Trans>Privat</Trans></span>}
            {asset.is_used && <span className="badge badge-warning ml-2"><Trans>Gebraucht</Trans></span>}
            {asset.is_immaterial && <span className="badge badge-info badge-outline ml-2"><Trans>Immateriell</Trans></span>}
            {asset.immaterial_exception && (
                <span className="block text-xs text-info mt-1">
                    <Trans>Ausnahme: {exceptionLabel}</Trans>
                </span>
            )}
            {asset.special_depreciation && <span className="badge badge-warning ml-2"><Trans>Sonder-AfA</Trans></span>}
            {asset.is_electric_vehicle && <span className="badge badge-success ml-2"><Trans>Elektroauto</Trans></span>}
            {asset.warnings?.map((warning) => (
                <span key={warning.code} className="block text-xs text-warning-strong mt-1">
                    {warning.text}
                </span>
            ))}
            {hint && !istNutzungseinlage && (
                <span className="block text-xs text-warning-strong mt-1" role="status">
                    <Trans>
                        Wechsel zur linearen AfA ab Jahr {hintYear} empfohlen; Vorteil {hintAdvantage}.
                    </Trans>
                </span>
            )}
        </>
    );
}

// EUE-055 fires for a business asset with a private share above 0 %: the
// backend derives scope from the share (> 50 % is business since D-130), and
// a Nutzungseinlage (≤ 50 %) keeps its separate voucher plus the year-end
// expense booking (D-133). The hint is therefore scope-based, not a second
// share threshold.
const withdrawalHint = (plan: EaPlanYear): boolean =>
    plan.private_use_percent > 0 && plan.private_use_percent < 100;

interface AssetStatusProps {
    asset: EaAsset;
    plan: EaPlanYear | undefined;
    year: number;
    istNutzungseinlage: boolean;
    onShowNutzungseinlageBeleg: () => void;
}

/** #101: the status stays a short badge; the detail values live in the title. */
function AssetStatus({ asset, plan, year, istNutzungseinlage, onShowNutzungseinlageBeleg }: AssetStatusProps) {
    const gap = shareGapReason(asset, year, hasShareBlockingBookedYear(asset, year));
    // #217: a missing year row, land and group membership are documented facts.
    // Only an existing row with a missing Beleg der Nutzungseinlage is an open action.
    const showPlanHint = plan === undefined || gap === 'land' || gap === 'group';
    // Ein gebuchtes Jahr erklärt nicht, warum das gewählte Jahr keine Zeile hat.
    const statusHint = plan === undefined && gap !== 'land' && gap !== 'group'
        ? t`keine AfA-Zeile für ${year}`
        : gap !== null
            ? shareGapHint(gap, year)
            : '';
    const remaining = Math.max(remainingCostCents(asset), 0);
    const remainingText = cents(remaining);
    const privateShareText = `${100 - asset.business_share} %`;
    const nutzungseinlageBelegNo = plan?.nutzungseinlage_beleg_no ?? '';
    const nutzungseinlageBelegDone = plan?.nutzungseinlage_beleg_no != null || plan?.nutzungseinlage_beleg_created_at != null;
    // #383/#385: genau 0 % hat keinen Beleg. Der Speicherzustand kommt aus der
    // Jahreszeile (data), nicht aus einer vergänglichen Meldung. Für ein
    // Gruppenmitglied ist der effektive Anteil der Gruppenanteil; der eigene
    // Anteil 0 % sagt dort nichts über den Beleg.
    const zeroShare = asset.ea_asset_group_id == null && asset.business_share === 0;
    const bookingSaved = plan?.ea_entry_id != null || plan?.booked_at != null;
    const bookingStatus = bookingSaved
        ? nutzungseinlageBelegNo !== ''
            ? t`Buchung gespeichert · ${nutzungseinlageBelegNo}`
            : t`Buchung gespeichert`
        : zeroShare ? t`rein privat – keine Buchung` : '';
    const switched = asset.switched_to_linear_at != null;
    // #348: der Stichtag bleibt am Stamm, die Jahreszeile des Stichtags ist das
    // letzte Nutzungsjahr. Beides bleibt im Verzeichnis sichtbar.
    const disposedOn = asset.disposed_on ?? '';
    const proceedsText = cents(asset.disposal_proceeds_cents ?? 0);
    const lastUsageYear = asset.years.length > 0
        ? Math.max(...asset.years.map((row) => row.year))
        : year;
    // #370: eine Nutzungseinlage scheidet rein privat aus — kein Erlös im Titel.
    const disposalTitle = istNutzungseinlage
        ? t`Letztes Nutzungsjahr ${lastUsageYear}`
        : t`Letztes Nutzungsjahr ${lastUsageYear} · Erlös ${proceedsText}`;
    const withdrawalTitle = t`Entnahme bei Anschaffung (EUE-055)`;
    // Lingui-Makros erlauben im Text nur einfache
    // Variablen, keine Ausdrücke oder Property-Zugriffe.
    const theoreticalText = plan?.theoretical_depreciation_cents != null
        ? cents(plan.theoretical_depreciation_cents)
        : (plan ? cents(plan.depreciation_cents) : '—');
    const usageText = plan?.usage_percent != null ? `${plan.usage_percent} %` : '—';
    const nutzungseinlageBelegAmountText = plan?.nutzungseinlage_beleg_cents != null
        ? cents(plan.nutzungseinlage_beleg_cents) : '—';
    const nutzungseinlageBelegDetail = t`Theoretische AfA ${theoreticalText} · Nutzung ${usageText} · Beleg der Nutzungseinlage ${nutzungseinlageBelegAmountText}`;
    // #242/#373: the complete number must be readable without hover. The old
    // `w-16 max-w-20` cap wrapped it over three lines at 720 px; the badge now
    // keeps its natural width and stays on one line in cards and the table.
    const nutzungseinlageBelegBadgeLabel = t`Beleg der Nutzungseinlage ${nutzungseinlageBelegNo}`;
    const nutzungseinlageBelegTitle = `${nutzungseinlageBelegBadgeLabel} · ${nutzungseinlageBelegDetail}`;
    const nutzungseinlageBelegOpenTitle = t`Der Beleg der Nutzungseinlage für ${year} wird beim Ändern des Anteils automatisch erzeugt`;
    const switchTitle = t`Der Wechsel zur linearen AfA ist dauerhaft.`;

    return (
        <>
            {showPlanHint ? (
                // #101/#217: the factual hints stay within the badge's width;
                // the table has a fixed width budget at 864 px.
                <span className="block max-w-20 break-words text-xs opacity-70" data-testid="ea-asset-status-hint">
                    {statusHint}
                    {remaining > 0 && gap !== 'land' && (
                        <span className="block break-words" data-testid="ea-asset-remaining-cost">
                            <Trans>Restkosten {remainingText} noch nicht aufgebraucht</Trans>
                        </span>
                    )}
                    {istNutzungseinlage && gap !== 'land' && (
                        <span className="block break-words" data-testid="ea-asset-private-share-hint">
                            <Trans>mögliche Privateinlage {privateShareText}</Trans>
                        </span>
                    )}
                </span>
            ) : istNutzungseinlage ? (
                // #383: bei genau 0 % gibt es weder Badge noch Detailaktion.
                zeroShare ? null : nutzungseinlageBelegDone ? (
                    // D-130: der Plan läuft bis zum Verbrauch der Belege der Nutzungseinlage.
                    // #373: keine feste Breite — die volle Nummer bleibt einzeilig lesbar.
                    // #385: als Schaltfläche mit Fokus-/Hover-Hinweis erkennbar.
                    <button type="button"
                        className="btn btn-xs badge badge-success h-auto min-h-0 cursor-pointer gap-1 whitespace-nowrap normal-case hover:brightness-95 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-success"
                        aria-label={nutzungseinlageBelegBadgeLabel}
                        title={nutzungseinlageBelegTitle}
                        onClick={onShowNutzungseinlageBeleg}
                        data-testid="ea-asset-status-badge">
                        <Trans>Beleg der Nutzungseinlage {nutzungseinlageBelegNo}</Trans>
                    </button>
                ) : (
                    // #377: without a Beleg there is no manual action any more — the
                    // share change creates it in the background. No plan year is
                    // already covered by the factual hint above.
                    <span className="badge badge-ghost badge-outline whitespace-nowrap"
                        title={nutzungseinlageBelegOpenTitle}
                        data-testid="ea-asset-status-badge">
                        <Trans>Beleg der Nutzungseinlage offen</Trans>
                    </span>
                )
            ) : (
                plan && plan.ea_entry_id != null ? (
                    <span className="badge badge-success whitespace-nowrap"
                        data-testid="ea-asset-status-badge">
                        <Trans>Gebucht</Trans>
                    </span>
                ) : (
                    <span className="badge badge-ghost badge-outline whitespace-nowrap"
                        data-testid="ea-asset-status-badge">
                        <Trans>Offen</Trans>
                    </span>
                )
            )}
            {bookingStatus !== '' && (
                <span className="block whitespace-nowrap text-xs opacity-70" data-testid="ea-asset-booking-status">
                    {bookingStatus}
                </span>
            )}
            {plan && !istNutzungseinlage && withdrawalHint(plan) && (
                asset.entnahme?.done ? (
                    <span className="badge badge-success ml-1 max-w-20 whitespace-nowrap"
                        title={withdrawalTitle}>
                        <span className="truncate"><Trans>Entnahme erledigt</Trans></span>
                    </span>
                ) : (
                    <span className="badge badge-warning ml-1 max-w-20 whitespace-nowrap"
                        title={withdrawalTitle}>
                        <span className="truncate"><Trans>Entnahme fehlt</Trans></span>
                    </span>
                )
            )}
            {switched && (
                <span className="badge badge-neutral badge-outline ml-1 max-w-20 whitespace-nowrap" title={switchTitle}>
                    <span className="truncate"><Trans>Linear (fest)</Trans></span>
                </span>
            )}
            {asset.status === 'disposed' && (
                <span className="badge badge-warning badge-outline ml-1 max-w-28 break-words whitespace-normal h-auto text-left"
                    title={disposalTitle} data-testid="ea-asset-disposed-badge">
                    {istNutzungseinlage
                        ? <Trans>ausgeschieden am {disposedOn}</Trans>
                        : <Trans>ausgeschieden am {disposedOn} · Erlös {proceedsText}</Trans>}
                </span>
            )}
        </>
    );
}

/**
 * F12 (#201)/D-133: the AfA column keeps the booking date visible, since the
 * sentence above the table scrolls out of view. A Nutzungseinlage books its
 * capped business share as an expense on 31 December; the separate voucher
 * documents the theoretical AfA. The badge therefore says „Ausgabe am 31.12.",
 * never „Nur Dokumentation".
 *
 * The table header narrows the badge to „31.12." below `lg` to keep the 864 px
 * table inside its scroll container; cards keep the full label at every width.
 */
function AfaDocumentationBadge({compactBelowLg = false}: {compactBelowLg?: boolean}) {
    const title = t`Der Betriebsanteil der Nutzungseinlage wird am 31.12. als AfA-Ausgabe gebucht; der Beleg dokumentiert die fiktive AfA.`;
    return (
        <span className="badge badge-info badge-xs ml-1 whitespace-nowrap align-middle"
            title={title}
            data-testid="ea-afa-documentation-badge">
            {compactBelowLg ? (
                <>
                    <span className="lg:hidden"><Trans>31.12.</Trans></span>
                    <span className="hidden lg:inline"><Trans>Ausgabe am 31.12.</Trans></span>
                </>
            ) : (
                <span><Trans>Ausgabe am 31.12.</Trans></span>
            )}
        </span>
    );
}

interface AssetDocumentsProps {
    asset: EaAsset;
    documents: EaAssetDocument[];
    selection: string;
    busy: boolean;
    idPrefix: string;
    onSelectionChange: (value: string) => void;
    onAttach: () => void;
    onDetach: (document: EaAssetDocument) => void;
}

/**
 * #154: the document list used to render `original_name` untruncated and the
 * picker at its auto width, which inflated the table's min-content far beyond
 * the viewport. Both are capped; the full filename stays in the `title`.
 */
function AssetDocuments({
    asset, documents, selection, busy, idPrefix, onSelectionChange, onAttach, onDetach,
}: AssetDocumentsProps) {
    // #214: the filename opens the same same-origin preview the document tab
    // uses; detach and attach stay separate actions next to/below it.
    const [previewDocument, setPreviewDocument] = useState<EaAssetDocument | null>(null);
    // #215: the picker adds a link, it does not replace one. Label, option text
    // and the visible hint all say so; attached receipts stay selectable so the
    // existing (idempotent) attach call keeps its semantics.
    const documentLabel = t`Beleg zum Anhängen wählen`;
    const selectId = `document-${idPrefix}-${asset.id}`;
    const sharedHintId = `document-shared-hint-${idPrefix}-${asset.id}`;
    const attachedIds = new Set((asset.documents ?? []).map((document) => document.id));
    // #235: sorted by receipt/filename only; the "(bereits zugeordnet)" suffix is display-only.
    const sortedDocuments = sortGerman(documents, (document) => document.receipt_no ?? document.original_name);

    return (
        <>
            <ul className="text-xs" data-testid="ea-asset-documents">
                {(asset.documents ?? []).map((document) => (
                    <li key={document.id} className="flex items-center gap-1">
                        <button type="button" className={idPrefix === 'table'
                            ? 'link link-hover text-left max-w-40 min-w-0 break-all'
                            : 'link link-hover text-left max-w-40 min-w-0 truncate'}
                            title={document.original_name}
                            data-testid="ea-asset-document-preview-open"
                            onClick={() => setPreviewDocument(document)}>
                            {document.original_name}
                        </button>
                        <button type="button" className="btn btn-ghost btn-xs whitespace-nowrap min-h-11 md:min-h-0"
                            disabled={busy}
                            onClick={() => onDetach(document)}>
                            <Trans>Lösen</Trans>
                        </button>
                    </li>
                ))}
            </ul>
            <div className="mt-1">
                <label className="sr-only" htmlFor={selectId}>{documentLabel}</label>
                <div className="flex flex-wrap items-center gap-1">
                    <select id={selectId} className="select select-bordered select-xs max-w-56"
                        value={selection}
                        aria-describedby={sharedHintId}
                        onChange={(event) => onSelectionChange(event.target.value)}>
                        <option value=""><Trans>Beleg zum Anhängen wählen</Trans></option>
                        {sortedDocuments.map((document) => {
                            const label = document.receipt_no ?? document.original_name;
                            return (
                                <option key={document.id} value={document.id}>
                                    {attachedIds.has(document.id)
                                        ? t`${label} (bereits zugeordnet)`
                                        : label}
                                </option>
                            );
                        })}
                    </select>
                    <button type="button" className="btn btn-outline btn-xs whitespace-normal h-auto min-h-11 md:min-h-0"
                        disabled={busy || selection === ''}
                        onClick={onAttach}>
                        <Trans>Beleg anhängen</Trans>
                    </button>
                </div>
                <span id={sharedHintId} className="block max-w-40 break-words text-xs opacity-70">
                    <Trans>Ein Beleg kann mehreren Gütern derselben Rechnung zugeordnet sein.</Trans>
                </span>
            </div>
            {previewDocument && (
                <EaDocumentPreviewDialog document={previewDocument} onClose={() => setPreviewDocument(null)} />
            )}
        </>
    );
}

/**
 * D-131/#289 — der Anteil bleibt im Verzeichnis des Guts. Nutzungseinlagen
 * 0–50 %, betrieblich 50–100 %, jeweils in 5-%-Schritten. Genau 50 % liegt in
 * beiden Bändern; der Wechsel läuft über den eigenen Wechselpfad mit Beleg.
 */
const shareBounds = (scope: EaAssetScope): {min: number; max: number} =>
    scope === 'nutzungseinlage' ? {min: 0, max: 50} : {min: 50, max: 100};

const isDirectoryShare = (share: number, scope: EaAssetScope): boolean => {
    const {min, max} = shareBounds(scope);
    return Number.isInteger(share) && share >= min && share <= max && share % 5 === 0;
};

/**
 * #113/#217: nur was der Schreibpfad auch ändern würde, ist simulierbar. Der
 * Grund dafür ist dieselbe sachliche Einordnung wie im Status — die Anzeige
 * spricht bei fehlender Zeile nicht mehr von einer offenen Eingabe.
 */
const isSimulatableShare = (asset: EaAsset, year: number, booked: boolean): boolean =>
    shareGapReason(asset, year, booked) === null;

const signedCents = (value: number): string => `${value > 0 ? '+' : ''}${formatEuro(value / 100)}`;

/** #113: eine Vorschau betrifft die sichtbare Auswahl, nicht den Bestand. */
const MAX_SHARE_CHANGES = 50;

interface ShareDraftState {
    year: number;
    drafts: Record<number, string>;
    simulation: EaShareSimulation | null;
}

const EMPTY_SHARE_DRAFTS: Record<number, string> = {};

export default function EaAssetsPanel({
    year, scope, onSwitchScope, prefill, intakeFile, onIntakeConsumed, onDraftHandled,
}: EaAssetsPanelProps) {
    const assets = useEaAssets();
    const documents = useEaDocuments(year);
    const reference = useEaReference();
    const { confirm } = useUI();
    const gwgLimitCents = reference.data?.assets?.gwg_limit_cents ?? GWG_LIMIT_FALLBACK_CENTS;
    const [busyId, setBusyId] = useState<number | null>(null);
    const [switchingId, setSwitchingId] = useState<number | null>(null);
    // D-131/#289: der Verzeichniswechsel ist ein eigener, bewusst aufwendiger
    // Pfad mit Pflichtbegründung — kein Nebenpfad der Anteilsänderung.
    const [directorySwitchAsset, setDirectorySwitchAsset] = useState<EaAsset | null>(null);
    const [directoryReason, setDirectoryReason] = useState('');
    const [directorySwitchBusy, setDirectorySwitchBusy] = useState(false);
    // #348: Ausscheidung im bestehenden Verzeichnis; der Dialog ist eine
    // isolierte Aktion je Gut und erzeugt keine zweite Ansicht.
    const [disposeTarget, setDisposeTarget] = useState<{asset: EaAsset; istNutzungseinlage: boolean} | null>(null);
    const [editing, setEditing] = useState<EaAsset | null>(null);
    // A draft handed over from the other directory opens the create dialog
    // directly, so the entered values are not lost on the directory switch.
    const [isCreateOpen, setIsCreateOpen] = useState(prefill !== undefined);
    // Read-only Beleg der Nutzungseinlage detail with PDF preview (#377): the
    // Beleg and its booking are created in the background, so no create form is
    // reachable from this panel any more.
    const [nutzungseinlageBelegDetail, setNutzungseinlageBelegDetail] = useState<{asset: EaAsset; plan: EaPlanYear} | null>(null);
    const [selectedIds, setSelectedIds] = useState<number[]>([]);
    const [batchShare, setBatchShare] = useState('100');
    const [isBatchBusy, setIsBatchBusy] = useState(false);
    // #113: je Anlagegut ein eigener Anteil. Die Eingabe bleibt ein Entwurf,
    // bis die Vorschau bestätigt ist; nichts davon ist gespeichert. Entwurf und
    // Vorschau gehören zu genau einem Cockpit-Jahr: der Zustand trägt sein
    // Jahr und wird beim Jahreswechsel beim Lesen verworfen — ohne Effekt.
    const [shareState, setShareState] = useState<ShareDraftState>({
        year, drafts: EMPTY_SHARE_DRAFTS, simulation: null,
    });
    const shareDrafts = shareState.year === year ? shareState.drafts : EMPTY_SHARE_DRAFTS;
    const shareSimulation = shareState.year === year ? shareState.simulation : null;
    const [isSimulationBusy, setIsSimulationBusy] = useState(false);
    const [isShareApplyBusy, setIsShareApplyBusy] = useState(false);
    const [reason, setReason] = useState('');
    const [message, setMessageState] = useState<AssetsMessage | null>(null);
    /**
     * One message line, two tones: a completed action is information, a
     * rejected one (409 after the year closed, server text, validation) is an
     * error and must not look like success.
     */
    const setMessage = (text: string | null) => setMessageState(text === null ? null : {text, tone: 'info'});
    const setErrorMessage = (text: string | null) => setMessageState(text === null ? null : {text, tone: 'error'});
    const [carryOverBusy, setCarryOverBusy] = useState(false);
    const [documentBusyId, setDocumentBusyId] = useState<number | null>(null);
    const [linkSelection, setLinkSelection] = useState<Record<number, string>>({});

    const all = assets.data?.assets ?? [];
    const shown = all.filter((asset) => scopeOf(asset) === scope);
    // N1 (#202): the panel mounts on the first tab switch, so `assets.data` is
    // still undefined while the request is in flight. `shown.length === 0`
    // alone therefore rendered ,,keine Anlagen erfasst" for a moment even
    // though the API was about to deliver 29 assets. `isValidating` stays out
    // on purpose: a background revalidation must keep the loaded rows visible.
    const isAssetsPending = assets.data === undefined || assets.isLoading || reference.isLoading;
    // D-93: the GWG area and the GWG badge share one rule — only the
    // acquisition year, never Nutzungseinlage assets, strictly below the limit.
    const gwgAssets = shown.filter((asset) => gwgEligible(asset, year, gwgLimitCents));
    const directoryReasonLength = directoryReason.trim().length;
    const directoryReasonValid = directoryReasonLength >= 10 && directoryReasonLength <= 2000;

    // Batch-Änderung des Betriebsanteils (owner 2026-11-28): Mehrfachauswahl in
    // beiden Verzeichnissen; gebuchte Jahre bleiben unveränderlich und sind
    // deshalb nicht auswählbar. #377/D-136: der automatisch gebuchte aktuelle
    // NE-Beleg ist kein finales AfA-Jahr und bleibt für Anteile auswählbar.
    const batchShareNumber = Number(batchShare);
    const batchShareValid = Number.isInteger(batchShareNumber)
        && batchShareNumber >= 0 && batchShareNumber <= 100 && batchShareNumber % 5 === 0;
    const selectableAssets = shown.filter((asset) => !hasShareBlockingBookedYear(asset, year));
    const selectedAssets = shown.filter((asset) => selectedIds.includes(asset.id));
    const selectedCount = selectedAssets.length;
    const allSelectableSelected = selectableAssets.length > 0
        && selectedCount === selectableAssets.length;

    const toggleSelection = (id: number) => {
        setSelectedIds((previous) => previous.includes(id)
            ? previous.filter((candidate) => candidate !== id)
            : [...previous, id]);
    };

    const draftShareValue = (asset: EaAsset): string =>
        shareDrafts[asset.id] ?? String(asset.business_share);

    const draftShareNumber = (asset: EaAsset): number => {
        const draft = draftShareValue(asset).trim();
        // Ein geleertes Feld ist kein 0-%-Anteil.
        return draft === '' ? Number.NaN : Number(draft);
    };

    const draftShareValid = (asset: EaAsset): boolean =>
        isDirectoryShare(draftShareNumber(asset), scopeOf(asset));

    // #113/#217: derselbe sachliche Grund steht in Karte und Tabelle am
    // Anteilsfeld; die Anzeige behauptet keine offene Eingabe.
    const shareUnavailableHint = (gap: ShareGapReason | null): string =>
        shareGapHint(gap ?? 'missing-year', year);

    // Nur gültige, tatsächlich geänderte und simulierbare Güter werden
    // übernommen — auch beim Bestätigen, nicht nur in der Vorschau.
    const changedShareAssets = shown.filter((asset) =>
        isSimulatableShare(asset, year, hasShareBlockingBookedYear(asset, year))
        && draftShareValid(asset)
        && draftShareNumber(asset) !== asset.business_share);
    const changedShareCount = changedShareAssets.length;

    const updateShareDraft = (asset: EaAsset, value: string) => {
        setShareState((previous) => ({
            year,
            drafts: {...(previous.year === year ? previous.drafts : EMPTY_SHARE_DRAFTS), [asset.id]: value},
            // Eine geänderte Eingabe macht die alte Vorschau ungültig.
            simulation: null,
        }));
    };

    const setSharePreview = (next: EaShareSimulation | null) => {
        setShareState((previous) => ({
            year,
            drafts: previous.year === year ? previous.drafts : EMPTY_SHARE_DRAFTS,
            simulation: next,
        }));
    };

    const clearShareDrafts = () => {
        setShareState({year, drafts: EMPTY_SHARE_DRAFTS, simulation: null});
    };

    const simulateShares = async () => {
        if (changedShareAssets.length === 0 || changedShareCount > MAX_SHARE_CHANGES
            || isSimulationBusy || isShareApplyBusy) return;
        setIsSimulationBusy(true);
        setMessage(null);
        try {
            const result = await simulateEaAssetShares(
                year,
                changedShareAssets.map((asset) => ({
                    id: asset.id,
                    business_share: draftShareNumber(asset),
                })),
            );
            setSharePreview(result);
        } catch (error) {
            setSharePreview(null);
            // Den Grund des Servers nicht verschlucken: er benennt z. B. ein
            // gebuchtes Jahr oder einen gesperrten Entnahme-Monat konkret.
            setErrorMessage(error instanceof Error && error.message !== ''
                ? error.message
                : t`Die Vorschau konnte nicht berechnet werden. Bitte prüfen Sie die Anteile und versuchen Sie es erneut.`);
        } finally {
            setIsSimulationBusy(false);
        }
    };

    const applySimulatedShares = async () => {
        if (!shareSimulation || changedShareAssets.length === 0 || isShareApplyBusy) return;
        const targets = [...changedShareAssets];
        const count = targets.length;
        const assetWord = count === 1 ? t`Anlage` : t`Anlagen`;
        const confirmed = await confirm({
            title: t`Betriebsanteil für ${count} ${assetWord} übernehmen?`,
            message: t`Erst jetzt werden die geänderten Anteile gespeichert. Die Vorschau ist read-only; gebuchte AfA-Jahre bleiben unverändert. Bei gemischten Gütern entsteht oder entfällt die automatische Entnahme im Kaufjahr. Der Beleg der Nutzungseinlage und die Buchung werden beim Übernehmen automatisch im Hintergrund erzeugt; ein manueller Buchungsschritt entfällt. Die Dokumentation erfolgt über das Audit-Log und das signierte Monatsübersichts-PDF.`,
            confirmText: t`Anteil übernehmen`,
            confirmColor: 'primary',
        });
        if (!confirmed) return;

        setIsShareApplyBusy(true);
        setMessage(null);
        let updated = 0;
        try {
            for (const asset of targets) {
                const nextShare = draftShareNumber(asset);
                await updateEaAsset(asset.id, {
                    name: asset.name,
                    supplier: asset.supplier,
                    purchase_date: asset.purchase_date.slice(0, 10),
                    cost_cents: asset.cost_cents,
                    useful_life_years: asset.useful_life_years,
                    business_share: nextShare,
                    method: asset.method === 'degressive' ? 'degressive' : 'linear',
                    degressive_rate: asset.method === 'degressive' ? asset.degressive_rate : null,
                    category: asset.category ?? '',
                    is_nutzungseinlage: nextShare <= 50,
                });
                updated += 1;
            }
            clearShareDrafts();
            const updatedWord = updated === 1 ? t`Anlage` : t`Anlagen`;
            setMessage(t`Der Betriebsanteil von ${updated} ${updatedWord} wurde übernommen. Der Beleg der Nutzungseinlage und die Buchung werden automatisch im Hintergrund erzeugt; ein manueller Buchungsschritt ist nicht nötig.`);
        } catch (error) {
            clearShareDrafts();
            // Der 422-Grund (z. B. gesperrter Anschaffungsmonat) ist die
            // einzige Information, die dem Nutzer sagt, was zu tun ist.
            setErrorMessage(error instanceof Error && error.message !== ''
                ? error.message
                : t`Der Betriebsanteil konnte nicht für alle Anlagen übernommen werden. Der automatische Beleg der Nutzungseinlage und die Buchung entstehen erst nach erfolgreicher Übernahme; bitte prüfen Sie die markierten Anlagen und versuchen Sie es erneut.`);
        } finally {
            setIsShareApplyBusy(false);
            void assets.mutate();
        }
    };

    const toggleAll = () => {
        setSelectedIds(allSelectableSelected ? [] : selectableAssets.map((asset) => asset.id));
    };

    const applyBatchShare = async () => {
        if (!batchShareValid || selectedAssets.length === 0 || isBatchBusy) return;
        const count = selectedAssets.length;
        const nextShare = batchShareNumber;
        const confirmed = await confirm({
            title: t`Betriebsanteil für ${count} Anlagen setzen?`,
            message: t`Der Betriebsanteil von ${count} Anlagen wird auf ${nextShare} % gesetzt. Anlagen über 50 % gehören ins Anlagenverzeichnis, darunter zu den Nutzungseinlagen. Der Beleg der Nutzungseinlage und die Buchung entstehen automatisch im Hintergrund; ein manueller Buchungsschritt entfällt. Die Dokumentation erfolgt über das signierte Monatsübersichts-PDF und das Audit-Log.`,
            confirmText: t`Betriebsanteil setzen`,
            confirmColor: 'primary',
        });
        if (!confirmed) return;

        setIsBatchBusy(true);
        setMessage(null);
        let updated = 0;
        try {
            for (const asset of selectedAssets) {
                await updateEaAsset(asset.id, {
                    name: asset.name,
                    supplier: asset.supplier,
                    purchase_date: asset.purchase_date.slice(0, 10),
                    cost_cents: asset.cost_cents,
                    useful_life_years: asset.useful_life_years,
                    business_share: nextShare,
                    method: asset.method === 'degressive' ? 'degressive' : 'linear',
                    degressive_rate: asset.method === 'degressive' ? asset.degressive_rate : null,
                    category: asset.category ?? '',
                    is_nutzungseinlage: nextShare <= 50,
                });
                updated += 1;
            }
            setSelectedIds([]);
            setMessage(t`Der Betriebsanteil von ${updated} Anlagen wurde auf ${nextShare} % gesetzt. Der Beleg der Nutzungseinlage und die Buchung werden automatisch im Hintergrund erzeugt; ein manueller Buchungsschritt ist nicht nötig.`);
            void assets.mutate();
        } catch {
            setSelectedIds([]);
            setErrorMessage(t`Der Betriebsanteil konnte nicht für alle Anlagen gesetzt werden. Der automatische Beleg der Nutzungseinlage und die Buchung entstehen erst nach erfolgreichem Setzen; bitte prüfen Sie die markierten Anlagen und versuchen Sie es erneut.`);
            void assets.mutate();
        } finally {
            setIsBatchBusy(false);
        }
    };

    const bookAfA = async (asset: EaAsset, plan: EaPlanYear) => {
        setBusyId(asset.id);
        setMessage(null);
        try {
            const result = await bookEaAssetDepreciation(asset.id, plan.year);
            const name = asset.name;
            const planYear = plan.year;
            const receipt = result.entry?.receipt_no ?? '';
            setMessage(result.already_booked
                ? t`AfA ${name} ${planYear} ist bereits gebucht.`
                : scopeOf(asset) === 'nutzungseinlage'
                    ? t`Höhe der Nutzungseinlage ${name} ${planYear} wurde mit Beleg ${receipt} gebucht.`
                    : t`AfA ${name} ${planYear} wurde gebucht (${receipt}).`);
            void assets.mutate();
        } catch {
            setErrorMessage(scopeOf(asset) === 'nutzungseinlage'
                ? t`Die Nutzungseinlage konnte nicht gebucht werden. Bitte erneut versuchen.`
                : t`Die AfA-Buchung konnte nicht erzeugt werden. Bitte erneut versuchen.`);
        } finally {
            setBusyId(null);
        }
    };

    const remove = async (asset: EaAsset) => {
        const name = asset.name;
        if (hasBookedYear(asset)) {
            setErrorMessage(t`${name} hat gebuchte Jahre und kann nicht gelöscht werden.`);
            return;
        }
        const confirmed = await confirm({
            title: t`Anlagegut löschen?`,
            message: t`Soll ${name} wirklich gelöscht werden? Das Anlagegut und seine AfA-Jahre werden entfernt.`,
            confirmText: t`Löschen`,
            confirmColor: 'error',
        });
        if (!confirmed) return;
        setBusyId(asset.id);
        setMessage(null);
        try {
            await deleteEaAsset(asset.id);
            setMessage(t`${name} wurde gelöscht.`);
            void assets.mutate();
        } catch {
            setErrorMessage(t`${name} konnte nicht gelöscht werden. Gebuchte Jahre bleiben unverändert.`);
        } finally {
            setBusyId(null);
        }
    };

    const disposeCreated = (result: EaAssetDisposalResult) => {
        const name = result.asset.name;
        const disposedOn = result.asset.disposed_on ?? '';
        const booked = result.bookings.length;
        setMessage(booked > 0
            ? t`${name} wurde am ${disposedOn} ausgeschieden. ${booked} Buchungen wurden erzeugt; das letzte Nutzungsjahr bleibt sichtbar.`
            : t`${name} wurde am ${disposedOn} ausgeschieden. Es wurde keine Buchung erzeugt.`);
        void assets.mutate();
    };

    const undoDispose = async (asset: EaAsset) => {
        setBusyId(asset.id);
        setMessage(null);
        try {
            await undoEaAssetDisposal(asset.id);
            const name = asset.name;
            setMessage(t`Die Ausscheidung von ${name} wurde zurückgenommen. Der offene AfA-Plan ist wiederhergestellt.`);
            void assets.mutate();
        } catch (error) {
            // 409 nach Jahresabschluss: die deutsche Servermeldung erscheint als
            // Fehler — kein Erfolgs-Toast und kein stilles Weiterspeichern.
            setErrorMessage(error instanceof Error && error.message !== ''
                ? error.message
                : t`Die Ausscheidung konnte nicht zurückgenommen werden. Bitte erneut versuchen.`);
        } finally {
            setBusyId(null);
        }
    };

    const carryOver = async () => {
        setCarryOverBusy(true);
        setMessage(null);
        try {
            const result = await carryOverEaAssets(year);
            const assetWord = result.created === 1 ? t`Anlage` : t`Anlagen`;
            const created = result.created;
            setMessage(result.created > 0
                ? t`Jahr ${year} übernommen: ${created} ${assetWord} ergänzt.`
                : t`Jahr ${year} ist bereits vollständig übernommen.`);
            void assets.mutate();
        } catch {
            setErrorMessage(t`Das Jahr ${year} konnte nicht übernommen werden. Bitte erneut versuchen.`);
        } finally {
            setCarryOverBusy(false);
        }
    };

    const attach = async (asset: EaAsset) => {
        const selection = linkSelection[asset.id] ?? '';
        const documentId = Number(selection);
        if (selection === '' || !Number.isInteger(documentId)) return;
        setDocumentBusyId(asset.id);
        setMessage(null);
        try {
            const result = await attachEaAssetDocument(asset.id, documentId);
            const originalName = result.document.original_name;
            const name = asset.name;
            setMessage(result.already_linked
                ? t`Beleg ${originalName} ist bereits mit ${name} verknüpft.`
                : t`Beleg ${originalName} wurde mit ${name} verknüpft.`);
            setLinkSelection((previous) => ({...previous, [asset.id]: ''}));
            void assets.mutate();
        } catch {
            setErrorMessage(t`Der Beleg konnte nicht verknüpft werden.`);
        } finally {
            setDocumentBusyId(null);
        }
    };

    const detach = async (asset: EaAsset, document: EaAssetDocument) => {
        setDocumentBusyId(asset.id);
        setMessage(null);
        try {
            await detachEaAssetDocument(asset.id, document.id);
            const originalName = document.original_name;
            const name = asset.name;
            setMessage(t`Beleg ${originalName} wurde von ${name} gelöst.`);
            void assets.mutate();
        } catch {
            setErrorMessage(t`Der Beleg konnte nicht gelöst werden.`);
        } finally {
            setDocumentBusyId(null);
        }
    };

    const switchToLinear = async (asset: EaAsset) => {
        if (reason.trim().length < 5) {
            setErrorMessage(t`Bitte eine Begründung mit mindestens fünf Zeichen angeben.`);
            return;
        }
        setBusyId(asset.id);
        setMessage(null);
        try {
            await switchEaAssetToLinear(asset.id, year, reason.trim());
            setSwitchingId(null);
            setReason('');
            const name = asset.name;
            setMessage(t`${name} wird ab dem gewählten Jahr linear abgeschrieben. Gebuchte Jahre bleiben unverändert.`);
            void assets.mutate();
        } catch {
            setErrorMessage(t`Der Wechsel zur linearen AfA konnte nicht vollzogen werden. Gebuchte Jahre bleiben unverändert.`);
        } finally {
            setBusyId(null);
        }
    };

    const switchDirectory = async () => {
        if (directorySwitchAsset === null || directorySwitchBusy || !directoryReasonValid) return;
        const asset = directorySwitchAsset;
        setDirectorySwitchBusy(true);
        setMessage(null);
        try {
            const result = await switchEaAssetDirectory(asset.id, directoryReason.trim());
            const name = asset.name;
            const receipt = result.document.receipt_no ?? '';
            const target = scopeOf(asset) === 'business' ? t`Nutzungseinlagen` : t`Anlagenverzeichnis`;
            setMessage(t`${name} wurde in ${target} gewechselt. Der Verzeichniswechsel-Beleg ${receipt} dokumentiert nur; die Buchung folgt dem Zielverzeichnis.`);
            setDirectorySwitchAsset(null);
            setDirectoryReason('');
            // Beide Verzeichnisse lesen denselben SWR-Schlüssel; ein Mutate
            // aktualisiert die Zeilen links und rechts.
            void assets.mutate();
        } catch (error) {
            setErrorMessage(error instanceof Error && error.message !== ''
                ? error.message
                : t`Der Verzeichniswechsel konnte nicht vollzogen werden. Gebuchte Jahre bleiben unverändert.`);
        } finally {
            setDirectorySwitchBusy(false);
        }
    };

    const scopeTitle = scope === 'business' ? t`Anlagenverzeichnis` : t`Nutzungseinlagen`;
    const gwgLimitText = cents(gwgLimitCents);
    // #171: der Ein-Klick-Button sagte nicht, was er kopiert. Der Hinweis nennt
    // die übernommenen Werte und das Vorjahr; er steht sichtbar unter der
    // Kopfzeile und zusätzlich als Tooltip am Knopf.
    const previousYear = year - 1;
    const carryOverTitle = t`Übernimmt AfA-Plan, Restbuchwert und Betriebsanteil der aktiven, nicht veräußerten Güter aus ${previousYear}; vorhandene und gebuchte Jahre bleiben unverändert.`;

    return (
        <div className="card bg-base-100 border border-base-300 shadow-sm" data-testid="ea-assets-panel" data-scope={scope}>
            <div className="card-body p-6">
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <h2 className="card-title text-primary" data-testid="ea-assets-title">{scopeTitle}</h2>
                    <div className="flex flex-wrap items-center gap-2">
                        <button type="button" className="btn btn-sm btn-primary"
                            onClick={() => setIsCreateOpen(true)} data-testid="ea-asset-create-open">
                            <Trans>Anlagegut anlegen</Trans>
                        </button>
                        <button type="button" className="btn btn-sm btn-outline"
                            disabled={carryOverBusy || shown.length === 0}
                            onClick={() => void carryOver()} title={carryOverTitle}
                            aria-describedby="ea-carry-over-hint" data-testid="ea-carry-over">
                            <Trans>Jahr übernehmen</Trans>
                        </button>
                    </div>
                </div>
                <p className="text-sm opacity-70">
                    {scope === 'business' ? (
                        <Trans>Die AfA wird je Jahr direkt angezeigt. Gebuchte Jahre bleiben unverändert; der Wechsel zur linearen AfA ist einmalig und dauerhaft.</Trans>
                    ) : (
                        <Trans>Die Höhe der Nutzungseinlage wird linear abgeschrieben. Der Beleg der Nutzungseinlage und die Buchung entstehen automatisch im Hintergrund, sobald sich der Betriebsanteil ändert. Solange Dezember offen ist, wird derselbe Beleg aktualisiert; nach Abschluss des Dezembers erzeugt eine geänderte Höhe einen Änderungsbeleg.</Trans>
                    )}
                </p>
                <p className="text-xs opacity-70 mt-1" id="ea-carry-over-hint" data-testid="ea-carry-over-hint">
                    <Trans>„Jahr übernehmen" ergänzt für aktive, nicht veräußerte Güter ohne Jahreszeile im Zieljahr den AfA-Plan aus {previousYear}: AfA-Art, Jahres-AfA, Restbuchwert und den Betriebsanteil samt privater Aufteilung. Die ergänzten Jahre erscheinen als offene AfA-Zeilen; vorhandene und gebuchte Jahre bleiben unverändert.</Trans>
                    {!isAssetsPending && shown.length === 0 && (
                        <span className="block break-words" data-testid="ea-carry-over-empty-reason">
                            <Trans>Dieses Verzeichnis ist leer; es gibt keine Güter, für die das Vorjahr übernommen werden könnte. Legen Sie zuerst ein Anlagegut an.</Trans>
                        </span>
                    )}
                </p>

                {message && (
                    <p
                        className={`mt-3 ${message.tone === 'error' ? 'alert alert-error' : 'alert alert-info'}`}
                        role={message.tone === 'error' ? 'alert' : 'status'}
                        data-testid={message.tone === 'error' ? 'ea-assets-error' : 'ea-assets-message'}
                    >
                        {message.text}
                    </p>
                )}

                {shown.length > 0 && (
                    <div className="mt-4 flex flex-wrap items-end gap-3 rounded-box border border-base-300 p-3"
                         data-testid="ea-batch-bar">
                        <label className="flex items-center gap-2 text-sm">
                            <input type="checkbox" className="checkbox checkbox-sm"
                                checked={allSelectableSelected}
                                onChange={toggleAll}
                                disabled={selectableAssets.length === 0 || isBatchBusy} />
                            <span><Trans>Alle auswählen</Trans></span>
                        </label>
                        <label className="form-control">
                            <span className="label-text"><Trans>Betriebsanteil setzen (%)</Trans></span>
                            <input type="number" min={0} max={100} step={5}
                                className="input input-bordered input-sm w-24"
                                value={batchShare}
                                onChange={(event) => setBatchShare(event.target.value)}
                                disabled={isBatchBusy} required data-testid="ea-batch-share" />
                        </label>
                        <button type="button" className="btn btn-sm btn-primary"
                            disabled={selectedCount === 0 || !batchShareValid || isBatchBusy}
                            onClick={() => void applyBatchShare()} data-testid="ea-batch-apply">
                            <Trans>Betriebsanteil setzen</Trans>
                        </button>
                        <span className="min-w-0 text-sm opacity-70" data-testid="ea-batch-count">
                            <Trans>{selectedCount} ausgewählt</Trans>
                        </span>
                    </div>
                )}

                {shown.length > 0 && (
                    <div className="mt-3 flex flex-wrap items-center gap-3 rounded-box border border-base-300 p-3"
                         data-testid="ea-share-simulation-bar">
                        <span className="min-w-0 flex-1 basis-full text-sm opacity-70 sm:basis-auto">
                            <Trans>Anteil je Anlage: 5-%-Schritte innerhalb des Verzeichnisses. „Änderungen speichern" zeigt zuerst eine schreibgeschützte Vorschau; gespeichert wird erst nach Ihrer Bestätigung.</Trans>
                        </span>
                        <span className="badge badge-primary" data-testid="ea-share-changed-count">
                            <Trans>{changedShareCount} geändert</Trans>
                        </span>
                        {changedShareCount > MAX_SHARE_CHANGES && (
                            <span className="text-sm text-error-strong" role="alert" data-testid="ea-share-changed-limit">
                                <Trans>Höchstens {MAX_SHARE_CHANGES} Änderungen je Vorschau. Bitte prüfen Sie die Anteile in Gruppen.</Trans>
                            </span>
                        )}
                        <button type="button" className="btn btn-sm btn-primary"
                            disabled={changedShareAssets.length === 0 || changedShareCount > MAX_SHARE_CHANGES
                                || isSimulationBusy || isShareApplyBusy}
                            onClick={() => void simulateShares()} data-testid="ea-share-simulation-run">
                            <Trans>Änderungen speichern</Trans>
                        </button>
                    </div>
                )}

                {scope === 'business' && gwgAssets.length > 0 && (
                    <section className="mt-6 rounded-box border border-info/40 bg-base-200 p-4" data-testid="ea-gwg-section">
                        <h3 className="font-semibold text-info">
                            <Trans>Geringwertige Wirtschaftsgüter (GWG)</Trans>
                        </h3>
                        <p className="text-sm opacity-70">
                            <Trans>Güter unter der GWG-Grenze können im Erwerbsjahr sofort erfasst werden. Die Grenze kommt aus dem gepinnten Katalog ({gwgLimitText}); der Hinweis blockiert keine Buchung.</Trans>
                        </p>
                        <p className="text-sm text-info mt-1" data-testid="ea-gwg-pinned-hint">{GWG_HINT}</p>
                        <ul className="mt-2 space-y-1 text-sm">
                            {gwgAssets.map((asset) => (
                                <li key={asset.id} className="flex flex-wrap items-center gap-2">
                                    <span className="font-medium">{asset.name}</span>
                                    <span>{cents(asset.cost_cents)}</span>
                                    <span className="opacity-70"><Trans>Anschaffung</Trans> {asset.purchase_date.slice(0, 10)}</span>
                                </li>
                            ))}
                        </ul>
                    </section>
                )}

                {isAssetsPending ? (
                    <p className="mt-4 text-sm opacity-70" role="status" data-testid="ea-assets-loading">
                        <Trans>Anlagegüter werden geladen …</Trans>
                    </p>
                ) : shown.length === 0 ? (
                    <p className="mt-4">
                        {scope === 'business'
                            ? <Trans>Für das Anlagenverzeichnis sind keine Anlagen erfasst.</Trans>
                            : <Trans>Für „Nutzungseinlagen" sind keine Anlagen erfasst.</Trans>}
                    </p>
                ) : (
                    <div className="mt-3 md:overflow-x-auto">
                        {/* #154: below `md` the table cannot fit a phone; the cards
                            carry the same values, actions and receipt picker. */}
                        <div className="2xl:hidden space-y-3" data-testid="ea-assets-cards">
                            {shown.map((asset) => {
                                const plan = asset.years.find((candidate) => candidate.year === year);
                                const isGwg = gwgEligible(asset, year, gwgLimitCents);
                                const istNutzungseinlage = scopeOf(asset) === 'nutzungseinlage';
                                const booked = hasShareBlockingBookedYear(asset, year);
                                const bookedTitle = booked ? t`Gebuchte Jahre bleiben unverändert` : undefined;
                                // #113: dasselbe Anteilsfeld wie in der Tabelle, damit
                                // die Vorschau-Leiste auf dem Handy bedienbar bleibt.
                                const shareGap = shareGapReason(asset, year, booked);
                                const simulatable = shareGap === null;
                                const shareBound = shareBounds(scopeOf(asset));
                                const shareMin = shareBound.min;
                                const shareMax = shareBound.max;
                                const assetName = asset.name;
                                const draftShare = draftShareValue(asset);
                                const draftShareIsValid = draftShareValid(asset);
                                const shareErrorId = `ea-asset-share-error-card-${asset.id}`;
                                const shareUnavailable = shareUnavailableHint(shareGap);
                                // #376: ohne Zeile im gewählten Jahr wird die Zeile erst beim
                                // Übernehmen angelegt — die Eingabe ist schon jetzt möglich.
                                const createHint = simulatable && istNutzungseinlage && plan === undefined
                                    ? missingYearHintText()
                                    : null;
                                // DEG-013/D-128: Methode bzw. Jahressatz je Wirtschaftsgutart.
                                const methodText = depreciationLabel(asset);
                                return (
                                    <article key={asset.id} className="card card-compact bg-base-200 border border-base-300"
                                             data-testid="ea-asset-card">
                                        <div className="card-body gap-3">
                                            <div className="flex items-start justify-between gap-2">
                                                <div className="min-w-0">
                                                    <h3 className="font-semibold break-words">{asset.name}</h3>
                                                    <span className="block text-xs opacity-70" data-testid="ea-asset-invoice-no">
                                                        <Trans>Belegnummer</Trans> {asset.invoice_no}
                                                    </span>
                                                    <AssetFlags asset={asset} scope={scope} isGwg={isGwg} />
                                                </div>
                                                <div className="shrink-0 flex flex-col items-end gap-1">
                                                    <input type="checkbox" className="checkbox checkbox-sm shrink-0"
                                                        aria-label={t`Anlagegut auswählen`}
                                                        checked={selectedIds.includes(asset.id)}
                                                        onChange={() => toggleSelection(asset.id)}
                                                        disabled={booked || isBatchBusy}
                                                        title={bookedTitle} />
                                                    <DisabledReason busy={isBatchBusy} booked={booked} />
                                                </div>
                                            </div>
                                            <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
                                                <dt className="opacity-60"><Trans>Abschreibung</Trans></dt>
                                                <dd className="text-right" data-testid="ea-asset-method">{methodText}</dd>
                                                <dt className="opacity-60"><Trans>Anschaffung</Trans></dt>
                                                <dd className="text-right">{cents(asset.cost_cents)}</dd>
                                                <dt className="flex flex-wrap items-center gap-1">
                                                    <span className="opacity-60"><Trans>AfA {year}</Trans></span>
                                                    {scope === 'nutzungseinlage' && <AfaDocumentationBadge />}
                                                </dt>
                                                <dd className="text-right">{plan ? cents(plan.depreciation_cents) : '—'}</dd>
                                                {scope === 'business' && (
                                                    <>
                                                        <dt className="opacity-60"><Trans>Betriebl. Anteil</Trans></dt>
                                                        <dd className="text-right">
                                                            {plan ? cents(plan.business_use_cents) : '—'}
                                                        </dd>
                                                        <dt className="opacity-60"><Trans>Privatanteil</Trans></dt>
                                                        <dd className="text-right">
                                                            {plan ? cents(plan.depreciation_cents - plan.business_use_cents) : '—'}
                                                        </dd>
                                                    </>
                                                )}
                                            </dl>
                                            <div className="flex flex-col gap-1" data-testid="ea-asset-share-field">
                                                <span className="text-sm opacity-60"><Trans>Betriebsanteil (%)</Trans></span>
                                                {simulatable ? (
                                                    <>
                                                        <input type="number" step={5}
                                                            min={shareMin} max={shareMax}
                                                            className="input input-bordered input-sm w-full"
                                                            aria-label={t`Betriebsanteil für ${assetName}`}
                                                            aria-invalid={!draftShareIsValid}
                                                            aria-describedby={draftShareIsValid ? undefined : shareErrorId}
                                                            value={draftShare}
                                                            onChange={(event) => updateShareDraft(asset, event.target.value)}
                                                            disabled={isBatchBusy || isSimulationBusy || isShareApplyBusy}
                                                            data-testid="ea-asset-share-input" />
                                                        {!draftShareIsValid && (
                                                            <span className="text-error-strong text-xs" id={shareErrorId}
                                                                data-testid="ea-asset-share-error">
                                                                <Trans>{shareMin}–{shareMax} % in 5-%-Schritten</Trans>
                                                            </span>
                                                        )}
                                                        {createHint !== null && (
                                                            <span className="text-xs opacity-70"
                                                                data-testid="ea-asset-share-create-hint">
                                                                {createHint}
                                                            </span>
                                                        )}
                                                    </>
                                                ) : (
                                                    <span className="block max-w-20 break-words text-xs opacity-70" title={shareUnavailable}
                                                        data-testid="ea-asset-share-unavailable">
                                                        {shareGap === 'booked'
                                                            ? <Trans>nicht simulierbar</Trans>
                                                            : shareUnavailable}
                                                    </span>
                                                )}
                                            </div>
                                            <div className="flex flex-wrap items-center gap-1" data-testid="ea-asset-status">
                                                <AssetStatus asset={asset} plan={plan} year={year} istNutzungseinlage={istNutzungseinlage}
                                                    onShowNutzungseinlageBeleg={() => {
                                                        if (plan) setNutzungseinlageBelegDetail({asset, plan});
                                                    }} />
                                            </div>
                                            <AssetActions
                                                asset={asset}
                                                plan={plan}
                                                istNutzungseinlage={istNutzungseinlage}
                                                booked={booked}
                                                busy={busyId === asset.id}
                                                switching={switchingId === asset.id}
                                                reason={reason}
                                                idPrefix="card"
                                                onBook={(target) => void bookAfA(asset, target)}
                                                onEdit={() => setEditing(asset)}
                                                onRemove={() => void remove(asset)}
                                                onStartSwitch={() => { setSwitchingId(asset.id); setReason(''); }}
                                                onReasonChange={setReason}
                                                onConfirmSwitch={() => void switchToLinear(asset)}
                                                onStartDirectorySwitch={() => {
                                                    setDirectorySwitchAsset(asset);
                                                    setDirectoryReason('');
                                                }}
                                                onStartDispose={() => setDisposeTarget({asset, istNutzungseinlage})}
                                                onUndoDispose={() => void undoDispose(asset)}
                                            />
                                            <AssetDocuments
                                                asset={asset}
                                                documents={documents.data?.documents ?? []}
                                                selection={linkSelection[asset.id] ?? ''}
                                                busy={documentBusyId === asset.id}
                                                idPrefix="card"
                                                onSelectionChange={(value) => setLinkSelection((previous) => ({
                                                    ...previous, [asset.id]: value,
                                                }))}
                                                onAttach={() => void attach(asset)}
                                                onDetach={(document) => void detach(asset, document)}
                                            />
                                        </div>
                                    </article>
                                );
                            })}
                        </div>

                        {/* #185: `.hidden` is emitted before Tailwind's bare
                            `table` display utility, so `hidden md:table table`
                            computes `display: table` on a phone. The desktop
                            table stayed in the layout, pushed the page past the
                            viewport and made Playwright scroll sideways until
                            clicks landed on table cells instead of the panel's
                            buttons. Hide a plain wrapper with no display
                            utility of its own below `md`. */}
                        <div className="hidden 2xl:block">
                            <table className="table table-xs w-full" data-testid="ea-assets-table">
                            {/* #101: daisyUI setzt `whitespace: nowrap` auf
                                `thead`; ohne die Normalisierung treiben die
                                langen Spaltenlabels die Tabelle über ihren
                                Container. `Betriebl. Anteil`/`Privatanteil`
                                zeigen die Euro-Aufteilung; unterhalb von `xl`
                                entfallen sie, weil das Anteilsfeld nur den
                                Prozentwert führt und die Aufteilung im
                                Bearbeiten-Dialog steht. Die Beleg-Spalte
                                bleibt in jedem Fall sichtbar. */}
                            <thead className="whitespace-normal">
                                <tr>
                                    <th className="w-8">
                                        <span className="sr-only"><Trans>Auswahl</Trans></span>
                                    </th>
                                    <th><Trans>Anlagegut</Trans></th>
                                    <th><Trans>Methode</Trans></th>
                                    <th className="text-right"><Trans>Kosten</Trans></th>
                                    {/* #101: `table-xs` gibt Zellen 8 px Innenabstand je Seite;
                                        mit `px-1` sind es nur 4 px. Das spart 8 px Spaltenbreite
                                        und hält die Tabelle bei 864 px im Container. Die Anteils-
                                        zelle trägt dieselbe Klasse. */}
                                    <th className="px-1"><Trans>Anteil (%)</Trans></th>
                                    <th className="text-right">
                                        <span><Trans>AfA {year}</Trans></span>
                                        {scope === 'nutzungseinlage' && <AfaDocumentationBadge compactBelowLg />}
                                    </th>
                                    {scope === 'business' && (
                                        <th className="hidden text-right xl:table-cell"><Trans>Betriebl. Anteil</Trans></th>
                                    )}
                                    {scope === 'business' && (
                                        <th className="hidden text-right xl:table-cell"><Trans>Privatanteil</Trans></th>
                                    )}
                                    {/* #101: wie Anteil — `px-1` statt der
                                        8 px Standard-Padding spart 8 px Breite. */}
                                    <th className="px-1"><Trans>Status</Trans></th>
                                    {/* #377: die Aktionen behalten ihre feste Breite; die
                                        Beleg-Zuordnung steht in einer eigenen Zeile. */}
                                    <th className="w-40"><Trans>Aktion</Trans></th>
                                </tr>
                            </thead>
                            <tbody>
                                {shown.map((asset) => {
                                    const plan = asset.years.find((candidate) => candidate.year === year);
                                    // D-93: GWG nur im Erwerbsjahr, nie für Nutzungseinlagen.
                                    const isGwg = gwgEligible(asset, year, gwgLimitCents);
                                    const istNutzungseinlage = scopeOf(asset) === 'nutzungseinlage';
                                    const booked = hasShareBlockingBookedYear(asset, year);
                                    const assetScope = scopeOf(asset);
                                    const shareGap = shareGapReason(asset, year, booked);
                                    const simulatable = shareGap === null;
                                    const shareBound = shareBounds(assetScope);
                                    const shareMin = shareBound.min;
                                    const shareMax = shareBound.max;
                                    const assetName = asset.name;
                                    const draftShare = draftShareValue(asset);
                                    const draftShareIsValid = draftShareValid(asset);
                                    const shareErrorId = `ea-asset-share-error-${asset.id}`;
                                    // #113/#217: der sachliche Grund steht am Anteilsfeld.
                                    const shareUnavailable = shareUnavailableHint(shareGap);
                                    // #376: ohne Zeile im gewählten Jahr wird die Zeile erst beim
                                    // Übernehmen angelegt — die Eingabe ist schon jetzt möglich.
                                    const createHint = simulatable && istNutzungseinlage && plan === undefined
                                        ? missingYearHintText()
                                        : null;
                                    // DEG-013/D-128: Methode bzw. Jahressatz je Wirtschaftsgutart.
                                    const methodText = depreciationLabel(asset);
                                    const bookedTitle = booked ? t`Gebuchte Jahre bleiben unverändert` : undefined;
                                    return (
                                        <Fragment key={asset.id}>
                                        <tr>
                                            <td>
                                                <input type="checkbox" className="checkbox checkbox-xs"
                                                    aria-label={t`Anlagegut auswählen`}
                                                    checked={selectedIds.includes(asset.id)}
                                                    onChange={() => toggleSelection(asset.id)}
                                                    disabled={booked || isBatchBusy}
                                                    title={bookedTitle} />
                                                <DisabledReason busy={isBatchBusy} booked={booked} />
                                            </td>
                                            <td>
                                                {/* #101: generated asset names are single long tokens; `break-all` keeps
                                                    their min-content small so the 864 px table cannot be pushed past its container. */}
                                                <span className="font-medium max-w-24 break-all">{asset.name}</span>
                                                {/* #211: die zweite Zeile bleibt in der Karte immer sichtbar,
                                                    in der Tabelle erst ab `xl` — sonst wachsen die Zeilen
                                                    bei 864 px und die Tabelle ragt aus dem Container. */}
                                                <span className="hidden text-xs opacity-70 xl:block" data-testid="ea-asset-invoice-no">
                                                    <Trans>Belegnummer</Trans> {asset.invoice_no}
                                                </span>
                                                <AssetFlags asset={asset} scope={scope} isGwg={isGwg} />
                                            </td>
                                            <td data-testid="ea-asset-method">{methodText}</td>
                                            <td className="whitespace-nowrap text-right">{cents(asset.cost_cents)}</td>
                                            {/* #101: explizites `px-1` wie im Header — 4 px statt
                                                8 px je Seite halten die Tabelle bei 864 px im Container. */}
                                            <td className="px-1">
                                                {simulatable ? (
                                                    <span className="flex flex-col gap-1">
                                                        <input type="number" step={5}
                                                            min={shareMin} max={shareMax}
                                                            className="input input-bordered input-xs w-12"
                                                            aria-label={t`Betriebsanteil für ${assetName}`}
                                                            aria-invalid={!draftShareIsValid}
                                                            aria-describedby={draftShareIsValid ? undefined : shareErrorId}
                                                            value={draftShare}
                                                            onChange={(event) => updateShareDraft(asset, event.target.value)}
                                                            disabled={isBatchBusy || isSimulationBusy || isShareApplyBusy}
                                                            data-testid="ea-asset-share-input" />
                                                        {!draftShareIsValid && (
                                                            <span className="text-error-strong text-xs" id={shareErrorId}
                                                                data-testid="ea-asset-share-error">
                                                                <Trans>{shareMin}–{shareMax} % in 5-%-Schritten</Trans>
                                                            </span>
                                                        )}
                                                    </span>
                                                ) : (
                                                    <span className="block max-w-20 break-words text-xs opacity-70" title={shareUnavailable}
                                                        data-testid="ea-asset-share-unavailable">
                                                        {shareGap === 'booked'
                                                            ? <Trans>nicht simulierbar</Trans>
                                                            : shareUnavailable}
                                                    </span>
                                                )}
                                            </td>
                                            <td className="whitespace-nowrap text-right">{plan ? cents(plan.depreciation_cents) : '—'}</td>
                                            {scope === 'business' && (
                                                <>
                                                    <td className="hidden whitespace-nowrap text-right xl:table-cell">
                                                        {plan ? cents(plan.business_use_cents) : '—'}
                                                    </td>
                                                    <td className="hidden whitespace-nowrap text-right xl:table-cell">
                                                        {plan ? cents(plan.depreciation_cents - plan.business_use_cents) : '—'}
                                                    </td>
                                                </>
                                            )}
                                            {/* #101: `px-1` wie im Header hält die Tabelle schmal genug. */}
                                            <td className="px-1" data-testid="ea-asset-status">
                                                <AssetStatus asset={asset} plan={plan} year={year} istNutzungseinlage={istNutzungseinlage}
                                                    onShowNutzungseinlageBeleg={() => {
                                                        if (plan) setNutzungseinlageBelegDetail({asset, plan});
                                                    }} />
                                                {/* #377: der Hinweis stand in der 88 px-Anteilsspalte
                                                    senkrecht gestapelt; Status hat Platz dafür. */}
                                                {createHint !== null && (
                                                    <span className="block text-xs opacity-70"
                                                        data-testid="ea-asset-share-create-hint">
                                                        {createHint}
                                                    </span>
                                                )}
                                            </td>
                                            <td>
                                                <AssetActions
                                                    asset={asset}
                                                    plan={plan}
                                                    istNutzungseinlage={istNutzungseinlage}
                                                    booked={booked}
                                                    busy={busyId === asset.id}
                                                    switching={switchingId === asset.id}
                                                    reason={reason}
                                                    idPrefix="table"
                                                    onBook={(target) => void bookAfA(asset, target)}
                                                        onEdit={() => setEditing(asset)}
                                                    onRemove={() => void remove(asset)}
                                                    onStartSwitch={() => { setSwitchingId(asset.id); setReason(''); }}
                                                    onReasonChange={setReason}
                                                    onConfirmSwitch={() => void switchToLinear(asset)}
                                                    onStartDirectorySwitch={() => {
                                                        setDirectorySwitchAsset(asset);
                                                        setDirectoryReason('');
                                                    }}
                                                    onStartDispose={() => setDisposeTarget({asset, istNutzungseinlage})}
                                                    onUndoDispose={() => void undoDispose(asset)}
                                                />
                                            </td>
                                        </tr>
                                        {/* #377: die Beleg-Zuordnung braucht mehr Breite als die
                                            80 px-Spalte bot; eine eigene Zeile nutzt die volle
                                            Tabellenbreite und befreit 80 px für die Aktionen. */}
                                        <tr className="border-b border-base-300">
                                            <td colSpan={scope === 'business' ? 10 : 8}>
                                                <AssetDocuments
                                                    asset={asset}
                                                    documents={documents.data?.documents ?? []}
                                                    selection={linkSelection[asset.id] ?? ''}
                                                    busy={documentBusyId === asset.id}
                                                    idPrefix="table"
                                                    onSelectionChange={(value) => setLinkSelection((previous) => ({
                                                        ...previous, [asset.id]: value,
                                                    }))}
                                                    onAttach={() => void attach(asset)}
                                                    onDetach={(document) => void detach(asset, document)}
                                                />
                                            </td>
                                        </tr>
                                        </Fragment>
                                    );
                                })}
                            </tbody>
                            </table>
                        </div>
                    </div>
                )}

                {directorySwitchAsset !== null && (
                    <section className="mt-4 rounded-box border border-warning/40 bg-base-200 p-4"
                        role="dialog" aria-modal="false" aria-labelledby="ea-directory-switch-title"
                        data-testid="ea-directory-switch-dialog">
                        <h3 id="ea-directory-switch-title" className="font-semibold">
                            <Trans>Verzeichnis wechseln</Trans>
                        </h3>
                        <p className="text-sm opacity-70 mt-1" data-testid="ea-directory-switch-explanation">
                            <Trans>Der Wechsel erzeugt einen Verzeichniswechsel-Beleg. Er dokumentiert nur und bucht selbst nichts; die Buchungswirkung folgt ausschließlich aus dem Zielverzeichnis: betrieblich mit AfA und Entnahme, privat mit der Höhe der Nutzungseinlage als Beleg und automatischer 31.12.-Ausgabe. Bereits gebuchte Jahre bleiben unverändert; nur offene Jahre werden für das Ziel neu geplant.</Trans>
                        </p>
                        <label className="form-control mt-3">
                            <span className="label-text"><Trans>Begründung</Trans></span>
                            <textarea className="textarea textarea-bordered" required minLength={10} maxLength={2000}
                                aria-describedby="ea-directory-switch-reason-hint"
                                data-testid="ea-directory-switch-reason"
                                value={directoryReason}
                                onChange={(event) => setDirectoryReason(event.target.value)} />
                            <span id="ea-directory-switch-reason-hint" className="text-xs opacity-70 mt-1">
                                <Trans>Mindestens 10 Zeichen; der Wechsel ist bewusst aufwendig.</Trans>
                            </span>
                        </label>
                        <div className="form-actions mt-3">
                            <button type="button" className="btn btn-primary btn-sm"
                                disabled={directorySwitchBusy || !directoryReasonValid}
                                onClick={() => void switchDirectory()}
                                data-testid="ea-directory-switch-confirm">
                                <Trans>Wechsel bestätigen</Trans>
                            </button>
                            <button type="button" className="btn btn-ghost btn-sm" disabled={directorySwitchBusy}
                                onClick={() => { setDirectorySwitchAsset(null); setDirectoryReason(''); }}>
                                <Trans>Abbrechen</Trans>
                            </button>
                        </div>
                    </section>
                )}

                {shareSimulation && (
                    <section className="mt-4 rounded-box border border-info/40 bg-base-200 p-4"
                        data-testid="ea-share-simulation-preview" aria-live="polite">
                        <h3 className="font-semibold text-info">
                            <Trans>Vorschau der Anteilsänderung — noch nicht gespeichert</Trans>
                        </h3>
                        <p className="text-sm opacity-70 mt-1">
                            <Trans>Die Vorschau rechnet nur; gespeichert wird erst mit „Anteil übernehmen". Gebuchte AfA-Jahre bleiben unverändert und sind deshalb nicht simulierbar.</Trans>
                        </p>
                        <dl className="grid grid-cols-2 gap-2 mt-3 text-sm sm:grid-cols-3">
                            <dt className="opacity-70"><Trans>AfA {year} jetzt</Trans></dt>
                            <dd className="text-right font-medium" data-testid="ea-share-simulation-current-afa">
                                {cents(shareSimulation.current_afa_cents)}
                            </dd>
                            <dt className="opacity-70"><Trans>AfA {year} neu</Trans></dt>
                            <dd className="text-right font-medium" data-testid="ea-share-simulation-simulated-afa">
                                {cents(shareSimulation.simulated_afa_cents)}
                            </dd>
                            <dt className="opacity-70"><Trans>AfA-Differenz</Trans></dt>
                            <dd className="text-right font-medium" data-testid="ea-share-simulation-afa-delta">
                                {signedCents(shareSimulation.simulated_afa_cents - shareSimulation.current_afa_cents)}
                            </dd>
                            <dt className="opacity-70"><Trans>Gewinn jetzt</Trans></dt>
                            <dd className="text-right font-medium" data-testid="ea-share-simulation-current-profit">
                                {cents(shareSimulation.current_profit_cents)}
                            </dd>
                            <dt className="opacity-70"><Trans>Gewinn neu</Trans></dt>
                            <dd className="text-right font-medium" data-testid="ea-share-simulation-simulated-profit">
                                {cents(shareSimulation.simulated_profit_cents)}
                            </dd>
                            <dt className="opacity-70"><Trans>Gewinn-Differenz</Trans></dt>
                            <dd className="text-right font-medium" data-testid="ea-share-simulation-profit-delta">
                                {signedCents(shareSimulation.profit_delta_cents)}
                            </dd>
                            {shareSimulation.entnahme_delta_cents !== 0 && (
                                <>
                                    <dt className="opacity-70"><Trans>Automatische Entnahme im Kaufjahr</Trans></dt>
                                    <dd className="text-right font-medium" data-testid="ea-share-simulation-entnahme-delta">
                                        {signedCents(shareSimulation.entnahme_delta_cents)}
                                    </dd>
                                </>
                            )}
                        </dl>
                        <div className="overflow-x-auto mt-3">
                            <table className="table table-xs w-full">
                                <thead>
                                    <tr>
                                        <th><Trans>Anlagegut</Trans></th>
                                        <th className="text-right"><Trans>Anteil jetzt</Trans></th>
                                        <th className="text-right"><Trans>Anteil neu</Trans></th>
                                        <th className="text-right"><Trans>Betriebl. Betrag jetzt</Trans></th>
                                        <th className="text-right"><Trans>Betriebl. Betrag neu</Trans></th>
                                        <th className="text-right"><Trans>AfA-Differenz</Trans></th>
                                        <th className="text-right"><Trans>Nutzungseinlage (Höhe)</Trans></th>
                                        <th className="text-right"><Trans>Entnahme (Kaufjahr)</Trans></th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {shareSimulation.assets.map((row) => {
                                        const assetName = shown.find((asset) => asset.id === row.id)?.name ?? '';
                                        // #372: defensive read — an older response may not carry
                                        // the automatic Nutzungseinlage fields yet.
                                        const neRow = row as EaShareSimulationRow & NutzungseinlageSimulationFields;
                                        const neCents = neRow.nutzungseinlage_cents ?? 0;
                                        const nePreviousCents = neRow.nutzungseinlage_previous_cents ?? 0;
                                        const neDeltaCents = neRow.nutzungseinlage_delta_cents ?? 0;
                                        const neAmountText = formatEuroDecimal(neCents / 100);
                                        const nePreviousText = formatEuroDecimal(nePreviousCents / 100);
                                        const neDeltaText = signedCents(neDeltaCents);
                                        const neBelegNo = neRow.nutzungseinlage_beleg_no ?? '';
                                        const neBookingText = neRow.booking_month === 12
                                            ? t`automatische Buchung am 31.12.`
                                            : t`automatische Buchung beim Übernehmen`;
                                        const neTitle = neBelegNo !== ''
                                            ? t`Nutzungseinlage (Höhe) ${neAmountText} € · Beleg ${neBelegNo} · ${neBookingText} · bisher ${nePreviousText} € · ${neDeltaText}`
                                            : t`Nutzungseinlage (Höhe) ${neAmountText} € · ${neBookingText} · bisher ${nePreviousText} € · ${neDeltaText}`;
                                        return (
                                            <tr key={row.id} data-testid={`ea-share-simulation-row-${row.id}`}>
                                                <td>
                                                    {assetName}
                                                    {row.missing_year === true && (
                                                        <span className="block text-xs opacity-70"
                                                            data-testid="ea-share-simulation-missing-year">
                                                            {missingYearHintText()}
                                                        </span>
                                                    )}
                                                </td>
                                                <td className="text-right">{row.current_business_share} %</td>
                                                <td className="text-right">{row.simulated_business_share} %</td>
                                                <td className="text-right">{cents(row.current_business_use_cents)}</td>
                                                <td className="text-right">{cents(row.simulated_business_use_cents)}</td>
                                                <td className="text-right">{signedCents(row.afa_delta_cents)}</td>
                                                <td className="text-right" title={neTitle}
                                                    data-testid="ea-share-simulation-nutzungseinlage">
                                                    <span className="font-medium">{cents(neCents)}</span>
                                                    {neDeltaCents !== 0 && (
                                                        <span className="block text-xs opacity-70"
                                                            data-testid="ea-share-simulation-nutzungseinlage-delta">
                                                            <Trans>Änderung {neDeltaText}</Trans>
                                                        </span>
                                                    )}
                                                </td>
                                                <td className="text-right">
                                                    {row.simulated_entnahme_cents > 0
                                                        ? cents(row.simulated_entnahme_cents)
                                                        : '—'}
                                                </td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>
                        <div className="form-actions mt-3">
                            <button type="button" className="btn btn-sm btn-outline"
                                disabled={isShareApplyBusy}
                                onClick={() => setSharePreview(null)}
                                data-testid="ea-share-simulation-discard">
                                <Trans>Verwerfen</Trans>
                            </button>
                            <button type="button" className="btn btn-sm btn-primary"
                                disabled={isShareApplyBusy}
                                onClick={() => void applySimulatedShares()}
                                data-testid="ea-share-simulation-apply">
                                <Trans>Änderungen übernehmen</Trans>
                            </button>
                        </div>
                    </section>
                )}

                {isCreateOpen && (
                    <EaAssetCreateDialog
                        year={year}
                        scope={scope}
                        prefill={prefill}
                        intakeFile={intakeFile}
                        onIntakeConsumed={onIntakeConsumed}
                        onClose={() => {
                            setIsCreateOpen(false);
                            onDraftHandled?.();
                        }}
                        onSwitchScope={onSwitchScope
                            ? (target, draft) => {
                                setIsCreateOpen(false);
                                onDraftHandled?.();
                                onSwitchScope(target, draft);
                            }
                            : undefined}
                        onCreated={() => {
                            setIsCreateOpen(false);
                            onDraftHandled?.();
                            setMessage(scope === 'nutzungseinlage'
                                ? t`Das Anlagegut wurde angelegt. Den Beleg der Nutzungseinlage erzeugt das System im Hintergrund automatisch.`
                                : t`Das Anlagegut wurde angelegt.`);
                            void assets.mutate();
                        }}
                    />
                )}

                {disposeTarget && (
                    <EaAssetDisposeDialog
                        asset={disposeTarget.asset}
                        istNutzungseinlage={disposeTarget.istNutzungseinlage}
                        onClose={() => setDisposeTarget(null)}
                        onDisposed={disposeCreated}
                        onError={(text) => setErrorMessage(text)}
                    />
                )}

                {editing && (
                    <EaAssetEditDialog
                        asset={editing}
                        onClose={() => setEditing(null)}
                        onSaved={(saved) => {
                            const name = saved.name;
                            setMessage(t`${name} wurde gespeichert.`);
                            void assets.mutate();
                        }}
                    />
                )}

                {nutzungseinlageBelegDetail && (
                    <EaNutzungseinlageBelegDetailDialog
                        asset={nutzungseinlageBelegDetail.asset}
                        plan={nutzungseinlageBelegDetail.plan}
                        onClose={() => setNutzungseinlageBelegDetail(null)}
                    />
                )}
            </div>
        </div>
    );
}
