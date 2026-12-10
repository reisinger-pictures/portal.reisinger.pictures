import { useState } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { formatEuro, formatPercent } from '../../../logic/formatCurrency';
import { formatGermanEuroInput, parseGermanEuroCents } from '../../../logic/eaPaymentBalancesApi';
import { sortGerman } from '../../../logic/sortGerman';
import {
    calculateEaIncomeTax,
    e1ByCodeRows,
    EUR_MONTHS,
    useEaHelpTexts,
    type EaE1ByCode,
    type EaIncomeTaxMode,
    type EaIncomeTaxOptions,
    type EaIncomeTaxResult,
} from '../../../logic/useEa';
import EaHelpPopover from './EaHelpPopover';

const cents = (value: number): string => formatEuro(value / 100);

interface Props {
    /** Year selected in the EA cockpit; shown beside the calculation controls. */
    year?: number;
    /** Cockpit month the E1A/E1B month data belongs to (AW-12 period label). */
    month?: number;
    defaultProfitCents?: number;
    /** E1A/E1B amounts keyed by code, supplied by the month endpoint when available. */
    e1ByCode?: EaE1ByCode;
}

// Die Kennzahlen ergeben sich aus der Portal-Logik, nicht aus dem Hilfetext.
const KZ_ERGONOMICS = '9216';
const KZ_WORKPLACE = '9215 / 9217';

interface MoneyInput {
    cents: number | null;
    invalid: boolean;
}

/** Empty stays empty (null); a non-numeric or negative amount is an inline error.
 *  AW-02: German euro text via the shared parser (thousands points, comma
 *  decimal, digit-assembled cents) — `1.234,56` is 123456 cents, not NaN. */
function parseMoneyInput(raw: string): MoneyInput {
    if (raw.trim() === '') return {cents: null, invalid: false};
    const cents = parseGermanEuroCents(raw);
    if (cents === null || cents < 0) return {cents: null, invalid: true};
    return {cents, invalid: false};
}

/** Known KZ codes get a descriptive German label; unknown codes stay readable. */
function kzLabel(code: string): string {
    switch (code) {
        case 'E39': return t`Kennzahl E39 (Ergonomisches Mobiliar)`;
        case 'E40': return t`Kennzahl E40 (Arbeitsplatzpauschale)`;
        default: return t`Kennzahl ${code}`;
    }
}

/** Known Steuerbilanz keys are catalogued; unexpected keys remain visible verbatim. */
function steuerbilanzLabel(key: string): string {
    switch (key) {
        case 'betriebliche_einnahmen_cents':
        case 'betriebseinnahmen':
        case 'betriebseinnahmen_cents':
            return t`Betriebliche Einnahmen`;
        case 'betriebliche_ausgaben_cents':
        case 'betriebsausgaben':
        case 'betriebsausgaben_cents':
            return t`Betriebliche Ausgaben`;
        case 'gewinn':
        case 'gewinn_cents':
            return t`Gewinn`;
        case 'steuerlicher_gewinn_cents':
        case 'steuerpflichtiger_gewinn':
        case 'steuerpflichtiger_gewinn_cents':
            return t`Steuerlicher Gewinn`;
        case 'afa_cents':
            return t`Abschreibungen (AfA)`;
        case 'e1b_ergebnis':
        case 'e1b_ergebnis_cents':
            return t`Vermietungsergebnis (E1B)`;
        default:
            return key;
    }
}

function isMoneyEntry(entry: [string, unknown]): entry is [string, number] {
    return entry[0] !== 'pauschalen' && typeof entry[1] === 'number';
}

