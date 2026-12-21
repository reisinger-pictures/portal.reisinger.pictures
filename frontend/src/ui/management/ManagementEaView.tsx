import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode } from 'react';
import { t } from '@lingui/core/macro';
import { Plural, Trans } from '@lingui/react/macro';
import { Link, useSearchParams } from 'react-router-dom';
import {apiDownload} from '../../api';
import {monthPdfFailure, type MonthPdfFailure} from '../../logic/eaMonthlySignatureUpload';
import {eaDefaultMonthSelection} from '../../logic/eaDefaultMonth';
import { formatEuro } from '../../logic/formatCurrency';
import {saveDownloadedFile} from '../../logic/saveDownloadedFile';
import { useBrand } from '../../logic/useBrand';
import { useBillingDetails } from '../../logic/useLicenseTerms';
import { usePermissions } from '../../logic/usePermissions';
import { useUI } from '../components/UIContext';
import {
    EUR_MONTHS as MONTHS,
    createEaCorrectionDocument,
    eaExportMonthUrl,
    eaPdfAssetsUrl,
    prepareEaClosing,
    saveEaSettings,
    uploadSignedEaDocument,
    uploadSignedMonthlyEaDocument,
    useEaDocuments,
    useEaEntries,
    useEaHours,
    useEaMonth,
    useEaReference,
    useEaSettings,
    useEaSummary,
    useEaYears,
    type EaCreateAssetPayload,
    type EaEntry,
    type EaSettings,
    type EaYearsResponse,
    type EaSvPreparedBooking,
} from '../../logic/useEa';
import EaAnalyticsPanel from './ea/EaAnalyticsPanel';
import EaAnalyticsMatricesPanel from './ea/EaAnalyticsMatricesPanel';
import EaAusfuellhilfeDialog from './ea/EaAusfuellhilfeDialog';
import EaAssetGroupsPanel from './ea/EaAssetGroupsPanel';
import EaAssetsPanel from './ea/EaAssetsPanel';
import EaDocumentIntakePreviewDialog from './ea/EaDocumentIntakePreviewDialog';
import EaDocumentsPanel from './ea/EaDocumentsPanel';
import EaFullPageDropOverlay from './ea/EaFullPageDropOverlay';
import EaEntriesPanel from './ea/EaEntriesPanel';
import EaEntryDialog, {type EaEntryDraft} from './ea/EaEntryDialog';
import { kzFromE1a } from './ea/kindCode';
import EaCorrectionDialog from './ea/EaCorrectionDialog';
import EaHoursPanel from './ea/EaHoursPanel';
import EaIncomeTaxPanel from './ea/EaIncomeTaxPanel';
import EaKindsSettingsPanel from './ea/EaKindsSettingsPanel';
import EaLeistungstauschDialog from './ea/EaLeistungstauschDialog';
import EaInterneAusgabeDialog from './ea/EaInterneAusgabeDialog';
import EaMonthPanel from './ea/EaMonthPanel';
import EaMonthlySignatureUploadDialog from './ea/EaMonthlySignatureUploadDialog';
import EaOverviewPanel from './ea/EaOverviewPanel';
import EaProjectAnalyticsPanel from './ea/EaProjectAnalyticsPanel';
import EaReferencePanel from './ea/EaReferencePanel';
import EaSignaturePanel from './ea/EaSignaturePanel';
import EaValidityHint from './ea/EaValidityHint';
import EaTravelPanel from './ea/EaTravelPanel';
import EaVatPanel from './ea/EaVatPanel';
import EaWarehousePanel from './ea/EaWarehousePanel';

import {EA_DOCUMENT_ACCEPT, EA_DOCUMENT_MAX_BYTES} from '../../logic/eaUpload';
import {
    assetPrefillFromIntake,
    findSignedDocumentForFingerprint,
    readIntakeError,
    useEaDocumentIntake,
    type EaIntakePreviewPayload,
} from '../../logic/useEaDocumentIntake';
import {useDocumentDrop} from '../../logic/useDocumentDrop';
import {isDropInsideDialog, useEaFullPageDrop} from '../../logic/useEaFullPageDrop';
import { EA_TABS, normalizedEaSearch, type EaTabId } from './ea/eaUrlState';

type TabId = EaTabId;
const TABS = EA_TABS;

function tabLabel(id: TabId): ReactNode {
    switch (id) {
        case 'buchungen': return <Trans>Buchungen</Trans>;
        case 'wareneingang': return <Trans>Wareneingang</Trans>;
        case 'belege': return <Trans>Belege</Trans>;
        case 'anlagen': return <Trans>Anlagenverzeichnis</Trans>;
        case 'nutzungseinlagen': return <Trans>Nutzungseinlagen</Trans>;
        case 'monat': return <Trans>Monat</Trans>;
        case 'auswertungen': return <Trans>Auswertungen</Trans>;
        case 'reisen': return <Trans>Reisen</Trans>;
        case 'steuer': return <Trans>Steuer</Trans>;
        case 'ust': return <Trans>USt</Trans>;
        case 'signatur': return <Trans>Signatur</Trans>;
        case 'einstellungen': return <Trans>Einstellungen</Trans>;
    }
}

/** NAV-11: kurze Inhaltsbeschreibung je Bereich (für Screenreader hinterlegt). */
function tabDescription(id: TabId): ReactNode {
    switch (id) {
        case 'buchungen': return <Trans>Einnahmen und Ausgaben erfassen und pflegen</Trans>;
        case 'wareneingang': return <Trans>Wareneinkäufe mit Belegnummer erfassen</Trans>;
        case 'belege': return <Trans>Belege hochladen, prüfen und verwalten</Trans>;
        case 'anlagen': return <Trans>Betriebliche Anlagegüter und Abschreibung</Trans>;
        case 'nutzungseinlagen': return <Trans>Private Güter mit Betriebsanteil bis 50 %</Trans>;
        case 'monat': return <Trans>Monatsabschluss und Stunden</Trans>;
        case 'auswertungen': return <Trans>Jahresauswertungen und Abgleich</Trans>;
        case 'reisen': return <Trans>Reisekosten erfassen und buchen</Trans>;
        case 'steuer': return <Trans>Einkommensteuer und Ausfüllhilfe für FinanzOnline</Trans>;
        case 'ust': return <Trans>Umsatzsteuer je Monat</Trans>;
        case 'signatur': return <Trans>Signaturen je Monat erfassen</Trans>;
        case 'einstellungen': return <Trans>Unternehmens- und EA-Einstellungen</Trans>;
    }
}

// Offline-Fallback, solange `/ea/years` nicht antwortet. `YEARS` ist nur die
// Regelbasis (2024/2025 dienen Vorjahresvergleichen), buchbar ist ab 2026.
const YEARS = [2024, 2025, 2026];
const BOOKABLE_YEARS = [2026];
const DEFAULT_YEAR = 2026;

/**
 * The years the cockpit can actually select. Shared by the render state and the
 * URL-normalisation effect: a year read from the live address is only honoured
 * when it is selectable, so a deep link to an unknown year is still corrected
 * while a year choice that landed after render survives.
 */
function eaSelectableYears(yearsData: EaYearsResponse | undefined, currentYear: number): number[] {
    const bookable = yearsData?.bookable_years ?? BOOKABLE_YEARS;
    const lastPinnedYear = yearsData?.last_pinned_year ?? Math.max(...YEARS);
    const firstBookableYear = bookable.length > 0 ? Math.min(...bookable) : DEFAULT_YEAR;
    const options = Array.from(new Set([
        ...bookable,
        ...(yearsData?.active_years ?? []).filter((value) => value >= firstBookableYear),
        ...(currentYear >= firstBookableYear ? [currentYear] : []),
    ])).sort((left, right) => left - right);
    return options.length > 0 ? options : [lastPinnedYear];
}

const euro = (cents: number): string => formatEuro(cents / 100);
const display = (value: string | undefined): string => (value && value.trim() !== '' ? value : '—');

/**
 * #155: while the strip overflows, both arrows stay mounted so its width never
 * jumps by their 2×32 px and keyboard focus survives at an edge. They are only
 * hidden when every tab fits, which is the desktop case that had no arrows.
 */
function tabArrowClass(isScrollable: boolean): string {
    // NAV-04: 44-px-Touchfläche für die Pfeile.
    return isScrollable ? 'btn btn-circle btn-sm shrink-0 min-h-11 min-w-11 md:min-h-0 md:min-w-0' : 'btn btn-circle btn-sm shrink-0 hidden';
}

/**
 * Scrolls `strip` horizontally just enough for `element` to be fully visible.
 * Deliberately not `scrollIntoView`: that also scrolls every ancestor and the
 * document, which moved the page when a panel switched the tab.
 */
function revealTabInStrip(strip: HTMLElement, element: HTMLElement) {
    const stripRect = strip.getBoundingClientRect();
    const tabRect = element.getBoundingClientRect();
    if (tabRect.left < stripRect.left) {
        strip.scrollLeft -= stripRect.left - tabRect.left + 8;
    } else if (tabRect.right > stripRect.right) {
        strip.scrollLeft += tabRect.right - stripRect.right + 8;
    }
}

function signatureStatusLabel(status: string): string {
    switch (status) {
        case 'signed': return t`vorhanden`;
        case 'pending': return t`ausstehend`;
        case 'failed': return t`fehlgeschlagen`;
        case 'none': return t`keine`;
        default: return t`unbekannt`;
    }
}

/** #298/#399-R3: exactly the types the intake classifier accepts, for drag & drop too. */
const EA_BOOKINGS_DROP_ACCEPT = EA_DOCUMENT_ACCEPT;

/**
 * #298: the whole bookings tab is a drop target, not only the small visible
 * zone. An inner `DocumentDropZone` stops the event with `preventDefault`, and
 * drops inside an open dialog are none of this area's business — neither must
 * start a second intake.
 */
