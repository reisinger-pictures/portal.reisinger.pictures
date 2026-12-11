import { useState } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { formatEuro } from '../../../logic/formatCurrency';
import { compareGerman, sortGerman } from '../../../logic/sortGerman';
import {
    EUR_MONTHS,
    type EaSettings,
    type EaSvMonthly,
    type EaSvPreparedBooking,
    type EaSummary,
} from '../../../logic/useEa';

const cents = (value: number): string => formatEuro(value / 100);

/** EUE-014: der Server liefert den Hinweis aus dem bereits gedeckelten SV-Basiswert. */
type SvMonthlyRow = EaSvMonthly & {base_at_cap_hint?: string | null};

/** Mode codes stay uppercase abbreviations; the phrase is never uppercased. */
function svModeLabel(mode: string | undefined): string {
    switch (mode) {
        case 'uv_only': return t`nur Unfallversicherung`;
        case 'gsvg': return t`GSVG`;
        case 'ns_gsvg': return t`NS_GSVG`;
        case 'fsvg': return t`FSVG`;
        default: return mode ? mode.toUpperCase() : t`Unbekannt`;
    }
}

const SV_MODES = ['gsvg', 'fsvg', 'ns_gsvg', 'uv_only'] as const;

interface Props {
    summary?: EaSummary;
    settings?: EaSettings;
    isLoading: boolean;
    error: unknown;
    onRetry: () => void;
    /** #179: öffnet den normalen Ausgaben-Dialog mit dem SV-Entwurf. */
    onPrepareSvBooking?: (prepared: EaSvPreparedBooking) => void;
}

