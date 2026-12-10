import useSWR, {mutate as globalMutate} from 'swr';
import {apiMutate, apiUpload, fetcher} from '../api';
import type {EaClosedMonth} from './eaDefaultMonth';

/**
 * EAR · API-Vertrag der Buchhaltung.
 *
 * Alle Geldwerte sind ganzzahlige Cent (`*_cents`), Anteile ganze Prozent in
 * 5-%-Schritten, Sätze Basispunkte (1/10000). Die Umrechnung in Euro passiert
 * erst in der Anzeige; im State bleibt jeder Betrag eine ganze Zahl.
 */
export interface EaKind {
    type: string;
    e1a: string | null;
    share_percent: number | null;
    /**
     * Vorgabe-Nutzungsdauer in Jahren (2–99). Der Server setzt sie nur für
     * Ausgaben-Arten mit einer AfA-Kennzahl (9130/9134/9135/9500); `null`
     * heißt „keine Vorgabe". Optional, weil ältere Caches sie nicht liefern.
     */
    default_life_years?: number | null;
}

/** #81: editable per-brand kind lists; direction is implicit in the list key. */
export interface EaKindLists {
    expense: EaKind[];
    income: EaKind[];
}

export function useEaKinds() {
    return useSWR<EaKindLists>('/api/management/ea/kinds', fetcher, SWR_OPTIONS);
}

export function saveEaKinds(payload: EaKindLists): Promise<EaKindLists> {
    return apiMutate<EaKindLists>('/api/management/ea/kinds', 'PUT', payload);
}

export interface EaTravelRate {
    country: string;
    day_cents: number;
    night_cents: number;
}

export interface EaTaxStage {
    from_cents: number;
    to_cents: number | null;
    rate_per_10000: number;
}

export interface EaReference {
    business_year: number;
    units: {money: string; time: string; share: string; rate: string};
    expense_kinds: EaKind[];
    income_kinds: EaKind[];
    vat_kinds: string[];
    vehicle_types: {name: string; category: string}[];
    payment_methods: {kind: string; opening_balance_cents: number | null}[];
    projects: string[];
    /** EUE-006: echte, brand-scope Projekt-IDs für die Buchung. */
    ea_projects?: {id: number; name: string}[];
    /** EUE-029: Verwendungszähler je Art und Richtung aus den Journalen. */
    usage_counts?: {expense: Record<string, number>; income: Record<string, number>};
    travel: {
        countries: EaTravelRate[];
        domestic: {day_cents: number; night_cents: number};
    };
    holidays: {date: string; name: string}[];
    income_tax: {
        stages: EaTaxStage[];
        tax_free_threshold_cents: number;
        basic_allowance: {limit_cents: number; rate_per_10000: number; maximum_cents: number};
    };
    social_insurance: {
        amounts_cents: Record<string, number>;
        rates_per_10000: Record<string, number>;
    };
    /** EUE-051: GWG-Grenze aus dem gepinnten Katalog (optional für ältere Caches). */
    assets?: {gwg_limit_cents: number};
}

/** One row of the monthly social-insurance overview. All amounts are cents. */
export interface EaSvMonthly {
    month: number;
    kv_cents: number;
    pv_cents: number;
    svs_cents: number;
    uv_cents: number;
}

/** A labelled "weitere Versicherungen" block with its monthly amount in cents. */
export interface EaInsuranceBlock {
    label: string;
    monthly_cents: number;
}

/** AfA card: booked business depreciation, private share and remaining book value. */
export interface EaAfaCard {
    booking_cents: number;
    private_cents: number;
    residual_cents: number;
}

/** One customer/project profitability row of the annual overview. */
export interface EaByCustomer {
    customer: string;
    project: string;
    revenue_cents: number;
    cost_cents: number;
    margin_cents: number;
}

export interface EaSvReminder {
    target_per_quarter_cents: number;
    quarters: Array<{quarter: number; booked_cents: number; done: boolean; status?: 'done' | 'missing'}>;
    open_quarters: number[];
    message: string | null;
    /** #179: Vorlage für den normalen Buchungsdialog; bucht nichts von selbst. */
    prepared_booking?: EaSvPreparedBooking | null;
}

/**
 * #179: Die Werte des vorbereiteten SV-Buchungsentwurfs. `amount_cents` ist der
 * offene Rest des Quartals: die jahresabhängige SV-Berechnung (April–Juni)
 * minus der bereits gebuchten KZ-9225-Beträge desselben Quartals, mindestens 0
 * (#186). Der Wert bleibt im Dialog änderbar; gespeichert wird erst über den
 * normalen Buchungspfad.
 */
export interface EaSvPreparedBooking {
    quarter: number;
    year: number;
    month: number;
    direction: 'expense';
    kz: string;
    amount_cents: number;
    business_share: number;
}

export interface EaSummary {
    year: number;
    entry_count: number;
    asset_count: number;
    income_cents: number;
    expense_cents: number;
    afa_cents: number;
    profit_cents: number;
    /** Additive fields from the completed EAR summary contract; optional so older payloads stay renderable. */
    sv_monthly?: EaSvMonthly[];
    /** Portal #58: nicht blockierende Erinnerung an die 9225-Buchung. */
    sv_reminder?: EaSvReminder;
    insurance_blocks?: EaInsuranceBlock[];
    afa_card?: EaAfaCard;
    /** #372: Summe der automatischen 31.12.-Nutzungseinlagen — nicht AfA. */
    nutzungseinlage_cents?: number;
    by_customer?: EaByCustomer[];
    open_documents?: number;
    signature_status?: string;
}

export interface EaEntry {
    id: number;
    year: number;
    month: number;
    /** #80: exact booking day inside the month. */
    day?: number | null;
    direction: 'income' | 'expense';
    kind_type: string;
    e1a_code: string | null;
    business_share: number;
    amount_cents: number;
    business_amount_cents: number;
    vat_kind: string | null;
    payment_method: string | null;
    project: string | null;
    customer: string | null;
    receipt_no: string | null;
    /** #172: the owner's own reference next to the system receipt number. */
    own_receipt_no?: string | null;
    /** Stable source identity; `invoice:<number>` (legacy) or `invoice-preparation:<id>` (#384 paid preparations) marks an invoice takeover. */
    external_id?: string | null;
    /** Server-derived: only taken-over invoices support a contextual correction. */
    correctable?: boolean;
    /** EUE-036: the journal checks flag a missing category/description. */
    category?: string | null;
    description?: string | null;
    note: string | null;
    checks?: {code: string; ok: boolean; message: string; hint: string}[];
}

export interface EaEntriesResponse {
    entries: EaEntry[];
    totals: {income_cents: number; expense_cents: number};
}

export interface EaPlanYear {
    year: number;
    method: string;
    depreciation_cents: number;
    book_value_cents: number;
    private_use_percent: number;
    private_use_cents: number;
    business_use_cents: number;
    status: string;
    /** #34: present once the year-end booking created a journal entry. */
    ea_entry_id?: number | null;
    booked_at?: string | null;
    /** D-85: directory this year row belongs to. Optional for legacy caches. */
    scope?: 'business' | 'nutzungseinlage';
    /** D-85: set when this row was created by the idempotent year carry-over. */
    carry_over_from_year?: number | null;
    /** D-85: documentation-only voucher of a Nutzungseinlage's theoretical AfA. */
    nutzungseinlage_beleg_no?: string | null;
    /** Whole cents of the theoretical depreciation before the usage share. */
    theoretical_depreciation_cents?: number | null;
    /** Whole percent (not basis points) of business usage for that year. */
    usage_percent?: number | null;
    /** Whole cents documented by the Nutzungseinlage voucher. */
    nutzungseinlage_beleg_cents?: number | null;
    nutzungseinlage_beleg_created_at?: string | null;
}

/** D-85: a Nutzungseinlage's documentation voucher; never a journal entry. */
export interface EaNutzungseinlageBeleg {
    year: number;
    nutzungseinlage_beleg_no: string | null;
    theoretical_depreciation_cents: number | null;
    usage_percent: number | null;
    nutzungseinlage_beleg_cents: number | null;
    nutzungseinlage_beleg_created_at: string | null;
}

/** D-85: receipt metadata attached to an asset master. No storage path is ever sent. */
export interface EaAssetDocument {
    id: number;
    receipt_no: string | null;
    original_name: string;
    sha256: string;
}

/** D-128 (#151): Wirtschaftsgutart am Anlagegut. */
export type EaAssetKind = 'movable' | 'building' | 'land';