function EaBookingDropArea({onFile, children, disabled = false}: {
    onFile: (file: File) => void; children: ReactNode; disabled?: boolean;
}) {
    const {handleDragOver, handleDragLeave, handleDrop} = useDocumentDrop({
        accept: EA_BOOKINGS_DROP_ACCEPT,
        onFile,
        maxBytes: EA_DOCUMENT_MAX_BYTES,
        disabled,
        rejectMessage: t`Bitte laden Sie eine PDF-, PNG- oder JPEG-Datei hoch.`,
    });

    const onDragOver = (event: DragEvent<HTMLDivElement>) => {
        if (isDropInsideDialog(event.target)) return;
        handleDragOver(event);
    };
    const onDrop = (event: DragEvent<HTMLDivElement>) => {
        if (event.defaultPrevented || isDropInsideDialog(event.target)) return;
        handleDrop(event);
    };

    return (
        <div data-testid="ea-bookings-drop-area" className="space-y-6"
             onDragOver={disabled ? undefined : onDragOver}
             onDragLeave={disabled ? undefined : handleDragLeave}
             onDrop={disabled ? undefined : onDrop}>
            {/* NAV-02: der einzige Drag-Hinweis ist das Fullpage-Overlay in
                <main> — derselbe geprüft-nichts-gebucht-Text, keine Dublette. */}
            {children}
        </div>
    );
}

function CompanyCard({billing}: {billing: ReturnType<typeof useBillingDetails>['billingDetails']}) {
    const address = [
        billing?.company_street,
        [billing?.company_zip, billing?.company_city].filter(Boolean).join(' '),
        billing?.company_country,
    ].filter((part) => part && part.trim() !== '').join(', ');

    return (
        <div className="rounded-box border border-base-300 bg-base-100 p-6">
            <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                    <h2 className="text-xl font-semibold"><Trans>Unternehmensdaten</Trans></h2>
                    <p className="text-sm opacity-70"><Trans>Quelle sind die Einstellungen des Portals.</Trans></p>
                </div>
                <Link to="/settings" className="btn btn-outline btn-sm"><Trans>Bearbeiten</Trans></Link>
            </div>
            <dl className="grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-4 mt-5">
                <div><dt className="text-sm opacity-60"><Trans>Firmenname</Trans></dt><dd className="font-medium">{display(billing?.bank_holder)}</dd></div>
                <div><dt className="text-sm opacity-60"><Trans>Rechtsform</Trans></dt><dd className="font-medium">{display(billing?.rechtsform)}</dd></div>
                <div className="md:col-span-2"><dt className="text-sm opacity-60"><Trans>Anschrift</Trans></dt><dd className="font-medium">{display(address)}</dd></div>
                <div><dt className="text-sm opacity-60"><Trans>Branchenkennzahl</Trans></dt><dd className="font-medium">{display(billing?.branchenkennzahl)}</dd></div>
                <div><dt className="text-sm opacity-60"><Trans>Steuernummer</Trans></dt><dd className="font-medium">{display(billing?.steuernummer)}</dd></div>
                <div><dt className="text-sm opacity-60"><Trans>Finanzamt</Trans></dt><dd className="font-medium">{display(billing?.finanzamt)}</dd></div>
                <div><dt className="text-sm opacity-60"><Trans>UID-Nummer</Trans></dt><dd className="font-medium">{display(billing?.uid)}</dd></div>
                <div><dt className="text-sm opacity-60"><Trans>Bankverbindung</Trans></dt><dd className="font-medium font-mono">{display(billing?.bank_iban)}</dd></div>
            </dl>
        </div>
    );
}

/** Save form for the EAR settings; `key` on the parent remounts it when settings load. */
function EaSettingsForm({settings, lastPinnedYear, onSaved}: {
    settings?: EaSettings;
    lastPinnedYear: number;
    onSaved: () => void;
}) {
    // #168: das Schreiben ist super_admin-exklusiv (PUT /ea/settings, Gate
    // `super_admin`). Ohne dieses Gate sahen andere EA-Rollen ein bedienbares
    // Formular und bekamen beim Speichern nur eine generische 403-Meldung.
    const {isSuperAdmin} = usePermissions();
    const canEdit = isSuperAdmin;
    const [share, setShare] = useState(String(settings?.default_business_share ?? 100));
    const [svMode, setSvMode] = useState(settings?.sv_mode ?? 'gsvg');
    const [kleinunternehmer, setKleinunternehmer] = useState(settings?.kleinunternehmer ?? false);
    const [isSaving, setIsSaving] = useState(false);
    const [message, setMessage] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);

    const shareNumber = Number(share.replace(',', '.'));
    const isValidShare = Number.isInteger(shareNumber) && shareNumber >= 0 && shareNumber <= 100 && shareNumber % 5 === 0;

    const submit = async () => {
        if (!canEdit || !isValidShare || isSaving) return;
        setIsSaving(true);
        setMessage(null);
        setError(null);

        try {
            await saveEaSettings({default_business_share: shareNumber, sv_mode: svMode, kleinunternehmer});
            setMessage(t`Die EAR-Einstellungen wurden gespeichert.`);
            onSaved();
        } catch {
            setError(t`Die EAR-Einstellungen konnten nicht gespeichert werden. Prüfen Sie die Eingaben und versuchen Sie es erneut.`);
        } finally {
            setIsSaving(false);
        }
    };

    return (
        <div className="rounded-box border border-base-300 bg-base-100 p-6">
            <h2 className="text-xl font-semibold"><Trans>EAR-Einstellungen</Trans></h2>
            <p className="text-sm opacity-70">
                <Trans>Standard-Betriebsanteil und Sozialversicherung gelten als Vorschlag für neue Buchungen.</Trans>
            </p>
            {!canEdit && (
                <p className="alert alert-info mt-3 text-sm" role="note" data-testid="ea-settings-readonly">
                    <Trans>Nur Super-Admins können die EAR-Einstellungen ändern. Die gespeicherten Werte gelten weiterhin für alle Buchungen.</Trans>
                </p>
            )}
            {canEdit && (
                <div className="mt-3">
                    <EaValidityHint lastPinnedYear={lastPinnedYear} testId="ea-settings-validity"/>
                </div>
            )}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mt-4 items-end">
                <label className="form-control">
                    <span className="label-text"><Trans>Standard-Betriebsanteil (%)</Trans></span>
                    <input
                        type="number"
                        className="input input-bordered"
                        min={0}
                        max={100}
                        step={5}
                        value={share}
                        onChange={(event) => setShare(event.target.value)}
                        disabled={!canEdit}
                        required
                    />
                </label>
                <label className="form-control">
                    <span className="label-text"><Trans>SV-Modus</Trans></span>
                    <select
                        className="select select-bordered"
                        value={svMode}
                        onChange={(event) => setSvMode(event.target.value)}
                        disabled={!canEdit}
                        required
                    >
                        <option value="gsvg"><Trans>GSVG</Trans></option>
                        <option value="fsvg"><Trans>FSVG</Trans></option>
                        <option value="ns_gsvg"><Trans>Neue Selbständige (GSVG)</Trans></option>
                        <option value="uv_only"><Trans>nur Unfallversicherung</Trans></option>
                    </select>
                </label>
                <label className="label cursor-pointer justify-start gap-3">
                    <input
                        type="checkbox"
                        className="checkbox"
                        checked={kleinunternehmer}
                        onChange={(event) => setKleinunternehmer(event.target.checked)}
                        disabled={!canEdit}
                    />
                    <span className="label-text"><Trans>Kleinunternehmer</Trans></span>
                </label>
                <div className="md:col-span-3">
                    <button type="button" className="btn btn-primary btn-sm" onClick={() => void submit()}
                        disabled={!canEdit || !isValidShare || isSaving}>
                        <Trans>Einstellungen speichern</Trans>
                    </button>
                </div>
            </div>
            {message && <p className="alert alert-success mt-4" role="status">{message}</p>}
            {error && <p className="alert alert-error mt-4" role="alert">{error}</p>}
        </div>
    );
}

