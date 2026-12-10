import { useId, useState } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { formatEuro } from '../../../logic/formatCurrency';
import { formatGermanEuroInput, parseGermanEuroCents } from '../../../logic/eaPaymentBalancesApi';
import { calculateEaVat, EUR_MONTHS as MONTHS, type EaVatKz, type EaVatResult } from '../../../logic/useEa';

const cents = (value: number): string => formatEuro(value / 100);

const KZ_LABELS: {key: EaVatKz; label: string}[] = [
    {key: '000', label: 'Gesamtbetrag'},
    {key: '016', label: 'Kleinunternehmer-Umsatz'},
    {key: '057', label: 'Reverse Charge'},
    {key: '070', label: 'Innergemeinschaftliche Erwerbe gesamt'},
    {key: '072', label: 'IG-Erwerb 20 %'},
    {key: '073', label: 'IG-Erwerb 10 %'},
    {key: '008', label: 'IG-Erwerb 13 %'},
    {key: '125', label: 'IG-Erwerb 4,9 %'},
    {key: 'zahllast', label: 'Zahllast'},
];

interface FormState {
    month: string;
    incomeEuro: string;
    reverseEuro: string;
    base20: string;
    base10: string;
    base13: string;
    base49: string;
}

const INITIAL: FormState = {
    month: '1',
    incomeEuro: '',
    reverseEuro: '',
    base20: '',
    base10: '',
    base13: '',
    base49: '',
};

interface MoneyInput {
    cents: number | null;
    invalid: boolean;
}

/** AW-02: German euro text via the shared parser — never a float/Number parse.
 *  Empty stays empty (null); non-empty invalid or negative is a visible error,
 *  never a silent null in the payload. */
const parseMoneyInput = (value: string): MoneyInput => {
    if (value.trim() === '') return {cents: null, invalid: false};
    const cents = parseGermanEuroCents(value);
    if (cents === null || cents < 0) return {cents: null, invalid: true};
    return {cents, invalid: false};
};

interface Props {
    /** Year selected in the EA cockpit header; it must reach the calculation. */
    year: number;
    /** Month selected in the EA cockpit; it seeds the editable calculation month. */
    month: number;
}