export interface EaAsset {
    id: number;
    name: string;
    /** #211/#384: schreibgeschützte Belegnummer `ANG-<Jahr>-<NNNN>`; `null` bis zur Abschlussvorbereitung des Kaufjahrs. */
    invoice_no: string | null;
    /** #211: optionale Rechnungsnummer des Lieferanten (Freitext). */
    supplier_invoice_no?: string | null;
    supplier: string;
    purchase_date: string;
    cost_cents: number;
    /** `null` nur bei Grund und Boden (D-128). */
    useful_life_years: number | null;
    /** D-128: `movable` ist der Altbestand; Gebäude und Land sind Sonderfälle. */
    asset_kind?: EaAssetKind;
    /** D-128: 250 = 2,5 %, 150 = 1,5 % pro Jahr; nur bei Gebäuden. */
    building_rate_per_10000?: 150 | 250 | null;
    business_share: number;
    /** #394/M1: effektiver Anteil (Gruppenanteil bei Mitgliedern); fehlt in Alt-Payloads. */
    effective_business_share?: number;
    /** Wire format of `DepreciationCalculator::METHOD_*`; the UI renders German labels. */
    method: 'linear' | 'degressive';
    degressive_rate: number | null;
    status: string;
    /** #348: `disposed` kennzeichnet ein ausgeschiedenes Gut; der Stichtag bleibt im Bestand. */
    disposed_on?: string | null;
    /** #348: Verkaufserlös in ganzen Cent, nie als Euro-Float. */
    disposal_proceeds_cents?: number | null;
    /** #348: serverseitig aus Monatssperre und gebuchten Jahren abgeleitet. */
    disposal_can_undo?: boolean;
    years: EaPlanYear[];
    /** D-131/#289: server-derived directory; 50 % may live in either one. */
    scope?: 'business' | 'nutzungseinlage';
    /** D-85: receipts belong to the master and are never duplicated per year. */
    documents?: EaAssetDocument[];
    /** #57: billing group; `null` means the asset is billed individually. */
    ea_asset_group_id?: number | null;
    /** #34 P5.4: Nutzungseinlage/mixed-use investment shown in its own view. */
    is_nutzungseinlage?: boolean;
    category?: string | null;
    /** #34 P5.3: a permanent switch to linear is recorded here. */
    switched_to_linear_at?: string | null;
    switch_reason?: string | null;
    /** DEG-006/007/008: Ausschlussmerkmale der degressiven AfA. */
    is_used?: boolean;
    is_immaterial?: boolean;
    immaterial_exception?: string | null;
    special_depreciation?: boolean;
    is_electric_vehicle?: boolean;
    /** EUE-053/058: nicht blockierende Hinweise aus dem gepinnten Regeltext. */
    warnings?: {code: string; text: string}[];
    /** EUE-055: automatische Entnahme-Buchung bei Anschaffung. */
    entnahme?: {done: boolean; entry_id: number | null; amount_cents: number | null};
    /** DEG-013: empfohlener Wechsel, serverseitig aus dem AfA-Plan abgeleitet. */
    switch_hint?: {
        year: number;
        linear_cents: number;
        degressive_cents: number;
        advantage_cents: number;
    } | null;
}

/**
 * #57/D-130: one group is one billing unit. Business groups (> 50 %) produce a
 * single Entnahme, Nutzungseinlage groups a single documentation voucher per year. Receipts stay
 * on the individual assets.
 */
export interface EaAssetGroup {
    id: number;
    name: string;
    business_share: number;
    scope: 'business' | 'nutzungseinlage';
    asset_ids: number[];
    assets: Array<{id: number; name: string; invoice_no: string | null; cost_cents: number}>;
    years: Array<{
        year: number;
        nutzungseinlage_beleg_no: string | null;
        nutzungseinlage_beleg_cents: number | null;
        usage_percent: number | null;
    }>;
    /** #59: receipts merged into this single billing unit. Optional for older payloads. */
    document_ids?: number[];
    /** #59: enriched receipts used to derive display names. Optional for older payloads. */
    documents?: Array<{
        id: number;
        receipt_no: string | null;
        original_name: string | null;
    }>;
}

export interface EaAssetGroupPayload {
    name: string;
    business_share: number;
}

/** #34 P5.2: AfA category suggested from the pinned reference catalogue. */
export interface EaSuggestedCategory {
    type: string;
    e1a: string | null;
    share_percent: number | null;
}

export interface EaAssetComparison {
    linear: {year: number; method: string; depreciation_cents: number; book_value_cents: number}[];
    degressive: {year: number; method: string; depreciation_cents: number; book_value_cents: number}[];
    /** #34 P5.2: first acquisition year side by side, amounts already in cents. */
    first_year: {
        linear_cents: number;
        degressive_cents: number;
        linear_business_cents: number;
        degressive_business_cents: number;
    };
    suggested_category: EaSuggestedCategory;
    switch_recommended_year: number | null;
    switch_advantage_cents: number;
}

/** #34 P5.2: a new asset is created from the confirmed category suggestion. */
export interface EaCreateAssetPayload {
    name: string;
    /** #211: wird vom Server vergeben; der Client sendet keine Belegnummer. */
    invoice_no?: string;
    /** #211: optionale Lieferanten-Rechnungsnummer. */
    supplier_invoice_no?: string | null;
    supplier: string;
    purchase_date: string;
    cost_cents: number;
    /** D-128: `null` nur für Grund und Boden. */
    useful_life_years: number | null;
    /** D-128: fehlt der Wert, bleibt ein bestehendes Gut bei seiner Art. */
    asset_kind?: EaAssetKind;
    /** D-128: 250 = 2,5 %, 150 = 1,5 % pro Jahr; nur bei Gebäuden. */
    building_rate_per_10000?: number | null;
    business_share: number;
    method: 'linear' | 'degressive';
    degressive_rate: number | null;
    /** D-128: Grund und Boden hat keine AfA-Kategorie (`null`). */
    category: string | null;
    is_nutzungseinlage: boolean;
    /**
     * D-131/#289: only sent for a business share of exactly 50 %. For every
     * other share the server derives the directory from the share.
     */
    scope?: 'business' | 'nutzungseinlage';
}

export function createEaAsset(payload: EaCreateAssetPayload): Promise<{asset: EaAsset}> {
    return apiMutate('/api/management/ea/assets', 'POST', payload);
}

/** #84: correct an unbooked asset; booked years stay immutable (422). */
export function updateEaAsset(id: number, payload: EaCreateAssetPayload): Promise<{asset: EaAsset}> {
    return apiMutate(`/api/management/ea/assets/${id}`, 'PUT', payload);
}

export async function deleteEaAsset(id: number): Promise<void> {
    await apiMutate(`/api/management/ea/assets/${id}`, 'DELETE');
}

/** #113: eine geplante Anteilsänderung je Anlagegut; ganze Prozent, 5-%-Schritte. */
export interface EaShareSimulationChange {
    id: number;
    business_share: number;
}

/** #113: eine Zeile der read-only Vorschau; alle Beträge ganze Cent. */
export interface EaShareSimulationRow {
    id: number;
    current_business_share: number;
    simulated_business_share: number;
    current_business_use_cents: number;
    simulated_business_use_cents: number;
    afa_delta_cents: number;
    /** EUE-055: automatische Entnahme vor/nach der Änderung (0 = keine). */
    current_entnahme_cents: number;
    simulated_entnahme_cents: number;
    /** Buchungsjahr der automatischen Entnahme (= Anschaffungsjahr). */
    entnahme_year: number;
    /** #376: keine Zeile im gewählten Jahr; sie wird erst beim Übernehmen angelegt. */
    missing_year?: boolean;
    /**
     * #372: automatische Nutzungseinlage, getrennt von der AfA. Simulierter
     * und bisheriger Betrag sowie die Differenz, alle in ganzen Cent; 0 bei
     * einem betrieblichen Gut ohne Nutzungseinlage.
     */
    nutzungseinlage_cents?: number;
    nutzungseinlage_previous_cents?: number;
    nutzungseinlage_delta_cents?: number;
    /** Buchungsmonat der automatischen Nutzungseinlage (31.12.). */
    booking_month?: number;
    /** Belegnummer der Nutzungseinlage, falls im Plan vorhanden. */
    nutzungseinlage_beleg_no?: string | null;
}

/**
 * #113: Vorschau einer Anteilsänderung — der Endpunkt schreibt nichts. Er
 * liefert die Jahres-AfA und den Gesamtgewinn vor/nach der Änderung sowie die
 * Wirkung je Anlagegut; gespeichert wird erst über `updateEaAsset`.
 */
export interface EaShareSimulation {
    year: number;
    current_afa_cents: number;
    simulated_afa_cents: number;
    current_profit_cents: number;
    simulated_profit_cents: number;
    profit_delta_cents: number;
    /** Wirkung auf die automatische Entnahme im gewählten Jahr. */
    entnahme_delta_cents: number;
    assets: EaShareSimulationRow[];
}

export function simulateEaAssetShares(
    year: number,
    changes: EaShareSimulationChange[],
): Promise<EaShareSimulation> {
    return apiMutate('/api/management/ea/assets/share-simulation', 'POST', {year, changes});
}

export interface EaSettings {
    business_year: number;
    default_business_share: number;
    sv_mode: string;
    kleinunternehmer: boolean;
}

/**
 * `GET /ea/years` — Regelbasis, Buchungsjahre und Jahre mit Buchungen.
 * `pinned_years` sind die Jahre mit eingepflegten Regeln (2024/2025 dienen nur
 * Vorjahresvergleichen); buchbar sind ausschließlich `bookable_years`
 * (Buchungsjahre ab 2026, heute `[2026]`). `last_pinned_year` ist das jüngste
 * eingepflegte Jahr; das Backend rechnet jedes buchbare Jahr damit, auch wenn
 * es dafür noch keine eigenen Regeln gibt. Es gibt keine Warnliste und kein
 * `supported` mehr.
 */
export interface EaYearsResponse {
    pinned_years: number[];
    /** Jahre, für die gebucht werden darf; 2024/2025 sind nur Regelbasis. */
    bookable_years: number[];
    last_pinned_year: number;
    default_year: number;
    /** Jahre mit mindestens einer Buchung im aktuellen Brand. */
    active_years: number[];
    /**
     * #430: abgeschlossene Monate des Brands (`report.status === 'closed'`
     * mit `closed_at`). Optional, damit ältere Payloads/Caches ohne das
     * Feld weiterhin darstellbar bleiben — das Cockpit fällt dann auf die
     * bisherige Standardmonat-Logik zurück.
     */
    closed_months?: EaClosedMonth[];
}

/** `GET /ea/month` — a line's type E/A/WEB/FR. */
export interface EaMonthLine {
    type: 'E' | 'A' | 'WEB' | 'FR';
    day: number | null;
    description: string;
    amount_cents: number;
    business_amount_cents: number;
    vat_kind: string | null;
    receipt_no: string | null;
    warnings: string[];
    hints: string[];
}

export interface EaMonthCheck {
    code: string;
    ok: boolean;
    message: string;
    hint: string;
}