export default function EaIncomeTaxPanel({year, month, defaultProfitCents = 0, e1ByCode}: Props) {
    const help = useEaHelpTexts();
    const [ergonomicsEuro, setErgonomicsEuro] = useState('');
    const [workplaceEuro, setWorkplaceEuro] = useState('');
    // Keep the summary value live until the user edits it. The summary query
    // may resolve after this panel mounts on a year change; storing its initial
    // (often still zero) value would leave a blank/stale gain field.
    const [profitOverride, setProfitOverride] = useState<string | null>(null);
    const profitEuro = profitOverride
        ?? (defaultProfitCents === 0 ? '' : formatGermanEuroInput(defaultProfitCents));
    const [mode, setMode] = useState<EaIncomeTaxMode>('total');
    const [result, setResult] = useState<EaIncomeTaxResult | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [isLoading, setIsLoading] = useState(false);
    // #219: the last calculation stays visible after an edit but is marked stale.
    const [isStale, setIsStale] = useState(false);
    // #235: Rechenmodi are ordered by their rendered German label, not by mode code.
    const modeOptions = sortGerman([
        {value: 'total', label: t`Gesamt`},
        {value: 'business', label: t`Nur Betrieb`},
        {value: 'rental', label: t`Nur Vermietung`},
        {value: 'forecast', label: t`Prognose`},
        {value: 'gross_wage', label: t`Nur Bruttolohn`},
        {value: 'other_profits', label: t`Nur andere Gewinne`},
    ], (option) => option.label);

    // EUE-103: Bruttolohn, bezahlte Lohnsteuer und Vorauszahlung.
    const [employmentIncomeEuro, setEmploymentIncomeEuro] = useState('');
    const [wageTaxEuro, setWageTaxEuro] = useState('');
    const [prepaymentEuro, setPrepaymentEuro] = useState('');
    // EUE-108: Arbeitszimmer (9275) unterdrückt E39 und E40.
    const [officeEuro, setOfficeEuro] = useState('');
    // EUE-104/106: Prognose-Flag und die beiden Prognosewerte.
    const [prognose, setPrognose] = useState('');
    const [businessForecastEuro, setBusinessForecastEuro] = useState('');
    const [rentalForecastEuro, setRentalForecastEuro] = useState('');
    const setProfitEuro = (value: string) => setProfitOverride(value);

    // #219: an empty required field is missing input, never an invented 0 €.
    const profit = parseMoneyInput(profitEuro);
    const profitCents = profit.cents ?? 0;
    const ergonomics = parseMoneyInput(ergonomicsEuro);
    const workplace = parseMoneyInput(workplaceEuro);
    const office = parseMoneyInput(officeEuro);
    const employmentIncome = parseMoneyInput(employmentIncomeEuro);
    const wageTax = parseMoneyInput(wageTaxEuro);
    const prepayment = parseMoneyInput(prepaymentEuro);
    const businessForecast = parseMoneyInput(businessForecastEuro);
    const rentalForecast = parseMoneyInput(rentalForecastEuro);

    const invalidAmount = t`Bitte einen gültigen Betrag eingeben.`;
    const profitError = profit.invalid
        ? invalidAmount
        : profit.cents === null
            ? t`Bitte den Gewinn angeben.`
            : null;
    const ergonomicsError = ergonomics.invalid
        ? invalidAmount
        : ergonomics.cents !== null && ergonomics.cents > 30000
            ? t`Für E39 sind 0 € bis 300 € erlaubt.`
            : null;
    const workplaceError = workplace.invalid
        ? invalidAmount
        : workplace.cents !== null && (workplace.cents < 2500 || workplace.cents > 120000)
            ? t`Für E40 sind 25 € bis 1.200 € erlaubt.`
            : null;
    // AW-11: every money field shows its own inline error, not only a dead button.
    const employmentError = employmentIncome.invalid ? invalidAmount : null;
    const wageTaxError = wageTax.invalid ? invalidAmount : null;
    const prepaymentError = prepayment.invalid ? invalidAmount : null;
    const officeError = office.invalid ? invalidAmount : null;
    const businessForecastError = businessForecast.invalid ? invalidAmount : null;
    const rentalForecastError = rentalForecast.invalid ? invalidAmount : null;
    const otherInvalid = [
        office, employmentIncome, wageTax, prepayment, businessForecast, rentalForecast,
    ].some((input) => input.invalid);
    const isValid = profitError === null
        && ergonomicsError === null && workplaceError === null && !otherInvalid;

    // #219: any edit invalidates the displayed numbers until they are recalculated.
    const markStale = () => {
        setIsStale(true);
        setError(null);
    };

    /** AW-02: format a valid entry back to canonical German euro text on blur. */
    const formatOnBlur = (raw: string, setValue: (value: string) => void) => () => {
        const parsed = parseMoneyInput(raw);
        if (!parsed.invalid && parsed.cents !== null) {
            setValue(formatGermanEuroInput(parsed.cents));
            markStale();
        }
    };

    const submit = async () => {
        if (!isValid || isLoading) return;

        setIsLoading(true);
        setError(null);
        setIsStale(false);

        const options: EaIncomeTaxOptions = {mode, year: year ?? 2026};
        if (employmentIncome.cents !== null) options.employment_income_cents = employmentIncome.cents;
        if (wageTax.cents !== null) options.wage_tax_cents = wageTax.cents;
        if (prepayment.cents !== null) options.prepayment_cents = prepayment.cents;
        if (office.cents !== null) options.arbeitszimmer_cents = office.cents;
        if (workplace.cents !== null) options.arbeitsplatzpauschale_cents = workplace.cents;
        if (ergonomics.cents !== null) options.ergonomisches_mobiliar_cents = ergonomics.cents;
        if (prognose !== '') options.prognose = prognose === 'ja';
        if (businessForecast.cents !== null) options.business_forecast_cents = businessForecast.cents;
        if (rentalForecast.cents !== null) options.rental_forecast_cents = rentalForecast.cents;

        try {
            setResult(await calculateEaIncomeTax(profitCents, options));
        } catch {
            setResult(null);
            setError(t`Die Einkommensteuer konnte nicht berechnet werden. Prüfen Sie den Gewinn und versuchen Sie es erneut.`);
        } finally {
            setIsLoading(false);
        }
    };

    const kzEntries = Object.entries(result?.kz ?? {});
    const steuerbilanz = result?.steuerbilanz;
    const steuerbilanzEntries = Object.entries(steuerbilanz ?? {}).filter(isMoneyEntry);
    const pauschalen = steuerbilanz?.pauschalen;
    const e40Code = pauschalen?.e40_code ?? '';
    const e40Label = pauschalen?.e40_label ?? '—';
    const e39Code = pauschalen?.e39_code ?? '';
    const e39Label = pauschalen?.e39_label ?? '—';
    const e1Rows = e1ByCodeRows(e1ByCode ?? result?.e1_by_code ?? result?.e1a_e1b);
    const allocation = result?.est_allocation;
    const allocationRows = allocation === undefined ? [] : [
        {code: 'U23', label: t`Endsteuer`, value: allocation.tax_cents},
        {code: 'U27', label: t`Lohnsteueranteil`, value: allocation.employment_tax_cents},
        {code: 'U25', label: t`Vermietungsanteil`, value: allocation.rental_tax_cents},
        {code: 'U24', label: t`Betriebsanteil`, value: allocation.business_tax_cents},
        {code: 'U29', label: t`Zahllast`, value: allocation.due_cents},
    ];

    const employmentLabel = t`Bruttolohn/des Einkommens (KZ 245)`;
    const wageTaxLabel = t`Bezahlte Lohnsteuer (KZ 260)`;
    const prepaymentLabel = t`Einkommensteuer-Vorauszahlung`;
    const officeLabel = t`Arbeitszimmer (KZ 9275)`;
    const prognoseLabel = t`Prognose`;
    const businessForecastLabel = t`Prognose des Betriebsergebnisses (€)`;
    const rentalForecastLabel = t`Prognose des Vermietungsergebnisses (€)`;
    const tariffYear = year ?? 2026;
    const e1MonthName = month === undefined ? '' : EUR_MONTHS[month - 1];

    return (
        <div className="rounded-box border border-base-300 bg-base-100 p-6">
            <h2 className="text-xl font-semibold"><Trans>Einkommensteuer</Trans></h2>
            {year !== undefined && (
                <p className="text-sm opacity-70" data-testid="ea-income-tax-year">
                    <Trans>Steuerjahr {year}</Trans>
                </p>
            )}
            <p className="text-sm opacity-70">
                {/* AW-12: das Tarifjahr folgt dem gewählten Jahr statt eines Harttexts. */}
                <Trans>Fünf Tarifstufen und Grundfreibetrag nach dem gepinnten Tarif {tariffYear}. Der Gewinn wird serverseitig versteuert.</Trans>
            </p>

            {/* #219: elf Eingaben in fachliche Abschnitte gegliedert; auf dem
                Desktop ein Raster je Abschnitt, auf dem Handy eine lesbare Spalte. */}
            <fieldset className="min-w-0 border-0 p-0 m-0 mt-4" data-testid="ea-income-tax-section-basics">
                <legend className="text-sm font-semibold text-primary"><Trans>Grundlagen</Trans></legend>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mt-2 items-end">
                    <label className="form-control md:col-span-2">
                        <span className="label-text"><Trans>Gewinn (€)</Trans></span>
                        <input
                            type="text"
                            inputMode="decimal"
                            aria-invalid={profitError !== null}
                            aria-describedby={profitError !== null ? 'ea-income-tax-profit-error' : undefined}
                            className="input input-bordered"
                            value={profitEuro}
                            onChange={(event) => { setProfitEuro(event.target.value); markStale(); }}
                            onBlur={formatOnBlur(profitEuro, setProfitEuro)}
                            required
                        />
                        {profitError !== null && (
                            <span id="ea-income-tax-profit-error" className="text-sm text-error-strong" role="alert" data-testid="ea-income-tax-profit-error">
                                {profitError}
                            </span>
                        )}
                    </label>
                    <label className="form-control">
                        <span className="label-text"><Trans>Rechenmodus</Trans></span>
                        <select
                            className="select select-bordered"
                            value={mode}
                            onChange={(event) => { setMode(event.target.value as EaIncomeTaxMode); markStale(); }}
                            required
                        >
                            {modeOptions.map((option) => (
                                <option key={option.value} value={option.value}>{option.label}</option>
                            ))}
                        </select>
                    </label>
                </div>
            </fieldset>

            <fieldset className="min-w-0 border-0 p-0 m-0 mt-4" data-testid="ea-income-tax-section-employment">
                <legend className="text-sm font-semibold text-primary"><Trans>Einkommen und Lohnsteuer</Trans></legend>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mt-2">
                    <label className="form-control">
                        <span className="label-text">{employmentLabel}</span>
                        <input
                            type="text"
                            inputMode="decimal"
                            aria-label={employmentLabel}
                            aria-invalid={employmentError !== null}
                            aria-describedby={employmentError !== null ? 'ea-income-tax-employment-error' : undefined}
                            className="input input-bordered"
                            value={employmentIncomeEuro}
                            onChange={(event) => { setEmploymentIncomeEuro(event.target.value); markStale(); }}
                            onBlur={formatOnBlur(employmentIncomeEuro, setEmploymentIncomeEuro)}
                        />
                        {employmentError !== null && (
                            <span id="ea-income-tax-employment-error" className="text-sm text-error-strong" role="alert">{employmentError}</span>
                        )}
                    </label>
                    <label className="form-control">
                        <span className="label-text">{wageTaxLabel}</span>
                        <input
                            type="text"
                            inputMode="decimal"
                            aria-label={wageTaxLabel}
                            aria-invalid={wageTaxError !== null}
                            aria-describedby={wageTaxError !== null ? 'ea-income-tax-wage-tax-error' : undefined}
                            className="input input-bordered"
                            value={wageTaxEuro}
                            onChange={(event) => { setWageTaxEuro(event.target.value); markStale(); }}
                            onBlur={formatOnBlur(wageTaxEuro, setWageTaxEuro)}
                        />
                        {wageTaxError !== null && (
                            <span id="ea-income-tax-wage-tax-error" className="text-sm text-error-strong" role="alert">{wageTaxError}</span>
                        )}
                    </label>
                    <label className="form-control">
                        <span className="label-text">{prepaymentLabel}</span>
                        <input
                            type="text"
                            inputMode="decimal"
                            aria-label={prepaymentLabel}
                            aria-invalid={prepaymentError !== null}
                            aria-describedby={prepaymentError !== null ? 'ea-income-tax-prepayment-error' : undefined}
                            className="input input-bordered"
                            value={prepaymentEuro}
                            onChange={(event) => { setPrepaymentEuro(event.target.value); markStale(); }}
                            onBlur={formatOnBlur(prepaymentEuro, setPrepaymentEuro)}
                        />
                        {prepaymentError !== null && (
                            <span id="ea-income-tax-prepayment-error" className="text-sm text-error-strong" role="alert">{prepaymentError}</span>
                        )}
                    </label>
                </div>
            </fieldset>

            <fieldset className="min-w-0 border-0 p-0 m-0 mt-4" data-testid="ea-income-tax-section-allowances">
                <legend className="text-sm font-semibold text-primary"><Trans>Pauschalen und Arbeitszimmer</Trans></legend>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mt-2">
                    <label className="form-control">
                        {/* #178: the KZ badge carries `9215 / 9217`; without wrapping
                            on the label and a non-shrinking pill, the space inside
                            the badge broke it out of the fixed-height pill. */}
                        <span className="label-text flex flex-wrap items-center gap-2 min-w-0">
                            <Trans>Ergonomisches Mobiliar</Trans>
                            <span className="badge badge-outline whitespace-nowrap shrink-0">{KZ_ERGONOMICS}</span>
                            <EaHelpPopover help={help.data?.help.find((row) => row.kz === KZ_ERGONOMICS)}/>
                        </span>
                        <input
                            type="text"
                            inputMode="decimal"
                            aria-label={t`Ergonomisches Mobiliar (E39)`}
                            aria-invalid={ergonomicsError !== null}
                            aria-describedby={ergonomicsError !== null ? 'ea-income-tax-ergonomics-error' : undefined}
                            className="input input-bordered"
                            value={ergonomicsEuro}
                            onChange={(event) => { setErgonomicsEuro(event.target.value); markStale(); }}
                            onBlur={formatOnBlur(ergonomicsEuro, setErgonomicsEuro)}
                        />
                        {ergonomicsError !== null && <span id="ea-income-tax-ergonomics-error" className="text-sm text-error-strong" role="alert">{ergonomicsError}</span>}
                    </label>
                    <label className="form-control">
                        <span className="label-text flex flex-wrap items-center gap-2 min-w-0">
                            <Trans>Arbeitsplatzpauschale</Trans>
                            <span className="badge badge-outline whitespace-nowrap shrink-0" data-testid="ea-kz-workplace">{KZ_WORKPLACE}</span>
                            <EaHelpPopover help={help.data?.help.find((row) => row.kz === '9215')}/>
                        </span>
                        <input
                            type="text"
                            inputMode="decimal"
                            aria-label={t`Arbeitsplatzpauschale (E40)`}
                            aria-invalid={workplaceError !== null}
                            aria-describedby={workplaceError !== null ? 'ea-income-tax-workplace-error' : undefined}
                            className="input input-bordered"
                            value={workplaceEuro}
                            onChange={(event) => { setWorkplaceEuro(event.target.value); markStale(); }}
                            onBlur={formatOnBlur(workplaceEuro, setWorkplaceEuro)}
                        />
                        {workplaceError !== null && <span id="ea-income-tax-workplace-error" className="text-sm text-error-strong" role="alert">{workplaceError}</span>}
                    </label>
                    <label className="form-control">
                        <span className="label-text">{officeLabel}</span>
                        <input
                            type="text"
                            inputMode="decimal"
                            aria-label={officeLabel}
                            aria-invalid={officeError !== null}
                            aria-describedby={officeError !== null ? 'ea-income-tax-office-error' : undefined}
                            className="input input-bordered"
                            value={officeEuro}
                            onChange={(event) => { setOfficeEuro(event.target.value); markStale(); }}
                            onBlur={formatOnBlur(officeEuro, setOfficeEuro)}
                        />
                        {officeError !== null && (
                            <span id="ea-income-tax-office-error" className="text-sm text-error-strong" role="alert">{officeError}</span>
                        )}
                    </label>
                </div>
            </fieldset>

            <fieldset className="min-w-0 border-0 p-0 m-0 mt-4" data-testid="ea-income-tax-section-forecast">
                <legend className="text-sm font-semibold text-primary"><Trans>Prognosewerte</Trans></legend>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mt-2">
                    <label className="form-control">
                        <span className="label-text">{prognoseLabel}</span>
                        {/* #235: Ja/Nein is already alphabetical. */}
                        <select
                            className="select select-bordered"
                            aria-label={prognoseLabel}
                            value={prognose}
                            onChange={(event) => { setPrognose(event.target.value); markStale(); }}
                        >
                            <option value="">—</option>
                            <option value="ja"><Trans>Ja</Trans></option>
                            <option value="nein"><Trans>Nein</Trans></option>
                        </select>
                    </label>
                    <label className="form-control">
                        <span className="label-text">{businessForecastLabel}</span>
                        <input
                            type="text"
                            inputMode="decimal"
                            aria-label={businessForecastLabel}
                            aria-invalid={businessForecastError !== null}
                            aria-describedby={businessForecastError !== null ? 'ea-income-tax-business-forecast-error' : undefined}
                            className="input input-bordered"
                            value={businessForecastEuro}
                            onChange={(event) => { setBusinessForecastEuro(event.target.value); markStale(); }}
                            onBlur={formatOnBlur(businessForecastEuro, setBusinessForecastEuro)}
                        />
                        {businessForecastError !== null && (
                            <span id="ea-income-tax-business-forecast-error" className="text-sm text-error-strong" role="alert">{businessForecastError}</span>
                        )}
                    </label>
                    <label className="form-control">
                        <span className="label-text">{rentalForecastLabel}</span>
                        <input
                            type="text"
                            inputMode="decimal"
                            aria-label={rentalForecastLabel}
                            aria-invalid={rentalForecastError !== null}
                            aria-describedby={rentalForecastError !== null ? 'ea-income-tax-rental-forecast-error' : undefined}
                            className="input input-bordered"
                            value={rentalForecastEuro}
                            onChange={(event) => { setRentalForecastEuro(event.target.value); markStale(); }}
                            onBlur={formatOnBlur(rentalForecastEuro, setRentalForecastEuro)}
                        />
                        {rentalForecastError !== null && (
                            <span id="ea-income-tax-rental-forecast-error" className="text-sm text-error-strong" role="alert">{rentalForecastError}</span>
                        )}
                    </label>
                </div>
            </fieldset>

            {/* #219: die einzige Berechnungsaktion steht nach allen Eingabefeldern. */}
            <div className="form-actions mt-4">
                <button type="button" className="btn btn-primary" onClick={submit} disabled={!isValid || isLoading}>
                    <Trans>Steuer berechnen</Trans>
                </button>
            </div>

            {result && isStale && (
                <div className="alert alert-warning mt-4" role="status" data-testid="ea-income-tax-stale">
                    <span><Trans>Ergebnis veraltet: Die Eingaben haben sich geändert. Bitte neu berechnen.</Trans></span>
                </div>
            )}

            <details className="mt-4 rounded-box border border-base-300 p-3">
                <summary className="cursor-pointer font-medium"><Trans>Ausfüllhilfe je Kennzahl</Trans></summary>
                <ul className="mt-3 space-y-2">
                    {(help.data?.help ?? []).map((row) => (
                        <li key={`${row.kz}-${row.bezeichnung}`} className="flex items-center gap-2 text-sm">
                            <span className="badge badge-outline">{row.kz}</span>
                            <span>{row.bezeichnung}</span>
                            <EaHelpPopover help={row}/>
                        </li>
                    ))}
                </ul>
            </details>

            {error && (
                <div className="alert alert-error mt-4" role="alert">
                    <span>{error}</span>
                </div>
            )}

            {result && (
                <>
                    <dl className="grid grid-cols-1 sm:grid-cols-3 gap-4 mt-6">
                        <div>
                            <dt className="text-sm opacity-60"><Trans>Grundfreibetrag</Trans></dt>
                            <dd className="text-xl font-semibold">{cents(result.basic_allowance_cents)}</dd>
                        </div>
                        <div>
                            <dt className="text-sm opacity-60"><Trans>Zu versteuernder Gewinn</Trans></dt>
                            <dd className="text-xl font-semibold">{cents(result.taxable_cents)}</dd>
                        </div>
                        <div>
                            <dt className="text-sm opacity-60"><Trans>Einkommensteuer</Trans></dt>
                            <dd className="text-xl font-semibold text-primary">{cents(result.income_tax_cents)}</dd>
                        </div>
                    </dl>

                    <div className="overflow-x-auto mt-6">
                        <table className="table table-sm">
                            <thead>
                                <tr>
                                    <th scope="col"><Trans>Stufe</Trans></th>
                                    <th scope="col" className="text-right"><Trans>Von</Trans></th>
                                    <th scope="col" className="text-right"><Trans>Bis</Trans></th>
                                    <th scope="col" className="text-right"><Trans>Satz</Trans></th>
                                </tr>
                            </thead>
                            <tbody>
                                {result.stages.map((stage, index) => (
                                    <tr key={`${stage.from_cents}-${stage.rate_per_10000}`}>
                                        <td>{index + 1}</td>
                                        <td className="text-right">{cents(stage.from_cents)}</td>
                                        <td className="text-right">{stage.to_cents === null ? <Trans>offen</Trans> : cents(stage.to_cents)}</td>
                                        {/* `rate_per_10000` is already basis points, the unit
                                            `formatPercent` expects: 2000 → "20,00 %". */}
                                        <td className="text-right">{formatPercent(stage.rate_per_10000)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>

                    {kzEntries.length > 0 && (
                        <div className="mt-6">
                            <h3 className="font-semibold"><Trans>Weitere Kennzahlen</Trans></h3>
                            <div className="overflow-x-auto mt-2">
                                <table className="table table-sm">
                                    <thead>
                                        <tr>
                                            <th scope="col"><Trans>Kennzahl</Trans></th>
                                            <th scope="col" className="text-right"><Trans>Betrag</Trans></th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {kzEntries.map(([code, value]) => (
                                            <tr key={code}>
                                                <td>{kzLabel(code)}</td>
                                                <td className="text-right">{cents(value)}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        </div>
                    )}

                    {(steuerbilanzEntries.length > 0 || pauschalen) && (
                        <div className="mt-6">
                            <h3 className="font-semibold"><Trans>Steuerbilanz</Trans></h3>
                            {steuerbilanzEntries.length > 0 && (
                                <div className="overflow-x-auto mt-2">
                                    <table className="table table-sm">
                                        <thead>
                                            <tr>
                                                <th scope="col"><Trans>Position</Trans></th>
                                                <th scope="col" className="text-right"><Trans>Betrag</Trans></th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {steuerbilanzEntries.map(([key, value]) => (
                                                <tr key={key}>
                                                    <td>{steuerbilanzLabel(key)}</td>
                                                    <td className="text-right">{cents(value)}</td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            )}
                            {pauschalen && (pauschalen.e40_label || pauschalen.e39_label) && (
                                <div className="mt-3 rounded-box border border-base-300 p-3">
                                    <h4 className="text-sm font-medium"><Trans>Einordnung der Pauschalen</Trans></h4>
                                    <ul className="mt-1 text-sm space-y-1">
                                        {e40Code && (
                                            <li><Trans>E1A {e40Code}: {e40Label}</Trans></li>
                                        )}
                                        {e39Code && (
                                            <li><Trans>E1A {e39Code}: {e39Label}</Trans></li>
                                        )}
                                    </ul>
                                </div>
                            )}
                            {pauschalen && (pauschalen.e40_warning || pauschalen.e39_warning) && (
                                <div className="mt-3 space-y-1">
                                    {pauschalen.e40_warning && (
                                        <p className="text-sm text-warning-strong" role="status">{pauschalen.e40_warning}</p>
                                    )}
                                    {pauschalen.e39_warning && (
                                        <p className="text-sm text-warning-strong" role="status">{pauschalen.e39_warning}</p>
                                    )}
                                </div>
                            )}
                        </div>
                    )}

                    {allocationRows.length > 0 && (
                        <div className="mt-6">
                            <h3 className="font-semibold"><Trans>Aufteilung der Einkommensteuer</Trans></h3>
                            <div className="overflow-x-auto mt-2">
                                <table className="table table-sm">
                                    <thead>
                                        <tr>
                                            <th scope="col"><Trans>Kennzahl</Trans></th>
                                            <th scope="col"><Trans>Bezeichnung</Trans></th>
                                            <th scope="col" className="text-right"><Trans>Betrag</Trans></th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {allocationRows.map((row) => (
                                            <tr key={row.code}>
                                                <td className="font-mono">{row.code}</td>
                                                <td>{row.label}</td>
                                                <td className="text-right">
                                                    {row.value === undefined || row.value === null ? '—' : cents(row.value)}
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        </div>
                    )}
                </>
            )}

            {e1Rows.length > 0 && (
                <div className="mt-6">
                    {/* AW-12/AW-08: Zeitraum an der Überschrift; die Tabelle hängt per aria-labelledby daran. */}
                    <h3 className="font-semibold" id="ea-e1-by-code-heading">
                        {e1ByCode !== undefined && month !== undefined && year !== undefined
                            ? <Trans>E1A/E1B je Kennzahl — {e1MonthName} {year}</Trans>
                            : year !== undefined
                                ? <Trans>E1A/E1B je Kennzahl — {year}</Trans>
                                : <Trans>E1A/E1B je Kennzahl</Trans>}
                    </h3>
                    <div className="overflow-x-auto mt-2">
                        <table className="table table-sm" aria-labelledby="ea-e1-by-code-heading">
                            <thead>
                                <tr>
                                    <th scope="col"><Trans>Kennzahl</Trans></th>
                                    <th scope="col" className="text-right"><Trans>Einnahmen</Trans></th>
                                    <th scope="col" className="text-right"><Trans>Ausgaben</Trans></th>
                                    <th scope="col" className="text-right"><Trans>Saldo</Trans></th>
                                </tr>
                            </thead>
                            <tbody>
                                {e1Rows.map((row) => (
                                    <tr key={`${row.group}-${row.code}`} data-testid={`ea-e1-row-${row.group}-${row.code}`}>
                                        <td className="font-mono">{row.group} {row.code}</td>
                                        {/* #252: null (alter Cache) und 0 (gebuchte andere Seite) sind beide kein Betrag. */}
                                        <td className="text-right">
                                            {row.income_cents === null || row.income_cents === 0 ? '—' : cents(row.income_cents)}
                                        </td>
                                        <td className="text-right">
                                            {row.expense_cents === null || row.expense_cents === 0 ? '—' : cents(row.expense_cents)}
                                        </td>
                                        <td
                                            data-testid="ea-e1-saldo"
                                            className={row.saldo_cents < 0
                                                ? 'text-right font-semibold text-rose-700'
                                                : row.saldo_cents > 0
                                                    ? 'text-right font-semibold text-emerald-700'
                                                    : 'text-right font-semibold'}
                                        >
                                            {row.saldo_cents > 0 ? `+${cents(row.saldo_cents)}` : cents(row.saldo_cents)}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}
        </div>
    );
}