export default function EaVatPanel({year, month}: Props) {
    const headingId = useId();
    // #254: the cockpit month is only the initial value. `ManagementEaView`
    // remounts this panel with `key={`${year}-${month}`}` on a cockpit change,
    // so no effect has to mirror props into this form state.
    const [form, setForm] = useState<FormState>({...INITIAL, month: String(month)});
    const [result, setResult] = useState<EaVatResult | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [isLoading, setIsLoading] = useState(false);
    // #220: an edit keeps the last result visible but marks it as outdated.
    const [isStale, setIsStale] = useState(false);

    const update = (key: keyof FormState, value: string) => {
        setForm((current) => ({...current, [key]: value}));
        setIsStale(true);
        setError(null);
    };

    const income = parseMoneyInput(form.incomeEuro);
    const reverse = parseMoneyInput(form.reverseEuro);
    const base20Input = parseMoneyInput(form.base20);
    const base10Input = parseMoneyInput(form.base10);
    const base13Input = parseMoneyInput(form.base13);
    const base49Input = parseMoneyInput(form.base49);
    const hasInvalidMoney = [income, reverse, base20Input, base10Input, base13Input, base49Input]
        .some((input) => input.invalid);
    const invalidAmount = t`Bitte einen Betrag in Euro angeben, z. B. 1.234,56.`;

    /** AW-02: format a valid entry back to canonical German euro text on blur. */
    const formatOnBlur = (key: keyof FormState) => () => {
        const parsed = parseMoneyInput(form[key]);
        if (!parsed.invalid && parsed.cents !== null) update(key, formatGermanEuroInput(parsed.cents));
    };

    const submit = async () => {
        if (isLoading || hasInvalidMoney) return;

        setIsLoading(true);
        setError(null);
        setIsStale(false);

        try {
            const response = await calculateEaVat({
                year,
                month: Number(form.month),
                small_business_income_cents: income.cents,
                reverse_charge_cents: reverse.cents,
                ig_bases_cents: {
                    '20': base20Input.cents,
                    '10': base10Input.cents,
                    '13': base13Input.cents,
                    '49': base49Input.cents,
                },
            });
            setResult(response);
        } catch {
            setResult(null);
            setError('Die Umsatzsteuer konnte nicht berechnet werden. Prüfen Sie die Beträge und versuchen Sie es erneut.');
        } finally {
            setIsLoading(false);
        }
    };

    const erklaerung = result?.erklaerung;
    const declarationTexts = Array.isArray(erklaerung) ? erklaerung : [];
    const declarationBlocks = erklaerung && !Array.isArray(erklaerung)
        ? Object.entries(erklaerung).filter(([, block]) => typeof block.text === 'string')
        : [];

    return (
        <div className="card bg-base-100 border border-base-300 shadow-sm">
            <div className="card-body p-6">
                <h2 id={headingId} className="card-title text-primary"><Trans>Umsatzsteuer</Trans></h2>
                <p className="text-sm opacity-70">
                    <Trans>Monatliche Kennzahlen und Zahllast. Leere Felder bleiben leer und werden nicht als Null ausgewiesen.</Trans>
                </p>
                {/* #220: the calculation uses the cockpit year, never a hardcoded one. */}
                <p className="text-sm mt-1" data-testid="ea-vat-year">
                    <Trans>Wirtschaftsjahr</Trans>: <span className="font-semibold">{year}</span>
                </p>
                {/* #254: the header names the month the calculation will use. It
                    follows the editable select, so it can never claim a month
                    that differs from the next request's payload. */}
                <p className="text-sm mt-1" data-testid="ea-vat-month">
                    <Trans>Berechnungsmonat</Trans>:{' '}
                    <span className="font-semibold">{MONTHS[Number(form.month) - 1]} {year}</span>
                </p>

                {/* #220: sieben Felder in drei fachliche Abschnitte; auf dem
                    Handy eine Spalte, auf dem Desktop ein Raster je Abschnitt. */}
                <fieldset className="min-w-0 border-0 p-0 m-0 mt-2" data-testid="ea-vat-section-zeitraum">
                    <legend className="text-sm font-semibold text-primary"><Trans>Zeitraum</Trans></legend>
                    <div className="grid grid-cols-1 gap-4 mt-2">
                        <label className="form-control">
                            <span className="label-text"><Trans>Monat</Trans></span>
                            <select
                                className="select select-bordered"
                                value={form.month}
                                onChange={(event) => update('month', event.target.value)}
                            >
                                {MONTHS.map((name, index) => (
                                    <option key={name} value={String(index + 1)}>{name}</option>
                                ))}
                            </select>
                        </label>
                    </div>
                </fieldset>

                <fieldset className="min-w-0 border-0 p-0 m-0 mt-4" data-testid="ea-vat-section-umsatz">
                    <legend className="text-sm font-semibold text-primary"><Trans>Umsatz und Reverse Charge</Trans></legend>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-2">
                        <label className="form-control">
                            <span className="label-text"><Trans>Kleinunternehmer-Umsatz (€)</Trans></span>
                            <input
                                type="text"
                                inputMode="decimal"
                                className="input input-bordered"
                                aria-invalid={income.invalid}
                                aria-describedby={income.invalid ? 'ea-vat-income-error' : undefined}
                                value={form.incomeEuro}
                                onChange={(event) => update('incomeEuro', event.target.value)}
                                onBlur={formatOnBlur('incomeEuro')}
                            />
                            {income.invalid && (
                                <span id="ea-vat-income-error" className="text-sm text-error-strong" role="alert" data-testid="ea-vat-income-error">
                                    {invalidAmount}
                                </span>
                            )}
                        </label>
                        <label className="form-control">
                            <span className="label-text"><Trans>Reverse Charge (€)</Trans></span>
                            <input
                                type="text"
                                inputMode="decimal"
                                className="input input-bordered"
                                aria-invalid={reverse.invalid}
                                aria-describedby={reverse.invalid ? 'ea-vat-reverse-error' : undefined}
                                value={form.reverseEuro}
                                onChange={(event) => update('reverseEuro', event.target.value)}
                                onBlur={formatOnBlur('reverseEuro')}
                            />
                            {reverse.invalid && (
                                <span id="ea-vat-reverse-error" className="text-sm text-error-strong" role="alert" data-testid="ea-vat-reverse-error">
                                    {invalidAmount}
                                </span>
                            )}
                        </label>
                    </div>
                </fieldset>

                <fieldset className="min-w-0 border-0 p-0 m-0 mt-4" data-testid="ea-vat-section-ig-erwerb">
                    <legend className="text-sm font-semibold text-primary"><Trans>IG-Erwerb-Basen</Trans></legend>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-2">
                        <label className="form-control">
                            <span className="label-text"><Trans>IG-Erwerb 20 % (€)</Trans></span>
                            <input
                                type="text"
                                inputMode="decimal"
                                className="input input-bordered"
                                aria-invalid={base20Input.invalid}
                                aria-describedby={base20Input.invalid ? 'ea-vat-base20-error' : undefined}
                                value={form.base20}
                                onChange={(event) => update('base20', event.target.value)}
                                onBlur={formatOnBlur('base20')}
                            />
                            {base20Input.invalid && (
                                <span id="ea-vat-base20-error" className="text-sm text-error-strong" role="alert" data-testid="ea-vat-base20-error">
                                    {invalidAmount}
                                </span>
                            )}
                        </label>
                        <label className="form-control">
                            <span className="label-text"><Trans>IG-Erwerb 10 % (€)</Trans></span>
                            <input
                                type="text"
                                inputMode="decimal"
                                className="input input-bordered"
                                aria-invalid={base10Input.invalid}
                                aria-describedby={base10Input.invalid ? 'ea-vat-base10-error' : undefined}
                                value={form.base10}
                                onChange={(event) => update('base10', event.target.value)}
                                onBlur={formatOnBlur('base10')}
                            />
                            {base10Input.invalid && (
                                <span id="ea-vat-base10-error" className="text-sm text-error-strong" role="alert" data-testid="ea-vat-base10-error">
                                    {invalidAmount}
                                </span>
                            )}
                        </label>
                        <label className="form-control">
                            <span className="label-text"><Trans>IG-Erwerb 13 % (€)</Trans></span>
                            <input
                                type="text"
                                inputMode="decimal"
                                className="input input-bordered"
                                aria-invalid={base13Input.invalid}
                                aria-describedby={base13Input.invalid ? 'ea-vat-base13-error' : undefined}
                                value={form.base13}
                                onChange={(event) => update('base13', event.target.value)}
                                onBlur={formatOnBlur('base13')}
                            />
                            {base13Input.invalid && (
                                <span id="ea-vat-base13-error" className="text-sm text-error-strong" role="alert" data-testid="ea-vat-base13-error">
                                    {invalidAmount}
                                </span>
                            )}
                        </label>
                        <label className="form-control">
                            <span className="label-text"><Trans>IG-Erwerb 4,9 % (€)</Trans></span>
                            <input
                                type="text"
                                inputMode="decimal"
                                className="input input-bordered"
                                aria-invalid={base49Input.invalid}
                                aria-describedby={base49Input.invalid ? 'ea-vat-base49-error' : undefined}
                                value={form.base49}
                                onChange={(event) => update('base49', event.target.value)}
                                onBlur={formatOnBlur('base49')}
                            />
                            {base49Input.invalid && (
                                <span id="ea-vat-base49-error" className="text-sm text-error-strong" role="alert" data-testid="ea-vat-base49-error">
                                    {invalidAmount}
                                </span>
                            )}
                        </label>
                    </div>
                </fieldset>

                <div className="form-actions mt-4">
                    <button type="button" className="btn btn-primary btn-sm min-h-11 md:min-h-0" onClick={submit} disabled={isLoading || hasInvalidMoney}>
                        <Trans>Kennzahlen berechnen</Trans>
                    </button>
                </div>

                {result && (isStale || result.year !== year) && (
                    <div className="alert alert-warning mt-4" role="status" data-testid="ea-vat-stale">
                        <span><Trans>Ergebnis veraltet: Eingaben oder Wirtschaftsjahr haben sich geändert. Bitte neu berechnen.</Trans></span>
                    </div>
                )}

                {error && (
                    <div className="alert alert-error mt-4" role="alert">
                        <span>{error}</span>
                    </div>
                )}

                {result && (
                    <>
                    <div className="mt-6 overflow-x-auto">
                        <table className="table table-sm" aria-labelledby={headingId}>
                            <thead>
                                <tr>
                                    <th scope="col"><Trans>Kennzahl</Trans></th>
                                    <th scope="col"><Trans>Bedeutung</Trans></th>
                                    <th scope="col" className="text-right"><Trans>Betrag</Trans></th>
                                </tr>
                            </thead>
                            <tbody>
                                {KZ_LABELS.map((entry) => {
                                    const value = result.kz[entry.key];
                                    return (
                                        <tr key={entry.key}>
                                            <td className="font-mono">{entry.key === 'zahllast' ? '—' : `KZ ${entry.key}`}</td>
                                            <td>{entry.label}</td>
                                            <td className="text-right">{value === null ? '—' : cents(value)}</td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>

                    {(declarationTexts.length > 0 || declarationBlocks.length > 0) && (
                        <div className="mt-6 space-y-3">
                            <h3 className="font-semibold"><Trans>Erklärungen</Trans></h3>
                            {declarationTexts.map((block, index) => {
                                const blockNumber = index + 1;
                                return (
                                <div key={index} className="rounded-box border border-base-300 p-4">
                                    <h4 className="font-medium">
                                        {index === 0
                                            ? <Trans>1. Umsatzsteuervoranmeldung</Trans>
                                            : index === 1
                                                ? <Trans>2. Umsatzsteuererklärung</Trans>
                                                : t`Erklärungsblock ${blockNumber}`}
                                    </h4>
                                    <p className="text-sm whitespace-pre-line mt-2">{block}</p>
                                </div>
                                );
                            })}
                            {declarationBlocks.map(([key, block]) => (
                                <div key={key} className="rounded-box border border-base-300 p-4">
                                    <h4 className="font-medium">{block.title}</h4>
                                    <p className="text-sm mt-2">{block.text}</p>
                                    {block.zahllast_cents !== null && block.zahllast_cents !== undefined && (
                                        <p className="text-sm mt-1">
                                            <Trans>Zahllast</Trans>: {cents(block.zahllast_cents)}
                                        </p>
                                    )}
                                </div>
                            ))}
                        </div>
                    )}
                    </>
                )}
            </div>
        </div>
    );
}