export interface EaMonthTotals {
    income_cents: number;
    expense_cents: number;
    /**
     * #253: der Journal-Ausgabenbetrag einschließlich AfA — dieselbe Quelle wie
     * die BA-ART-Prüfung. `expense_cents` bleibt die A-Summe ohne AV-Buchungen.
     * Optional, damit ältere SWR-Caches weiterhin darstellbar bleiben.
     */
    journal_expense_cents?: number;
    warehouse_cents: number;
    vat_cents: number;
    hours_minutes: number;
}

/** Aggregated business amounts for one E1A/E1B code (additive contract shape). */
export interface EaE1CodeAmounts {
    income_cents: number;
    expense_cents: number;
}

/**
 * The month endpoint delivers `{E1A: {code: {income_cents, expense_cents}},
 * E1B: {...}}`. A flat `{code: {income_cents, expense_cents}}` map and the
 * legacy grouped nets (`{E1A: {code: cents}}`) are accepted as well, so an
 * older SWR cache still renders. All shapes are normalised by `e1ByCodeRows`.
 */
export type EaE1ByCode = Record<string, EaE1CodeAmounts | Record<string, EaE1CodeAmounts | number>>;

/** One normalised row of the E1A/E1B per-code table. */
export interface EaE1DisplayRow {
    /** Plain Kennzahl without the group prefix (e.g. `9040`). */
    code: string;
    group: 'E1A' | 'E1B';
    income_cents: number | null;
    expense_cents: number | null;
    /** `income_cents - expense_cents`; for legacy nets the delivered net itself. */
    saldo_cents: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

const isCodeAmounts = (value: unknown): value is EaE1CodeAmounts =>
    isRecord(value)
    && (typeof value.income_cents === 'number' || typeof value.expense_cents === 'number');

/** Keeps the group in its own field and strips an encoded `E1B` prefix from the code. */
const groupAndCode = (key: string): {group: 'E1A' | 'E1B'; code: string} => {
    const value = key.trim();

    return /^E1B\b/i.test(value)
        ? {group: 'E1B', code: value.replace(/^E1B\s*/i, '')}
        : {group: 'E1A', code: value};
};

/** Flattens every E1A/E1B delivery shape into rows without recalculating anything. */
export function e1ByCodeRows(source: EaE1ByCode | undefined): EaE1DisplayRow[] {
    if (!source) return [];
    const rows: EaE1DisplayRow[] = [];

    for (const [key, value] of Object.entries(source)) {
        if (!isRecord(value)) continue;

        // Flat additive shape, e.g. a single code supplied by a mock or cache.
        if (isCodeAmounts(value)) {
            const {group, code} = groupAndCode(key);
            const income = typeof value.income_cents === 'number' ? value.income_cents : 0;
            const expense = typeof value.expense_cents === 'number' ? value.expense_cents : 0;
            rows.push({code, group, income_cents: income, expense_cents: expense, saldo_cents: income - expense});

            continue;
        }

        const group: 'E1A' | 'E1B' = key.trim().toUpperCase() === 'E1B' ? 'E1B' : 'E1A';

        for (const [rawCode, entry] of Object.entries(value)) {
            const {code} = groupAndCode(rawCode);

            // #240: decided per entry. A malformed neighbour (string, null) is
            // skipped without dropping the valid codes of the same group.
            if (isCodeAmounts(entry)) {
                const income = typeof entry.income_cents === 'number' ? entry.income_cents : 0;
                const expense = typeof entry.expense_cents === 'number' ? entry.expense_cents : 0;
                rows.push({code, group, income_cents: income, expense_cents: expense, saldo_cents: income - expense});

                continue;
            }

            if (typeof entry === 'number') {
                rows.push({code, group, income_cents: null, expense_cents: null, saldo_cents: entry});
            }
        }
    }

    return rows;
}

export interface EaMonthData {
    year: number;
    month: number;
    lines: EaMonthLine[];
    totals: EaMonthTotals;
    checks: EaMonthCheck[];
    social_insurance: {amounts_cents: Record<string, number>; rates_per_10000: Record<string, number>};
    income_tax: {profit_cents: number; tax_cents: number};
    /**
     * D-136: `status` bleibt `open`, sobald der Monat nach der Signatur geändert
     * wurde; `dirty` markiert diesen Fall, `closed_at` ist dann null. Optional,
     * damit ältere SWR-Caches weiterhin darstellbar bleiben.
     */
    report: {status: string; dirty?: boolean; closed_at: string | null};
    signature: {
        status: string;
        provider: string | null;
        is_test: boolean;
        signed_pdf?: boolean;
        /**
         * D-136: `initial` ohne gespeicherte signierte Fassung, `correction`
         * für einen dirty Monat mit historisch signierter PDF. Optional für
         * ältere Caches.
         */
        required?: 'initial' | 'correction' | null;
    };
    /**
     * D-124/D-118: Vorbedingungen des Monatsabschlusses. `allowed` ist false,
     * solange die signierte Monatsfassung fehlt oder eine Prüfung
     * fehlschlägt; `blockers` nennt je Grund einen Code und den deutschen Satz.
     */
    close?: {allowed: boolean; blockers: {code: string; message: string}[]};
    /** Keyed by E1A/E1B code (e.g. `9040`, `E1B 9460`); optional for older payloads. */
    e1_by_code?: EaE1ByCode;
    /** EUE-124: die acht USt-Kennzahlen des Monats. */
    vat?: {kennzahlen: Record<string, number | null>; zahllast_cents: number | null; empty: boolean};
    /** EUE-116: Kopfhinweis (💡 … OFF) aus `JournalRules::headerHint()`. */
    hint?: string;
}

/**
 * #59: one enriched row of the `ea_asset_documents` pivot. A position is the
 * asset created from one part of a split receipt; the pivot row carries the
 * display label and the ordinal within the receipt.
 */
export interface EaDocumentPosition {
    id: number;
    asset_id: number;
    asset_name: string;
    /** #397: billing group of the asset (null = billed individually). */
    asset_group_id?: number | null;
    label: string | null;
    amount_cents: number | null;
    ordinal: number | null;
}

/** `GET/POST /ea/documents` — metadata; the storage path never leaves the server. */
export interface EaDocument {
    id: number;
    year: number;
    month: number | null;
    receipt_no: string | null;
    original_name: string;
    mime_type: string | null;
    size_bytes: number;
    status: string;
    /** SHA-256 of our original PDF — the anchor of the content binding. */
    sha256: string;
    signed_at: string | null;
    signed_sha256: string | null;
    signed_storage_path: string | null;
    signed_size_bytes: number | null;
    /** Journal bookings linked to this receipt. Always delivered by the backend. */
    linked_entry_ids: number[];
    /** #172: own reference numbers of the linked bookings, read-only projection. */
    linked_own_receipt_nos?: string[];
    /** #59: receipt total when known, and the split/merge distribution around it. */
    total_cents: number | null;
    allocated_cents: number;
    remaining_cents: number | null;
    /**
     * #260: sum of the booking amounts that point at this receipt
     * (`receipt_no` match). Read-only display fallback while `total_cents` is
     * null; the persisted total and therefore the split cap stay unchanged.
     */
    linked_total_cents?: number;
    /** #59: one row per independently billed asset split from this receipt. */
    positions: EaDocumentPosition[];
    /** #183: the stored, brand-scoped OCR analysis; null until one ran. */
    ocr: EaOcrAnalysis | null;
}

/** #183: the outcome of one OCR run, stored per document. */
export type EaOcrStatus = 'ok' | 'deviation' | 'unclear' | 'unsupported';

/** One amount found in the receipt text, with byte offsets into `text`. */
export interface EaOcrCandidate {
    start: number;
    end: number;
    cents: number;
    /** `position`, `sum`, `total`, `net`, `tax`, `discount` or `unknown`. */
    role: string;
    matches_draft: boolean;
}

export interface EaOcrAnalysis {
    status: EaOcrStatus;
    /** Typed reason of an unusable run (`raster`, `too_large`, `environment`, `no_text`, `mime`). */
    reason_code: string | null;
    /** German sentence shown unchanged to the user. */
    reason: string | null;
    /**
     * The recognised text. The receipt list omits it (#187); upload and
     * repeat-analysis responses deliver it.
     */
    text?: string | null;
    /**
     * The number printed on the receipt — never our own `receipt_no`. It is a
     * hint only and cannot be used to match a booking.
     */
    external_receipt_no: string | null;
    date: string | null;
    amount_cents: number | null;
    expected_amount_cents: number | null;
    expected_date: string | null;
    candidates: EaOcrCandidate[];
    checked_at: string | null;
}

/** #183: the upload answers with the new document and its first analysis. */
export interface EaDocumentOcrResponse {
    document: EaDocument;
    ocr: EaOcrAnalysis;
    /** Q1/#391: true when the upload also attached the document to `asset_id`. */
    attached?: boolean;
    already_linked?: boolean;
}

export interface EaDocumentsResponse {
    documents: EaDocument[];
}

export interface EaDocumentResponse {
    document: EaDocument;
}

/** `GET/POST /ea/documents/{id}/positions` — the same receipt with its rows. */
export interface EaDocumentPositionsResponse {
    document: {
        id: number;
        receipt_no: string | null;
        original_name: string | null;
        total_cents: number | null;
        allocated_cents: number;
        remaining_cents: number | null;
        /** #397: assets this receipt is linked to (a shared receipt shows all of them, D-123). */
        asset_ids?: number[];
        /** #397: distinct billing groups of the linked assets. */
        group_ids?: number[];
        /** #397: editable group-name suggestion from the printed receipt + period. */
        suggested_group_name?: string;
    };
    positions: EaDocumentPosition[];
}

export interface EaDocumentPositionPayload {
    /** #397: set = partial amount on an existing asset (its cost stays unchanged); unset = create a new asset. */
    asset_id?: number | null;
    name?: string | null;
    amount_cents: number;
    business_share?: number;
    useful_life_years?: number;
    method?: 'linear' | 'degressive';
    label?: string | null;
    ordinal?: number | null;
}

export interface EaDocumentPositionsPayload {
    total_cents?: number | null;
    /** #397: create a new billing group for all position assets in the same atomic step. */
    group_name?: string | null;
    group_business_share?: number | null;
    positions: EaDocumentPositionPayload[];
}

/** #397 (n→n): several receipts into one billing group, atomically. */
export interface EaDocumentsGroupPayload {
    document_ids: number[];
    group_id?: number | null;
    group_name?: string | null;
    group_business_share?: number | null;
}

/** `GET/POST /ea/hours` — time is always whole minutes. */
export interface EaHour {
    id: number;
    /** D-116: derived from `started_at` on the server. */
    date: string;
    /** HH:MM of the timestamp. */
    time: string;
    started_at?: string | null;
    year: number;
    month: number;
    day: number | null;
    minutes: number;
    project: string | null;
    description: string | null;
}

export interface EaHoursResponse {
    hours: EaHour[];
    total_minutes: number;
}

/** `GET/POST /ea/warehouse` — amounts are always whole cents. */
export interface EaWarehouseEntry {
    id: number;
    year: number;
    month: number;
    day: number | null;
    description: string;
    supplier: string | null;
    expense_kind: string | null;
    business_share: number | null;
    amount_cents: number;
    receipt_no: string | null;
}

export interface EaWarehouseResponse {
    entries: EaWarehouseEntry[];
    total_cents: number;
}

/** `GET/POST /ea/applications` — status open|done. */
export interface EaApplication {
    id: number;
    year: number;
    type: string;
    subject: string;
    status: 'open' | 'done';
    note: string | null;
}

export interface EaApplicationsResponse {
    applications: EaApplication[];
}

/** `GET/POST /ea/signatures` — test providers are flagged with is_test. */
export interface EaSignature {
    id: number;
    year: number;
    month: number;
    ea_document_id: number | null;
    provider: string;
    status: string;
    signed_at: string | null;
    note: string | null;
}

export interface EaSignaturesResponse {
    signatures: EaSignature[];
}

export interface EaSignatureResponse {
    signature: EaSignature;
    is_test: boolean;
}

/** `GET /ea/analytics` — by customer/project/month; the client does not recalculate. */
export interface EaAnalyticsRow {
    name: string;
    revenue_cents: number;
    cost_cents: number;
    margin_cents: number;
}

export interface EaAnalyticsMonth {
    month: number;
    income_cents: number;
    expense_cents: number;
    profit_cents: number;
}

export interface EaAnalytics {
    by_customer: EaAnalyticsRow[];
    by_project: EaAnalyticsRow[];
    by_month: EaAnalyticsMonth[];
}

/** EUE-119/120: Art × Monat aus `/analytics/by-income-type` und `by-expense-type`. */
export interface EaTypeMatrixRow {
    type: string;
    /** Centbetrag je Monat, Schlüssel 1–12. */
    months: Record<string, number>;
    total_cents: number;
    /** Nur Ausgaben: Herkunft A/AV/WEB/FR in Cent. */
    sources?: {A: number; AV: number; WEB: number; FR: number};
}

export interface EaTypeMatrix {
    year: number;
    kind: 'income' | 'expense';
    types: EaTypeMatrixRow[];
    month_totals: Record<string, number>;
    total_cents: number;
    booked_cents: number;
    delta_cents: number;
    match: boolean;
}

/** EUE-121: one month cell of the project × month cross-tab (whole cents/minutes). */
export interface EaProjectAnalyticsMonth {
    month: number;
    income_cents: number;
    expense_cents: number;
    hours_minutes: number;
    result_cents: number;
    /** Whole cents per *minute* of logged time (integer division), null without hours. */
    result_per_hour_cents: number | null;
}

/** EUE-121: the four total figures of a project row or of the whole year. */
export interface EaProjectAnalyticsTotals {
    income_cents: number;
    expense_cents: number;
    hours_minutes: number;
    result_cents: number;
    result_per_hour_cents: number | null;
}

/** EUE-121: one project row with twelve month cells and its totals. */
export interface EaProjectAnalyticsRow {
    project: string;
    months: EaProjectAnalyticsMonth[];
    totals: EaProjectAnalyticsTotals;
}

/** EUE-121: one calendar-month column of the cross-tab. */
export interface EaProjectAnalyticsMonthTotal {
    month: number;
    income_cents: number;
    expense_cents: number;
    hours_minutes: number;
    result_cents: number;
}

/** EUE-121: reconciliation marker (⚠/💡 markers are embedded in the texts). */
export interface EaProjectAnalyticsCheck {
    code: string;
    ok: boolean;
    message: string;
    hint: string;
}

/** EUE-121: `GET /ea/analytics/by-project`. The server never recalculates in the browser. */
export interface EaProjectAnalytics {
    year: number;
    projects: EaProjectAnalyticsRow[];
    month_totals: EaProjectAnalyticsMonthTotal[];
    totals: EaProjectAnalyticsTotals;
    /** Minutes booked without a project; reported so no hours are dropped silently. */
    undistributed_hours_minutes: number;
    /** Prior-year booked depreciation. Assets have no project relation (D-85). */
    prior_year_afa_cents: number;
    /** Booked 9225 expenses left out of project expenses outside the UV mode. */
    sv_excluded_cents: number;
    checks: EaProjectAnalyticsCheck[];
    match: boolean;
}

/** EUE-122: Zahlungsart × Monat aus `/payment-reconciliation`. */
export interface EaPaymentMethodMonth {
    month: number;
    in_cents: number;
    out_cents: number;
    closing_cents: number;
}

export interface EaPaymentMethodRow {
    method: string;
    opening_balance_cents: number | null;
    closing_balance_cents: number;
    status: string;
    months: EaPaymentMethodMonth[];
}

export interface EaPaymentReconciliation {
    year: number;
    methods: EaPaymentMethodRow[];
}

/** German month names, indexed 0..11, shared by the EAR cockpit panels. */
export const EUR_MONTHS = [
    'Jänner', 'Februar', 'März', 'April', 'Mai', 'Juni',
    'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember',
] as const;

const SWR_OPTIONS = {revalidateOnFocus: false} as const;

/**
 * Revalidates every EAR SWR key after a write. The cockpit derives its month
 * list, totals and overview from several independent endpoints; a single write
 * must refresh all of them without the caller knowing each URL.
 */
export async function revalidateEa(): Promise<void> {
    // SWR only takes the revalidate-only path when fewer than three arguments
    // are passed (see `internalMutate` in swr 2.x). Passing an explicit
    // `undefined` as data writes `undefined` into every matching cache entry
    // first, which turns `isLoading` true on all panels and unmounts their
    // rows — including the confirmation of the write that triggered this call.
    await globalMutate(
        (key) => typeof key === 'string' && key.startsWith('/api/management/ea/'),
    );
}

export function useEaReference() {
    return useSWR<EaReference>('/api/management/ea/reference', fetcher, SWR_OPTIONS);
}

export function useEaSummary(year = 2026) {
    return useSWR<EaSummary>(`/api/management/ea/summary?year=${year}`, fetcher, SWR_OPTIONS);
}

/** D-91: eine Zeile der ODS-Ausfüllhilfe; alle Beträge ganze Cent, leere Werte `null`. */
export interface EaAusfuellhilfeDeviation {
    code: string;
    text_de: string;
}

export interface EaAusfuellhilfeField {
    order: number;
    sheet: string;
    cell: string;
    kz: string | null;
    label_de: string;
    value_cents: number | null;
    value_text: string | null;
    unit: string;
    source: string;
    deviations: EaAusfuellhilfeDeviation[];
}

export interface EaAusfuellhilfeSection {
    id: string;
    title_de: string;
    fields: EaAusfuellhilfeField[];
}

export interface EaAusfuellhilfe {
    year: number;
    units: {money: 'cents'; time: 'minutes'; rate: 'per-10000'};
    notice: string;
    empty_is_null: boolean;
    sections: EaAusfuellhilfeSection[];
}

/** D-91: Wertelieferant für die manuelle Übertragung in FinanzOnline. */
export function useEaAusfuellhilfe(year = 2026) {
    return useSWR<EaAusfuellhilfe>(`/api/management/ea/ausfuellhilfe?year=${year}`, fetcher, SWR_OPTIONS);
}

export function useEaEntries(year = 2026) {
    return useSWR<EaEntriesResponse>(`/api/management/ea/entries?year=${year}`, fetcher, SWR_OPTIONS);
}

export function useEaSettings() {
    return useSWR<EaSettings>('/api/management/ea/settings', fetcher, SWR_OPTIONS);
}

/** D-85: an optional scope queries one of the two asset directories server-side. */
export function useEaAssets(scope?: 'business' | 'nutzungseinlage') {
    const query = scope === undefined ? '' : `?scope=${scope}`;
    return useSWR<{assets: EaAsset[]}>(`/api/management/ea/assets${query}`, fetcher, SWR_OPTIONS);
}

/** #57: all billing groups of the current brand, including their members. */
export function useEaAssetGroups() {
    return useSWR<{groups: EaAssetGroup[]}>('/api/management/ea/asset-groups', fetcher, SWR_OPTIONS);
}

export function useEaYears() {
    return useSWR<EaYearsResponse>('/api/management/ea/years', fetcher, SWR_OPTIONS);
}

export function useEaMonth(year = 2026, month = 1) {
    return useSWR<EaMonthData>(`/api/management/ea/month?year=${year}&month=${month}`, fetcher, SWR_OPTIONS);
}

export function useEaDocuments(year = 2026) {
    return useSWR<EaDocumentsResponse>(`/api/management/ea/documents?year=${year}`, fetcher, SWR_OPTIONS);
}

/** #59: the positions of one receipt, including its allocation summary. */
export function useEaDocumentPositions(documentId: number) {
    return useSWR<EaDocumentPositionsResponse>(
        `/api/management/ea/documents/${documentId}/positions`,
        fetcher,
        SWR_OPTIONS,
    );
}

export function useEaHours(year = 2026, month?: number) {
    const suffix = month === undefined ? '' : `&month=${month}`;
    return useSWR<EaHoursResponse>(`/api/management/ea/hours?year=${year}${suffix}`, fetcher, SWR_OPTIONS);
}

export function useEaWarehouse(year = 2026, month?: number) {
    const suffix = month === undefined ? '' : `&month=${month}`;
    return useSWR<EaWarehouseResponse>(`/api/management/ea/warehouse?year=${year}${suffix}`, fetcher, SWR_OPTIONS);
}

export function useEaApplications(year = 2026) {
    return useSWR<EaApplicationsResponse>(`/api/management/ea/applications?year=${year}`, fetcher, SWR_OPTIONS);
}

export function useEaSignatures(year = 2026) {
    return useSWR<EaSignaturesResponse>(`/api/management/ea/signatures?year=${year}`, fetcher, SWR_OPTIONS);
}

export function useEaAnalytics(year = 2026) {
    return useSWR<EaAnalytics>(`/api/management/ea/analytics?year=${year}`, fetcher, SWR_OPTIONS);
}

export function useEaIncomeTypeAnalytics(year = 2026) {
    return useSWR<EaTypeMatrix>(`/api/management/ea/analytics/by-income-type?year=${year}`, fetcher, SWR_OPTIONS);
}

export function useEaExpenseTypeAnalytics(year = 2026) {
    return useSWR<EaTypeMatrix>(`/api/management/ea/analytics/by-expense-type?year=${year}`, fetcher, SWR_OPTIONS);
}

export function useEaPaymentReconciliation(year = 2026) {
    return useSWR<EaPaymentReconciliation>(`/api/management/ea/payment-reconciliation?year=${year}`, fetcher, SWR_OPTIONS);
}

/** EUE-121: project × month cross-tab with income, expenses, hours and reconciliation. */
export function useEaProjectAnalytics(year = 2026) {
    return useSWR<EaProjectAnalytics>(`/api/management/ea/analytics/by-project?year=${year}`, fetcher, SWR_OPTIONS);
}

export interface EaEntryPayload {
    year: number;
    month: number;
    /** #80: exact booking day inside the selected month; required. */
    day: number;
    direction: 'income' | 'expense';
    kind_type: string;
    /** EUE-036: journal checks require a category and a description. */
    category?: string | null;
    description?: string | null;
    e1a_code?: string | null;
    business_share: number;
    amount_cents: number;
    receipt_no?: string | null;
    /** #172: optional own reference next to the booking's receipt number. */
    own_receipt_no?: string | null;
    note?: string | null;
    /** EUE-005/006: Zahlungsart und Projekt der Buchung. */
    payment_method?: string | null;
    ea_project_id?: number | null;
    /** EUE-039/040: USt-Behandlung (IG-Erwerb / Reverse Charge) der Buchung. */
    vat_kind?: string | null;
}

export async function createEaEntry(payload: EaEntryPayload): Promise<void> {
    await apiMutate('/api/management/ea/entries', 'POST', payload);
}

/** D-115: both sides of a barter carry their own amount and business share. */
export interface EaLeistungstauschPayload {
    year: number;
    month: number;
    day: number;
    description: string;
    receipt_no: string;
    income: {type: string; amount_cents: number; business_share: number};
    expense: {type: string; amount_cents: number; business_share: number};
}

/** D-115: the server creates exactly one income and one expense per call. */
export interface EaLeistungstauschResult {
    income: EaEntry;
    expense: EaEntry;
}

/**
 * D-115: one save creates both journal lines with the same receipt number in
 * one server transaction. The client never books the two sides separately.
 */
export function createEaLeistungstausch(payload: EaLeistungstauschPayload): Promise<EaLeistungstauschResult> {
    return apiMutate<EaLeistungstauschResult>('/api/management/ea/leistungstausch', 'POST', payload);
}

/**
 * #93: `PUT /ea/entries/{id}` — the full validated entry. The server keeps the
 * business amount and the audit trail authoritative; the caller revalidates the
 * journal after the write.
 */
export function updateEaEntry(id: number, payload: EaEntryPayload): Promise<{entry: EaEntry}> {
    return apiMutate<{entry: EaEntry}>(`/api/management/ea/entries/${id}`, 'PUT', payload);
}

/** #93: `DELETE /ea/entries/{id}` — the server audits and enforces the month lock. */
export async function deleteEaEntry(id: number): Promise<void> {
    await apiMutate(`/api/management/ea/entries/${id}`, 'DELETE');
}

/** #71: a partial refund of an automatic invoice, booked as negative income. */
export interface EaInvoiceCorrectionPayload {
    invoice_number: string;
    refund_cents: number;
    reason: string;
    year: number;
    month: number;
    day: number;
}

export async function createEaInvoiceCorrection(payload: EaInvoiceCorrectionPayload): Promise<void> {
    await apiMutate('/api/management/ea/entries/invoice-corrections', 'POST', payload);
}

/** #265: serverseitige Vorschau, ohne Reservierung der Nummer. */
export interface EaNextInvoiceNumber {
    invoice_number: string;
}

export function useEaNextInvoiceNumber(year: number) {
    // #265: die Nummer ist eine Vorschau auf den Jetzt-Zustand. SWR würde
    // Anfragen derselben Kennung innerhalb von zwei Sekunden deduplizieren und
    // nach dem Speichern die eben vergebene Nummer erneut anzeigen; die
    // Vorschau wird deshalb bei jedem Öffnen frisch geholt.
    return useSWR<EaNextInvoiceNumber>(
        `/api/management/ea/invoice-preparations/next-number?year=${year}`,
        fetcher,
        {...SWR_OPTIONS, dedupingInterval: 0},
    );
}

export async function saveEaSettings(payload: {
    default_business_share: number;
    sv_mode: string;
    kleinunternehmer: boolean;
}): Promise<void> {
    await apiMutate('/api/management/ea/settings', 'PUT', payload);
}

/** `POST /ea/entries/import` — multipart CSV import into a single month. */
export interface EaImportError {
    line: number;
    message: string;
}

/** A valid row that already exists (same receipt, direction and amount). */
export interface EaImportDuplicate {
    line: number;
    receipt_no: string;
    message: string;
}

export interface EaImportResult {
    created: number;
    /** Invalid rows plus duplicates; `duplicates` is the subset. */
    skipped: number;
    duplicates: number;
    errors: EaImportError[];
    duplicate_rows: EaImportDuplicate[];
}

export async function importEaEntries(payload: {file: File; year: number; month: number}): Promise<EaImportResult> {
    const body = new FormData();
    body.append('file', payload.file);
    body.append('year', String(payload.year));
    body.append('month', String(payload.month));

    return apiUpload<EaImportResult>('/api/management/ea/entries/import', body);
}

/** `POST /ea/interne-ausgaben` — creates a business internal expense entry directly. */
export interface EaInterneAusgabePayload {
    year: number;
    month: number;
    day: number;
    description: string;
    amount_cents: number;
    business_share: number;
    /** #172: optional own reference; the system number stays `receipt_no`. */
    own_receipt_no?: string | null;
}

export interface EaInterneAusgabeResponse {
    entry: EaEntry;
}

export async function createEaInterneAusgabe(payload: EaInterneAusgabePayload): Promise<EaInterneAusgabeResponse> {
    return apiMutate<EaInterneAusgabeResponse>('/api/management/ea/interne-ausgaben', 'POST', payload);
}

/**
 * #384: Abschlussvorbereitung vor dem PDF-Download. Alle Zähler sind die
 * Anzahl der in diesem Lauf neu vergebenen Nummern je Serie; bereits
 * vorhandene Nummern zählen nicht mit, ein zweiter Aufruf liefert daher
 * überall 0 und vergibt nichts neu.
 */
export interface EaClosingPreparation {
    ang: number;
    ne: number;
    ne_group: number;
    ia: number;
    wechsel: number;
    nea: number;
    r: number;
    afa: number;
}

export interface EaClosingPreparationResponse {
    prepared: EaClosingPreparation;
    year: number;
    month: number | null;
}

/**
 * #384: eine Nummernvergabe gehört an einen POST, nie an den GET des PDFs.
 * Ohne Monat werden die jahresweiten Serien vorbereitet; mit Monat zusätzlich
 * die des Buchungsmonats.
 */
export function prepareEaClosing(year: number, month?: number): Promise<EaClosingPreparationResponse> {
    return apiMutate<EaClosingPreparationResponse>(
        '/api/management/ea/closing-preparation',
        'POST',
        month === undefined ? {year} : {year, month},
    );
}

/** PDF endpoints are plain authenticated links; no fetch+blob detour needed. */
export function eaPdfMonthUrl(year: number, month: number): string {
    return `/api/management/ea/pdf/month?year=${year}&month=${month}`;
}

/** #270: the annual overview is a plain authenticated link, not a correction document. */
export function eaPdfAnnualUrl(year: number): string {
    return `/api/management/ea/pdf/annual?year=${year}`;
}

/** #317: `signed` returns the signed PDF, `all` a ZIP with report and receipts. */
export type EaExportScope = 'signed' | 'all';

/** #317: authenticated export links; a plain `<a>` triggers the browser download. */
export function eaExportMonthUrl(year: number, month: number, scope: EaExportScope): string {
    return `/api/management/ea/export/month?year=${year}&month=${month}&scope=${scope}`;
}

/** #317: authenticated year export with the same two scopes as the month export. */
export function eaExportYearUrl(year: number, scope: EaExportScope): string {
    return `/api/management/ea/export/year?year=${year}&scope=${scope}`;
}

export function eaInterneAusgabePdfUrl(
    year: number,
    month: number,
    description: string,
    amountCents: number,
): string {
    const query = new URLSearchParams({
        year: String(year),
        month: String(month),
        description,
        amount_cents: String(amountCents),
    });
    return `/api/management/ea/pdf/interne-ausgabe?${query.toString()}`;
}

/**
 * D-131: eigener PDF-Pfad für den Beleg der Nutzungseinlage (Art A). Der
 * Download heißt weiterhin historisch `Eigenbeleg-<Jahr>-<Monat>.pdf`; nur der
 * Endpunkt ist von der monatlichen internen Ausgabe getrennt.
 */
export function eaNutzungseinlageBelegPdfUrl(
    year: number,
    month: number,
    description: string,
    amountCents: number,
): string {
    const query = new URLSearchParams({
        year: String(year),
        month: String(month),
        description,
        amount_cents: String(amountCents),
    });
    return `/api/management/ea/pdf/nutzungseinlage_beleg?${query.toString()}`;
}

/** D-85/D-131: jedes Verzeichnis hat seinen eigenen PDF-Pflicht-Parameter. */
export function eaPdfAssetsUrl(year: number, scope: 'business' | 'nutzungseinlage'): string {
    return `/api/management/ea/pdf/assets?year=${year}&scope=${scope}`;
}

/** D-91: druckbare Ausfüllhilfe; kein ELSTER/FinanzOnline-Client. */
export function eaPdfAusfuellhilfeUrl(year: number): string {
    return `/api/management/ea/pdf/ausfuellhilfe?year=${year}`;
}

export async function fetchEaComparison(params: {
    cost_cents: number;
    useful_life_years: number;
    degressive_rate: number;
    acquisition_month: number;
    /** #34 P5.2: name drives the category suggestion from the reference catalogue. */
    name?: string;
    /** #34 P5.4: business share in 5-% steps (50–100). */
    business_share?: number;
}): Promise<EaAssetComparison> {
    const query = new URLSearchParams({
        cost_cents: String(params.cost_cents),
        useful_life_years: String(params.useful_life_years),
        degressive_rate: String(params.degressive_rate),
        acquisition_month: String(params.acquisition_month),
    });
    if (params.name) query.set('name', params.name);
    if (params.business_share !== undefined) query.set('business_share', String(params.business_share));

    return fetcher<EaAssetComparison>(`/api/management/ea/assets/compare?${query.toString()}`);
}

/**
 * #34 P5.5 / D-85 / D-133: idempotent year-end action for an asset. Both a
 * business asset and a Nutzungseinlage return a journal `entry` — the private
 * one is the `nutzungseinlage_beleg_cents` expense on 12/31 — while a
 * Nutzungseinlage additionally keeps or creates its `nutzungseinlage_beleg` as
 * documentation. A zero share is rejected by the server. Result shapes are
 * optional so callers must branch on the directory rather than assume an entry
 * exists.
 */
export interface EaBookAssetResult {
    entry?: {id: number; receipt_no: string | null; business_amount_cents: number};
    already_booked?: boolean;
    nutzungseinlage_beleg?: EaNutzungseinlageBeleg;
    already_created?: boolean;
}

export function bookEaAssetDepreciation(id: number, year: number): Promise<EaBookAssetResult> {
    return apiMutate<EaBookAssetResult>(`/api/management/ea/assets/${id}/book-depreciation`, 'POST', {year});
}

/**
 * #348: Ausscheidung mit Stichtag. Nur das Betriebsvermögen erzeugt Buchungen;
 * eine Nutzungseinlage meldet `bookings: []`. Alle Beträge sind ganze Cent.
 */
export interface EaAssetDisposalPayload {
    disposed_on: string;
    disposal_proceeds_cents?: number | null;
    reason?: string | null;
}

export interface EaDisposalBooking {
    id: number;
    year: number;
    month: number;
    direction: 'income' | 'expense';
    kind_type: string;
    category: string | null;
    e1a_code: string | null;
    amount_cents: number;
    business_amount_cents: number;
    receipt_no: string | null;
}

export interface EaAssetDisposalResult {
    asset: EaAsset;
    bookings: EaDisposalBooking[];
    already_booked: boolean;
    final_year: number;
    final_depreciation_cents: number;
    residual_book_value_cents: number;
    removed_years: number;
}

export interface EaAssetDisposalUndoResult {
    asset: EaAsset;
    removed_entries: number;
    restored_years: number;
}

export function disposeEaAsset(id: number, payload: EaAssetDisposalPayload): Promise<EaAssetDisposalResult> {
    return apiMutate<EaAssetDisposalResult>(`/api/management/ea/assets/${id}/dispose`, 'POST', payload);
}

export function undoEaAssetDisposal(id: number): Promise<EaAssetDisposalUndoResult> {
    return apiMutate<EaAssetDisposalUndoResult>(`/api/management/ea/assets/${id}/dispose/undo`, 'POST');
}

/** D-85: idempotent carry-over of missing year rows from the previous year. */
export interface EaCarryOverResult {
    year: number;
    created: number;
}

export function carryOverEaAssets(year: number): Promise<EaCarryOverResult> {
    return apiMutate<EaCarryOverResult>('/api/management/ea/assets/carry-over', 'POST', {year});
}

/** #57: create a billing group; business_share is a multiple of 5 in 0–100. */
export function createEaAssetGroup(payload: EaAssetGroupPayload): Promise<{group: EaAssetGroup}> {
    return apiMutate<{group: EaAssetGroup}>('/api/management/ea/asset-groups', 'POST', payload);
}

/** #57: rename a group and/or change its business share. */
export function updateEaAssetGroup(id: number, payload: EaAssetGroupPayload): Promise<{group: EaAssetGroup}> {
    return apiMutate<{group: EaAssetGroup}>(`/api/management/ea/asset-groups/${id}`, 'PUT', payload);
}

/** #57: assign an ungrouped asset to a group. */
export function assignEaAssetToGroup(id: number, assetId: number): Promise<{group: EaAssetGroup}> {
    return apiMutate<{group: EaAssetGroup}>(`/api/management/ea/asset-groups/${id}/assets`, 'POST', {asset_id: assetId});
}

/** #57: release one member back to individual bookkeeping. */
export function unassignEaAssetFromGroup(id: number, assetId: number): Promise<{group: EaAssetGroup}> {
    return apiMutate<{group: EaAssetGroup}>(`/api/management/ea/asset-groups/${id}/assets/${assetId}`, 'DELETE');
}

/** #57: delete a group; its assets are released back to individual bookkeeping. */
export function deleteEaAssetGroup(id: number): Promise<{success: true}> {
    return apiMutate<{success: true}>(`/api/management/ea/asset-groups/${id}`, 'DELETE');
}

/** D-85: attach one existing receipt to an asset master (idempotent). */
export interface EaAssetDocumentResult {
    document: EaAssetDocument;
    already_linked: boolean;
}

export function attachEaAssetDocument(id: number, documentId: number): Promise<EaAssetDocumentResult> {
    return apiMutate<EaAssetDocumentResult>(`/api/management/ea/assets/${id}/documents`, 'POST', {document_id: documentId});
}

/** D-85: detach a receipt from an asset master; the receipt itself is kept. */
export async function detachEaAssetDocument(id: number, documentId: number): Promise<void> {
    await apiMutate(`/api/management/ea/assets/${id}/documents/${documentId}`, 'DELETE');
}

/** #34 P5.3: one-time, reasoned switch from degressive to linear. */
export function switchEaAssetToLinear(id: number, year: number, reason: string): Promise<{asset: EaAsset}> {
    return apiMutate(`/api/management/ea/assets/${id}/switch-to-linear`, 'POST', {year, reason});
}

/** #384/V104: the structural directory-switch record; number and document are created by the closing preparation. */
export interface EaAssetDirectorySwitch {
    id: number;
    /** #384-Fix: asset name snapshot at switch time, used by the later Beleg. */
    name: string;
    ea_asset_id: number;
    old_scope: string;
    new_scope: string;
    business_share: number;
    reason: string;
    switched_at: string | null;
    ea_document_id: number | null;
    receipt_no: string | null;
}

/**
 * D-131/#289: explicit directory switch with a mandatory German reason.
 * #384: the response carries `document: null` and the switch record — the
 * documentation-only Verzeichniswechsel-Beleg is created by the closing
 * preparation.
 */
export interface EaAssetDirectorySwitchResult {
    asset: EaAsset;
    document: EaAssetDocument | null;
    switch: EaAssetDirectorySwitch;
}

export function switchEaAssetDirectory(id: number, reason: string): Promise<EaAssetDirectorySwitchResult> {
    return apiMutate(`/api/management/ea/assets/${id}/switch-directory`, 'POST', {reason});
}

export type EaVatKz = '000' | '016' | '057' | '070' | '072' | '073' | '008' | '125' | 'zahllast';

/** One USt declaration block as delivered by the declaration service. */
export interface EaVatDeclarationBlock {
    key: string;
    title: string;
    text: string;
    title_upper?: string;
    title_cell?: string;
    year_cell?: string;
    wirtschaftsjahr?: number;
    source?: string;
    kz?: Record<string, number | null>;
    zahllast_cents?: number | null;
}

/** Both delivery shapes are rendered: two plain strings or two structured blocks. */
export type EaVatErklaerung = string[] | Record<string, EaVatDeclarationBlock>;

export interface EaVatResult {
    year: number;
    month: number;
    kz: Record<EaVatKz, number | null>;
    /** The two USt declaration blocks (Voranmeldung / Erklärung); optional for older payloads. */
    erklaerung?: EaVatErklaerung;
}

export interface EaVatPayload {
    year: number;
    month: number;
    small_business_income_cents: number | null;
    reverse_charge_cents: number | null;
    ig_bases_cents: Record<string, number | null> | null;
}

export async function calculateEaVat(payload: EaVatPayload): Promise<EaVatResult> {
    return apiMutate<EaVatResult>('/api/management/ea/vat/calc', 'POST', payload);
}

/** Issue #285: eine Zeile der Tages- bzw. Nachtübersicht. */
export interface EaTravelDayRow {
    day: number;
    business: boolean;
    cents: number;
    reason: string | null;
}

export interface EaTravelNightRow {
    night: number;
    business: boolean;
    actual_cents: number | null;
    cents: number;
    reason: string | null;
}

export interface EaTravelResult {
    year: number;
    kilometres: number;
    kilometre_cents: number;
    day_cents: number;
    night_cents: number;
    total_cents: number;
    business_cents: number;
    /** Issue #285: ganze Einheiten und die Aufteilung je Tag/Nacht. */
    days?: number;
    nights?: number;
    business_days?: number;
    business_nights?: number;
    day_plan?: EaTravelDayRow[] | null;
    night_plan?: EaTravelNightRow[] | null;
    business_day_cents?: number;
    night_business_cents?: number;
    /** EUE-081: gespeicherte Ist-Kosten in ganzen Cent. */
    actual_drive_cents?: number | null;
    actual_night_cents?: number | null;
    /** EUE-073: false bei privater Veranlassung (betrieblicher Anteil 0). */
    deductible?: boolean;
    /** Kompatibilitätsfeld, aus den betrieblichen Cent abgeleitet. */
    business_share?: number;
    /** EUE-071: Hin-/Rückfahrt ohne Tagesgeld. */
    outbound_return?: boolean;
    status?: string | null;
}

export interface EaTravelPayload {
    year: number;
    month?: number;
    vehicle: string;
    /** EUE-067: entweder kilometres oder start_km + end_km. */
    kilometres?: number;
    start_km?: number;
    end_km?: number;
    passengers: number;
    country: string;
    /** EUE-073: 'Geschäftlich' (Standard) oder 'Privat'. */
    purpose?: 'Geschäftlich' | 'Privat';
    /** EUE-077: Pflicht beim Speichern, optional bei der reinen Berechnung. */
    receipt_no?: string;
    days: number;
    /** Issue #285: Nächte und Geschäftseinheiten; kein Prozentanteil. */
    nights?: number;
    business_days?: number;
    business_nights?: number;
    meals: number;
    with_receipts: boolean;
    /** EUE-071/080: Fahrtzeit, Belegstunden und Verkettung (beschreibend). */
    travel_minutes?: number;
    ledger_minutes?: number;
    chained_leg?: boolean;
    outbound_return?: boolean;
    /** EUE-081: optionale Ist-Kosten in ganzen Cent. */
    actual_drive_cents?: number;
    /** Sammelbetrag oder aufgeschlüsselte Cent je Nacht (null = Pauschale). */
    actual_night_cents?: number | Array<number | null>;
}

export async function calculateEaTravel(payload: EaTravelPayload): Promise<EaTravelResult> {
    return apiMutate<EaTravelResult>('/api/management/ea/travel/calc', 'POST', payload);
}

export type EaIncomeTaxMode = 'total' | 'business' | 'rental' | 'forecast' | 'gross_wage' | 'other_profits';

/** Classification of the E1A lump-sum allowances (a non-money block). */
export interface EaSteuerbilanzPauschalen {
    e40_code: string | null;
    e40_label: string | null;
    e39_code: string | null;
    e39_label: string | null;
    /** EUE-101/102: the pinned warning texts from the calculation response. */
    e40_warning?: string | null;
    e39_warning?: string | null;
}

/** EUE-103: Aufteilung der Endsteuer (U23/U27/U25/U24/U29), alles ganze Cent. */
export interface EaEstAllocation {
    total_income_cents?: number;
    tax_cents?: number | null;
    employment_tax_cents?: number | null;
    rental_tax_cents?: number | null;
    business_tax_cents?: number | null;
    due_cents?: number | null;
    prepayment_cents?: number | null;
    wage_tax_cents?: number | null;
    [key: string]: unknown;
}

/** Named figures of the tax balance sheet; keys are defined by the EAR engine. */
export interface EaSteuerbilanz {
    betriebliche_einnahmen_cents?: number;
    betriebliche_ausgaben_cents?: number;
    gewinn_cents?: number;
    steuerlicher_gewinn_cents?: number;
    afa_cents?: number;
    pauschalen?: EaSteuerbilanzPauschalen;
    [key: string]: unknown;
}

export interface EaIncomeTaxResult {
    year: number;
    profit_cents: number;
    basic_allowance_cents: number;
    taxable_cents: number;
    income_tax_cents: number;
    tax_free_threshold_cents: number;
    stages: EaTaxStage[];
    mode?: EaIncomeTaxMode;
    e1a?: string | null;
    e1b?: string | null;
    deductions_cents?: number;
    /** Additional KZ values (245, 260, U13, U26, E40, E39) from the calculation. */
    kz?: Record<string, number>;
    steuerbilanz?: EaSteuerbilanz;
    est_allocation?: EaEstAllocation;
    /** Optional fallbacks when the month endpoint is not consulted for E1A/E1B rows. */
    e1_by_code?: EaE1ByCode;
    e1a_e1b?: EaE1ByCode;
}

export interface EaIncomeTaxOptions {
    year?: number;
    mode?: EaIncomeTaxMode;
    e1a?: string | null;
    e1b?: string | null;
    /** EUE-103: Bruttolohn (KZ 245), Lohnsteuer (KZ 260) und Vorauszahlung (U26). */
    employment_income_cents?: number | null;
    wage_tax_cents?: number | null;
    prepayment_cents?: number | null;
    /** EUE-101/102 und EUE-108: E40, E39 und das Arbeitszimmer (9275). */
    arbeitsplatzpauschale_cents?: number | null;
    ergonomisches_mobiliar_cents?: number | null;
    arbeitszimmer_cents?: number | null;
    /** EUE-104/106: Prognose-Flag und die Prognosewerte. */
    prognose?: boolean;
    business_forecast_cents?: number | null;
    rental_forecast_cents?: number | null;
}

export async function calculateEaIncomeTax(
    profitCents: number,
    options: EaIncomeTaxOptions = {},
): Promise<EaIncomeTaxResult> {
    const payload: Record<string, number | string | boolean | null> = {
        year: options.year ?? 2026,
        profit_cents: profitCents,
    };
    if (options.mode !== undefined) payload.mode = options.mode;
    if (options.e1a !== undefined) payload.e1a = options.e1a;
    if (options.e1b !== undefined) payload.e1b = options.e1b;
    if (options.employment_income_cents !== undefined) payload.employment_income_cents = options.employment_income_cents;
    if (options.wage_tax_cents !== undefined) payload.wage_tax_cents = options.wage_tax_cents;
    if (options.prepayment_cents !== undefined) payload.prepayment_cents = options.prepayment_cents;
    if (options.arbeitsplatzpauschale_cents !== undefined) {
        payload.arbeitsplatzpauschale_cents = options.arbeitsplatzpauschale_cents;
    }
    if (options.ergonomisches_mobiliar_cents !== undefined) {
        payload.ergonomisches_mobiliar_cents = options.ergonomisches_mobiliar_cents;
    }
    if (options.arbeitszimmer_cents !== undefined) payload.arbeitszimmer_cents = options.arbeitszimmer_cents;
    if (options.prognose !== undefined) payload.prognose = options.prognose;
    if (options.business_forecast_cents !== undefined) payload.business_forecast_cents = options.business_forecast_cents;
    if (options.rental_forecast_cents !== undefined) payload.rental_forecast_cents = options.rental_forecast_cents;

    return apiMutate<EaIncomeTaxResult>('/api/management/ea/est/calc', 'POST', payload);
}

/** Closes a month idempotently; the second call also returns 200. */
export async function closeEaMonth(payload: {year: number; month: number; note?: string}): Promise<void> {
    await apiMutate('/api/management/ea/month/close', 'POST', payload);
}

/** Uploads a receipt as multipart/form-data. The storage path stays server-side. */
/**
 * #183: upload a receipt and analyse it in the same request. The document is
 * stored first; an OCR problem therefore never loses the upload and comes back
 * as a typed `ocr.status`/`reason_code` instead of an error. The expectation
 * values are comparison inputs only — nothing is booked and nothing is applied.
 */
export async function uploadEaDocument(payload: {
    file: File;
    year: number;
    month?: number;
    receipt_no?: string;
    /** Q1/#391: with `asset_id` the server stores `receipt_no: null` and
     * attaches the document to that asset in the same request; the asset's
     * number follows with the closing preparation of the booking month. */
    asset_id?: number;
    expected_amount_cents?: number | null;
    expected_date?: string | null;
    draft_kind?: string | null;
}): Promise<EaDocumentOcrResponse> {
    const body = new FormData();
    body.append('file', payload.file);
    body.append('year', String(payload.year));
    if (payload.month !== undefined) body.append('month', String(payload.month));
    if (payload.receipt_no !== undefined) body.append('receipt_no', payload.receipt_no);
    if (payload.asset_id !== undefined) body.append('asset_id', String(payload.asset_id));
    if (payload.expected_amount_cents !== undefined && payload.expected_amount_cents !== null) {
        body.append('expected_amount_cents', String(payload.expected_amount_cents));
    }
    if (payload.expected_date !== undefined && payload.expected_date !== null) {
        body.append('expected_date', payload.expected_date);
    }
    if (payload.draft_kind !== undefined && payload.draft_kind !== null) {
        body.append('draft_kind', payload.draft_kind);
    }

    return apiUpload<EaDocumentOcrResponse>('/api/management/ea/documents/ocr', body);
}

/**
 * D-132: der Server entscheidet allein anhand der Markerart. `classify` ist
 * nebenwirkungsfrei; alle Beträge bleiben ganze Cent, OCR-Werte sind Vorschläge.
 */
export interface EaIntakeFingerprint {
    kind: string;
    year: number;
    month: number | null;
    sha256: string;
    pre_marker_sha256: string;
}

/** #403: eine mit dem Beleg verknüpfte Buchung in der Duplikat-Vorschau (Beträge in ganzen Cent). */
export interface EaSimilarLinkedEntry {
    id: number;
    year: number;
    month: number;
    amount_cents: number;
    receipt_no: string | null;
    category: string | null;
}

/**
 * #403: ein vorhandener, ähnlicher Beleg aus dem nebenwirkungsfreien
 * classify-Pfad (brand-scoped). `reasons` nennt die Signale als Codes —
 * die deutsche Anzeige entscheidet die UI (Lingui). `weak` ist nur ein
 * Hinweis (`requires_choice: false`); alle übrigen Stufen bieten die Auswahl.
 */
export interface EaSimilarDocument {
    id: number;
    original_name: string;
    year: number;
    month: number | null;
    receipt_no: string | null;
    size_bytes?: number;
    sha256_match: boolean;
    text_score: number | null;
    amount_cents: number | null;
    similarity: 'exact' | 'very_likely' | 'similar' | 'weak';
    reasons: string[];
    requires_choice: boolean;
    month_locked?: boolean;
    linked_entry_ids: number[];
    linked_entries: EaSimilarLinkedEntry[];
}

/** #296: OCR-Werte sind ausschließlich Vorschläge, nie Buchungsquelle. */
export interface EaIntakeSuggestions {
    is_suggestion: true;
    status: string;
    reason: string | null;
    amount_cents: number | null;
    date: string | null;
    external_receipt_no: string | null;
    /** #391: conservative supplier hint from the receipt text; null when none was read. */
    supplier: string | null;
}

export type EaIntakeDecision =
    | {
        kind: 'manual_invoice';
        invoice_number: string;
        date: string;
        amount_cents: number;
        brand: string;
    }
    | {
        kind: 'signed_document';
        reason: string;
        fingerprint: EaIntakeFingerprint;
    }
    | {
        /** #398: signed standard monthly PDF without a marker; period is unambiguous. */
        kind: 'signed_monthly';
        year: number;
        month: number;
        document_name: string;
        /**
         * #403: full brand-scoped hits (same shape as the preview decision).
         * Weak-only hits (`requires_choice: false`) still auto-upload with a
         * hint; any hit requiring a choice interposes the duplicate preview.
         */
        similar_documents: EaSimilarDocument[];
    }
    | {
        kind: 'preview';
        filename: string;
        mime: string;
        size: number;
        booking_source: null;
        suggestions?: EaIntakeSuggestions;
        reason?: string;
        reason_code?: string;
        /** #403: ähnliche vorhandene Belege desselben Brands (nur Hinweis/Auswahl, nie ein stilles Verwerfen). */
        similar_documents?: EaSimilarDocument[];
    };

export interface EaIntakeTakeoverResult {
    status: 'booked' | 'replay';
    entry_id: number;
    document_id: number;
    invoice_number: string;
    amount_cents: number;
    year: number;
    month: number;
    day: number;
}

/** Nebenwirkungsfreie Einstufung eines hochgeladenen Belegs (D-132). */
export function classifyEaIntakeFile(file: File): Promise<EaIntakeDecision> {
    const body = new FormData();
    body.append('file', file);
    return apiUpload<EaIntakeDecision>('/api/management/ea/documents/intake/classify', body);
}

/** Übernahme einer markierten Rechnung; der Server klassifiziert erneut. */
export function takeOverEaInvoice(file: File): Promise<EaIntakeTakeoverResult> {
    const body = new FormData();
    body.append('file', file);
    return apiUpload<EaIntakeTakeoverResult>('/api/management/ea/documents/intake/manual-invoice', body);
}

export function eaDocumentDownloadUrl(id: number): string {
    return `/api/management/ea/documents/${id}/download`;
}

/**
 * #104: same-origin inline preview of the stored bytes. The response is
 * `Content-Disposition: inline` with `Cache-Control: no-store`, so the file is
 * rendered but never persisted by the browser. It is deliberately not a
 * download URL: the download endpoints stay untouched.
 */
export function eaDocumentPreviewUrl(id: number): string {
    return `/api/management/ea/documents/${id}/preview`;
}

/** Kinds of unsigned correction PDF the accounting engine can produce. */
export type EaCorrectionKind = 'monthly' | 'interne_ausgabe' | 'assets' | 'annual' | 'berichtigung';

export interface EaCorrectionPayload {
    kind: EaCorrectionKind;
    year: number;
    /** Required for `monthly`, `interne_ausgabe` and `berichtigung`; omitted for `assets` and `annual`. */
    month?: number;
}

/** `POST /ea/documents/corrections` — creates an unsigned PDF for external signing. */
export function createEaCorrectionDocument(payload: EaCorrectionPayload): Promise<EaDocumentResponse> {
    return apiMutate<EaDocumentResponse>('/api/management/ea/documents/corrections', 'POST', payload);
}

/**
 * `POST /ea/documents/{id}/signed` — multipart upload of the externally
 * signed PDF. On 422 the parsed JSON body carries `error` and `action` on the
 * thrown `ApiError.info`; the UI reads those through a narrow type guard.
 */
export function uploadSignedEaDocument(id: number, file: File): Promise<EaDocumentResponse> {
    const body = new FormData();
    body.append('file', file);
    return apiUpload<EaDocumentResponse>(`/api/management/ea/documents/${id}/signed`, body);
}

/**
 * #311: `POST /ea/documents/monthly-signed` — the externally signed standard
 * monthly PDF is bound to the current report content, not to a stored marker.
 * On 422 the parsed JSON body carries `error` and `action` on `ApiError.info`.
 */
export function uploadSignedMonthlyEaDocument(payload: {
    year: number;
    month: number;
    file: File;
}): Promise<EaDocumentResponse> {
    const body = new FormData();
    body.append('year', String(payload.year));
    body.append('month', String(payload.month));
    body.append('file', payload.file);
    return apiUpload<EaDocumentResponse>('/api/management/ea/documents/monthly-signed', body);
}

/**
 * #183: re-run the analysis of an uploaded receipt. The backend keeps exactly
 * one analysis row per document, so a repeated call updates instead of adding.
 * Without new expectations the stored ones stay in effect.
 */
export function ocrEaDocument(
    id: number,
    expectations?: {expected_amount_cents?: number | null; expected_date?: string | null; draft_kind?: string | null},
): Promise<EaDocumentOcrResponse> {
    return apiMutate<EaDocumentOcrResponse>(`/api/management/ea/documents/${id}/ocr`, 'POST', expectations);
}

/** Authenticated link to the signed PDF bytes. */
export function eaDocumentSignedDownloadUrl(id: number): string {
    return `/api/management/ea/documents/${id}/signed/download`;
}

export async function deleteEaDocument(id: number): Promise<void> {
    await apiMutate(`/api/management/ea/documents/${id}`, 'DELETE');
}

/**
 * #59 SPLIT: create one independently billed asset per position from a single
 * receipt. A 422 signals over-allocation or an existing split; the caller owns
 * the user-facing reaction.
 */
export async function createEaDocumentPositions(
    documentId: number,
    payload: EaDocumentPositionsPayload,
): Promise<{ document: EaDocumentPositionsResponse['document'] }> {
    const result = await apiMutate<{ document: EaDocumentPositionsResponse['document'] }>(
        `/api/management/ea/documents/${documentId}/positions`,
        'POST',
        payload,
    );
    await revalidateEa();
    return result;
}

/** #59: remove only the pivot link; the asset itself is kept. */
export async function deleteEaDocumentPosition(positionId: number): Promise<void> {
    await apiMutate(`/api/management/ea/documents/positions/${positionId}`, 'DELETE');
    await revalidateEa();
}

/** #397 (n→n): put several receipts into one billing group in a single atomic step. */
export async function assignEaDocumentsToGroup(
    payload: EaDocumentsGroupPayload,
): Promise<{group: EaAssetGroup | null}> {
    const result = await apiMutate<{group: EaAssetGroup | null}>(
        '/api/management/ea/documents/group',
        'PUT',
        payload,
    );
    await revalidateEa();
    return result;
}

/** #59 MERGE: put a receipt into one existing billing group; `null` detaches it. */
export async function setEaDocumentGroup(
    documentId: number,
    groupId: number | null,
): Promise<{group: EaAssetGroup}> {
    const result = await apiMutate<{group: EaAssetGroup}>(
        `/api/management/ea/documents/${documentId}/group`,
        'PUT',
        {group_id: groupId},
    );
    await revalidateEa();
    return result;
}

export async function createEaHour(payload: {
    /** D-116: the server derives year, month and day from this timestamp. */
    date: string;
    time: string;
    minutes: number;
    project?: string | null;
    description?: string | null;
}): Promise<void> {
    await apiMutate('/api/management/ea/hours', 'POST', payload);
}

/** D-83b: business_share is server-derived from the pinned expense-kind mapping. */
export async function createEaWarehouse(payload: {
    year: number;
    month: number;
    day: number;
    description: string;
    supplier: string;
    expense_kind?: string | null;
    amount_cents: number;
    receipt_no: string;
}): Promise<void> {
    await apiMutate('/api/management/ea/warehouse', 'POST', payload);
}

export async function createEaApplication(payload: {
    year: number;
    type: string;
    subject: string;
    note?: string | null;
}): Promise<void> {
    await apiMutate('/api/management/ea/applications', 'POST', payload);
}

export async function createEaSignature(payload: {
    year: number;
    month: number;
    ea_document_id?: number | null;
    provider: string;
    status?: string;
    note?: string | null;
}): Promise<EaSignatureResponse> {
    return apiMutate<EaSignatureResponse>('/api/management/ea/signatures', 'POST', payload);
}

/** Ausfüllhilfe aus dem gepinnten Artefakt — kein Rechenpfad, keine zweite Regelquelle. */
export interface EaHelpText {
    kz: string;
    bezeichnung: string;
    hilfetext: string;
    portal_note: string | null;
}

export function useEaHelpTexts() {
    return useSWR<{help: EaHelpText[]}>('/api/management/ea/help-texts', fetcher, SWR_OPTIONS);
}
