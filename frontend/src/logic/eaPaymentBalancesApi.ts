import {t} from '@lingui/core/macro';
import {z} from 'zod';
import {apiMutate} from '../api';
import type {
    EaPaymentMethodMonth,
    EaPaymentMethodRow,
    EaPaymentReconciliation,
    EaTypeMatrix,
    EaTypeMatrixRow,
} from './useEa';
import {revalidateEa} from './useEa';

/**
 * #139: brand-scoped opening balances of the payment methods.
 *
 * The endpoint is a settings write: one key per method, values are whole cents
 * or `null` for "not maintained" (Excel: an empty start balance counts as 0).
 * It lives under `/ea/settings`, is `super_admin`-gated like the other EA
 * settings writes and carries only these balances — not the unrelated keys of
 * the general settings form.
 */
export const EA_PAYMENT_OPENING_BALANCES_URL = '/api/management/ea/settings/payment-opening-balances';

export type OpeningBalances = Record<string, number | null>;

const GERMAN_EURO_INPUT = /^(-?)(\d{1,3}(?:\.\d{3})*|\d+)(?:,(\d{1,2}))?\s*€?$/;

/**
 * Parses a German euro input into whole cents. Thousands points are removed,
 * the comma is the decimal separator and an optional trailing `€` is ignored.
 * An empty field means "no opening balance" (`null`), never zero.
 *
 * The cents are assembled as digits, not via `amount * 100`: the latter is a
 * float multiplication and can turn a typed `8,29` into 828 instead of 829.
 */
export function parseGermanEuroCents(raw: string): number | null {
    const value = raw.trim();
    if (value === '') return null;

    const match = GERMAN_EURO_INPUT.exec(value);
    if (match === null) return null;

    const wholeDigits = match[2].replaceAll('.', '');
    const fractionDigits = (match[3] ?? '').padEnd(2, '0');
    const magnitude = Number(`${wholeDigits}${fractionDigits}`);
    if (!Number.isSafeInteger(magnitude)) return null;

    return match[1] === '-' ? -magnitude : magnitude;
}

/** Inverse of {@link parseGermanEuroCents} for a controlled text input. */
export function formatGermanEuroInput(cents: number | null): string {
    if (cents === null) return '';
    if (!Number.isSafeInteger(cents)) return '';

    const sign = cents < 0 ? '-' : '';
    const whole = Math.floor(Math.abs(cents) / 100);
    const fraction = String(Math.abs(cents) % 100).padStart(2, '0');
    return `${sign}${new Intl.NumberFormat('de-DE').format(whole)},${fraction}`;
}

/**
 * Zod factory — `t` must not run at module scope (Lingui/i18n rule). The form
 * uses `mode: 'onChange'` so `isValid` tracks a value while it is being typed.
 */
export function createOpeningBalancesSchema() {
    return z.object({
        openings: z.array(z.object({
            method: z.string(),
            value: z.string().refine((raw) => raw.trim() === '' || parseGermanEuroCents(raw) !== null, {
                message: t`Bitte einen Betrag in ganzen Cent angeben, z. B. 1.234,56.`,
            }),
        })),
    });
}

/** Writes one balance per method, then refreshes every EAR cache key. */
export async function saveEaPaymentOpeningBalances(balances: OpeningBalances): Promise<void> {
    await apiMutate(EA_PAYMENT_OPENING_BALANCES_URL, 'PUT', {balances});
    await revalidateEa();
}

/**
 * EUE-122 / #190: the monthly cells are server values; the client only displays
 * them. `in_cents`/`out_cents` are the gross flows (brutto, not the business
 * share). The SOLL values and deltas are separate per side (E/A) and monthly.
 */
export interface EaPaymentFlowMonth extends EaPaymentMethodMonth {
    correction_cents?: number | null;
    soll_income_cents?: number | null;
    soll_expense_cents?: number | null;
    income_delta_cents?: number | null;
    expense_delta_cents?: number | null;
    balance_cents?: number | null;
    status?: string | null;
    match?: boolean;
}

export interface EaPaymentFlowRow extends Omit<EaPaymentMethodRow, 'months'> {
    months: EaPaymentFlowMonth[];
    /** Year totals from the API; no gross totals exist, so none are summed here. */
    correction_cents?: number | null;
    soll_income_cents?: number | null;
    soll_expense_cents?: number | null;
    income_delta_cents?: number | null;
    expense_delta_cents?: number | null;
    balance_cents?: number | null;
    match?: boolean;
}

export interface EaPaymentFlowReconciliation extends Omit<EaPaymentReconciliation, 'methods'> {
    methods: EaPaymentFlowRow[];
    /** Restzeile für Buchungen ohne Zahlart, falls nicht Teil von `methods`. */
    unassigned?: EaPaymentFlowRow | null;
    rest?: EaPaymentFlowRow | null;
}

/** EUE-119/120/128/129: monthly check comes from the independent journal SUMIFS. */
export interface EaMonthlyCheck {
    month: number;
    match?: boolean;
    delta_cents?: number | null;
    status?: string | null;
}

export interface EaTypeMatrixExtended extends EaTypeMatrix {
    month_checks?: EaMonthlyCheck[];
    monthly_checks?: EaMonthlyCheck[];
    /** FR as its own matrix row; a normal `types` entry is used when present. */
    fr_row?: EaTypeMatrixRow | null;
}