export default function EaOverviewPanel({summary, settings, isLoading, error, onRetry, onPrepareSvBooking}: Props) {
    const [customerFilter, setCustomerFilter] = useState('');
    const [projectFilter, setProjectFilter] = useState('');
    const [svModeFilter, setSvModeFilter] = useState('');

    if (isLoading) {
        return (
            <div className="card bg-base-100 border border-base-300 shadow-sm" role="status">
                <div className="card-body p-6">
                    <span className="loading loading-spinner loading-md" aria-hidden="true"/>
                    <p className="mt-2"><Trans>Übersicht wird geladen …</Trans></p>
                </div>
            </div>
        );
    }

    if (error || !summary) {
        return (
            <div className="card bg-base-100 border border-base-300 shadow-sm" role="alert">
                <div className="card-body p-6">
                    <h2 className="card-title text-primary"><Trans>Übersicht nicht verfügbar</Trans></h2>
                    <p><Trans>Die Buchhaltungsdaten konnten nicht geladen werden. Prüfen Sie Ihre Verbindung und versuchen Sie es erneut.</Trans></p>
                    <div>
                        <button type="button" className="btn btn-primary btn-sm min-h-11 md:min-h-0" onClick={onRetry}>
                            <Trans>Erneut laden</Trans>
                        </button>
                    </div>
                </div>
            </div>
        );
    }

    // Der formatierte Betrag ist kein Schlüssel: ohne Buchungen sind alle vier
    // Karten „0,00 €“ und React meldet doppelte Keys. Die Bedeutung bleibt
    // stabil, unabhängig vom Wert.
    const cards = [
        {id: 'income', label: <Trans>Einnahmen</Trans>, value: cents(summary.income_cents), tone: 'text-success-strong'},
        {id: 'expense', label: <Trans>Ausgaben betrieblich</Trans>, value: cents(summary.expense_cents), tone: 'text-error-strong'},
        {id: 'afa', label: <Trans>Abschreibungen</Trans>, value: cents(summary.afa_cents), tone: 'text-warning-strong'},
        // F1: negativ → error-strong wie die Salden, positiv → success-strong,
        // null neutral — nie pauschal primär.
        {id: 'profit', label: <Trans>Gewinn</Trans>, value: cents(summary.profit_cents),
            tone: summary.profit_cents < 0 ? 'text-error-strong'
                : (summary.profit_cents > 0 ? 'text-success-strong' : 'text-base-content')},
    ];

    const year = summary.year;
    const entryCount = summary.entry_count;
    const assetCount = summary.asset_count;
    const defaultShare = settings?.default_business_share;
    const svMode = settings?.sv_mode;
    const svLabel = svModeLabel(svMode);
    const kleinunternehmerLabel = settings?.kleinunternehmer ? t`Ja` : t`Nein`;

    const svMonthly: SvMonthlyRow[] = summary.sv_monthly ?? [];
    const svBaseHint = svMonthly.find((row) => row.base_at_cap_hint)?.base_at_cap_hint;
    const svReminder = summary.sv_reminder;
    const svPrepared = svReminder?.prepared_booking ?? null;
    const svOpenQuarters = svReminder?.open_quarters ?? [];
    const insuranceBlocks = summary.insurance_blocks ?? [];
    const afaCard = summary.afa_card;
    const byCustomer = summary.by_customer ?? [];

    // #235: German alphabetical order (the default `.sort()` is codepoint order).
    const customers = Array.from(new Set(byCustomer.map((row) => row.customer))).sort(compareGerman);
    const projects = Array.from(new Set(byCustomer.map((row) => row.project))).sort(compareGerman);
    // #235: SV modes are ordered by their rendered German label, not by code.
    const sortedSvModes = sortGerman(SV_MODES, (mode) => svModeLabel(mode));
    const visibleCustomerRows = byCustomer.filter((row) =>
        (customerFilter === '' || row.customer === customerFilter)
        && (projectFilter === '' || row.project === projectFilter),
    );
    // MS-18: nur die Blockbezeichnung selbst wird geprüft. Früher stand der
    // gewählte Modus-Code in der Prüfzeichenkette und traf dadurch jeden Block.
    const visibleInsuranceBlocks = insuranceBlocks.filter((row) => {
        if (svModeFilter === '') return true;
        const label = row.label.toLowerCase();
        return label.includes(svModeFilter.toLowerCase()) || label.includes(svModeLabel(svModeFilter).toLowerCase());
    });

    return (
        <div className="card bg-base-100 border border-base-300 shadow-sm">
            <div className="card-body p-6">
                <h2 className="card-title text-primary"><Trans>Übersicht {year}</Trans></h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mt-2">
                    {cards.map((card) => (
                        <div key={card.id} className="rounded-box border border-base-300 p-4">
                            <div className="text-sm opacity-60">{card.label}</div>
                            <div data-testid={`ea-summary-value-${card.id}`} className={`text-2xl font-bold ${card.tone}`}>{card.value}</div>
                        </div>
                    ))}
                </div>
                <p className="text-sm opacity-70 mt-4">
                    <Trans>{entryCount} Buchungen und {assetCount} Anlagegüter im Wirtschaftsjahr.</Trans>
                </p>
                {/* MS-19: im leeren Jahr führt die Übersicht zum nächsten Schritt,
                    statt nur vier Null-Karten zu zeigen. */}
                {entryCount === 0 && (
                    <p className="text-sm mt-1" data-testid="ea-overview-empty-hint">
                        <Trans>Noch keine Buchungen in {year}. Erfassen Sie eine Einnahme oder Ausgabe im Bereich „Buchungen“ — Auswertung und Sozialversicherung füllen sich daraus.</Trans>
                    </p>
                )}
                {settings && (
                    <p className="text-sm opacity-70">
                        <Trans>Standard-Betriebsanteil: {defaultShare} %, Sozialversicherung: {svLabel}, Kleinunternehmer: {kleinunternehmerLabel}.</Trans>
                    </p>
                )}

                <div className="divider my-4"/>

                <h3 className="font-semibold"><Trans>Sozialversicherung je Monat</Trans></h3>
                {svReminder?.message && (
                    <p className="alert alert-warning mt-2" role="status">{svReminder.message}</p>
                )}
                {svOpenQuarters.length > 0 && (
                    <ul className="mt-2 space-y-2" data-testid="ea-sv-missing">
                        {svOpenQuarters.map((quarter) => (
                            <li key={quarter}
                                className="flex flex-wrap items-center justify-between gap-2 rounded-box border border-warning p-3">
                                <span className="flex flex-wrap items-center gap-2">
                                    <span className="badge badge-warning badge-sm"><Trans>fehlt</Trans></span>
                                    <span>
                                        <Trans>Sozialversicherung Q{quarter} {year}</Trans>
                                    </span>
                                </span>
                                {svPrepared !== null && svPrepared.quarter === quarter && onPrepareSvBooking && (
                                    <button type="button" className="btn btn-warning btn-sm min-h-11 md:min-h-0"
                                        onClick={() => onPrepareSvBooking(svPrepared)}>
                                        <Trans>SV-Buchung vorbereiten</Trans>
                                    </button>
                                )}
                            </li>
                        ))}
                    </ul>
                )}
                {svBaseHint && (
                    <p className="alert alert-info mt-2" role="status">{svBaseHint}</p>
                )}
                {svMonthly.length === 0 ? (
                    <p className="text-sm opacity-70 mt-1">
                        <Trans>Für dieses Jahr sind keine monatlichen Sozialversicherungswerte hinterlegt.</Trans>
                    </p>
                ) : (
                    <div className="overflow-x-auto mt-2">
                        <table className="table table-sm">
                            <thead>
                                <tr>
                                    <th scope="col"><Trans>Monat</Trans></th>
                                    {/* MS-18: die Kürzel ausschreiben — KV/PV/SVS/UV sind ohne Erklärung nicht lesbar. */}
                                    <th scope="col" className="text-right"><Trans>Krankenversicherung (KV)</Trans></th>
                                    <th scope="col" className="text-right"><Trans>Pensionsversicherung (PV)</Trans></th>
                                    <th scope="col" className="text-right"><Trans>Selbständigenvorsorge (SVS)</Trans></th>
                                    <th scope="col" className="text-right"><Trans>Unfallversicherung (UV)</Trans></th>
                                </tr>
                            </thead>
                            <tbody>
                                {svMonthly.map((row) => (
                                    <tr key={row.month}>
                                        <td>{EUR_MONTHS[row.month - 1] ?? row.month}</td>
                                        <td className="text-right">{cents(row.kv_cents)}</td>
                                        <td className="text-right">{cents(row.pv_cents)}</td>
                                        <td className="text-right">{cents(row.svs_cents)}</td>
                                        <td className="text-right">{cents(row.uv_cents)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}

                <div className="divider my-4"/>

                <div className="flex flex-wrap items-center justify-between gap-3">
                    <h3 className="font-semibold"><Trans>Weitere Versicherungen</Trans></h3>
                    <label className="form-control">
                        <span className="label-text"><Trans>SV-Modus</Trans></span>
                        <select
                            className="select select-bordered select-sm min-h-11 md:min-h-0"
                            value={svModeFilter}
                            onChange={(event) => setSvModeFilter(event.target.value)}
                        >
                            <option value=""><Trans>Alle Modi</Trans></option>
                            {sortedSvModes.map((mode) => (
                                <option key={mode} value={mode}>{svModeLabel(mode)}</option>
                            ))}
                        </select>
                    </label>
                </div>
                {/* MS-18: der Filter sucht nach dem SV-Modus in der Blockbezeichnung — die Wirkung muss am Feld stehen,
                    sonst wirkt ein leeres Ergebnis wie ein fehlender Datensatz. */}
                <p className="text-xs opacity-70 mt-1">
                    <Trans>Der SV-Modus-Filter zeigt nur Blöcke, deren Bezeichnung den gewählten Modus enthält.</Trans>
                </p>
                {visibleInsuranceBlocks.length === 0 ? (
                    <p className="text-sm opacity-70 mt-1">
                        <Trans>Keine weiteren Versicherungen für diesen Filter hinterlegt.</Trans>
                    </p>
                ) : (
                    <ul className="mt-2 space-y-2">
                        {visibleInsuranceBlocks.map((block) => (
                            <li key={block.label} className="flex flex-wrap items-center justify-between rounded-box border border-base-300 p-3">
                                <span>{block.label}</span>
                                <span className="font-semibold">{cents(block.monthly_cents)} <Trans>monatlich</Trans></span>
                            </li>
                        ))}
                    </ul>
                )}

                <div className="divider my-4"/>

                <h3 className="font-semibold"><Trans>Abschreibungen</Trans></h3>
                {afaCard ? (
                    <dl className="grid grid-cols-1 sm:grid-cols-3 gap-3 mt-2">
                        <div className="rounded-box border border-base-300 p-3">
                            <dt className="text-xs opacity-60"><Trans>Betriebliche AfA</Trans></dt>
                            <dd className="font-semibold">{cents(afaCard.booking_cents)}</dd>
                        </div>
                        <div className="rounded-box border border-base-300 p-3">
                            <dt className="text-xs opacity-60"><Trans>Privatanteil</Trans></dt>
                            <dd className="font-semibold">{cents(afaCard.private_cents)}</dd>
                        </div>
                        <div className="rounded-box border border-base-300 p-3">
                            <dt className="text-xs opacity-60"><Trans>Restbuchwert</Trans></dt>
                            <dd className="font-semibold">{cents(afaCard.residual_cents)}</dd>
                        </div>
                    </dl>
                ) : (
                    <p className="text-sm opacity-70 mt-1">
                        <Trans>Für dieses Jahr sind keine AfA-Werte hinterlegt.</Trans>
                    </p>
                )}
                {/* #372: gesondert von der AfA — die Summe der automatischen
                    Nutzungseinlage-Buchungen (31.12.) ist keine Abschreibung. */}
                <p className="text-sm mt-2" data-testid="ea-nutzungseinlage-total">
                    <span className="font-semibold"><Trans>Höhe der Nutzungseinlage</Trans>:</span>{' '}
                    <span>{cents(summary.nutzungseinlage_cents ?? 0)}</span>
                </p>

                <div className="divider my-4"/>

                <div className="flex flex-wrap items-end gap-3">
                    <h3 className="font-semibold mr-auto"><Trans>Kunden und Projekte</Trans></h3>
                    <label className="form-control">
                        <span className="label-text"><Trans>Kunde</Trans></span>
                        <select
                            className="select select-bordered select-sm min-h-11 md:min-h-0"
                            value={customerFilter}
                            onChange={(event) => setCustomerFilter(event.target.value)}
                        >
                            <option value=""><Trans>Alle Kunden</Trans></option>
                            {customers.map((customer) => (
                                <option key={customer} value={customer}>{customer}</option>
                            ))}
                        </select>
                    </label>
                    <label className="form-control">
                        <span className="label-text"><Trans>Projekt</Trans></span>
                        <select
                            className="select select-bordered select-sm min-h-11 md:min-h-0"
                            value={projectFilter}
                            onChange={(event) => setProjectFilter(event.target.value)}
                        >
                            <option value=""><Trans>Alle Projekte</Trans></option>
                            {projects.map((project) => (
                                <option key={project} value={project}>{project}</option>
                            ))}
                        </select>
                    </label>
                </div>
                {visibleCustomerRows.length === 0 ? (
                    <p className="text-sm opacity-70 mt-1">
                        <Trans>Keine Kunden- oder Projektdaten für diesen Filter vorhanden.</Trans>
                    </p>
                ) : (
                    <div className="overflow-x-auto mt-2">
                        <table className="table table-sm">
                            <thead>
                                <tr>
                                    <th scope="col"><Trans>Kunde</Trans></th>
                                    <th scope="col"><Trans>Projekt</Trans></th>
                                    <th scope="col" className="text-right"><Trans>Umsatz</Trans></th>
                                    <th scope="col" className="text-right"><Trans>Kosten</Trans></th>
                                    <th scope="col" className="text-right"><Trans>Deckungsbeitrag</Trans></th>
                                </tr>
                            </thead>
                            <tbody>
                                {visibleCustomerRows.map((row) => (
                                    <tr key={`${row.customer}-${row.project}`}>
                                        <td>{row.customer}</td>
                                        <td>{row.project}</td>
                                        <td className="text-right">{cents(row.revenue_cents)}</td>
                                        <td className="text-right">{cents(row.cost_cents)}</td>
                                        <td className="text-right font-semibold">{cents(row.margin_cents)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>
        </div>
    );
}
