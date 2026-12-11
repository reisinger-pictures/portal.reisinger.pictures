import { useEffect, useRef, useState, type DragEvent } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useUI } from '../../components/UIContext';
import { formatGermanDate } from '../components/germanDateInput';
import { useFocusTrap } from '../../../logic/useFocusTrap';
import { formatEuro } from '../../../logic/formatCurrency';
import { gwgEligible } from '../../../logic/eaAssetGwg';
import { compareGerman, sortGerman } from '../../../logic/sortGerman';
import {
    attachEaAssetDocument,
    carryOverEaAssets,
    classifyEaIntakeFile,
    deleteEaAsset,
    detachEaAssetDocument,
    revalidateEa,
    switchEaAssetDirectory,
    switchEaAssetToLinear,
    takeOverEaInvoice,
    undoEaAssetDisposal,
    updateEaAsset,
    uploadEaDocument,
    uploadSignedMonthlyEaDocument,
    useEaAssets,
    useEaDocuments,
    useEaReference,
    type EaAsset,
    type EaAssetDisposalResult,
    type EaAssetDocument,
    type EaCreateAssetPayload,
    type EaPlanYear,
} from '../../../logic/useEa';
import { documentTooLargeMessage, isAcceptedDocumentFile } from '../../../logic/useDocumentDrop';
import { EA_DOCUMENT_ACCEPT, EA_DOCUMENT_MAX_BYTES, isEaDocumentTooLarge } from '../../../logic/eaUpload';
import { readIntakeError } from '../../../logic/useEaDocumentIntake';
import { isDropInsideDialog } from '../../../logic/useEaFullPageDrop';
import EaDialogHeader from './EaDialogHeader';
import EaAssetCreateDialog from './EaAssetCreateDialog';
import EaAssetDisposeDialog from './EaAssetDisposeDialog';
import EaAssetEditDialog from './EaAssetEditDialog';
import EaDocumentPreviewDialog from './EaDocumentPreviewDialog';
import EaNutzungseinlageBelegDetailDialog from './EaNutzungseinlageBelegDetailDialog';

/** #298/#399-R3: dieselben Dateitypen wie die Intake-Dropzonen des Cockpits. */
const ASSET_DROP_ACCEPT = EA_DOCUMENT_ACCEPT;

interface AssetDropFeedback {kind: 'busy' | 'success' | 'error'; text: string}

/**
 * Q1/#391 (Owner 2026-12-10): der Karten-Drop lädt mit `asset_id` hoch — der
 * Server speichert `receipt_no: null` und ordnet das Dokument dem Gut zu; die
 * Belegnummer folgt erst mit der Abschlussvorbereitung des Buchungsmonats
 * (#384). Der Client erfindet nie eine Nummer. #398: Jahr UND Monat kommen
 * aus dem Kaufdatum — der Beleg gehört ins Kaufjahr, in dem die
 * Abschlussvorbereitung die ANG-Nummer vergibt; ohne gültiges Kaufdatum
 * startet kein Upload.
 */
const purchaseYearMonth = (purchaseDate: string | null | undefined): {year: number; month: number} | null => {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(purchaseDate?.trim() ?? '');
    const year = Number(match?.[1]);
    const month = Number(match?.[2]);
    const day = Number(match?.[3]);
    if (match === null || month < 1 || month > 12 || day < 1 || day > 31) return null;
    return {year, month};
};

/** #398: Vorschau-Entscheidungen mit diesen Marker-Fehlern werden nicht angehängt. */
const MARKER_ERROR_CODES = new Set(['marker_modified', 'marker_foreign', 'payload_invalid']);

const cents = (value: number): string => formatEuro(value / 100);

/**
 * D-128 (#151): Grund und Boden hat keine AfA; Gebäude nennen ihren festen
 * Jahressatz. AN-11: Bewegliche Güter nennen Methode und Nutzungsdauer bzw.
 * den degressiven Satz.
 */
const depreciationLabel = (asset: EaAsset): string => {
    if (asset.asset_kind === 'land') return t`keine AfA`;
    if (asset.asset_kind === 'building') {
        return `${asset.building_rate_per_10000 === 150 ? '1,5' : '2,5'} %`;
    }

    if (asset.method === 'degressive') {
        if (asset.degressive_rate == null) return t`degressiv`;
        const rateText = (asset.degressive_rate / 100).toLocaleString('de-DE', {maximumFractionDigits: 2});
        return `${t`degressiv`} ${rateText} %`;
    }

    return `${t`linear`}, ${asset.useful_life_years} ${t`Jahre`}`;
};

// Offline-Fallback, bis die Referenzantwort den gepinnten Katalogwert liefert.
// Die API ist authoritative (EUE-051); dieser Wert ist nur ein Anzeige-Fallback.
const GWG_LIMIT_FALLBACK_CENTS = 100000;

// EUE-051: der Hinweis aus rules.json (AV!B3) trägt die Grenze aus der
// Referenz-API formatiert (AN-16) und bleibt nicht blockierend
// (asset-register.md: das Gut bleibt erfassbar).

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
    /** #391/Q8: the intake file travels with a directory hand-off. */
    onSwitchScope?: (scope: EaAssetScope, draft: EaCreateAssetPayload, intakeFile?: File) => void;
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
 * year; it must not block the share input, preview or status. Booked
 * AfA years on business assets and every other booked state stay final.
 * This relaxes share gating only (#381: Bearbeiten/Löschen keep the strict
 * `hasBookedYear` gate below, because the server rejects every non-share
 * change on a booked asset with 422); every other field remains guarded
 * (server-side by `isPureShareChange`, client-side by the strict booking
 * state at the actions).
 */