export default function ManagementEaView() {
    const {portalName} = useBrand();
    const {showToast} = useUI();
    const {billingDetails} = useBillingDetails();
    const [searchParams, setSearchParams] = useSearchParams();
    /** D-95: one dedicated dialog per booking type, never a generic booking form. */
    const [entryDialogDirection, setEntryDialogDirection] = useState<'income' | 'expense' | null>(null);
    /** #179: der SV-Entwurf füllt den normalen Ausgaben-Dialog vor, bucht aber nichts. */
    const [entryDraft, setEntryDraft] = useState<EaEntryDraft | null>(null);
    /** D-115: a barter is its own booking type with its own dialog. */
    const [isLeistungstauschOpen, setIsLeistungstauschOpen] = useState(false);
    /** #296: an intake preview never writes; it only offers target actions. */
    const [intakePreview, setIntakePreview] = useState<EaIntakePreviewPayload | null>(null);
    // #305: der im Intake geprüfte Beleg wird erst vom Reisen-Tab beim
    // ausdrücklichen Speichern hochgeladen und per document_id verknüpft.
    // Die Version wechselt bei jedem neuen Intake: ist der Reisen-Tab schon
    // offen, bleibt das Panel mounted und muss den neuen Beleg trotzdem sehen.
    const [intakeTravelFile, setIntakeTravelFile] = useState<{
        file: File;
        version: number;
    } | null>(null);
    const [correctionEntry, setCorrectionEntry] = useState<EaEntry | null>(null);
    const [isMonthInterneAusgabeOpen, setIsMonthInterneAusgabeOpen] = useState(false);
    /**
     * #309/D-136: explicit signature path, separate from the side-effect-free
     * month PDF download. A correction opens with its unsigned Berichtigung
     * already created by the click handler; a 422 is carried into the dialog so
     * the German reason stays visible in context.
     */
    const [monthSignatureMode, setMonthSignatureMode] = useState<'initial' | 'correction' | null>(null);
    // MS-17: die Berichtigungserzeugung läuft im Klick; ein zweiter Klick
    // währenddessen würde ein zweites unsigniertes Berichtigungs-Dokument
    // erzeugen. Beide Einstiegsknöpfe bleiben bis zum Öffnen gesperrt.
    const [isOpeningMonthSignature, setIsOpeningMonthSignature] = useState(false);
    const [correctionDocumentId, setCorrectionDocumentId] = useState<number | null>(null);
    const [correctionPreparationError, setCorrectionPreparationError] = useState<MonthPdfFailure | null>(null);
    /** #384: die Verzeichnis-PDFs bereiten den Jahresabschluss vor dem Download vor. */
    const [assetsDownloadScope, setAssetsDownloadScope] = useState<'business' | 'nutzungseinlage' | null>(null);
    const [assetsDownloadError, setAssetsDownloadError] = useState<{
        scope: 'business' | 'nutzungseinlage';
        message: string;
    } | null>(null);
    /** #392-F1: das Monats-ZIP bereitet den Monat erst vor, dann lädt es. */
    const [isDownloadingMonthZip, setIsDownloadingMonthZip] = useState(false);
    const [monthZipError, setMonthZipError] = useState<string | null>(null);
    /**
     * A wrong-share entry in one directory hands its draft to the other one.
     * The version forces a remount so the target form picks up the prefill.
     */
    const [assetDraft, setAssetDraft] = useState<{
        scope: 'business' | 'nutzungseinlage';
        payload: Partial<EaCreateAssetPayload>;
        /** #304: attached only after the user confirms asset creation in the target dialog. */
        intakeFile?: File;
        version: number;
    } | null>(null);
    const switchAssetScope = (
        scope: 'business' | 'nutzungseinlage',
        payload: EaCreateAssetPayload,
        intakeFile?: File,
    ) => {
        // #391/Q8: a directory hand-off carries the form values AND the intake
        // receipt file — the dropped Beleg is never discarded on a switch; it
        // follows the asset into the other directory (the document itself is
        // master-bound, D-85).
        setAssetDraft((previous) => ({
            scope,
            payload,
            ...(intakeFile === undefined ? {} : {intakeFile}),
            version: (previous?.version ?? 0) + 1,
        }));
    };

    /**
     * #155/#167: on a phone the twelve month cards alone fill the first screen,
     * and in the tablet band (768–1023 px) the rail stacks above `<main>`, so it
     * does the same there. Below `lg` the list therefore starts collapsed behind
     * one summary row; from `lg` up the toggle is hidden and the list stays
     * permanently open next to the content — the desktop layout is untouched.
     */
    const [isMonthListOpen, setIsMonthListOpen] = useState(false);
    const monthToggleRef = useRef<HTMLButtonElement | null>(null);
    /** #400: sichtbarer Picker-Einstieg für den ganzseitigen Drop im Kopfbereich. */
    const eaHeaderInputRef = useRef<HTMLInputElement | null>(null);

    /** The tab strip scrolls on narrow viewports; these flags gate the arrows. */
    const tabStripRef = useRef<HTMLDivElement | null>(null);
    const [tabScrollEdges, setTabScrollEdges] = useState({start: false, end: false});
    const isScrollable = tabScrollEdges.start || tabScrollEdges.end;

    // The bookkeeping PWA uses its own manifest while this view is mounted.
    useEffect(() => {
        const manifestLink = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
        if (!manifestLink) return;
        const previousHref = manifestLink.getAttribute('href') ?? '';
        manifestLink.setAttribute('href', '/steuern/manifest.webmanifest');
        return () => {
            manifestLink.setAttribute('href', previousHref);
        };
    }, []);

    const requestedTab = searchParams.get('bereich');
    const tab: TabId = TABS.some((candidate) => candidate === requestedTab)
        ? requestedTab as TabId
        : 'buchungen';

    const years = useEaYears();
    const yearsData = years.data;
    const now = new Date();
    const currentYear = now.getFullYear();
    const currentMonth = now.getMonth() + 1;
    // Wählbar ist die Vereinigung aus den gepinnten Buchungsjahren, allen
    // bebuchten Jahren ab der Buchungsgrenze und dem laufenden Jahr. Die
    // Buchungsgrenze ist das kleinste buchbare Jahr (Offline-Fallback
    // DEFAULT_YEAR); 2024/2025 bleiben reine Regelbasis, weil `active_years`
    // sie als Vorjahresvergleich führt. So bleibt ein später bebuchtes Jahr
    // erreichbar, auch wenn es nicht mehr in `bookable_years` liegt — und das
    // laufende Jahr hinter `last_pinned_year` ist wählbar, weil das Backend
    // dafür mit den Regeln des letzten eingepflegten Jahres rechnet (#78).
    // YEARS/BOOKABLE_YEARS/DEFAULT_YEAR bleiben der Offline-Fallback.
    const lastPinnedYear = yearsData?.last_pinned_year ?? Math.max(...YEARS);
    const defaultYear = yearsData?.default_year ?? DEFAULT_YEAR;
    const visibleYears = eaSelectableYears(yearsData, currentYear);

    // Die Buchungsgrenze ist das kleinste buchbare Jahr (Offline-Fallback
    // DEFAULT_YEAR) — dieselbe Grenze wie in `eaSelectableYears`.
    const bookableYears = yearsData?.bookable_years ?? BOOKABLE_YEARS;
    const earliestBookableYear = bookableYears.length > 0 ? Math.min(...bookableYears) : DEFAULT_YEAR;
    const requestedYear = searchParams.has('jahr') ? Number(searchParams.get('jahr')) : null;
    const requestedMonth = searchParams.has('monat') ? Number(searchParams.get('monat')) : null;
    // Fällt der API-Default aus dem sichtbaren Bereich, gilt das laufende Jahr
    // bzw. das höchste sichtbare Jahr — nie eine Jahreszahl ohne Auswahloption.
    const fallbackYear = visibleYears.includes(defaultYear)
        ? defaultYear
        : (visibleYears.includes(currentYear) ? currentYear : Math.max(...visibleYears));
    const provisionalYear = requestedYear !== null && visibleYears.includes(requestedYear)
        ? requestedYear
        : fallbackYear;
    // #430, Phase 1: das Jahr muss vor dem Entries-Fetch feststehen, damit
    // Summary/Einträge gleich für das Zieljahr laden. Der bisherige
    // Standardmonat dient hier nur als Platzhalter ohne Buchungen (wie vor
    // dem Laden bisher auch); sein Wert beeinflusst das Jahr nie — er zählt
    // erst in Phase 2 nach dem Laden, und nur in den Zweigen, in denen das
    // Jahr ohnehin das vorläufige bleibt.
    const legacyMonthBeforeEntries = provisionalYear === currentYear
        ? currentMonth
        : (provisionalYear < currentYear ? 12 : 1);
    const year = eaDefaultMonthSelection({
        now,
        closedMonths: yearsData?.closed_months,
        earliestBookableYear,
        visibleYears,
        requestedYear,
        requestedMonth,
        fallbackYear,
        legacyMonth: legacyMonthBeforeEntries,
    }).year;

    const reference = useEaReference();
    const settings = useEaSettings();
    const summary = useEaSummary(year);
    const entries = useEaEntries(year);

    const allEntries = entries.data?.entries ?? [];
    const monthsWithEntries = Array.from(new Set(allEntries.map((entry) => entry.month))).sort((a, b) => b - a);
    // #204: die Jahreskarte summiert dieselbe Cent-Quelle wie die Monatskarten,
    // über alle bereits geladenen Buchungen des Jahres — kein zusätzlicher Aufruf.
    const yearIncome = allEntries.filter((entry) => entry.direction === 'income').reduce((sum, entry) => sum + entry.business_amount_cents, 0);
    const yearExpense = allEntries.filter((entry) => entry.direction === 'expense').reduce((sum, entry) => sum + entry.business_amount_cents, 0);
    const yearBalance = yearIncome - yearExpense;
    const yearCount = allEntries.length;
    // Vorzeichen als Farbe, nie nur Opacity (#177) — wie die Monatskarten.
    const yearBalanceClass = yearBalance < 0
        ? 'text-rose-700'
        : (yearBalance > 0 ? 'text-emerald-700' : 'text-base-content');
    // Jeder Monat des Jahres ist wählbar — auch ein leerer. Ein leerer Monat
    // ist ein gültiger Arbeitsmonat (Test-User-Blocker #3: eine Buchung im
    // November entstand nur, weil der leere Oktober nicht wählbar war).
    // #430, Phase 2: mit den geladenen Abschlusszuständen (`closed_months`
    // aus `/ea/years`) und Buchungen des gewählten Jahres bestimmt der
    // Helper den Monat — ohne Deep-Link der früheste offene Monat, ein
    // gültiger `?monat=` gewinnt immer. `legacyMonth` ist die bisherige
    // Regel (laufender Monat; vergangenes Jahr: letzter Monat mit
    // Buchungen, sonst Dezember; künftiges Jahr: Januar) und gilt nur,
    // wenn kein frühester offener Monat greift. Das Jahr ändert sich
    // gegenüber Phase 1 nicht (der Helper entscheidet es unabhängig von
    // `legacyMonth`); die Normalisierung unten schreibt erst nach dem
    // Laden von `years` und `entries` und überschreibt einen Deep-Link
    // nie (#76).
    const legacyMonth = year === currentYear
        ? currentMonth
        : (monthsWithEntries[0] ?? (year < currentYear ? 12 : 1));
    const month = eaDefaultMonthSelection({
        now,
        closedMonths: yearsData?.closed_months,
        earliestBookableYear,
        visibleYears,
        requestedYear,
        requestedMonth,
        fallbackYear,
        legacyMonth,
    }).month;
    const monthOptions = MONTHS.map((_, index) => index + 1);

    // #76: die URL ist der Zustand. Nach dem Rendern steht der effektiv
    // gerenderte Zustand in der Adresse: ungültige Werte werden auf den
    // tatsächlich angezeigten Wert korrigiert, und `replace` verhindert einen
    // zusätzlichen History-Eintrag. Stimmen alle drei Parameter, wird nichts
    // geschrieben (kein Ping-Pong).
    //
    // Erst wenn `years` und `entries` geladen sind, ist `year`/`month` der
    // effektive Zustand; vorher wäre die URL nur der Lade-Fallback (2026,
    // laufender Monat) und würde einen gültigen Deep-Link überschreiben oder
    // `default_year` verdrängen. Ob `entries` geladen ist, hängt am laufenden
    // `year`: ein Jahreswechsel setzt `entries.data` zurück, die Normalisierung
    // wartet dann erneut und schreibt höchstens einmal.
    const isUrlStateReady = yearsData !== undefined && entries.data !== undefined;
    useEffect(() => {
        if (!isUrlStateReady) return;
        if (
            searchParams.get('bereich') === tab
            && searchParams.get('jahr') === String(year)
            && searchParams.get('monat') === String(month)
        ) {
            return;
        }
        // React Router bindet `searchParams` an den Render, in dem
        // `setSearchParams` erzeugt wurde. Ein Tab-, Monats- oder Jahres-Klick
        // kann zwischen Rendern und Effekt liegen; `window.location.search` ist
        // die tatsächliche Browser-Adresse (BrowserRouter schreibt sie synchron).
        // Die Adresse ist der Zustand: ein gültiger `bereich`, ein gültiges
        // `monat` (1–12) und ein sichtbares `jahr` bleiben dadurch erhalten.
        // Unter MemoryRouter ist sie leer und `previous` aus dem Router bleibt
        // maßgeblich.
        setSearchParams((previous) => {
            const liveSearch = typeof window === 'undefined' ? '' : window.location.search;
            const liveParams = liveSearch === '' ? null : new URLSearchParams(liveSearch);
            const liveBereich = liveParams?.get('bereich') ?? null;
            // A month/year choice can land between render and effect — the
            // address is the state. Prefer a valid live `monat`/`jahr` over the
            // values captured by this render so normalisation cannot write the
            // old selection back.
            const liveMonth = Number(liveParams?.get('monat'));
            const liveYear = Number(liveParams?.get('jahr'));
            const effectiveMonth = liveParams !== null && Number.isInteger(liveMonth)
                && liveMonth >= 1 && liveMonth <= 12
                ? liveMonth
                : month;
            const effectiveYear = liveParams !== null
                && eaSelectableYears(yearsData, new Date().getFullYear()).includes(liveYear)
                ? liveYear
                : year;
            // Write onto the live address, not the render snapshot: a scope
            // toggle (`zeitraum=jahr`) may have landed after this render and
            // must survive the normalisation.
            const base = liveParams === null ? previous : new URLSearchParams(liveSearch);
            return normalizedEaSearch(base, effectiveYear, effectiveMonth, liveBereich);
        }, {replace: true});
    }, [isUrlStateReady, searchParams, tab, year, month, yearsData, setSearchParams]);

    /**
     * #155: the strip holds twelve entries and overflows a 390 px viewport,
     * where it used to clip at “Anlagen…” without a hint. Both arrows stay
     * mounted whenever the strip overflows and only their edge state changes,
     * so the strip keeps its width. At an edge the arrow is `aria-disabled`
     * (not `disabled`) — a native `disabled` would drop the focused element and
     * break keyboard operation. `isScrollable` is a dependency on purpose:
     * mounting the arrows narrows the strip, so a tab that was fully visible
     * before must be revealed again against the new width — otherwise a deep
     * link to a late tab starts clipped by the arrow space.
     */
    useEffect(() => {
        const strip = tabStripRef.current;
        if (!strip) return;
        const selectedTab = strip.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
        if (selectedTab) revealTabInStrip(strip, selectedTab);
        const measure = () => {
            const next = {
                start: strip.scrollLeft > 2,
                end: strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 2,
            };
            // Smooth scrolling fires a scroll event per frame. Keeping the
            // previous object when both flags are unchanged stops React from
            // re-rendering the cockpit on every one of them.
            setTabScrollEdges((previous) => (
                previous.start === next.start && previous.end === next.end ? previous : next
            ));
        };
        measure();
        strip.addEventListener('scroll', measure, {passive: true});
        const observer = new ResizeObserver(measure);
        observer.observe(strip);
        return () => {
            strip.removeEventListener('scroll', measure);
            observer.disconnect();
        };
    }, [tab, isScrollable]);

    const monthData = useEaMonth(year, month);
    const documents = useEaDocuments(year);
    const hours = useEaHours(year, month);

    const monthEntries = allEntries.filter((entry) => entry.month === month);
    const monthIncome = monthEntries.filter((entry) => entry.direction === 'income').reduce((sum, entry) => sum + entry.business_amount_cents, 0);
    const monthExpense = monthEntries.filter((entry) => entry.direction === 'expense').reduce((sum, entry) => sum + entry.business_amount_cents, 0);
    const monthPrivate = monthEntries.reduce((sum, entry) => sum + (entry.amount_cents - entry.business_amount_cents), 0);
    const monthProfit = monthIncome - monthExpense;
    // F1: die Gewinn-KPI folgt der Salden-Färbung (#177) — negativ rot,
    // positiv grün, null neutral; nie pauschal primär/grün.
    const monthProfitClass = monthProfit < 0
        ? 'text-rose-700'
        : (monthProfit > 0 ? 'text-emerald-700' : 'text-base-content');
    const monthEntryCount = monthEntries.length;
    const businessTotal = monthIncome + monthExpense;
    const documentsForMonth = (documents.data?.documents ?? []).filter((document) => document.month === month).length;

    /**
     * #264: the URL is the single source of the list scope. `zeitraum=jahr`
     * opts into the year-wide lists; an absent value means the cockpit month.
     * Both lists are filtered from the year data SWR already loaded — changing
     * scope never triggers another request. Annual documents (`month === null`)
     * are visible in the year scope only.
     */
    const isYearScope = searchParams.get('zeitraum') === 'jahr';
    const scopeLabel = isYearScope ? t`Jahr ${year}` : `${MONTHS[month - 1]} ${year}`;
    const toggleYearScope = (isYear: boolean) => {
        setSearchParams((previous) => {
            // The live address is the base: React Router hands the updater the
            // snapshot of the render that created the setter, and a tab or
            // month change may have landed in between. Reading the address
            // keeps `bereich`/`monat` and never drops a sibling parameter.
            const live = typeof window === 'undefined' ? '' : window.location.search;
            const next = new URLSearchParams(live === '' ? previous : live);
            if (isYear) next.set('zeitraum', 'jahr');
            else next.delete('zeitraum');
            return next;
        }, {replace: true});
    };
    const scopedEntries = entries.data === undefined
        ? undefined
        : {
            ...entries.data,
            entries: isYearScope ? entries.data.entries : monthEntries,
        };
    const loadedDocuments = documents.data?.documents;
    const scopedDocuments = loadedDocuments === undefined
        ? undefined
        : (isYearScope
            ? loadedDocuments
            : loadedDocuments.filter((document) => document.month === month));

    // NAV-05: solange die Buchungen laden, zeigen Kennzahlen und Monatskarten
    // „wird geladen …“ statt falscher 0,00 €; im Fehlerfall steht „—“ und das
    // Fehlerbanner in <main> bietet den Retry.
    const euroOrLoading = (centsValue: number): string =>
        entries.data === undefined
            ? (entries.error ? '—' : t`wird geladen …`)
            : euro(centsValue);
    // NAV-05: nur der Einträge-Fehler speist die Shell-Kennzahlen falsch.
    // Der Jahres-Fallback bleibt vertragsgemäß bannerfrei und die Summary
    // meldet sich mit eigener Fehlerkarte samt Retry im Panel.
    const shellLoadFailed = entries.error !== undefined;

    const totalMinutes = hours.data?.total_minutes ?? 0;
    const hoursText = `${Math.floor(totalMinutes / 60)} h ${totalMinutes % 60} min`;
    const openDocuments = summary.data?.open_documents ?? 0;
    const signatureStatus = summary.data?.signature_status ?? monthData.data?.signature.status ?? 'none';
    // D-135/D-136: der erfolgreiche Upload schließt den Monat; eine spätere
    // Änderung macht ihn dirty, lässt die historisch signierte PDF aber
    // downloadbar. `signed_pdf` belegt lesbare gespeicherte Bytes und bleibt
    // die direkte Bedingung für den Download — der Status allein nicht.
    const isDirty = monthData.data?.report?.dirty === true;
    const signatureRequired = monthData.data?.signature?.required ?? null;
    const needsCorrection = isDirty || signatureRequired === 'correction';
    const signedPdfAvailable = monthData.data?.signature?.signed_pdf === true;
    const isSigned = signatureStatus === 'signed';
    const monthIncomeLabel = euro(monthIncome);
    const monthExpenseLabel = euro(monthExpense);
    const monthPrivateLabel = euro(monthPrivate);
    const signatureStatusText = signatureStatusLabel(signatureStatus);

    /**
     * #179: Der Entwurf öffnet den normalen Ausgaben-Dialog mit Werten aus der
     * jahresabhängigen SV-Berechnung. Die Kategorie wird lesend aus dem
     * Katalog über die Kennzahl 9225 aufgelöst (D-107), damit der Dialog keine
     * erfundene Art anbietet; fehlt sie, bleibt die Auswahl leer und der
     * Benutzer entscheidet.
     */
    const prepareSvBooking = (prepared: EaSvPreparedBooking) => {
        const svKind = (reference.data?.expense_kinds ?? [])
            .find((kind) => kzFromE1a(kind.e1a) === prepared.kz);
        const quarter = prepared.quarter;
        const preparedYear = prepared.year;
        setEntryDraft({
            month: prepared.month,
            kindType: svKind?.type ?? '',
            amountCents: prepared.amount_cents,
            businessShare: prepared.business_share,
            description: t`Sozialversicherung Q${quarter} ${preparedYear}`,
            draftKind: 'sv',
        });
        setEntryDialogDirection('expense');
    };

    const closeEntryDialog = () => {
        setEntryDialogDirection(null);
        setEntryDraft(null);
    };

    // Functional updater form, as in every other management view: a captured
    // `searchParams` snapshot can be stale when several URL-driven controls are
    // clicked in quick succession (CI showed a tab staying unselected under
    // load). Updating from `prev` makes each write independent of render timing.
    const selectTab = (id: TabId) => {
        // #305: ein geprüfter Beleg gehört nur zum Reisen-Tab. Verlässt man ihn
        // ohne zu speichern, darf keine alte Datei in eine spätere Reise rutschen.
        if (id !== 'reisen') setIntakeTravelFile(null);
        setSearchParams((previous) => {
            const next = new URLSearchParams(previous);
            next.set('bereich', id);
            return next;
        }, {replace: true});
    };

    // #495/#496: Die Übertragungshilfe ist ein eigener Dialog mit eigener
    // Adresse (`?dialog=ausfuellhilfe`), damit sie verlinkbar bleibt. Der
    // Parameter überlebt Tab- und Jahreswechsel (selectTab setzt nur `bereich`).
    const ausfuellhilfeOpen = searchParams.get('dialog') === 'ausfuellhilfe';
    const openAusfuellhilfe = () => {
        setSearchParams((previous) => {
            const next = new URLSearchParams(previous);
            next.set('dialog', 'ausfuellhilfe');
            return next;
        }, {replace: true});
    };
    const closeAusfuellhilfe = () => {
        setSearchParams((previous) => {
            const next = new URLSearchParams(previous);
            next.delete('dialog');
            return next;
        }, {replace: true});
    };

    // NAV-03 (APG-Tabs): Pfeiltasten/Home/End bewegen den Fokus und aktivieren
    // den Zielbereich; der aktive Reiter trägt den einzigen Tabstop (roving).
    const onTabListKeyDown = (event: KeyboardEvent) => {
        if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft' && event.key !== 'Home' && event.key !== 'End') return;
        const currentIndex = TABS.indexOf(tab);
        const nextIndex = event.key === 'ArrowRight'
            ? (currentIndex + 1) % TABS.length
            : event.key === 'ArrowLeft'
                ? (currentIndex - 1 + TABS.length) % TABS.length
                : event.key === 'Home' ? 0 : TABS.length - 1;
        event.preventDefault();
        const nextId = TABS[nextIndex];
        selectTab(nextId);
        document.getElementById(`ea-tab-${nextId}`)?.focus();
    };

    const selectYear = (value: number) => {
        setSearchParams((previous) => {
            const next = new URLSearchParams(previous);
            next.set('jahr', String(value));
            return next;
        }, {replace: true});
    };

    const selectMonth = (value: number) => {
        // #155/#167: below `lg` the open rail would push the content down again
        // after the choice. Focus moves to the toggle first — the clicked option
        // leaves the accessibility tree with the collapse, and without this the
        // focus would fall back to the document body.
        if (isMonthListOpen) {
            monthToggleRef.current?.focus();
            setIsMonthListOpen(false);
        }
        setSearchParams((previous) => {
            const next = new URLSearchParams(previous);
            next.set('monat', String(value));
            return next;
        }, {replace: true});
    };

    const reloadAll = () => {
        void reference.mutate();
        void settings.mutate();
        void summary.mutate();
        void entries.mutate();
        void monthData.mutate();
        void documents.mutate();
        void hours.mutate();
    };

    /**
     * D-136: the correction path creates its unsigned audit PDF before the
     * dialog opens, so the dialog only has to download and upload that exact
     * document. The POST lives in this click handler, not in an effect.
     */
    const openMonthSignature = async (mode: 'initial' | 'correction') => {
        if (isOpeningMonthSignature) return;
        setIsOpeningMonthSignature(true);
        setCorrectionDocumentId(null);
        setCorrectionPreparationError(null);
        try {
            if (mode === 'correction') {
                try {
                    const {document} = await createEaCorrectionDocument({kind: 'berichtigung', year, month});
                    setCorrectionDocumentId(document.id);
                } catch (cause) {
                    setCorrectionPreparationError(monthPdfFailure(
                        cause,
                        t`Die Berichtigung konnte nicht erstellt werden. Prüfen Sie die Hinweise und versuchen Sie es erneut.`,
                    ));
                }
            }
            setMonthSignatureMode(mode);
        } finally {
            setIsOpeningMonthSignature(false);
        }
    };

    /** #384: erst die Vorbereitung, dann der Download — kein GET ohne POST. */
    const downloadAssetsPdf = async (scope: 'business' | 'nutzungseinlage') => {
        if (assetsDownloadScope !== null) return;
        setAssetsDownloadScope(scope);
        setAssetsDownloadError(null);
        try {
            await prepareEaClosing(year);
            const {blob, filename} = await apiDownload(eaPdfAssetsUrl(year, scope));
            saveDownloadedFile(blob, filename, scope === 'business'
                ? `Anlagenverzeichnis-${year}.pdf`
                : `Nutzungseinlagen-${year}.pdf`);
        } catch (cause) {
            setAssetsDownloadError({
                scope,
                message: monthPdfFailure(
                    cause,
                    t`Das Verzeichnis konnte nicht als PDF heruntergeladen werden.`,
                ).message,
            });
        } finally {
            setAssetsDownloadScope(null);
        }
    };

    /** #392-F1: erst die Vorbereitung des Monats, dann der ZIP-Download (wie `downloadAssetsPdf`). */
    const downloadMonthZip = async () => {
        if (isDownloadingMonthZip) return;
        setIsDownloadingMonthZip(true);
        setMonthZipError(null);
        try {
            await prepareEaClosing(year, month);
            const {blob, filename} = await apiDownload(
                eaExportMonthUrl(year, month, 'all'),
                {accept: 'application/zip, application/octet-stream'},
            );
            saveDownloadedFile(blob, filename, `EA-Monat-${year}-${String(month).padStart(2, '0')}.zip`);
        } catch (cause) {
            setMonthZipError(monthPdfFailure(
                cause,
                t`Das ZIP-Archiv konnte nicht heruntergeladen werden.`,
            ).message);
        } finally {
            setIsDownloadingMonthZip(false);
        }
    };

    const intake = useEaDocumentIntake({
        documents: documents.data?.documents ?? [],
        onPreview: setIntakePreview,
        onBooked: reloadAll,
        // #398: the auto-uploaded signed monthly PDF is a new document in
        // its month — the lists must reload exactly like after a booking.
        onDocumentUploaded: reloadAll,
    });

    /** #308: every tab accepts the same picker path; a drop needs no extra click. */
    const fullPageDrop = useEaFullPageDrop((file) => { void intake.start(file); });

    // #304: the preview names the document a signature would be uploaded to.
    // The client match stays advisory; the server verifies the signature bytes
    // again at upload.
    const signedIntakeDocument = findSignedDocumentForFingerprint(
        documents.data?.documents ?? [],
        intakePreview?.fingerprint ?? null,
    );

    /** #296: only the preview closes; the booking dialog still needs a confirm. */
    const openIntakeTarget = (direction: 'expense' | 'income', draft: EaEntryDraft) => {
        setIntakePreview(null);
        setEntryDraft(draft);
        setEntryDialogDirection(direction);
    };

    /**
     * #304/#305: a trip's receipt number is the trip's own unique reference,
     * never the supplier's OCR number. The target only carries the checked
     * file into the travel tab: nothing is uploaded, prefilled or booked here.
     * The explicit save uploads it and sends its id as `document_id`.
     */
    const openIntakeTravel = (payload: EaIntakePreviewPayload) => {
        setIntakePreview(null);
        setIntakeTravelFile((previous) => ({
            file: payload.file,
            version: (previous?.version ?? 0) + 1,
        }));
        selectTab('reisen');
        const fileName = payload.file.name;
        showToast('info', t`Die Datei ${fileName} wird erst beim Speichern der Reise als Beleg hochgeladen und verknüpft.`);
    };

    /**
     * #304/#391: hand an editable prefill and the file to the asset dialog in
     * the directory chosen in the intake preview (Owner Q2). Nothing is
     * uploaded or created before the user confirms there; on confirm the
     * dialog uploads the file numberless with the new asset's id (#384).
     */
    const openIntakeAsset = (
        payload: EaIntakePreviewPayload,
        scope: 'business' | 'nutzungseinlage',
    ) => {
        setIntakePreview(null);
        setAssetDraft((previous) => ({
            scope,
            payload: assetPrefillFromIntake(payload.file.name, payload.suggestions),
            intakeFile: payload.file,
            version: (previous?.version ?? 0) + 1,
        }));
        selectTab(scope === 'business' ? 'anlagen' : 'nutzungseinlagen');
    };

    /** #403: the monthly duplicate preview uploads the new file anyway; the
     *  monthly-signed endpoint re-checks and its German rejection (e.g.
     *  already_signed) surfaces as the existing error toast. */
    const uploadIntakeSignedMonthly = () => {
        if (intakePreview === null || intakePreview.decision.kind !== 'signed_monthly') return;
        const {decision, file} = intakePreview;
        setIntakePreview(null);
        const documentName = decision.document_name;
        const monthLabel = `${String(decision.month).padStart(2, '0')}/${decision.year}`;
        void uploadSignedMonthlyEaDocument({year: decision.year, month: decision.month, file})
            .then(() => {
                showToast('success', t`Die signierte Monatsbericht-PDF ${documentName} für ${monthLabel} wurde hochgeladen.`);
                reloadAll();
            })
            .catch((cause: unknown) => {
                showToast('error', readIntakeError(cause, t`Die signierte Monatsbericht-PDF konnte nicht hochgeladen werden.`));
            });
    };

    const uploadIntakeSignature = (documentId: number, file: File) => {
        setIntakePreview(null);
        selectTab('belege');
        void uploadSignedEaDocument(documentId, file)
            .then(() => {
                showToast('success', t`Die Signatur wurde hochgeladen.`);
                reloadAll();
            })
            .catch((cause: unknown) => {
                showToast('error', readIntakeError(cause, t`Die Signatur konnte nicht hochgeladen werden.`));
            });
    };

    const scrollTabs = (direction: -1 | 1) => {
        const strip = tabStripRef.current;
        const canScroll = direction === -1 ? tabScrollEdges.start : tabScrollEdges.end;
        if (!canScroll || !strip || typeof strip.scrollBy !== 'function') return;
        // Respect the reduced-motion preference; the jump is the same either way.
        const reduceMotion = typeof window.matchMedia === 'function'
            && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        strip.scrollBy({
            left: direction * Math.round(strip.clientWidth * 0.8),
            behavior: reduceMotion ? 'auto' : 'smooth',
        });
    };

    return (
        <div className="min-h-dvh bg-base-200"
             onDragEnter={fullPageDrop.onDragEnter}
             onDragOver={fullPageDrop.onDragOver}
             onDragLeave={fullPageDrop.onDragLeave}
             onDrop={fullPageDrop.onDrop}>
            <header className="bg-base-100 border-b border-base-300">
                <div className="max-w-7xl mx-auto px-4 md:px-8 py-3 md:py-4 flex flex-wrap items-center justify-between gap-3 md:gap-4">
                    <div className="flex items-center gap-3 md:gap-4">
                        <div className="flex size-10 shrink-0 items-center justify-center rounded-box bg-primary text-primary-content md:size-14">
                            <span className="iconify mdi--calculator text-2xl md:text-3xl" aria-hidden="true"/>
                        </div>
                        <div className="min-w-0">
                            <p className="text-xs uppercase tracking-wide opacity-60"><Trans>Buchhaltung</Trans></p>
                            {/* #155: at 390 px the full title wrapped to three lines and pushed the
                                content down. It keeps its full accessible name, but shrinks to two
                                lines on narrow screens; `md` restores the desktop size. */}
                            <h1 className="text-lg leading-tight tracking-tight font-bold md:text-3xl md:leading-normal md:tracking-normal"><Trans>Einnahmen Ausgaben Rechnung</Trans>{' '}<span className="whitespace-nowrap"><Trans>· {portalName}</Trans></span></h1>
                            <p className="text-sm opacity-70">{display(billingDetails?.bank_holder)} · <Trans>Wirtschaftsjahr {year}</Trans></p>
                        </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 md:gap-3">
                        {/* #400: der ganzseitige Drop ist ohne Drag & Drop nur über
                            diesen Kopf-Button erreichbar (mobil der primäre Weg);
                            er startet denselben Intake wie der Drop. */}
                        <input
                            ref={eaHeaderInputRef}
                            type="file"
                            accept={EA_DOCUMENT_ACCEPT.join(',')}
                            className="peer sr-only"
                            aria-label={t`Beleg für die Gesamtansicht auswählen`}
                            data-testid="ea-header-file-input"
                            onChange={(event) => {
                                const pickedFile = event.target.files?.[0];
                                event.target.value = '';
                                if (pickedFile) void intake.start(pickedFile);
                            }}
                        />
                        <button type="button" className="btn btn-primary btn-sm min-h-11"
                                data-testid="ea-header-upload-button"
                                onClick={() => eaHeaderInputRef.current?.click()}>
                            <span className="iconify mdi--upload" aria-hidden="true"/>
                            <Trans>Beleg hochladen</Trans>
                        </button>
                        <label className="flex items-center gap-2 text-sm min-h-11 md:min-h-0">
                            <span><Trans>Jahr</Trans></span>
                            <select className="select select-bordered select-sm min-h-11 md:min-h-0" value={year}
                                onChange={(event) => selectYear(Number(event.target.value))} required>
                                {visibleYears.map((value) => (
                                    <option key={value} value={value}>{value}</option>
                                ))}
                            </select>
                        </label>
                        {/* NAV-08: kein zweiter Einstellungen-Einstieg im Kopf —
                            der Reiter selbst führt dorthin. */}
                        <Link to="/" className="btn btn-ghost btn-sm min-h-11 md:min-h-0"><Trans>Zurück zum Portal</Trans></Link>
                    </div>
                </div>
            </header>

            <div className="max-w-7xl mx-auto px-4 md:px-8 pt-4">
                {/* #155: twelve tabs do not fit 390 px. The strip keeps its native
                    horizontal scroll; both arrows stay mounted while it overflows
                    (only their edge state changes), so the affordance is visible,
                    the strip does not change width and focus survives at an edge. */}
                {/* NAV-07: die Bereichsleiste bleibt beim Scrollen in langen Panels sichtbar. */}
                <div className="flex items-center gap-2 sticky top-0 z-30 bg-base-200 py-2">
                    <button type="button" className={tabArrowClass(isScrollable)}
                        aria-disabled={tabScrollEdges.start ? undefined : true}
                        aria-label={t`Vorherige Bereiche anzeigen`} onClick={() => scrollTabs(-1)}>
                        <span className="iconify mdi--chevron-left text-xl" aria-hidden="true"/>
                    </button>
                    <div ref={tabStripRef} role="tablist" aria-label={t`EA-Bereiche`}
                        onKeyDown={onTabListKeyDown}
                        className="tabs tabs-box ea-tabs bg-base-100 min-w-0 flex-1 overflow-x-auto whitespace-nowrap flex-nowrap">
                        {TABS.map((id) => (
                            <button
                                key={id}
                                id={`ea-tab-${id}`}
                                type="button"
                                role="tab"
                                aria-selected={tab === id}
                                aria-controls={`ea-tabpanel-${id}`}
                                aria-describedby={`ea-tab-desc-${id}`}
                                tabIndex={tab === id ? 0 : -1}
                                className={`tab ${tab === id ? 'tab-active' : ''}`}
                                onClick={() => selectTab(id)}
                            >
                                {tabLabel(id)}
                            </button>
                        ))}
                    </div>
                    {/* NAV-11: Bereichsbeschreibungen nur für Screenreader hinterlegt. */}
                    {TABS.map((id) => (
                        <span key={id} id={`ea-tab-desc-${id}`} className="sr-only">{tabDescription(id)}</span>
                    ))}
                    <button type="button" className={tabArrowClass(isScrollable)}
                        aria-disabled={tabScrollEdges.end ? undefined : true}
                        aria-label={t`Weitere Bereiche anzeigen`} onClick={() => scrollTabs(1)}>
                        <span className="iconify mdi--chevron-right text-xl" aria-hidden="true"/>
                    </button>
                </div>
            </div>

            <div className="max-w-7xl mx-auto px-4 md:px-8 py-4 md:py-6 grid grid-cols-1 lg:grid-cols-5 gap-6">
                {/* #155: names the complementary landmark where the visible
                    “Monate” heading is replaced by the summary row. */}
                <aside aria-label={t`Monate`} className="lg:col-span-1">
                    <div className="rounded-box border border-base-300 bg-base-100 p-4">
                        {/* #155/#167: below `lg` the twelve cards become one collapsible
                            row, so the main content starts inside the first viewport on a
                            phone and in the 768–1023 px tablet band. The list itself is
                            unchanged and stays permanently visible from `lg` up. */}
                        <button
                            type="button"
                            ref={monthToggleRef}
                            className="flex w-full items-center justify-between gap-3 text-left lg:hidden min-h-11"
                            aria-expanded={isMonthListOpen}
                            aria-controls="ea-month-list"
                            onClick={() => setIsMonthListOpen((open) => !open)}
                            data-testid="ea-months-toggle"
                        >
                            <span className="font-semibold uppercase text-sm opacity-70"><Trans>Monate</Trans></span>
                            <span className="flex items-center gap-2 text-sm font-medium">
                                <span>{MONTHS[month - 1]} {year}</span>
                                <span className={isMonthListOpen
                                    ? 'iconify mdi--chevron-down text-xl rotate-180 transition-transform'
                                    : 'iconify mdi--chevron-down text-xl transition-transform'}
                                    aria-hidden="true"/>
                            </span>
                        </button>
                        <h2 className="hidden lg:block font-semibold uppercase text-sm opacity-70"><Trans>Monate</Trans></h2>
                        <div id="ea-month-list" data-testid="ea-month-list"
                            className={isMonthListOpen
                                ? 'mt-3 lg:mt-0'
                                : 'mt-3 lg:mt-0 hidden lg:block'}>
                            <p className="text-xs opacity-60"><Trans>Alle Monate des Jahres sind wählbar; ein Marker kennzeichnet Monate mit Buchungen.</Trans></p>
                            {/* #204: eine nicht interaktive Jahreskarte über den Monatskarten.
                                Sie fasst dieselben `business_amount_cents` des Jahres zusammen und
                                bleibt auch ohne Buchungen mit 0,00 € sichtbar. */}
                            <div className="mt-3 rounded-box border border-base-300 bg-base-100 p-3"
                                data-testid="ea-year-total">
                                <div className="flex items-center justify-between gap-2 font-medium">
                                    <span><Trans>Gesamtjahr {year}</Trans></span>
                                    {yearCount > 0
                                        ? (
                                            <span className="badge badge-primary badge-xs"
                                                data-testid="ea-year-indicator">
                                                {yearCount}
                                            </span>
                                        )
                                        : <span className="text-xs opacity-60"><Trans>leer</Trans></span>}
                                </div>
                                <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
                                    <dt className="opacity-60"><Trans>Saldo</Trans></dt>
                                    <dd className={`text-right font-semibold ${yearBalanceClass}`}
                                        data-testid="ea-year-balance"
                                        data-cents={yearBalance}>
                                        {euroOrLoading(yearBalance)}
                                    </dd>
                                    <dt className="opacity-60"><Trans>Einnahmen</Trans></dt>
                                    <dd className="text-right text-emerald-700"
                                        data-testid="ea-year-income"
                                        data-cents={yearIncome}>
                                        {euroOrLoading(yearIncome)}
                                    </dd>
                                    <dt className="opacity-60"><Trans>Ausgaben betrieblich</Trans></dt>
                                    <dd className="text-right text-rose-700"
                                        data-testid="ea-year-expense"
                                        data-cents={yearExpense}>
                                        {euroOrLoading(yearExpense)}
                                    </dd>
                                </dl>
                                <div className="mt-1 text-xs opacity-60">
                                    <Plural value={yearCount} one="# Buchung" other="# Buchungen" />
                                </div>
                            </div>
                            <div className="mt-3 space-y-2">
                                {monthsWithEntries.length === 0 && (
                                    <p className="text-sm opacity-70"><Trans>Noch keine Buchungen. Legen Sie im Tab Buchungen die erste an.</Trans></p>
                                )}
                                {monthOptions.map((value) => {
                                    const rows = allEntries.filter((entry) => entry.month === value);
                                    const income = rows.filter((entry) => entry.direction === 'income').reduce((sum, entry) => sum + entry.business_amount_cents, 0);
                                    const expense = rows.filter((entry) => entry.direction === 'expense').reduce((sum, entry) => sum + entry.business_amount_cents, 0);
                                    const rowCount = rows.length;
                                    // #182: the card is the month selector on every tab, so it
                                    // always names the month's balance, income and expenses. The
                                    // sign is a colour, never opacity alone (see #177).
                                    const balance = income - expense;
                                    const balanceClass = balance < 0
                                        ? 'text-rose-700'
                                        : (balance > 0 ? 'text-emerald-700' : 'text-base-content');
                                    return (
                                        <button
                                            key={value}
                                            type="button"
                                            className={`w-full text-left rounded-box border p-3 ${month === value ? 'border-primary bg-primary/5' : 'border-base-300'}`}
                                            onClick={() => selectMonth(value)}
                                            data-testid={`ea-month-option-${value}`}
                                            aria-pressed={month === value}
                                        >
                                            <div className="flex items-center justify-between gap-2 font-medium">
                                                <span>{MONTHS[value - 1]} {year}</span>
                                                {rowCount > 0
                                                    ? (
                                                        <span className="badge badge-primary badge-xs"
                                                            data-testid="ea-month-indicator">
                                                            {rowCount}
                                                        </span>
                                                    )
                                                    : <span className="text-xs opacity-60"><Trans>leer</Trans></span>}
                                            </div>
                                            <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
                                                <dt className="opacity-60"><Trans>Saldo</Trans></dt>
                                                <dd className={`text-right font-semibold ${balanceClass}`}
                                                    data-testid={`ea-month-balance-${value}`}
                                                    data-cents={balance}>
                                                    {euroOrLoading(balance)}
                                                </dd>
                                                <dt className="opacity-60"><Trans>Einnahmen</Trans></dt>
                                                <dd className="text-right text-emerald-700"
                                                    data-testid={`ea-month-income-${value}`}
                                                    data-cents={income}>
                                                    {euroOrLoading(income)}
                                                </dd>
                                                <dt className="opacity-60"><Trans>Ausgaben betrieblich</Trans></dt>
                                                <dd className="text-right text-rose-700"
                                                    data-testid={`ea-month-expense-${value}`}
                                                    data-cents={expense}>
                                                    {euroOrLoading(expense)}
                                                </dd>
                                            </dl>
                                            <div className="mt-1 text-xs opacity-60">
                                                <Plural value={rowCount} one="# Buchung" other="# Buchungen" />
                                            </div>
                                        </button>
                                    );
                                })}
                            </div>
                        </div>
                    </div>
                </aside>

                <main aria-label={t`Buchhaltung`} className="lg:col-span-4 space-y-6">
                    <EaFullPageDropOverlay isDragging={fullPageDrop.isDragging}/>
                    {/* #298: Kennzahlen, Kopfzeile, Tabellen und die leere Fläche
                        sind gemeinsam Drop-Ziel; #308 ergänzt die ganze Ansicht
                        über alle Tabs mit dem Fullpage-Overlay. */}
                    <EaBookingDropArea onFile={(file) => { void intake.start(file); }}
                                       disabled={tab !== 'buchungen'}>
                    {/* EUE-002/003: Das Portal verkauft keine Jahres-/Lifetime-Lizenz.
                        Liegt für das gewählte Jahr noch keine gepinnte Regelbasis vor,
                        rechnet das Backend mit den Regeln des letzten eingepflegten
                        Jahres; die Ansicht nennt beide Jahreszahlen. Der Hinweis steht
                        im Hauptbereich, weil er den Inhalt dieses Jahres betrifft (D-10). */}
                    {/* NAV-05: ein Ladefehler der Shell-Daten steht hier mit Retry,
                        statt nur in den Panels darunter aufzutauchen. */}
                    {shellLoadFailed && (
                        <div className="rounded-box border border-error/40 bg-error/10 px-4 py-3 text-sm flex flex-wrap items-center gap-3" role="alert"
                             data-testid="ea-shell-load-error">
                            <span><Trans>Die Buchhaltungsdaten konnten nicht geladen werden. Prüfen Sie Ihre Verbindung und laden Sie die Übersicht erneut.</Trans></span>
                            <button type="button" className="btn btn-outline btn-sm min-h-11" onClick={reloadAll}>
                                <Trans>Erneut laden</Trans>
                            </button>
                        </div>
                    )}
                    {year > lastPinnedYear && (
                        <div className="rounded-box border border-warning/30 bg-warning/10 px-4 py-2 text-sm" role="alert">
                            <Trans>⚠ Die Regeln für {year} sind noch nicht eingepflegt. Es werden derzeit die Berechnungsregeln für {lastPinnedYear} verwendet.</Trans>
                        </div>
                    )}
                    <section className="rounded-box border border-base-300 bg-base-100 p-5">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                            <div>
                                <p className="text-xs uppercase tracking-wide opacity-60"><Trans>Monatsübersicht</Trans></p>
                                <h2 className="text-2xl font-bold">{MONTHS[month - 1]} {year}</h2>
                                <p className="text-sm opacity-70">
                                    <Plural value={monthEntryCount} one="# Buchung im Monat" other="# Buchungen im Monat" />
                                </p>
                            </div>
                            <div className="flex flex-wrap items-center gap-2">
                                <span className="text-sm opacity-70">
                                    <Plural value={documentsForMonth} one="# Beleg" other="# Belege" />
                                </span>
                                <span className="text-sm opacity-70"><Trans>Stunden: {hoursText}</Trans></span>
                                <button type="button" className="btn btn-outline btn-sm min-h-11 md:min-h-0"
                                    onClick={() => setIsMonthInterneAusgabeOpen(true)}>
                                    <Trans>+ Interne Ausgabe</Trans>
                                </button>
                                {signedPdfAvailable && (
                                    <a href={eaExportMonthUrl(year, month, 'signed')}
                                       className="btn btn-outline btn-sm min-h-11 md:min-h-0"
                                       data-testid="ea-export-month-signed"
                                       title={t`Signierten Monatsbericht als PDF herunterladen; ohne signierte Fassung meldet der Server einen Fehler`}>
                                        <Trans>Signiertes PDF herunterladen</Trans>
                                    </a>
                                )}
                                {(!signedPdfAvailable || needsCorrection) && (
                                    <button type="button" className="btn btn-primary btn-sm min-h-11 md:min-h-0"
                                            data-testid="ea-month-sign"
                                            disabled={isOpeningMonthSignature}
                                            aria-busy={isOpeningMonthSignature}
                                            onClick={() => void openMonthSignature(needsCorrection ? 'correction' : 'initial')}>
                                        {needsCorrection
                                            ? <Trans>Berichtigung signieren</Trans>
                                            : <Trans>Monat signieren</Trans>}
                                    </button>
                                )}
                                <button type="button" className="btn btn-outline btn-sm min-h-11 md:min-h-0"
                                        data-testid="ea-export-month-all"
                                        aria-busy={isDownloadingMonthZip}
                                        disabled={isDownloadingMonthZip}
                                        onClick={() => void downloadMonthZip()}
                                        title={t`Monatsbericht und alle Belege als ZIP-Archiv herunterladen`}>
                                    <Trans>Alles als ZIP herunterladen</Trans>
                                </button>
                            </div>
                            {(signedPdfAvailable || needsCorrection) && (
                                <p className="w-full text-sm text-warning-strong" data-testid="ea-month-interne-ausgabe-hint">
                                    <Trans>Eine interne Ausgabe ändert den signierten Monat und macht eine Berichtigung erforderlich.</Trans>
                                </p>
                            )}
                            {isDownloadingMonthZip && (
                                <p className="alert alert-info text-sm mt-3" role="status" data-testid="ea-export-month-all-working">
                                    <span className="loading loading-spinner loading-sm" aria-hidden="true"/>
                                    <Trans>Das Monats-ZIP wird vorbereitet …</Trans>
                                </p>
                            )}
                            {monthZipError && (
                                <p className="alert alert-warning text-sm mt-3" role="alert" data-testid="ea-export-month-all-error">
                                    {monthZipError}
                                </p>
                            )}
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4 mt-5">
                            <div className="rounded-box border border-base-300 p-4">
                                <div className="text-sm opacity-60"><Trans>Einnahmen betrieblich</Trans></div>
                                <div className="text-2xl font-bold text-emerald-700">{euroOrLoading(monthIncome)}</div>
                            </div>
                            <div className="rounded-box border border-base-300 p-4">
                                <div className="text-sm opacity-60"><Trans>Ausgaben betrieblich</Trans></div>
                                <div className="text-2xl font-bold text-rose-700">{euroOrLoading(monthExpense)}</div>
                            </div>
                            <div className="rounded-box border border-base-300 p-4">
                                <div className="text-sm opacity-60"><Trans>Gewinn</Trans></div>
                                <div className={`text-2xl font-bold ${monthProfitClass}`}>{euroOrLoading(monthProfit)}</div>
                            </div>
                            <div className="rounded-box border border-base-300 p-4">
                                <div className="text-sm opacity-60"><Trans>Privatanteil</Trans></div>
                                <div className="text-2xl font-bold">{euroOrLoading(monthPrivate)}</div>
                            </div>
                        </div>

                        <div className="rounded-box border border-base-300 p-4 mt-4">
                            <div className="flex justify-between text-sm font-medium">
                                <span><Trans>Betrieblich</Trans></span>
                                <span><Trans>Privat</Trans></span>
                            </div>
                            <progress className="progress progress-primary w-full mt-2"
                                value={businessTotal} max={Math.max(businessTotal + monthPrivate, 1)}/>
                            <p className="text-sm opacity-70 mt-2">
                                <Trans>Betriebliche Einnahmen {monthIncomeLabel} und Ausgaben {monthExpenseLabel} · Privatanteil {monthPrivateLabel}.</Trans>
                            </p>
                        </div>

                        <footer className="mt-4 pt-3 border-t border-base-300 flex flex-wrap gap-4 text-sm opacity-70">
                            {/* #264: this count comes from the year summary, not
                                from the month-scoped document list, so the label
                                names the year explicitly. */}
                            <span><Trans>Offene Belege im Jahr {year}: {openDocuments}</Trans></span>
                            <span><Trans>Signatur: {signatureStatusText}</Trans></span>
                            {isDirty && <span className="text-warning-strong"><Trans>Änderungen nach Signatur</Trans></span>}
                            {!isSigned && !isDirty && <span className="text-warning-strong"><Trans>Monat nicht signiert</Trans></span>}
                        </footer>
                    </section>

                    {tab === 'buchungen' && (
                        <div role="tabpanel" id="ea-tabpanel-buchungen" aria-labelledby="ea-tab-buchungen" className="space-y-6">
                            <EaEntriesPanel
                                data={scopedEntries}
                                isLoading={entries.isLoading}
                                error={entries.error}
                                onRetry={() => void entries.mutate()}
                                onCreateExpense={() => setEntryDialogDirection('expense')}
                                onCreateIncome={() => setEntryDialogDirection('income')}
                                onCreateLeistungstausch={() => setIsLeistungstauschOpen(true)}
                                onIntakeFile={(file) => { void intake.start(file); }}
                                onCorrect={setCorrectionEntry}
                                scopeLabel={scopeLabel}
                                isYearScope={isYearScope}
                                onScopeChange={toggleYearScope}
                            />
                            <EaOverviewPanel
                                summary={summary.data}
                                settings={settings.data}
                                isLoading={summary.isLoading}
                                error={summary.error}
                                onRetry={() => void summary.mutate()}
                                onPrepareSvBooking={prepareSvBooking}
                            />
                        </div>
                    )}

                    {tab === 'wareneingang' && (
                        <div role="tabpanel" id="ea-tabpanel-wareneingang" aria-labelledby="ea-tab-wareneingang" className="space-y-6">
                            <EaWarehousePanel year={year} month={month}/>
                        </div>
                    )}

                    {tab === 'belege' && (
                        <div role="tabpanel" id="ea-tabpanel-belege" aria-labelledby="ea-tab-belege" className="space-y-6">
                        <EaDocumentsPanel
                            year={year}
                            month={month}
                            visibleDocuments={scopedDocuments}
                            scopeLabel={scopeLabel}
                            isYearScope={isYearScope}
                            onScopeChange={toggleYearScope}
                        />
                        </div>
                    )}

                    {tab === 'anlagen' && (
                        <div role="tabpanel" id="ea-tabpanel-anlagen" aria-labelledby="ea-tab-anlagen" className="space-y-6">
                            <div className="rounded-box border border-base-300 bg-base-100 p-5">
                                <p className="opacity-70">
                                    <Trans>Betriebliche Anlagen ab 50 % Betriebsanteil; bei genau 50 % kann das Gut in beiden Verzeichnissen geführt werden. Die AfA wird je Jahr direkt gebucht; Nutzungseinlagen haben eine eigene Ansicht.</Trans>
                                </p>
                                <button type="button" className="btn btn-outline btn-sm mt-3"
                                        data-testid="ea-pdf-assets-business"
                                        aria-busy={assetsDownloadScope === 'business'}
                                        disabled={assetsDownloadScope !== null}
                                        onClick={() => void downloadAssetsPdf('business')}>
                                    <Trans>Anlagenverzeichnis als PDF</Trans>
                                </button>
                                {assetsDownloadScope === 'business' && (
                                    <p className="alert alert-info text-sm mt-2" role="status">
                                        <Trans>Das Anlagenverzeichnis wird vorbereitet …</Trans>
                                    </p>
                                )}
                                {assetsDownloadError?.scope === 'business' && (
                                    <p className="alert alert-warning text-sm mt-2" role="alert"
                                       data-testid="ea-pdf-assets-error">{assetsDownloadError.message}</p>
                                )}
                            </div>
                            <EaAssetsPanel
                                key={`business-${assetDraft?.version ?? 0}`}
                                year={year}
                                scope="business"
                                prefill={assetDraft?.scope === 'business' ? assetDraft.payload : undefined}
                                intakeFile={assetDraft?.scope === 'business' ? assetDraft.intakeFile : undefined}
                                onIntakeConsumed={() => setAssetDraft(null)}
                                onDraftHandled={() => setAssetDraft(null)}
                                onSwitchScope={switchAssetScope}
                            />
                            <EaAssetGroupsPanel scope="business"/>
                        </div>
                    )}

                    {tab === 'nutzungseinlagen' && (
                        <div role="tabpanel" id="ea-tabpanel-nutzungseinlagen" aria-labelledby="ea-tab-nutzungseinlagen" className="space-y-6">
                            <div className="rounded-box border border-base-300 bg-base-100 p-5">
                                <button type="button" className="btn btn-outline btn-sm"
                                        data-testid="ea-pdf-assets-nutzungseinlage"
                                        aria-busy={assetsDownloadScope === 'nutzungseinlage'}
                                        disabled={assetsDownloadScope !== null}
                                        onClick={() => void downloadAssetsPdf('nutzungseinlage')}>
                                    <Trans>Nutzungseinlagen als PDF</Trans>
                                </button>
                                {assetsDownloadScope === 'nutzungseinlage' && (
                                    <p className="alert alert-info text-sm mt-2" role="status">
                                        <Trans>Die Nutzungseinlagen werden vorbereitet …</Trans>
                                    </p>
                                )}
                                {assetsDownloadError?.scope === 'nutzungseinlage' && (
                                    <p className="alert alert-warning text-sm mt-2" role="alert"
                                       data-testid="ea-pdf-assets-error">{assetsDownloadError.message}</p>
                                )}
                            </div>
                            <EaAssetsPanel
                                key={`nutzungseinlage-${assetDraft?.version ?? 0}`}
                                year={year}
                                scope="nutzungseinlage"
                                prefill={assetDraft?.scope === 'nutzungseinlage' ? assetDraft.payload : undefined}
                                intakeFile={assetDraft?.scope === 'nutzungseinlage' ? assetDraft.intakeFile : undefined}
                                onIntakeConsumed={() => setAssetDraft(null)}
                                onDraftHandled={() => setAssetDraft(null)}
                                onSwitchScope={switchAssetScope}
                            />
                            <EaAssetGroupsPanel scope="nutzungseinlage"/>
                        </div>
                    )}

                    {tab === 'monat' && (
                        <div role="tabpanel" id="ea-tabpanel-monat" aria-labelledby="ea-tab-monat" className="space-y-6">
                            <EaMonthPanel year={year} month={month} onMonthChange={selectMonth}
                                          signCorrectionDisabled={isOpeningMonthSignature}
                                          onSignCorrection={() => void openMonthSignature('correction')}/>
                            <EaHoursPanel year={year} month={month}/>
                        </div>
                    )}

                    {tab === 'auswertungen' && (
                        <div role="tabpanel" id="ea-tabpanel-auswertungen" aria-labelledby="ea-tab-auswertungen" className="space-y-6">
                            <EaAnalyticsPanel year={year}/>
                            <EaAnalyticsMatricesPanel year={year}/>
                            <EaProjectAnalyticsPanel year={year}/>
                        </div>
                    )}

                    {tab === 'reisen' && (
                        <div role="tabpanel" id="ea-tabpanel-reisen" aria-labelledby="ea-tab-reisen" className="space-y-6">
                        <EaTravelPanel reference={reference.data} year={year} month={month}
                                       intakeFile={intakeTravelFile?.file}
                                       intakeVersion={intakeTravelFile?.version}/>
                        </div>
                    )}

                    {tab === 'steuer' && (
                        <div role="tabpanel" id="ea-tabpanel-steuer" aria-labelledby="ea-tab-steuer" className="space-y-6">
                            <EaIncomeTaxPanel
                                key={year}
                                year={year}
                                month={month}
                                defaultProfitCents={summary.data?.profit_cents ?? 0}
                                e1ByCode={monthData.data?.e1_by_code}
                            />
                            <div className="flex flex-wrap items-center justify-between gap-3 rounded-box border border-base-300 bg-base-100 p-4">
                                <div>
                                    <h3 className="font-semibold"><Trans>Werte für FinanzOnline</Trans></h3>
                                    <p className="text-sm opacity-70">
                                        <Trans>Übertragungshilfe für die manuelle Eintragung – als eigener Dialog mit eigener Adresse.</Trans>
                                    </p>
                                </div>
                                <button type="button" className="btn btn-outline" onClick={openAusfuellhilfe}>
                                    <Trans>Übertragungshilfe öffnen</Trans>
                                </button>
                            </div>
                        </div>
                    )}

                    {/* #254: a cockpit month change remounts the panel so its
                        editable month select starts from the new value. */}
                    {tab === 'ust' && (
                        <div role="tabpanel" id="ea-tabpanel-ust" aria-labelledby="ea-tab-ust" className="space-y-6">
                        <EaVatPanel key={`${year}-${month}`} year={year} month={month}/>
                        </div>
                    )}

                    {tab === 'signatur' && (
                        <div role="tabpanel" id="ea-tabpanel-signatur" aria-labelledby="ea-tab-signatur">
                        <EaSignaturePanel
                            year={year}
                            month={month}
                            onOpenReceipts={() => selectTab('belege')}
                            onOpenMonth={() => selectTab('monat')}
                        />
                        </div>
                    )}

                    {tab === 'einstellungen' && (
                        <div role="tabpanel" id="ea-tabpanel-einstellungen" aria-labelledby="ea-tab-einstellungen" className="space-y-6">
                            <CompanyCard billing={billingDetails}/>
                            <EaSettingsForm
                                key={`${String(settings.data?.default_business_share)}-${String(settings.data?.sv_mode)}-${String(settings.data?.kleinunternehmer)}`}
                                settings={settings.data}
                                lastPinnedYear={lastPinnedYear}
                                onSaved={reloadAll}
                            />
                            <EaKindsSettingsPanel
                                lastPinnedYear={lastPinnedYear}
                                onKindsSaved={() => void reference.mutate()}
                            />
                            <EaReferencePanel
                                reference={reference.data}
                                isLoading={reference.isLoading}
                                error={reference.error}
                                onRetry={() => void reference.mutate()}
                            />
                        </div>
                    )}
                    </EaBookingDropArea>

                    {intakePreview !== null && (
                        <EaDocumentIntakePreviewDialog
                            payload={intakePreview}
                            onClose={() => setIntakePreview(null)}
                            onTarget={openIntakeTarget}
                            onSignature={uploadIntakeSignature}
                            onUploadSignedMonthly={uploadIntakeSignedMonthly}
                            onTravel={openIntakeTravel}
                            onAsset={openIntakeAsset}
                            signedDocumentName={signedIntakeDocument?.original_name ?? null}
                        />
                    )}
                    {entryDialogDirection !== null && (
                        <EaEntryDialog
                            year={year}
                            month={month}
                            direction={entryDialogDirection}
                            entries={allEntries}
                            reference={reference.data}
                            draft={entryDraft ?? undefined}
                            defaultBusinessShare={settings.data?.default_business_share}
                            onClose={closeEntryDialog}
                            onCreated={reloadAll}
                        />
                    )}
                    {isLeistungstauschOpen && (
                        <EaLeistungstauschDialog
                            year={year}
                            month={month}
                            entries={allEntries}
                            reference={reference.data}
                            onClose={() => setIsLeistungstauschOpen(false)}
                            onCreated={reloadAll}
                        />
                    )}
                    {correctionEntry !== null && (
                        <EaCorrectionDialog
                            entry={correctionEntry}
                            entries={allEntries}
                            onClose={() => setCorrectionEntry(null)}
                            onCreated={reloadAll}
                        />
                    )}
                    {isMonthInterneAusgabeOpen && (
                        <EaInterneAusgabeDialog
                            year={year}
                            month={month}
                            onClose={() => setIsMonthInterneAusgabeOpen(false)}
                            onCreated={reloadAll}
                        />
                    )}
                    {monthSignatureMode !== null && (
                        <EaMonthlySignatureUploadDialog
                            year={year}
                            month={month}
                            mode={monthSignatureMode}
                            documentId={correctionDocumentId}
                            preparationError={correctionPreparationError}
                            onClose={() => setMonthSignatureMode(null)}
                            onRevalidated={reloadAll}
                        />
                    )}
                    {ausfuellhilfeOpen && (
                        <EaAusfuellhilfeDialog year={year} onClose={closeAusfuellhilfe}/>
                    )}
                </main>
            </div>
        </div>
    );
}