const hasShareBlockingBookedYear = (asset: EaAsset, year: number): boolean => {
    if (!hasBookedYear(asset)) return false;
    if (asset.status === 'disposed' || asset.disposed_on != null) {
        // A pure share change for a disposed asset leaves booked years
        // untouched; only a booked row in the selected year blocks editing.
        const selectedYear = asset.years.find((row) => row.year === year);
        return selectedYear !== undefined
            && (selectedYear.ea_entry_id != null || selectedYear.status === 'booked');
    }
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
 * its row is created on save, so the share can already be entered and saved.
 * A group member follows its group's share.
 */
type ShareGapReason = 'disposed' | 'booked' | 'group' | 'land' | 'missing-year';

const shareGapReason = (asset: EaAsset, year: number, booked: boolean): ShareGapReason | null => {
    const disposalYear = asset.disposed_on == null
        ? null
        : Number(asset.disposed_on.slice(0, 4));
    if (asset.status === 'disposed' || asset.disposed_on != null) {
        if (disposalYear === null || !Number.isInteger(disposalYear) || year > disposalYear) return 'disposed';
    }
    if (booked) return 'booked';
    if (asset.ea_asset_group_id != null) return 'group';
    if (asset.asset_kind === 'land') return 'land';
    if (!asset.years.some((candidate) => candidate.year === year)) {
        return scopeOf(asset) === 'nutzungseinlage' ? null : 'missing-year';
    }
    return null;
};

/** #376: one German sentence for the share field. */
const missingYearHintText = (): string =>
    t`Für dieses Jahr wird die Nutzungseinlage beim Speichern angelegt`;

const shareGapHint = (gap: ShareGapReason, selectedYear: number): string =>
    gap === 'disposed'
        ? t`Ein ausgeschiedenes Anlagegut kann nur bis zum Ausscheidungsjahr geändert werden.`
        : gap === 'booked'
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
    istNutzungseinlage: boolean;
    booked: boolean;
    busy: boolean;
    switching: boolean;
    reason: string;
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
 * #153/#373: the action row must never clip its labels. daisyUI's `btn` keeps
 * its text on one line (`flex-wrap: nowrap`), so the row wraps instead and the
 * cells' own `whitespace-normal` keeps every whole label visible.
 * `min-h-11` gives phones a 44 px tap target; `md` resets it to the compact
 * height. At half (two-column) width the wider card body lays the same buttons
 * out in a wrapping row.
 */
function AssetActions({
    asset, istNutzungseinlage, booked, busy, switching, reason,
    onEdit, onRemove, onStartSwitch, onReasonChange, onConfirmSwitch,
    onStartDirectorySwitch, onStartDispose, onUndoDispose,
}: AssetActionsProps) {
    const reasonLabel = t`Begründung`;
    const reasonPlaceholder = t`Mindestens 5 Zeichen`;
    const reasonHint = t`Mindestens 5 Zeichen; der Wechsel ist einmalig und dauerhaft.`;
    const bookedTitle = booked ? t`Gebuchte Jahre bleiben unverändert` : undefined;
    // #396 (Owner 2026-12-10): keine manuelle Buchungsaktion auf der Karte —
    // weder betrieblich noch privat. Die betriebliche 31.12.-AfA entsteht
    // ausschließlich in der Abschlussvorbereitung; der gespeicherte
    // Buchungszustand bleibt im Status sichtbar.
    const switched = asset.switched_to_linear_at != null;
    const reasonId = `reason-card-${asset.id}`;
    const reasonHintId = `${reasonId}-hint`;
    // #166: the same id the visible reason renders with; `undefined` when the
    // buttons are enabled, so the description is not attached to nothing.
    const disabledReasonId = `disabled-reason-card-${asset.id}`;
    const disabledDescription = booked || busy ? disabledReasonId : undefined;

    return (
        <div className="flex flex-row flex-wrap items-stretch gap-1 hyphens-auto"
            data-testid="ea-asset-actions">
            <DisabledReason busy={busy} booked={booked} id={disabledReasonId} wide />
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
            {/* #394/L4: no booked-years title on the switch button — booked
                years do not disable it, so that title would lie. */}
            {asset.business_share === 50 && asset.ea_asset_group_id == null && (
                <button type="button" className="btn btn-outline btn-xs whitespace-normal h-auto min-h-11 md:min-h-0"
                    disabled={busy}
                    aria-describedby={busy ? disabledReasonId : undefined}
                    onClick={onStartDirectorySwitch}
                    data-testid="ea-asset-directory-switch-open">
                    <Trans>Verzeichnis wechseln</Trans>
                </button>
            )}
            {!istNutzungseinlage && asset.method === 'degressive' && !switched && (
                switching ? (
                    <div className="flex w-full flex-col gap-1">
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
    gwgLimitCents: number;
}

/** Name-cell flags and warnings, shared by the desktop table and the mobile card. */
function AssetFlags({ asset, scope, isGwg, gwgLimitCents }: AssetFlagsProps) {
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
            {/* AN-16: die Kartenangabe nennt dieselbe formatierte Grenze wie
                der GWG-Bereich statt eines hartkodierten Werts. */}
            {isGwg && <span className="ml-2 text-xs text-info" data-testid="ea-gwg-hint">{`• Unter GWG-Grenze (${cents(gwgLimitCents)}) - evtl. sofort im A-Blatt erfassen`}</span>}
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
    const effectiveShare = asset.effective_business_share ?? asset.business_share;
    const groupShareHint = t`Anteil folgt der Anlagegruppe (${effectiveShare} %)`;
    // #217: a missing year row, land and group membership are documented facts.
    // Only an existing row with a missing Beleg der Nutzungseinlage is an open action.
    // #394/M2: a group member's own (cleared) plan row never derives a
    // NE-Beleg/„Offen"-status — the single booking lives on the group year,
    // so the member card always shows the factual group hint.
    const showPlanHint = plan === undefined || gap === 'land' || gap === 'group'
        || asset.ea_asset_group_id != null;
    // Ein gebuchtes Jahr erklärt nicht, warum das gewählte Jahr keine Zeile hat.
    const statusHint = asset.ea_asset_group_id != null
        ? groupShareHint
        : plan === undefined && gap !== 'land' && gap !== 'group'
            ? t`keine AfA-Zeile für ${year}`
            : gap !== null
                ? shareGapHint(gap, year)
                : '';
    const remaining = Math.max(remainingCostCents(asset), 0);
    const remainingText = cents(remaining);
    // #394/M1: the effective share (group share for members) decides the
    // private hint — the member's own share says nothing about the booking.
    const privateShareText = `${100 - effectiveShare} %`;
    const isGroupMember = asset.ea_asset_group_id != null;
    const nutzungseinlageBelegNo = plan?.nutzungseinlage_beleg_no ?? '';
    const nutzungseinlageBelegDone = plan?.nutzungseinlage_beleg_no != null || plan?.nutzungseinlage_beleg_created_at != null;
    // #383/#385: genau 0 % hat keinen Beleg. Der Speicherzustand kommt aus der
    // Jahreszeile (data), nicht aus einer vergänglichen Meldung. Für ein
    // Gruppenmitglied ist der effektive Anteil der Gruppenanteil; der eigene
    // Anteil 0 % sagt dort nichts über den Beleg.
    const zeroShare = !isGroupMember && effectiveShare === 0;
    const bookingSaved = !isGroupMember && (plan?.ea_entry_id != null || plan?.booked_at != null);
    // NE-04: eine 0-%-Zeile kann noch eine gespeicherte (historische) Buchung
    // tragen. Beide Wahrheiten stehen dann nebeneinander — die vorhandene
    // Buchung und dass bei effektiv 0 % keine neue entsteht — statt die
    // 0-%-Wahrheit hinter „Buchung gespeichert" zu verstecken.
    const bookingStatus = bookingSaved && zeroShare
        ? nutzungseinlageBelegNo !== ''
            ? t`Buchung gespeichert · ${nutzungseinlageBelegNo} · aktuell rein privat – keine neue Buchung`
            : t`Buchung gespeichert · aktuell rein privat – keine neue Buchung`
        : bookingSaved
            ? nutzungseinlageBelegNo !== ''
                ? t`Buchung gespeichert · ${nutzungseinlageBelegNo}`
                : t`Buchung gespeichert`
            : zeroShare ? t`rein privat – keine Buchung` : '';
    const switched = asset.switched_to_linear_at != null;
    // #348: der Stichtag bleibt am Stamm, die Jahreszeile des Stichtags ist das
    // letzte Nutzungsjahr. Beides bleibt im Verzeichnis sichtbar.
    const disposedOn = formatGermanDate(asset.disposed_on ?? '');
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
    // NE-01: der zugängliche Name des nummerlosen, aber angelegten Belegs
    // impliziert keine Nummer — er nennt den Folgezeitpunkt statt einer Leere.
    const nutzungseinlageBelegNumberOpenLabel = t`Beleg der Nutzungseinlage · Nummer folgt mit der Abschlussvorbereitung`;
    const nutzungseinlageBelegTitle = `${nutzungseinlageBelegBadgeLabel} · ${nutzungseinlageBelegDetail}`;
    const nutzungseinlageBelegOpenTitle = t`Der Beleg der Nutzungseinlage für ${year} wird beim Ändern des Anteils automatisch erzeugt`;
    // #384: der Beleg ist angelegt (Zeitstempel), seine Nummer folgt aber
    // erst mit der Abschlussvorbereitung — kein Erfolg-Button mit leerer Nummer.
    const switchTitle = t`Der Wechsel zur linearen AfA ist dauerhaft.`;

    return (
        <>
            {showPlanHint ? (
                // F2: no width cap — the hints wrap naturally in the card (the
                // #101 table width budget is gone since #387).
                <span className="block break-words text-xs opacity-70" data-testid="ea-asset-status-hint">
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
                    {isGroupMember && (
                        <span className="block break-words" data-testid="ea-asset-group-booking-hint">
                            <Trans>Die Buchung erfolgt am Gruppenjahr der Anlagegruppe.</Trans>
                        </span>
                    )}
                </span>
            ) : istNutzungseinlage ? (
                // #383: bei genau 0 % gibt es weder Badge noch Detailaktion.
                zeroShare ? null : nutzungseinlageBelegDone && nutzungseinlageBelegNo === '' ? (
                    // NE-01: auch der nummerlose angelegte Beleg ist dieselbe
                    // interaktive Schaltfläche wie der nummerierte — der
                    // lesende Detaildialog kann den Zustand bereits. Ohne
                    // Erfolgsgrün, denn eine gespeicherte Buchung ist damit
                    // nicht behauptet; `min-h-11` hält das 44-px-Tap-Target.
                    <button type="button"
                        className="btn btn-outline btn-xs h-auto min-h-11 md:min-h-0 whitespace-normal normal-case"
                        aria-label={nutzungseinlageBelegNumberOpenLabel}
                        title={`${nutzungseinlageBelegNumberOpenLabel} · ${nutzungseinlageBelegDetail}`}
                        onClick={onShowNutzungseinlageBeleg}
                        data-testid="ea-asset-status-action">
                        <span className="iconify mdi--file-document-outline shrink-0" aria-hidden="true"></span>
                        <Trans>Beleg der Nutzungseinlage · Nummer folgt mit der Abschlussvorbereitung</Trans>
                    </button>
                ) : nutzungseinlageBelegDone ? (
                    // D-130: der Plan läuft bis zum Verbrauch der Belege der Nutzungseinlage.
                    // #385/UI-Review: kompakte Aktions-Schaltfläche im btn-outline-Stil
                    // der Karten-Aktionen (grün = gebucht/gespeichert) statt Badge-Pille —
                    // inhaltsbreit, 44-px-Tap-Target nur unter md wie die Geschwister,
                    // volle Nummer bleibt sichtbar und darf schmal umbrechen.
                    // Klick öffnet die lesende Detailansicht (#385) unverändert.
                    <button type="button"
                        className="btn btn-outline btn-success btn-xs h-auto min-h-11 md:min-h-0 whitespace-normal normal-case"
                        aria-label={nutzungseinlageBelegBadgeLabel}
                        title={nutzungseinlageBelegTitle}
                        onClick={onShowNutzungseinlageBeleg}
                        data-testid="ea-asset-status-action">
                        <span className="iconify mdi--file-document-outline shrink-0" aria-hidden="true"></span>
                        <Trans>Beleg der Nutzungseinlage {nutzungseinlageBelegNo}</Trans>
                    </button>
                ) : (
                    // #377: without a Beleg there is no manual action any more — the
                    // share change creates it in the background. No plan year is
                    // already covered by the factual hint above.
                    // NE-03: die Erklärung steht sichtbar in der Karte —
                    // nicht nur im Hover-`title`, der auf Touch und für
                    // Screenreader-Nutzer:innen unerreichbar ist.
                    <>
                        <span className="badge badge-ghost badge-outline whitespace-normal h-auto text-left"
                            title={nutzungseinlageBelegOpenTitle}
                            data-testid="ea-asset-status-badge">
                            <Trans>Beleg der Nutzungseinlage offen</Trans>
                        </span>
                        <span className="block basis-full break-words text-xs opacity-70"
                            data-testid="ea-asset-status-open-hint">
                            <Trans>Entsteht automatisch, sobald sich der Betriebsanteil ändert.</Trans>
                        </span>
                    </>
                )
            ) : (
                plan && plan.ea_entry_id != null ? (
                    <span className="badge badge-success whitespace-normal h-auto text-left"
                        data-testid="ea-asset-status-badge">
                        <Trans>Gebucht</Trans>
                    </span>
                ) : (
                    <span className="badge badge-ghost badge-outline whitespace-normal h-auto text-left"
                        data-testid="ea-asset-status-badge">
                        <Trans>Offen</Trans>
                    </span>
                )
            )}
            {bookingStatus !== '' && (
                // AN-19: Statuszeilen brechen auf schmalen Karten um.
                <span className="block break-words text-xs opacity-70" data-testid="ea-asset-booking-status">
                    {bookingStatus}
                </span>
            )}
            {plan && !isGroupMember && !istNutzungseinlage && withdrawalHint(plan) && (
                asset.entnahme?.done ? (
                    <span className="badge badge-success ml-1 whitespace-normal h-auto text-left"
                        title={withdrawalTitle}>
                        <Trans>Entnahme erledigt</Trans>
                    </span>
                ) : (
                    <span className="badge badge-warning ml-1 whitespace-normal h-auto text-left"
                        title={withdrawalTitle}>
                        <Trans>Entnahme fehlt</Trans>
                    </span>
                )
            )}
            {switched && (
                <span className="badge badge-neutral badge-outline ml-1 whitespace-normal h-auto text-left" title={switchTitle}>
                    <Trans>Linear (fest)</Trans>
                </span>
            )}
            {asset.status === 'disposed' && (
                // Own line, natural width: the old `max-w-28` cap squeezed the
                // date (and the Erlös on business assets) into a narrow
                // multi-line pill next to the booking-status text.
                <span className="basis-full">
                    <span className="badge badge-warning badge-outline whitespace-normal h-auto text-left"
                        title={disposalTitle} data-testid="ea-asset-disposed-badge">
                        {istNutzungseinlage
                            ? <Trans>ausgeschieden am {disposedOn}</Trans>
                            : <Trans>ausgeschieden am {disposedOn} · Erlös {proceedsText}</Trans>}
                    </span>
                </span>
            )}
        </>
    );
}

/**
 * F12 (#201)/D-133: the AfA field keeps the booking date visible, since the
 * sentence above the card list scrolls out of view. A Nutzungseinlage books its
 * capped business share as an expense on 31 December; the separate voucher
 * documents the theoretical AfA. The badge therefore says „Ausgabe am 31.12.",
 * never „Nur Dokumentation".
 */
function AfaDocumentationBadge() {
    const title = t`Der Betriebsanteil der Nutzungseinlage wird am 31.12. als AfA-Ausgabe gebucht; der Beleg dokumentiert die fiktive AfA.`;
    return (
        <span className="badge badge-info badge-xs ml-1 whitespace-nowrap align-middle"
            title={title}
            data-testid="ea-afa-documentation-badge">
            <span><Trans>Ausgabe am 31.12.</Trans></span>
        </span>
    );
}

/**
 * AN-01: Suche und Sortierung für das Register. Die Suche ist rein lokal —
 * sie filtert nur die Anzeige (Name, Lieferant, Belegnummer, Rechnungsnummer
 * und angehängte Belege), schreibt nichts und berührt weder den Anteil- noch
 * den Batch-Speicherpfad (#388). „default" behält die API-Reihenfolge.
 */
type AssetSort = 'default' | 'name' | 'purchase-asc' | 'purchase-desc' | 'cost-asc' | 'cost-desc';

const searchTokens = (query: string): string[] =>
    query.trim().toLocaleLowerCase('de-DE').split(/\s+/).filter((token) => token !== '');

const assetMatchesSearch = (asset: EaAsset, tokens: readonly string[]): boolean => {
    if (tokens.length === 0) return true;
    const fields = [
        asset.name,
        asset.supplier,
        asset.invoice_no ?? '',
        asset.supplier_invoice_no ?? '',
        asset.category ?? '',
        ...(asset.documents ?? []).flatMap((document) => [document.receipt_no ?? '', document.original_name]),
    ].map((field) => field.toLocaleLowerCase('de-DE'));
    return tokens.every((token) => fields.some((field) => field.includes(token)));
};

const sortAssetsForView = (assets: readonly EaAsset[], sort: AssetSort): EaAsset[] => {
    const byName = (left: EaAsset, right: EaAsset): number =>
        compareGerman(left.name, right.name) || left.id - right.id;
    switch (sort) {
        case 'name':
            return [...assets].sort(byName);
        case 'purchase-asc':
            return [...assets].sort((left, right) =>
                compareGerman(left.purchase_date, right.purchase_date) || byName(left, right));
        case 'purchase-desc':
            return [...assets].sort((left, right) =>
                compareGerman(right.purchase_date, left.purchase_date) || byName(left, right));
        case 'cost-asc':
            return [...assets].sort((left, right) => left.cost_cents - right.cost_cents || byName(left, right));
        case 'cost-desc':
            return [...assets].sort((left, right) => right.cost_cents - left.cost_cents || byName(left, right));
        default:
            return [...assets];
    }
};

interface AssetDocumentsProps {
    asset: EaAsset;
    documents: EaAssetDocument[];
    documentsError: unknown;
    selection: string;
    busy: boolean;
    onSelectionChange: (value: string) => void;
    onAttach: () => void;
    onDetach: (document: EaAssetDocument) => void;
    onRetryDocuments: () => void;
    /** #400: Karten-Button — dieselbe Pipeline wie der Karten-Drop. */
    onUploadFile: (file: File) => void;
}

/**
 * #154: the document list used to render `original_name` untruncated and the
 * picker at its auto width, which inflated the card's min-content far beyond
 * the viewport. Both are capped; the full filename stays in the `title`.
 */
function AssetDocuments({
    asset, documents, documentsError, selection, busy, onSelectionChange, onAttach, onDetach,
    onRetryDocuments, onUploadFile,
}: AssetDocumentsProps) {
    // #214: the filename opens the same same-origin preview the document tab
    // uses; detach and attach stay separate actions next to/below it.
    const [previewDocument, setPreviewDocument] = useState<EaAssetDocument | null>(null);
    // AN-01: Bei vielen Jahresbelegen lässt sich die Auswahl filtern, statt
    // die ganze Liste durchzuscrollen. Rein Anzeige: Clearing stellt alle
    // Optionen wieder her; eine bereits gewählte Option bleibt sichtbar.
    const [documentSearch, setDocumentSearch] = useState('');
    // #215: the picker adds a link, it does not replace one. Label, option text
    // and the visible hint all say so; attached receipts stay selectable so the
    // existing (idempotent) attach call keeps its semantics.
    const documentLabel = t`Beleg zum Anhängen wählen`;
    const selectId = `document-card-${asset.id}`;
    const sharedHintId = `document-shared-hint-card-${asset.id}`;
    const attachedIds = new Set((asset.documents ?? []).map((document) => document.id));
    // #398: ein ausgeschiedenes Gut nimmt keine Belege mehr an — der Picker
    // ist gesperrt, konsistent zum Karten-Drop.
    const isDisposed = asset.disposed_on != null;
    // #235: sorted by receipt/filename only; the "(bereits zugeordnet)" suffix is display-only.
    const sortedDocuments = sortGerman(documents, (document) => document.receipt_no ?? document.original_name);
    const documentSearchTokens = searchTokens(documentSearch);
    const filteredDocuments = documentSearchTokens.length === 0
        ? sortedDocuments
        : sortedDocuments.filter((document) => {
            const fields = [document.receipt_no ?? '', document.original_name]
                .map((field) => field.toLocaleLowerCase('de-DE'));
            return documentSearchTokens.every((token) => fields.some((field) => field.includes(token)));
        });
    // Eine gewählte Option darf durch den Filter nicht unsichtbar werden —
    // sonst ließe sich ein Treffer anhängen, den die Auswahl nicht zeigt.
    const selectedDocument = selection === ''
        ? undefined
        : sortedDocuments.find((document) => String(document.id) === selection);
    const pickerDocuments = selectedDocument !== undefined
        && !filteredDocuments.some((document) => document.id === selectedDocument.id)
        ? [...filteredDocuments, selectedDocument]
        : filteredDocuments;
    const showDocumentSearch = documents.length > 5;
    const documentSearchId = `document-search-card-${asset.id}`;
    const documentSearchTrimmed = documentSearch.trim();

    return (
        <>
            <ul className="text-xs" data-testid="ea-asset-documents">
                {(asset.documents ?? []).map((document) => (
                    <li key={document.id} className="flex items-center gap-1">
                        {/* AN-18: der volle Dateiname bricht um statt nur im
                            Touch-unerreichbaren `title` zu stehen. */}
                        <button type="button" className="link link-hover inline-flex min-h-11 md:min-h-0 items-center text-left min-w-0 break-all whitespace-normal h-auto"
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
                {documentsError !== undefined && documentsError !== null && (
                    <div className="alert alert-error mb-2 p-2 text-xs" role="alert"
                        data-testid="ea-asset-documents-load-error">
                        <span><Trans>Die Belege für dieses Anlagegut konnten nicht geladen werden.</Trans></span>
                        <button type="button" className="btn btn-ghost btn-xs min-h-11 md:min-h-0"
                            onClick={onRetryDocuments} data-testid="ea-asset-documents-retry">
                            <Trans>Erneut laden</Trans>
                        </button>
                    </div>
                )}
                <label className="sr-only" htmlFor={selectId}>{documentLabel}</label>
                {showDocumentSearch && (
                    <div className="mb-1">
                        <label className="sr-only" htmlFor={documentSearchId}><Trans>Beleg suchen</Trans></label>
                        <input id={documentSearchId} type="search"
                            className="input input-bordered input-xs w-full max-w-56"
                            value={documentSearch}
                            placeholder={t`Beleg suchen`}
                            aria-describedby={sharedHintId}
                            data-testid={`ea-asset-document-search-${asset.id}`}
                            onChange={(event) => setDocumentSearch(event.target.value)} />
                    </div>
                )}
                <div className="flex flex-wrap items-center gap-1">
                    <select id={selectId} className="select select-bordered select-xs max-w-56"
                        value={selection}
                        disabled={isDisposed}
                        aria-describedby={sharedHintId}
                        onChange={(event) => onSelectionChange(event.target.value)}>
                        <option value=""><Trans>Beleg zum Anhängen wählen</Trans></option>
                        {pickerDocuments.map((document) => {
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
                        disabled={busy || selection === '' || isDisposed}
                        onClick={onAttach}>
                        <Trans>Beleg anhängen</Trans>
                    </button>
                    {/* #400: sichtbarer Einstieg für den Karten-Drop — öffnet
                        denselben Picker und startet `handleAssetFiles`, also
                        exakt die Drop-Pipeline (Upload + Zuordnung). */}
                    <label className={`btn btn-outline btn-xs whitespace-normal h-auto min-h-11 cursor-pointer ${busy || isDisposed ? 'btn-disabled' : ''}`}>
                        <Trans>Neuen Beleg hochladen</Trans>
                        <input
                            type="file"
                            accept={EA_DOCUMENT_ACCEPT.join(',')}
                            className="hidden"
                            data-testid={`ea-asset-card-upload-${asset.id}`}
                            aria-label={t`Neuen Beleg hochladen`}
                            disabled={busy || isDisposed}
                            onChange={(event) => {
                                const pickedFile = event.target.files?.[0];
                                event.target.value = '';
                                if (pickedFile) onUploadFile(pickedFile);
                            }}
                        />
                    </label>
                </div>
                {showDocumentSearch && documentSearchTokens.length > 0 && filteredDocuments.length === 0 && (
                    <span className="block text-xs text-error-strong mt-1" role="alert"
                        data-testid={`ea-asset-document-search-empty-${asset.id}`}>
                        <Trans>Keine Belege für „{documentSearchTrimmed}“ gefunden.</Trans>
                    </span>
                )}
                <span id={sharedHintId} className="block max-w-40 break-words text-xs opacity-70">
                    {isDisposed
                        ? <Trans>Ausgeschiedene Güter erhalten keine Belege.</Trans>
                        : <Trans>Ein Beleg kann mehreren Gütern derselben Rechnung zugeordnet sein.</Trans>}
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
 * #113/#217: nur was der Schreibpfad auch ändern würde, ist während der
 * Eingabe speicherbar. Der Grund dafür ist dieselbe sachliche Einordnung wie
 * im Status — die Anzeige spricht bei fehlender Zeile nicht mehr von einer
 * offenen Eingabe.
 */
const isShareSaveable = (asset: EaAsset, year: number, booked: boolean): boolean =>
    shareGapReason(asset, year, booked) === null;

interface ShareDraftState {
    year: number;
    drafts: Record<number, string>;
}

const EMPTY_SHARE_DRAFTS: Record<number, string> = {};

/**
 * Owner 2026-12-10: a valid new share is saved while typing, shortly after
 * the last change. The entry drives the in-row state next to the share input.
 */
type ShareSaveEntry =
    | {kind: 'saving'; value: number}
    | {kind: 'saved'; value: number}
    | {kind: 'error'; value: number; message: string};

interface ShareSaveState {
    year: number;
    entries: Record<number, ShareSaveEntry>;
}

const EMPTY_SHARE_SAVE_ENTRIES: Record<number, ShareSaveEntry> = {};

const SHARE_SAVE_DEBOUNCE_MS = 600;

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
    // AN-02: der Verzeichniswechsel ist ein echter modaler Dialog — Fokus-
    // Falle, Escape und ein bewachter Schließpfad, wenn die Begründung
    // bereits Eingaben trägt.
    const closeDirectorySwitch = async () => {
        if (directorySwitchBusy) return;
        if (directoryReason.trim() !== '') {
            const confirmed = await confirm({
                title: t`Begründung verwerfen?`,
                message: t`Die eingegebene Begründung geht verloren. Soll der Verzeichniswechsel wirklich abgebrochen werden?`,
                confirmText: t`Verwerfen`,
                confirmColor: 'error',
            });
            if (!confirmed) return;
        }
        setDirectorySwitchAsset(null);
        setDirectoryReason('');
    };
    const directoryDialogRef = useFocusTrap<HTMLDivElement>(directorySwitchAsset !== null, {
        onEscape: () => { void closeDirectorySwitch(); },
    });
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
    // AN-01: lokale Anzeige-Filterung des Registers — global je Panel, nie
    // gespeichert und ohne Wirkung auf Speicherpfade.
    const [assetSearch, setAssetSearch] = useState('');
    const [assetSort, setAssetSort] = useState<AssetSort>('default');
    // #394/H2: the batch starts inside this directory's band.
    const [batchShare, setBatchShare] = useState(scope === 'nutzungseinlage' ? '50' : '100');
    const [isBatchBusy, setIsBatchBusy] = useState(false);
    // #113, Owner 2026-12-10: je Anlagegut ein eigener Anteil, der während
    // der Eingabe gespeichert wird — kurz nach der letzten Änderung (600 ms),
    // ohne Vorschau, Bestätigung oder Knopf außerhalb der Zeile. Entwurf und
    // Speicherzustand gehören zu genau einem Cockpit-Jahr: der Zustand trägt
    // sein Jahr und wird beim Jahreswechsel beim Lesen verworfen.
    const [shareDraftState, setShareDraftState] = useState<ShareDraftState>({
        year, drafts: EMPTY_SHARE_DRAFTS,
    });
    const shareDrafts = shareDraftState.year === year ? shareDraftState.drafts : EMPTY_SHARE_DRAFTS;
    const [shareSaveState, setShareSaveState] = useState<ShareSaveState>({
        year, entries: EMPTY_SHARE_SAVE_ENTRIES,
    });
    const shareSaveEntries = shareSaveState.year === year ? shareSaveState.entries : EMPTY_SHARE_SAVE_ENTRIES;
    const shareTimersRef = useRef<Record<number, ReturnType<typeof setTimeout>>>({});
    // The marker carries the flight's value for same-value dedupe plus a
    // unique per-flight token: ownership is by token, not by value, so a
    // superseded flight settling against a replacement flight with the
    // same value cannot claim it (#388 NEW-8).
    const shareInFlightRef = useRef<Record<number, {value: number; token: object}>>({});
    const shareQueuedRef = useRef<Record<number, number>>({});
    const shareSavedRef = useRef<Record<number, number>>({});
    // Synchronous mirror of the drafts: an async save's revalidation in its
    // `finally` must see the draft the user has *now*, not the render
    // snapshot its closure was created from (#388 NEW-5).
    const shareDraftsRef = useRef<Record<number, string>>({});
    // Pending debounce timers must not fire for a year the panel has left or
    // after it unmounted; the year's draft/save state is discarded on read.
    useEffect(() => {
        return () => {
            for (const timer of Object.values(shareTimersRef.current)) clearTimeout(timer);
            shareTimersRef.current = {};
            shareDraftsRef.current = {};
        };
    }, [year]);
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
    // Drop-on-card: je Karte genau ein markiertes Ziel; Rückmeldung je Gut
    // in der Karte (hochladen + zuordnen), nie nur Toast. Das Feedback trägt
    // sein Jahr wie der Anteil-Speicherstand (#388) — nach einem Jahreswechsel
    // wird es beim Lesen verworfen (R9).
    const [dropHoverId, setDropHoverId] = useState<number | null>(null);
    const [dropFeedbackState, setDropFeedbackState] = useState<{year: number; entries: Record<number, AssetDropFeedback>}>(
        () => ({year, entries: {}}),
    );
    const dropDepthRef = useRef<{assetId: number | null; depth: number}>({assetId: null, depth: 0});
    const dropBusyRef = useRef(false);

    const all = assets.data?.assets ?? [];
    const shown = all.filter((asset) => scopeOf(asset) === scope);
    // AN-01: `visibleAssets` ist die Kartenansicht (Suche + Sortierung).
    // Verzeichnis-Globals (Jahrübernahme, Leerzustand) bleiben an `shown`;
    // Auswahl/Batch und GWG-Liste folgen der sichtbaren Menge, damit eine
    // Suche nie unsichtbare Güter still mitauswählt oder -verändert.
    const assetSearchTokens = searchTokens(assetSearch);
    const visibleAssets = sortAssetsForView(
        shown.filter((asset) => assetMatchesSearch(asset, assetSearchTokens)),
        assetSort,
    );
    // #386: „Aus Vorjahr übernehmen" trägt nur, wenn ein gezeigtes Gut eine
    // Jahreszeile aus dem Vorjahr hat — sonst gibt es nichts zu übernehmen
    // und der Knopf bleibt mit sichtbarem Grund deaktiviert.
    const previousYear = year - 1;
    const hasPreviousYearRow = shown.some(
        (asset) => asset.years?.some((row) => row.year === previousYear) ?? false,
    );
    const carryOverDisabled = carryOverBusy || shown.length === 0 || !hasPreviousYearRow;
    // N1 (#202): the panel mounts on the first tab switch, so `assets.data` is
    // still undefined while the request is in flight. `shown.length === 0`
    // alone therefore rendered ,,keine Anlagen erfasst" for a moment even
    // though the API was about to deliver 29 assets. `isValidating` stays out
    // on purpose: a background revalidation must keep the loaded rows visible.
    const assetsLoadError = assets.data === undefined && assets.error != null;
    const isAssetsPending = assets.data === undefined && !assetsLoadError;
    const referenceLoadError = reference.error != null;
    // D-93: the GWG area and the GWG badge share one rule — only the
    // acquisition year, never Nutzungseinlage assets, strictly below the limit.
    const gwgAssets = visibleAssets.filter((asset) => gwgEligible(asset, year, gwgLimitCents));
    const directoryReasonLength = directoryReason.trim().length;
    const directoryReasonValid = directoryReasonLength >= 10 && directoryReasonLength <= 2000;

    // Batch-Änderung des Betriebsanteils (owner 2026-11-28): Mehrfachauswahl in
    // beiden Verzeichnissen; gebuchte Jahre bleiben unveränderlich und sind
    // deshalb nicht auswählbar. #377/D-136: der automatisch gebuchte aktuelle
    // NE-Beleg ist kein finales AfA-Jahr und bleibt für Anteile auswählbar.
    const batchShareNumber = Number(batchShare);
    // #394/H2: the batch is clamped to this directory's band, like the
    // per-card field — a cross-directory value could never save (the backend
    // rejects a scope change outside the dedicated switch path). Selected
    // assets are by construction only this directory's shown assets, so no
    // asset in the other directory is touched by the batch.
    const batchBounds = shareBounds(scope);
    const batchMin = batchBounds.min;
    const batchMax = batchBounds.max;
    const batchShareValid = isDirectoryShare(batchShareNumber, scope);
    // Auswahl und Batch-Speicherung verwenden denselben Grund wie das
    // Anteilsfeld; ausgeschiedene Güter bleiben bis zum Ausscheidungsjahr wählbar.
    const selectableAssets = visibleAssets.filter((asset) =>
        isShareSaveable(asset, year, hasShareBlockingBookedYear(asset, year)));
    const selectedAssets = visibleAssets.filter((asset) => selectedIds.includes(asset.id)
        && isShareSaveable(asset, year, hasShareBlockingBookedYear(asset, year)));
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

    const parseShareDraft = (value: string): number => {
        const draft = value.trim();
        // Ein geleertes Feld ist kein 0-%-Anteil.
        return draft === '' ? Number.NaN : Number(draft);
    };

    const draftShareNumber = (asset: EaAsset): number =>
        parseShareDraft(draftShareValue(asset));

    const draftShareValid = (asset: EaAsset): boolean =>
        isDirectoryShare(draftShareNumber(asset), scopeOf(asset));

    // #113/#217: derselbe sachliche Grund steht in der Karte am Anteilsfeld;
    // die Anzeige behauptet keine offene Eingabe.
    const shareUnavailableHint = (asset: EaAsset, gap: ShareGapReason | null): string => {
        const reason = gap ?? 'missing-year';
        if (reason === 'group') {
            const effectiveShare = asset.effective_business_share ?? asset.business_share;
            return t`Anteil folgt der Anlagegruppe (${effectiveShare} %)`;
        }
        return shareGapHint(reason, year);
    };

    // The last value this panel has persisted for the asset; until the first
    // background save, the asset's own share is the saved baseline. This is
    // the no-double-PUT guard next to the in-flight value.
    const effectiveSavedShare = (asset: EaAsset): number =>
        shareSavedRef.current[asset.id] ?? asset.business_share;

    // Validity is re-checked before scheduling and again before firing, so an
    // intermediate keystroke on the way to a valid value never saves.
    const isSaveableShareValue = (asset: EaAsset, value: number): boolean =>
        isShareSaveable(asset, year, hasShareBlockingBookedYear(asset, year))
        && isDirectoryShare(value, scopeOf(asset))
        && value !== effectiveSavedShare(asset);

    const cancelShareTimer = (assetId: number) => {
        const timer = shareTimersRef.current[assetId];
        if (timer !== undefined) {
            clearTimeout(timer);
            delete shareTimersRef.current[assetId];
        }
    };

    const setShareSaveEntry = (assetId: number, entry: ShareSaveEntry) => {
        setShareSaveState((previous) => ({
            year,
            entries: {
                ...(previous.year === year ? previous.entries : EMPTY_SHARE_SAVE_ENTRIES),
                [assetId]: entry,
            },
        }));
    };

    const clearShareSaveEntry = (assetId: number) => {
        setShareSaveState((previous) => {
            if (previous.year !== year || !(assetId in previous.entries)) return previous;
            const entries = {...previous.entries};
            delete entries[assetId];
            return {year, entries};
        });
    };

    // A queued value is only the user's intent while it still stands: every
    // later edit that is not saveable, a revert to the in-flight value, or a
    // batch overwrite drops it synchronously (#388 NEW-5).
    const clearQueuedShareSave = (assetId: number) => {
        delete shareQueuedRef.current[assetId];
    };

    /**
     * #394/M3: one reconciliation for every deliberate overwrite or structural
     * mutation of an asset (edit dialog, batch, dispose/undo, switch to
     * linear, directory switch): the pending debounce timer, the value queued
     * behind a flight, the flight marker and the save entry give way, and the
     * saved baseline (`shareSavedRef`) becomes the externally persisted share.
     * Without it a debounced `saveShare` from a stale snapshot (old method or
     * scope) could replay after the mutation. An unsaved card draft is left
     * untouched — it stays visible and reads as „Nicht gespeichert".
     */
    const reconcileShareSaveState = (assetId: number, savedShare: number) => {
        cancelShareTimer(assetId);
        clearQueuedShareSave(assetId);
        delete shareInFlightRef.current[assetId];
        clearShareSaveEntry(assetId);
        shareSavedRef.current[assetId] = savedShare;
    };

    const saveShare = async (asset: EaAsset, value: number) => {
        if (shareInFlightRef.current[asset.id]?.value === value) {
            // The incoming value is the one already in flight; a queued
            // entry contradicting it (revert during the flight) is dropped,
            // so the flight's completion cannot fire the stale value (#388).
            clearQueuedShareSave(asset.id);
            return;
        }
        if (!isSaveableShareValue(asset, value)) return;
        if (shareInFlightRef.current[asset.id] !== undefined) {
            // A newer valid value typed during the flight saves right after.
            shareQueuedRef.current[asset.id] = value;
            return;
        }
        const flight = {value, token: {}};
        shareInFlightRef.current[asset.id] = flight;
        setShareSaveEntry(asset.id, {kind: 'saving', value});
        setMessage(null);
        try {
            await updateEaAsset(asset.id, {
                name: asset.name,
                supplier: asset.supplier,
                purchase_date: asset.purchase_date.slice(0, 10),
                cost_cents: asset.cost_cents,
                useful_life_years: asset.useful_life_years,
                business_share: value,
                method: asset.method === 'degressive' ? 'degressive' : 'linear',
                degressive_rate: asset.method === 'degressive' ? asset.degressive_rate : null,
                category: asset.category ?? '',
                // #394/H1: at exactly 50 % the stored directory is authoritative
                // (mirrors the edit/create dialogs); without `scope` the
                // backend derives Nutzungseinlage and 422s a business asset.
                is_nutzungseinlage: value === 50
                    ? scopeOf(asset) === 'nutzungseinlage'
                    : value <= 50,
                ...(value === 50 ? {scope: scopeOf(asset)} : {}),
            });
            await revalidateEa();
            // A batch overwrite during the flight supersedes this save: it
            // cleared the in-flight marker, so its outcome must neither
            // reclaim the saved baseline nor resurrect a save entry (#388).
            // Ownership is this flight's token, not its value (#388 NEW-8).
            if (shareInFlightRef.current[asset.id]?.token === flight.token) {
                shareSavedRef.current[asset.id] = value;
                if (parseShareDraft(shareDraftsRef.current[asset.id] ?? '') === value) {
                    delete shareDraftsRef.current[asset.id];
                }
                setShareDraftState((previous) => {
                    if (previous.year !== year || !(asset.id in previous.drafts)) return previous;
                    if (parseShareDraft(previous.drafts[asset.id] ?? '') !== value) return previous;
                    const drafts = {...previous.drafts};
                    delete drafts[asset.id];
                    return {year, drafts};
                });
                setShareSaveEntry(asset.id, {kind: 'saved', value});
            }
        } catch (error) {
            // Den Grund des Servers nicht verschlucken: er benennt z. B. ein
            // gebuchtes Jahr oder einen gesperrten Entnahme-Monat konkret.
            // Der Entwurf bleibt stehen, damit Verlassen oder eine neue
            // Eingabe denselben Wert erneut versuchen kann. Ein während des
            // Flugs gelandeter Batch hat diesen Speicher abgelöst (#388).
            const messageText = error instanceof Error && error.message !== ''
                ? error.message
                : t`Der Betriebsanteil konnte nicht gespeichert werden. Bitte prüfen Sie den Wert und versuchen Sie es erneut.`;
            if (shareInFlightRef.current[asset.id]?.token === flight.token) {
                setShareSaveEntry(asset.id, {kind: 'error', value, message: messageText});
                setErrorMessage(messageText);
            }
        } finally {
            // Only the flight still owning the marker releases it and
            // consumes the queue; a batch-superseded flight leaves both to
            // the flight (or batch) that replaced it (#388 NEW-5).
            if (shareInFlightRef.current[asset.id]?.token === flight.token) {
                delete shareInFlightRef.current[asset.id];
                const queued = shareQueuedRef.current[asset.id];
                clearQueuedShareSave(asset.id);
                if (queued !== undefined && queued !== value) {
                    // Defensive revalidation (#388 NEW-5): the queued value
                    // fires only while it is still the user's current draft
                    // and not yet the saved value; a draft that has moved on
                    // (revert, cleared field, batch) drops it silently.
                    // No ref entry means no current draft — a set queue
                    // always implies a ref write unless batch/year/unmount
                    // intervened, in which case dropping is correct (#388 NEW-9).
                    const currentDraft = parseShareDraft(
                        shareDraftsRef.current[asset.id] ?? '',
                    );
                    if (currentDraft === queued && queued !== shareSavedRef.current[asset.id]) {
                        void saveShare(asset, queued);
                    }
                }
            }
        }
    };

    const scheduleShareSave = (asset: EaAsset, value: number) => {
        cancelShareTimer(asset.id);
        shareTimersRef.current[asset.id] = setTimeout(() => {
            delete shareTimersRef.current[asset.id];
            void saveShare(asset, value);
        }, SHARE_SAVE_DEBOUNCE_MS);
    };

    const updateShareDraft = (asset: EaAsset, rawValue: string) => {
        shareDraftsRef.current[asset.id] = rawValue;
        setShareDraftState((previous) => ({
            year,
            drafts: {
                ...(previous.year === year ? previous.drafts : EMPTY_SHARE_DRAFTS),
                [asset.id]: rawValue,
            },
        }));
        const value = parseShareDraft(rawValue);
        // A draft that cannot save, or that reverts to the value already in
        // flight, invalidates any value queued behind that flight (#388).
        if (!isSaveableShareValue(asset, value) || shareInFlightRef.current[asset.id]?.value === value) {
            cancelShareTimer(asset.id);
            clearQueuedShareSave(asset.id);
            return;
        }
        scheduleShareSave(asset, value);
    };

    // Blur flush: a pending debounced save fires immediately on leaving the
    // field; the in-flight/saved guards in saveShare prevent a double PUT.
    const flushShareSave = (asset: EaAsset, rawValue: string) => {
        cancelShareTimer(asset.id);
        const value = parseShareDraft(rawValue);
        if (!isSaveableShareValue(asset, value) || shareInFlightRef.current[asset.id]?.value === value) {
            clearQueuedShareSave(asset.id);
            return;
        }
        void saveShare(asset, value);
    };

    // Owner 2026-12-10: the save state stands in the asset's own row/card.
    const shareStateFor = (asset: EaAsset): string => {
        const entry = shareSaveEntries[asset.id];
        if (entry?.kind === 'saving') return t`Wird gespeichert …`;
        if (entry?.kind === 'error' && draftShareNumber(asset) === entry.value) return entry.message;
        const hasDraft = asset.id in shareDrafts;
        // Defence in depth (#388 F5): a saved entry only proves „Gespeichert"
        // while it still matches the server share — an overwrite elsewhere
        // (edit dialog, batch) must not resurrect a stale claim.
        if (entry?.kind === 'saved' && entry.value === asset.business_share
            && (!hasDraft || draftShareNumber(asset) === entry.value)) {
            return t`Gespeichert`;
        }
        if (draftShareNumber(asset) !== asset.business_share) {
            return draftShareValid(asset)
                && isShareSaveable(asset, year, hasShareBlockingBookedYear(asset, year))
                ? t`Speichern folgt …`
                : t`Nicht gespeichert`;
        }
        return '';
    };

    const toggleAll = () => {
        setSelectedIds(allSelectableSelected ? [] : selectableAssets.map((asset) => asset.id));
    };

    const applyBatchShare = async () => {
        if (!batchShareValid || selectedAssets.length === 0 || isBatchBusy) return;
        const count = selectedAssets.length;
        const nextShare = batchShareNumber;
        // #394/H2+M4: the value stays in this directory (50–100 % betrieblich,
        // 0–50 % privat). At 0 % nothing is created — rein privat, no booking;
        // only a positive Nutzungseinlage share creates Beleg + Buchung.
        const confirmText = nextShare === 0
            ? t`Der Betriebsanteil von ${count} Anlagen wird auf 0 % gesetzt. Rein privat – keine Buchung: Es entsteht weder ein Beleg der Nutzungseinlage noch eine Buchung.`
            : scope === 'nutzungseinlage'
                ? t`Der Betriebsanteil von ${count} Anlagen wird auf ${nextShare} % gesetzt und bleibt in den Nutzungseinlagen (${batchMin}–${batchMax} %). Der Beleg der Nutzungseinlage und die Buchung entstehen automatisch im Hintergrund; ein manueller Buchungsschritt entfällt. Die Dokumentation erfolgt über das signierte Monatsübersichts-PDF und das Audit-Log.`
                : t`Der Betriebsanteil von ${count} Anlagen wird auf ${nextShare} % gesetzt und bleibt im Anlagenverzeichnis (${batchMin}–${batchMax} %).`;
        const confirmed = await confirm({
            title: t`Betriebsanteil für ${count} Anlagen setzen?`,
            message: confirmText,
            confirmText: t`Betriebsanteil setzen`,
            confirmColor: 'primary',
        });
        if (!confirmed) return;

        // The deliberate multi-asset overwrite supersedes per-field drafts
        // of the SELECTED assets only: their pending timers, queued values
        // behind a flight, the flight's claim itself and their save entries
        // give way to the batch. Unselected assets keep their drafts,
        // timers and queues untouched (#388 NEW-9).
        for (const asset of selectedAssets) {
            cancelShareTimer(asset.id);
            delete shareDraftsRef.current[asset.id];
            clearQueuedShareSave(asset.id);
            delete shareInFlightRef.current[asset.id];
            clearShareSaveEntry(asset.id);
        }
        setShareDraftState((previous) => {
            const drafts = {...(previous.year === year ? previous.drafts : EMPTY_SHARE_DRAFTS)};
            for (const asset of selectedAssets) {
                delete drafts[asset.id];
            }
            return {year, drafts};
        });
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
                    // #394/H1: at exactly 50 % send the asset's stored scope.
                    is_nutzungseinlage: nextShare === 50
                        ? scopeOf(asset) === 'nutzungseinlage'
                        : nextShare <= 50,
                    ...(nextShare === 50 ? {scope: scopeOf(asset)} : {}),
                });
                // The batch value is the persisted baseline from here on
                // (#388 NEW-6): re-entering an older per-field value must
                // save again instead of being read as already saved.
                shareSavedRef.current[asset.id] = nextShare;
                clearShareSaveEntry(asset.id);
                updated += 1;
            }
            setSelectedIds([]);
            // #394/M4: the automatic Beleg+Buchung claim only holds above 0 %.
            setMessage(nextShare === 0
                ? t`Der Betriebsanteil von ${updated} Anlagen wurde auf 0 % gesetzt. Rein privat – keine Buchung.`
                : scope === 'nutzungseinlage'
                    ? t`Der Betriebsanteil von ${updated} Anlagen wurde auf ${nextShare} % gesetzt. Der Beleg der Nutzungseinlage und die Buchung werden automatisch im Hintergrund erzeugt; ein manueller Buchungsschritt ist nicht nötig.`
                    : t`Der Betriebsanteil von ${updated} Anlagen wurde auf ${nextShare} % gesetzt.`);
            void revalidateEa();
        } catch {
            setSelectedIds([]);
            setErrorMessage(nextShare === 0
                ? t`Der Betriebsanteil konnte nicht für alle Anlagen gesetzt werden. Rein privat – keine Buchung entsteht erst nach erfolgreichem Setzen; bitte prüfen Sie die markierten Anlagen und versuchen Sie es erneut.`
                : scope === 'nutzungseinlage'
                    ? t`Der Betriebsanteil konnte nicht für alle Anlagen gesetzt werden. Der automatische Beleg der Nutzungseinlage und die Buchung entstehen erst nach erfolgreichem Setzen; bitte prüfen Sie die markierten Anlagen und versuchen Sie es erneut.`
                    : t`Der Betriebsanteil konnte nicht für alle Anlagen gesetzt werden. Bitte prüfen Sie die markierten Anlagen und versuchen Sie es erneut.`);
            void revalidateEa();
        } finally {
            setIsBatchBusy(false);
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
        // #394/M3: a pending per-field share save must not replay against the
        // disposed snapshot.
        reconcileShareSaveState(result.asset.id, result.asset.business_share);
        const name = result.asset.name;
        const disposedOn = formatGermanDate(result.asset.disposed_on ?? '');
        const booked = result.bookings.length;
        setMessage(booked > 0
            ? t`${name} wurde am ${disposedOn} ausgeschieden. ${booked} Buchungen wurden erzeugt; das letzte Nutzungsjahr bleibt sichtbar.`
            : t`${name} wurde am ${disposedOn} ausgeschieden. Es wurde keine Buchung erzeugt.`);
        void assets.mutate();
    };

    const undoDispose = async (asset: EaAsset) => {
        // #394/L3: undoing a disposal restores bookings — confirm like delete.
        const undoName = asset.name;
        const confirmed = await confirm({
            title: t`Ausscheidung zurücknehmen?`,
            message: t`Soll die Ausscheidung von ${undoName} wirklich zurückgenommen werden? Der offene AfA-Plan wird wiederhergestellt.`,
            confirmText: t`Zurücknehmen`,
            confirmColor: 'primary',
        });
        if (!confirmed) return;
        // #394/M3: no stale per-field share save may replay against the
        // pre-undo snapshot.
        reconcileShareSaveState(asset.id, asset.business_share);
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
        // #386: dieselbe Bedingung wie am Knopf (Defence in depth).
        if (carryOverDisabled) return;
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
        // #398: Verteidigung in der Tiefe — der Picker ist für ausgeschiedene
        // Güter gesperrt; hier bleibt der Aufruf zusätzlich ohne Wirkung.
        if (asset.disposed_on != null) return;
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

    const setDropFeedbackFor = (assetId: number, feedback: AssetDropFeedback) => {
        setDropFeedbackState((previous) => ({
            year,
            entries: {
                ...(previous.year === year ? previous.entries : {}),
                [assetId]: feedback,
            },
        }));
    };

    // R4: Enter/Over/Leave der Karte stoppen die Ausbreitung — die Wurzel-
    // Zählung des Fullpage-Drops bleibt unberührt, kein Overlay über Karten.
    // R3: Ziele in einem Dialog (sitzt in der Karte) nur preventDefault.
    const handleAssetDragEnter = (assetId: number) => (event: DragEvent<HTMLElement>) => {
        if (isDropInsideDialog(event.target)) {
            event.preventDefault();
            return;
        }
        event.stopPropagation();
        if (!event.dataTransfer?.types.includes('Files')) return;
        // R5: Tiefenzähler wie useEaFullPageDrop — Asset-Wechsel setzt auf 1.
        if (dropDepthRef.current.assetId !== assetId) {
            dropDepthRef.current = {assetId, depth: 1};
        } else {
            dropDepthRef.current.depth += 1;
        }
        setDropHoverId(assetId);
    };

    const handleAssetDragOver = (assetId: number) => (event: DragEvent<HTMLElement>) => {
        if (isDropInsideDialog(event.target)) {
            event.preventDefault();
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
        if (!event.dataTransfer?.types.includes('Files')) return;
        if (dropDepthRef.current.assetId !== assetId || dropDepthRef.current.depth === 0) {
            dropDepthRef.current = {assetId, depth: 1};
        }
        setDropHoverId(assetId);
    };

    const handleAssetDragLeave = (assetId: number) => (event: DragEvent<HTMLElement>) => {
        if (isDropInsideDialog(event.target)) {
            event.preventDefault();
            return;
        }
        event.stopPropagation();
        if (dropDepthRef.current.assetId !== assetId) return;
        dropDepthRef.current.depth = Math.max(0, dropDepthRef.current.depth - 1);
        if (dropDepthRef.current.depth === 0) setDropHoverId(null);
    };

    // Karten-Pipeline (#400): Drop und der sichtbare Karten-Button laufen
    // exakt hierüber — hochladen wie im Intake, dann diesem Gut zuordnen.
    // Keine zweite Logik für den Picker-Weg.
    const handleAssetFiles = async (asset: EaAsset, files: readonly File[]) => {
        if (files.length === 0) return;
        // R6: Single-Flight — kein zweiter Upload, kein Feedback-Klobber.
        if (dropBusyRef.current) return;
        if (files.length > 1) {
            setDropFeedbackFor(asset.id, {
                kind: 'error',
                text: t`Bitte legen Sie nur eine Datei ab.`,
            });
            return;
        }
        const file = files[0];
        if (!file) return;
        if (!isAcceptedDocumentFile(file, ASSET_DROP_ACCEPT)) {
            setDropFeedbackFor(asset.id, {
                kind: 'error',
                text: t`Bitte laden Sie eine PDF-, PNG- oder JPEG-Datei hoch.`,
            });
            return;
        }
        if (isEaDocumentTooLarge(file)) {
            setDropFeedbackFor(asset.id, {
                kind: 'error',
                text: documentTooLargeMessage(EA_DOCUMENT_MAX_BYTES),
            });
            return;
        }
        // #398: ein ausgeschiedenes Gut nimmt keine Belege mehr an — kein
        // Einstufen, kein Upload, keine Übernahme.
        if (asset.disposed_on != null) {
            setDropFeedbackFor(asset.id, {
                kind: 'error',
                text: t`Dieses Gut ist ausgeschieden; der Beleg wurde nicht hochgeladen.`,
            });
            return;
        }
        // #398/Q7: Jahr UND Monat aus dem Kaufdatum. Eine Nummer sendet der
        // Client nie — sie folgt mit der Abschlussvorbereitung des Kaufjahrs.
        const purchase = purchaseYearMonth(asset.purchase_date);
        if (purchase === null) {
            setDropFeedbackFor(asset.id, {
                kind: 'error',
                text: t`Das Kaufdatum des Guts ist ungültig; die Datei wurde nicht hochgeladen.`,
            });
            return;
        }

        dropBusyRef.current = true;
        setDocumentBusyId(asset.id);
        setDropFeedbackFor(asset.id, {kind: 'busy', text: t`Wird hochgeladen …`});
        try {
            // Q5: eine markierte Einnahmen-Rechnung gehört in den Intake, nicht
            // an eine Karte — sonst entstünde eine unverknüpfte Buchung.
            let decision: Awaited<ReturnType<typeof classifyEaIntakeFile>>;
            try {
                decision = await classifyEaIntakeFile(file);
            } catch {
                setDropFeedbackFor(asset.id, {
                    kind: 'error',
                    text: t`Die Datei konnte nicht geprüft werden und wurde nicht hochgeladen.`,
                });
                return;
            }
            if (decision.kind === 'manual_invoice') {
                // #398/Q1 (Owner): eine markierte Einnahmen-Rechnung wird
                // automatisch richtig verarbeitet — die Übernahme braucht
                // nur die Datei und bucht die Einnahme serverseitig; es wird
                // nichts an der Karte angehängt und kein Schritt fehlt.
                try {
                    const result = await takeOverEaInvoice(file);
                    const invoiceNumber = result.invoice_number;
                    const takeoverAmount = cents(result.amount_cents);
                    setDropFeedbackFor(asset.id, {
                        kind: 'success',
                        text: result.status === 'replay'
                            ? t`Die Rechnung ${invoiceNumber} war bereits als Einnahme gebucht; sie wurde nicht diesem Gut zugeordnet.`
                            : t`Die markierte Rechnung ${invoiceNumber} über ${takeoverAmount} wurde als Einnahme gebucht und nicht diesem Gut zugeordnet.`,
                    });
                    void documents.mutate();
                } catch (cause) {
                    setDropFeedbackFor(asset.id, {
                        kind: 'error',
                        text: readIntakeError(cause, t`Die Rechnung konnte nicht als Einnahme übernommen werden.`),
                    });
                }
                return;
            }
            if (decision.kind === 'signed_document') {
                setDropFeedbackFor(asset.id, {
                    kind: 'error',
                    text: t`Das ist ein signiertes Portal-Dokument; bitte im Belege-Bereich hochladen, damit die Signatur zugeordnet wird.`,
                });
                return;
            }
            if (decision.kind === 'signed_monthly') {
                // #398/#403: eine signierte Monatsbericht-PDF ohne Marker wird
                // automatisch als Monats-Dokument hochgeladen — sie gehört
                // nicht an dieses Gut und erzeugt keine Buchung. Dieselbe
                // Regel wie im globalen Intake (useEaDocumentIntake):
                // schwache Treffer (`requires_choice: false`) blockieren den
                // Auto-Upload nicht und werden in der Erfolgsmeldung als
                // Hinweis genannt; verlangt ein Treffer eine Auswahl, wird
                // hier nichts hochgeladen, sondern in den Belege-Bereich
                // verwiesen (keine Monats-Vergleichs-Vorschau an der Karte).
                if (decision.similar_documents.some((similar) => similar.requires_choice)) {
                    setDropFeedbackFor(asset.id, {
                        kind: 'error',
                        text: t`Für diese Monatsbericht-PDF gibt es einen ähnlichen Beleg; die Datei wurde nicht hochgeladen. Bitte laden Sie sie im Belege-Bereich hoch.`,
                    });
                    return;
                }
                try {
                    await uploadSignedMonthlyEaDocument({year: decision.year, month: decision.month, file});
                    const documentName = decision.document_name;
                    const monthLabel = `${String(decision.month).padStart(2, '0')}/${decision.year}`;
                    const successMessage = t`Die signierte Monatsbericht-PDF ${documentName} für ${monthLabel} wurde hochgeladen und nicht diesem Gut zugeordnet.`;
                    const similarName = decision.similar_documents[0]?.original_name;
                    setDropFeedbackFor(asset.id, {
                        kind: 'success',
                        text: similarName === undefined
                            ? successMessage
                            : `${successMessage} ${t`Hinweis: Die ähnliche Datei ${similarName} ist bereits vorhanden.`}`,
                    });
                    void documents.mutate();
                } catch (cause) {
                    setDropFeedbackFor(asset.id, {
                        kind: 'error',
                        text: readIntakeError(cause, t`Die signierte Monatsbericht-PDF konnte nicht hochgeladen werden.`),
                    });
                }
                return;
            }
            if (decision.kind === 'preview'
                && decision.reason_code !== undefined
                && MARKER_ERROR_CODES.has(decision.reason_code)) {
                setDropFeedbackFor(asset.id, {
                    kind: 'error',
                    text: decision.reason ?? t`Die Datei enthält einen ungültigen oder fremden Marker und wurde nicht hochgeladen.`,
                });
                return;
            }
            // Q1: ein Request lädt hoch und ordnet zu (`asset_id`) — kein
            // separates Attach, keine clientseitige Nummer. Es gibt daher nur
            // einen Upload-Fehler; ein unerwartetes `attached: false` bleibt
            // als ehrliche Zuordnungs-Meldung stehen (Datei ist im Jahr).
            let uploaded: Awaited<ReturnType<typeof uploadEaDocument>>;
            try {
                uploaded = await uploadEaDocument({
                    file,
                    year: purchase.year,
                    month: purchase.month,
                    asset_id: asset.id,
                    // #398: der Anschaffungswert ist die Erwartung für die
                    // Betragsprüfung der OCR-Analyse.
                    expected_amount_cents: asset.cost_cents,
                });
            } catch {
                setDropFeedbackFor(asset.id, {
                    kind: 'error',
                    text: t`Die Datei konnte nicht hochgeladen werden. Bitte versuchen Sie es erneut.`,
                });
                return;
            }
            if (uploaded.attached === false) {
                setDropFeedbackFor(asset.id, {
                    kind: 'error',
                    text: t`Die Datei wurde hochgeladen, konnte aber nicht zugeordnet werden. Sie finden sie über „Beleg anhängen" in dieser Karte.`,
                });
                void assets.mutate();
                void documents.mutate();
                return;
            }
            const fileName = file.name;
            const feedbackParts = [
                t`${fileName} wurde hochgeladen und diesem Gut zugeordnet; die Belegnummer folgt mit der Abschlussvorbereitung.`,
            ];
            if (purchase.year !== year) {
                const purchaseYear = purchase.year;
                feedbackParts.push(t`Der Beleg wird dem Kaufjahr ${purchaseYear} zugeordnet.`);
            }
            if (asset.ea_asset_group_id != null) {
                // #398: Gruppenmitglied — der Beleg hängt am einzelnen Gut
                // innerhalb der Gruppe; keine gesonderte Buchungsbehauptung.
                feedbackParts.push(t`Der Beleg ist dem Gut innerhalb der Gruppe zugeordnet.`);
            }
            // #398: Betragssanität — der Beleg bleibt zugeordnet; eine
            // Abweichung wird in derselben Karten-Rückmeldung gewarnt.
            const ocrStatus = uploaded.ocr?.status;
            const ocrAmountCents = uploaded.ocr?.amount_cents;
            if (ocrStatus === 'deviation'
                || (ocrStatus === 'unclear'
                    && ocrAmountCents !== null
                    && ocrAmountCents !== undefined
                    && ocrAmountCents !== asset.cost_cents)) {
                feedbackParts.push(t`Der erkannte Betrag weicht vom Anschaffungswert ab.`);
            }
            // #403: die Karte zeigt den Duplikat-Hinweis aus derselben classify-Antwort.
            if (decision.kind === 'preview') {
                const similarDocuments = decision.similar_documents ?? [];
                const similarHit = similarDocuments.find((similar) => similar.requires_choice)
                    ?? similarDocuments[0];
                if (similarHit !== undefined) {
                    const similarName = similarHit.original_name;
                    feedbackParts.push(t`Hinweis: Die ähnliche Datei ${similarName} ist bereits vorhanden.`);
                }
            }
            setDropFeedbackFor(asset.id, {
                kind: 'success',
                text: feedbackParts.join(' '),
            });
            void assets.mutate();
            void documents.mutate();
        } finally {
            dropBusyRef.current = false;
            // R6: nur den eigenen Busy-Eintrag räumen.
            setDocumentBusyId((previous) => previous === asset.id ? null : previous);
        }
    };

    // Drop auf die Karte: nur preventDefault, KEIN stopPropagation — der
    // Fullpage-Drop an der Wurzel setzt sein Overlay danach zurück und
    // überspringt den Intake per defaultPrevented (DocumentDropZone-Vertrag);
    // im Dialog nur abbrechen. Die Verarbeitung selbst ist `handleAssetFiles`.
    const handleAssetDrop = (asset: EaAsset) => async (event: DragEvent<HTMLElement>) => {
        event.preventDefault();
        if (isDropInsideDialog(event.target)) return;
        dropDepthRef.current = {assetId: null, depth: 0};
        setDropHoverId(null);

        const files = event.dataTransfer.files;
        if (!files || files.length === 0) return;
        await handleAssetFiles(asset, Array.from(files));
    };

    const switchToLinear = async (asset: EaAsset) => {
        if (reason.trim().length < 5) {
            setErrorMessage(t`Bitte eine Begründung mit mindestens fünf Zeichen angeben.`);
            return;
        }
        // #394/M3: reconcile before the mutation, so a debounced share save
        // from the degressive snapshot can never replay after the switch.
        reconcileShareSaveState(asset.id, asset.business_share);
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
        // #394/M3: reconcile before the mutation, so a debounced share save
        // from the pre-switch scope snapshot can never replay afterwards.
        reconcileShareSaveState(asset.id, asset.business_share);
        setDirectorySwitchBusy(true);
        setMessage(null);
        try {
            const result = await switchEaAssetDirectory(asset.id, directoryReason.trim());
            const name = asset.name;
            const target = scopeOf(asset) === 'business' ? t`Nutzungseinlagen` : t`Anlagenverzeichnis`;
            const receipt = result.document?.receipt_no ?? '';
            // #384: der Wechsel schreibt nur den Datensatz; der Beleg entsteht
            // mit der Abschlussvorbereitung und trägt dann seine Nummer.
            setMessage(result.document === null
                ? t`${name} wurde in ${target} gewechselt. Der Verzeichniswechsel-Beleg entsteht mit der Abschlussvorbereitung.`
                : t`${name} wurde in ${target} gewechselt. Der Verzeichniswechsel-Beleg ${receipt} dokumentiert nur; die Buchung folgt dem Zielverzeichnis.`);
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
    const retryAssetData = () => {
        void assets.mutate();
        void reference.mutate();
    };
    // AN-01: Lingui-Makros erlauben nur einfache Variablen im Text.
    const visibleAssetsCount = visibleAssets.length;
    const shownAssetsCount = shown.length;
    const assetSearchTrimmed = assetSearch.trim();
    const gwgLimitText = cents(gwgLimitCents);
    // #171: der Ein-Klick-Button sagte nicht, was er kopiert. Der Hinweis nennt
    // die übernommenen Werte und das Vorjahr; er steht sichtbar unter der
    // Kopfzeile und zusätzlich als Tooltip am Knopf.
    // #394/L5: die Übernahme ist global (beide Verzeichnisse, kein Scope-Filter
    // im Backend) — der Knopf steht in beiden Panels, der Text sagt es jetzt.
    const carryOverTitle = t`Übernimmt für beide Verzeichnisse AfA-Plan, Restbuchwert und Betriebsanteil der aktiven, nicht veräußerten Güter aus ${previousYear}; vorhandene und gebuchte Jahre bleiben unverändert.`;

    return (
        <div className="card bg-base-100 border border-base-300 shadow-sm" data-testid="ea-assets-panel" data-scope={scope}>
            <div className="card-body p-6">
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <h2 className="card-title text-primary" data-testid="ea-assets-title">{scopeTitle}</h2>
                    <div className="flex flex-wrap items-center gap-2">
                        <button type="button" className="btn btn-sm btn-primary min-h-11 md:min-h-0"
                            onClick={() => setIsCreateOpen(true)} data-testid="ea-asset-create-open">
                            <Trans>Anlagegut anlegen</Trans>
                        </button>
                        <button type="button" className="btn btn-sm btn-outline min-h-11 md:min-h-0"
                            disabled={carryOverDisabled}
                            onClick={() => void carryOver()} title={carryOverTitle}
                            aria-describedby="ea-carry-over-hint" data-testid="ea-carry-over">
                            <Trans>Aus Vorjahr übernehmen</Trans>
                        </button>
                    </div>
                </div>
                <p className="text-sm opacity-70">
                    {scope === 'business' ? (
                        <Trans>Die AfA wird je Jahr direkt angezeigt. Gebuchte Jahre bleiben unverändert; der Wechsel zur linearen AfA ist einmalig und dauerhaft.</Trans>
                    ) : (
                        <Trans>Die Höhe der Nutzungseinlage wird linear abgeschrieben. Der Beleg der Nutzungseinlage und die Buchung entstehen automatisch im Hintergrund, sobald sich der Betriebsanteil ändert – bei 0 % Betriebsanteil entsteht kein Beleg (rein privat – keine Buchung). Solange Dezember offen ist, wird derselbe Beleg aktualisiert; nach Abschluss des Dezembers erzeugt eine geänderte Höhe einen Änderungsbeleg.</Trans>
                    )}
                </p>
                <p className="text-xs opacity-70 mt-1" id="ea-carry-over-hint" data-testid="ea-carry-over-hint">
                    <Trans>„Aus Vorjahr übernehmen" ergänzt global für beide Verzeichnisse aktive, nicht veräußerte Güter ohne Jahreszeile im Zieljahr den AfA-Plan aus {previousYear}: AfA-Art, Jahres-AfA, Restbuchwert und den Betriebsanteil samt privater Aufteilung. Die ergänzten Jahre erscheinen als offene AfA-Zeilen; vorhandene und gebuchte Jahre bleiben unverändert.</Trans>
                    {!isAssetsPending && !assetsLoadError && shown.length === 0 && (
                        <span className="block break-words" data-testid="ea-carry-over-empty-reason">
                            <Trans>Dieses Verzeichnis ist leer; es gibt keine Güter, für die das Vorjahr übernommen werden könnte. Legen Sie zuerst ein Anlagegut an.</Trans>
                        </span>
                    )}
                    {!isAssetsPending && !assetsLoadError && shown.length > 0 && !hasPreviousYearRow && (
                        <span className="block break-words" data-testid="ea-carry-over-no-previous-year-reason">
                            <Trans>Für dieses Verzeichnis gibt es kein Vorjahr ({previousYear}); keines der gezeigten Güter hat eine Jahreszeile aus {previousYear}, die übernommen werden könnte.</Trans>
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

                {/* AN-01: Suche/Sortierung über dem Register — rein Anzeige,
                    ohne Speichern; die Trefferzahl sagt, was die Suche tut. */}
                {shown.length > 0 && (
                    <div className="mt-4 flex flex-wrap items-end gap-3 rounded-box border border-base-300 p-3"
                         data-testid="ea-assets-search-bar">
                        <label className="form-control">
                            <span className="label-text"><Trans>Anlagegut suchen</Trans></span>
                            <input type="search" className="input input-bordered input-sm w-56 max-w-full min-h-11 md:min-h-0"
                                value={assetSearch}
                                placeholder={t`Name, Lieferant oder Belegnummer`}
                                onChange={(event) => setAssetSearch(event.target.value)}
                                data-testid="ea-asset-search" />
                            <span className="text-xs opacity-70 mt-1">
                                <Trans>Name, Lieferant, Beleg- oder Rechnungsnummer</Trans>
                            </span>
                        </label>
                        <label className="form-control">
                            <span className="label-text"><Trans>Sortierung</Trans></span>
                            <select className="select select-bordered select-sm min-h-11 md:min-h-0"
                                value={assetSort}
                                onChange={(event) => setAssetSort(event.target.value as AssetSort)}
                                data-testid="ea-asset-sort">
                                <option value="default"><Trans>Wie erfasst</Trans></option>
                                <option value="name"><Trans>Name A–Z</Trans></option>
                                <option value="purchase-asc"><Trans>Anschaffung älteste zuerst</Trans></option>
                                <option value="purchase-desc"><Trans>Anschaffung neueste zuerst</Trans></option>
                                <option value="cost-desc"><Trans>Anschaffungskosten höchste zuerst</Trans></option>
                                <option value="cost-asc"><Trans>Anschaffungskosten niedrigste zuerst</Trans></option>
                            </select>
                        </label>
                        {assetSearch.trim() !== '' && (
                            <span className="min-w-0 text-sm opacity-70" role="status" data-testid="ea-asset-search-count">
                                {visibleAssetsCount === 1
                                    ? t`1 von ${shownAssetsCount} Anlagegütern wird angezeigt.`
                                    : t`${visibleAssetsCount} von ${shownAssetsCount} Anlagegütern werden angezeigt.`}
                            </span>
                        )}
                    </div>
                )}

                {shown.length > 0 && (
                    <div className="mt-4 flex flex-wrap items-end gap-3 rounded-box border border-base-300 p-3"
                         data-testid="ea-batch-bar">
                        {/* #394/a11y: same 44-px label target as the card checkbox. */}
                        <label className="flex min-h-11 items-center gap-2 text-sm">
                            <input type="checkbox" className="checkbox checkbox-sm"
                                checked={allSelectableSelected}
                                onChange={toggleAll}
                                disabled={selectableAssets.length === 0 || isBatchBusy} />
                            <span><Trans>Alle auswählen</Trans></span>
                        </label>
                        <label className="form-control">
                            <span className="label-text"><Trans>Betriebsanteil setzen (%)</Trans></span>
                            <input type="number" min={batchBounds.min} max={batchBounds.max} step={5}
                                className="input input-bordered input-sm w-24 min-h-11 md:min-h-0"
                                aria-invalid={!batchShareValid}
                                aria-describedby={!batchShareValid ? 'ea-batch-share-hint' : undefined}
                                value={batchShare}
                                onChange={(event) => setBatchShare(event.target.value)}
                                disabled={isBatchBusy} required data-testid="ea-batch-share" />
                            <span id="ea-batch-share-hint" className="text-xs opacity-70 mt-1" data-testid="ea-batch-share-hint">
                                <Trans>{batchMin}–{batchMax} % in 5-%-Schritten in diesem Verzeichnis</Trans>
                            </span>
                        </label>
                        <button type="button" className="btn btn-sm btn-primary min-h-11 md:min-h-0"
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
                         data-testid="ea-share-save-hint">
                        <span className="min-w-0 flex-1 text-sm opacity-70">
                            <Trans>Anteil je Anlage: 5-%-Schritte innerhalb des Verzeichnisses. Ein gültiger neuer Anteil wird während der Eingabe gespeichert – kurz nach der letzten Änderung, ohne zusätzlichen Knopf. Der Speicherzustand steht je Zeile am Eingabefeld.</Trans>
                        </span>
                    </div>
                )}

                {scope === 'business' && referenceLoadError && (
                    <p className="alert alert-warning mt-3 text-sm" role="status" data-testid="ea-gwg-limit-fallback">
                        <Trans>Der GWG-Grenzwert konnte nicht geladen werden. Die vorläufige Grenze von {gwgLimitText} wird nur als Fallback verwendet.</Trans>
                        <button type="button" className="btn btn-ghost btn-sm min-h-11 md:min-h-0"
                            onClick={retryAssetData} data-testid="ea-gwg-limit-retry">
                            <Trans>Erneut laden</Trans>
                        </button>
                    </p>
                )}

                {scope === 'business' && gwgAssets.length > 0 && (
                    <section className="mt-6 rounded-box border border-info/40 bg-base-200 p-4" data-testid="ea-gwg-section">
                        <h3 className="font-semibold text-info">
                            <Trans>Geringwertige Wirtschaftsgüter (GWG)</Trans>
                        </h3>
                        <p className="text-sm opacity-70">
                            <Trans>Güter unter der GWG-Grenze können im Erwerbsjahr sofort erfasst werden. Die Grenze kommt aus dem gepinnten Katalog ({gwgLimitText}); der Hinweis blockiert keine Buchung.</Trans>
                        </p>
                        <p className="text-sm text-info mt-1" data-testid="ea-gwg-pinned-hint">{`• Unter GWG-Grenze (${cents(gwgLimitCents)}) - evtl. sofort im A-Blatt erfassen`}</p>
                        <ul className="mt-2 space-y-1 text-sm">
                            {gwgAssets.map((asset) => (
                                <li key={asset.id} className="flex flex-wrap items-center gap-2">
                                    <span className="font-medium">{asset.name}</span>
                                    <span>{cents(asset.cost_cents)}</span>
                                    <span className="opacity-70"><Trans>Anschaffung</Trans> {formatGermanDate(asset.purchase_date.slice(0, 10))}</span>
                                </li>
                            ))}
                        </ul>
                    </section>
                )}

                {assetsLoadError ? (
                    <div className="alert alert-error mt-4" role="alert" data-testid="ea-assets-load-error">
                        <span><Trans>Die Anlagegüter konnten nicht geladen werden.</Trans></span>
                        <button type="button" className="btn btn-ghost btn-sm min-h-11 md:min-h-0"
                            onClick={retryAssetData} data-testid="ea-assets-load-retry">
                            <Trans>Erneut laden</Trans>
                        </button>
                    </div>
                ) : isAssetsPending ? (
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
                    <div className="mt-3">
                        {visibleAssets.length === 0 ? (
                            <div className="rounded-box border border-base-300 p-3" role="status" data-testid="ea-assets-search-empty">
                                <p><Trans>Keine Anlagegüter für „{assetSearchTrimmed}“ gefunden.</Trans></p>
                                <button type="button" className="btn btn-outline btn-sm mt-2 min-h-11 md:min-h-0"
                                    onClick={() => setAssetSearch('')} data-testid="ea-asset-search-reset">
                                    <Trans>Suche zurücksetzen</Trans>
                                </button>
                            </div>
                        ) : (
                        <>
                        {/* Owner 2026-12-10 (#387): cards only in both directories —
                            one column on narrow screens, two side by side when wide. */}
                        <div className="grid grid-cols-1 xl:grid-cols-2 gap-3" data-testid="ea-assets-cards">
                            {visibleAssets.map((asset) => {
                                const plan = asset.years.find((candidate) => candidate.year === year);
                                const isGwg = gwgEligible(asset, year, gwgLimitCents);
                                const istNutzungseinlage = scopeOf(asset) === 'nutzungseinlage';
                                const booked = hasShareBlockingBookedYear(asset, year);
                                const isDisposed = asset.disposed_on != null || asset.status === 'disposed';
                                // #113, Owner 2026-12-10: das Anteilsfeld speichert
                                // während der Eingabe; der Zustand steht in der Karte.
                                const shareGap = shareGapReason(asset, year, booked);
                                const shareEditable = shareGap === null;
                                const shareBound = shareBounds(scopeOf(asset));
                                const shareMin = shareBound.min;
                                const shareMax = shareBound.max;
                                // NE-02: maßgeblich ist der effektive Anteil
                                // (Gruppenanteil bei Mitgliedern); bei genau
                                // 0 % entsteht keine Buchung, also kein
                                // „Ausgabe am 31.12."-Versprechen am AfA-Feld.
                                const effectiveBusinessShare = asset.effective_business_share ?? asset.business_share;
                                const assetName = asset.name;
                                const draftShare = draftShareValue(asset);
                                const draftShareIsValid = draftShareValid(asset);
                                const shareErrorId = `ea-asset-share-error-card-${asset.id}`;
                                const shareEntry = shareSaveEntries[asset.id];
                                const dropFeedbackForAsset = dropFeedbackState.year === year
                                    ? dropFeedbackState.entries[asset.id]
                                    : undefined;
                                const shareStateText = shareStateFor(asset);
                                const shareStateClass = shareEntry?.kind === 'error' && shareStateText === shareEntry.message
                                    ? 'text-error-strong'
                                    : shareEntry?.kind === 'saved' ? 'text-success-strong' : 'opacity-70';
                                const shareUnavailable = shareUnavailableHint(asset, shareGap);
                                const shareInputId = `ea-asset-share-${asset.id}`;
                                const showAfaExpenseBadge = istNutzungseinlage
                                    && effectiveBusinessShare > 0
                                    && plan !== undefined
                                    && !isDisposed;
                                // #376: ohne Zeile im gewählten Jahr wird die Zeile erst beim
                                // Speichern angelegt — die Eingabe ist schon jetzt möglich.
                                const createHint = shareEditable && istNutzungseinlage && plan === undefined
                                    ? missingYearHintText()
                                    : null;
                                // DEG-013/D-128: Methode bzw. Jahressatz je Wirtschaftsgutart.
                                const methodText = depreciationLabel(asset);
                                return (
                                    <article key={asset.id}
                                             className={`card card-compact bg-base-200 border-2 ${dropHoverId === asset.id ? 'border-dashed border-primary' : 'border-base-300'}`}
                                             data-testid="ea-asset-card"
                                             onDragEnter={handleAssetDragEnter(asset.id)}
                                             onDragOver={handleAssetDragOver(asset.id)}
                                             onDragLeave={handleAssetDragLeave(asset.id)}
                                             onDrop={(event) => void handleAssetDrop(asset)(event)}>
                                        <div className="card-body gap-3">
                                            <div className="flex items-start justify-between gap-2">
                                                <div className="min-w-0">
                                                    <h3 className="font-semibold break-words">{asset.name}</h3>
                                                    <span className="block break-words text-xs opacity-70" data-testid="ea-asset-invoice-no">
                                                        <Trans>Belegnummer</Trans> {asset.invoice_no ?? t`noch keine Belegnummer`}
                                                    </span>
                                                    <AssetFlags asset={asset} scope={scope} isGwg={isGwg} gwgLimitCents={gwgLimitCents} />
                                                </div>
                                                <div className="shrink-0 flex flex-col items-end gap-1">
                                                    {/* F3: 44-px tap target around the 20-px box;
                                                        -m-3 keeps the card layout unchanged. */}
                                                    <label className="inline-flex size-11 -m-3 items-center justify-center">
                                                        <input type="checkbox" className="checkbox checkbox-sm shrink-0"
                                                            aria-label={t`Anlagegut auswählen`}
                                                            checked={selectedIds.includes(asset.id) && shareEditable}
                                                            onChange={() => toggleSelection(asset.id)}
                                                            disabled={!shareEditable || isBatchBusy}
                                                            title={shareGap === null
                                                                ? undefined
                                                                : shareGapHint(shareGap, year)} />
                                                    </label>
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
                                                    {showAfaExpenseBadge && <AfaDocumentationBadge />}
                                                </dt>
                                                <dd className="text-right">{plan ? cents(plan.depreciation_cents) : '—'}</dd>
                                                <dt className="opacity-60"><Trans>Restbuchwert {year}</Trans></dt>
                                                <dd className="text-right" data-testid="ea-asset-book-value">
                                                    {plan ? cents(plan.book_value_cents) : '—'}
                                                </dd>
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
                                                <label htmlFor={shareInputId} className="text-sm opacity-60">
                                                    <Trans>Betriebsanteil (%)</Trans>
                                                </label>
                                                {shareEditable ? (
                                                    <>
                                                        <input type="number" step={5}
                                                            min={shareMin} max={shareMax}
                                                            id={shareInputId}
                                                            className="input input-bordered input-sm w-full min-h-11 md:min-h-0"
                                                            aria-label={t`Betriebsanteil für ${assetName}`}
                                                            aria-invalid={!draftShareIsValid}
                                                            aria-describedby={draftShareIsValid ? undefined : shareErrorId}
                                                            value={draftShare}
                                                            onChange={(event) => updateShareDraft(asset, event.target.value)}
                                                            onBlur={(event) => flushShareSave(asset, event.currentTarget.value)}
                                                            disabled={isBatchBusy}
                                                            data-testid="ea-asset-share-input" />
                                                        <span className={`block text-xs ${shareStateClass}`}
                                                            role={shareStateText === ''
                                                                ? undefined
                                                                : shareEntry?.kind === 'error'
                                                                    && shareStateText === shareEntry.message
                                                                    ? 'alert'
                                                                    : 'status'}
                                                            data-testid="ea-asset-share-state">
                                                            {shareStateText}
                                                        </span>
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
                                                    <span className="block break-words text-xs opacity-70" title={shareUnavailable}
                                                        data-testid="ea-asset-share-unavailable">
                                                        {shareUnavailable}
                                                    </span>
                                                )}
                                            </div>
                                            <div className="flex flex-wrap items-center gap-1" data-testid="ea-asset-status">
                                                <AssetStatus asset={asset} plan={plan} year={year} istNutzungseinlage={istNutzungseinlage}
                                                    onShowNutzungseinlageBeleg={() => {
                                                        if (plan) setNutzungseinlageBelegDetail({asset, plan});
                                                    }} />
                                            </div>
                                            {/* #381: Bearbeiten/Löschen nutzen die strikte
                                                Buchungsprüfung — nur Anteils-Eingabe, Vorschau
                                                und Batch-Auswahl dürfen die lockerte sehen. */}
                                            <AssetActions
                                                asset={asset}
                                                istNutzungseinlage={istNutzungseinlage}
                                                booked={hasBookedYear(asset)}
                                                busy={busyId === asset.id}
                                                switching={switchingId === asset.id}
                                                reason={reason}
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
                                            {dropHoverId === asset.id && (
                                                <div role="status" data-testid="ea-asset-drop-hint"
                                                     className="rounded-box border-2 border-dashed border-primary bg-base-100 p-3 text-center text-sm">
                                                    <Trans>Beleg hier ablegen — wird hochgeladen und diesem Gut zugeordnet.</Trans>
                                                </div>
                                            )}
                                            {dropFeedbackForAsset && (
                                                <p role={dropFeedbackForAsset.kind === 'error' ? 'alert' : 'status'}
                                                   data-testid="ea-asset-drop-feedback"
                                                   className={`text-xs ${dropFeedbackForAsset.kind === 'error'
                                                       ? 'text-error-strong'
                                                       : dropFeedbackForAsset.kind === 'success'
                                                           ? 'text-success-strong' : 'opacity-70'}`}>
                                                    {dropFeedbackForAsset.text}
                                                </p>
                                            )}
                                            <AssetDocuments
                                                asset={asset}
                                                documents={documents.data?.documents ?? []}
                                                documentsError={documents.error}
                                                selection={linkSelection[asset.id] ?? ''}
                                                busy={documentBusyId === asset.id}
                                                onSelectionChange={(value) => setLinkSelection((previous) => ({
                                                    ...previous, [asset.id]: value,
                                                }))}
                                                onAttach={() => void attach(asset)}
                                                onDetach={(document) => void detach(asset, document)}
                                                onRetryDocuments={() => { void documents.mutate(); }}
                                                onUploadFile={(file) => {
                                                    void handleAssetFiles(asset, [file]);
                                                }}
                                            />
                                        </div>
                                    </article>
                                );
                            })}
                        </div>
                        </>
                        )}
                    </div>
                )}

                {directorySwitchAsset !== null && (
                    // AN-02: ein echter modaler Dialog statt eines Formulars
                    // nach dem Kartenraster — sichtbar, ohne Scrollen, mit
                    // Fokus auf der Begründung (`autoFocus` respektiert die
                    // Fokus-Falle) und bewachtem Schließen bei Eingaben.
                    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
                        <div ref={directoryDialogRef}
                            className="max-h-dvh w-full max-w-2xl overflow-y-auto rounded-box bg-base-100 p-6 shadow-xl"
                            role="dialog" aria-modal="true" aria-labelledby="ea-directory-switch-title"
                            data-testid="ea-directory-switch-dialog">
                            <EaDialogHeader
                                titleId="ea-directory-switch-title"
                                headingLevel="h3"
                                titleClassName="font-semibold"
                                closeDisabled={directorySwitchBusy}
                                title={<Trans>Verzeichnis wechseln</Trans>}
                                onClose={() => { void closeDirectorySwitch(); }}
                            />
                            <p className="text-sm opacity-70 mt-1" data-testid="ea-directory-switch-explanation">
                                <Trans>Der Wechsel erzeugt einen Verzeichniswechsel-Beleg. Er dokumentiert nur und bucht selbst nichts; die Buchungswirkung folgt ausschließlich aus dem Zielverzeichnis: betrieblich mit AfA und Entnahme, privat mit der Höhe der Nutzungseinlage als Beleg und automatischer 31.12.-Ausgabe. Bereits gebuchte Jahre bleiben unverändert; nur offene Jahre werden für das Ziel neu geplant.</Trans>
                            </p>
                            <label className="form-control mt-3">
                                <span className="label-text"><Trans>Begründung</Trans></span>
                                <textarea className="textarea textarea-bordered" required minLength={10} maxLength={2000}
                                    autoFocus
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
                                    onClick={() => { void closeDirectorySwitch(); }}>
                                    <Trans>Abbrechen</Trans>
                                </button>
                            </div>
                        </div>
                    </div>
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
                            ? (target, draft, switchedIntakeFile) => {
                                setIsCreateOpen(false);
                                onDraftHandled?.();
                                // #391/Q8: die Intake-Datei reist mit dem Entwurf
                                // in das andere Verzeichnis — nie verwerfen.
                                onSwitchScope(target, draft, switchedIntakeFile ?? intakeFile);
                            }
                            : undefined}
                        onCreated={(intakeError, createdShare) => {
                            setIsCreateOpen(false);
                            onDraftHandled?.();
                            // #394/M8: ein fehlgeschlagener Intake-Beleg wird
                            // hier als Fehler gezeigt, nie hinter der
                            // Erfolgsmeldung zum neuen Gut versteckt.
                            // #394/M4: bei 0 % entsteht kein Beleg — rein privat.
                            if (intakeError !== null) {
                                setErrorMessage(intakeError);
                            } else if (scope === 'nutzungseinlage' && createdShare === 0) {
                                setMessage(t`Das Anlagegut wurde angelegt. Rein privat – keine Buchung.`);
                            } else {
                                setMessage(scope === 'nutzungseinlage'
                                    ? t`Das Anlagegut wurde angelegt. Den Beleg der Nutzungseinlage erzeugt das System im Hintergrund automatisch.`
                                    : t`Das Anlagegut wurde angelegt.`);
                            }
                            void assets.mutate();
                            void documents.mutate();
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
                            // #388 F5: the dialog save is a deliberate overwrite
                            // of the share, like the batch (NEW-6): the edited
                            // asset's per-field timer, queue, flight marker and
                            // save entry give way, and the saved baseline is
                            // the dialog value — re-entering the older per-field
                            // value must save again instead of reading as saved.
                            // An unsaved card draft stays visible and honest.
                            // #394/M3: the shared reconciliation helper.
                            reconcileShareSaveState(saved.id, saved.business_share);
                            setMessage(t`${name} wurde gespeichert.`);
                            void revalidateEa();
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
