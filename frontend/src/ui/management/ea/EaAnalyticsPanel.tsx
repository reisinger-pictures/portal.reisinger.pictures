import {useState, type ReactNode} from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import {apiDownload} from '../../../api';
import {monthPdfFailure} from '../../../logic/eaMonthlySignatureUpload';
import {formatEuro} from '../../../logic/formatCurrency';
import {saveDownloadedFile} from '../../../logic/saveDownloadedFile';
import {
    EUR_MONTHS as MONTHS,
    eaExportYearUrl,
    eaPdfAnnualUrl,
    prepareEaClosing,
    useEaAnalytics,
    type EaAnalyticsRow,
} from '../../../logic/useEa';

const cents = (value: number): string => formatEuro(value / 100);

interface Props {
    year: number;
}

interface TableProps {
    heading: ReactNode;
    rows: EaAnalyticsRow[];
}

function MarginTable({heading, rows}: TableProps) {
    if (rows.length === 0) {
        return (
            <div className="mt-4">
                <h3 className="font-semibold">{heading}</h3>
                <p className="text-sm opacity-70 mt-1">
                    <Trans>Für diese Auswertung liegen noch keine Daten vor. Erfassen Sie zuerst Buchungen im Journal.</Trans>
                </p>
            </div>
        );
    }

    return (
        <div className="mt-4">
            <h3 className="font-semibold">{heading}</h3>
            <div className="overflow-x-auto">
                <table className="table table-sm">
                    <thead>
                        <tr>
                            <th><Trans>Name</Trans></th>
                            <th className="text-right"><Trans>Umsatz</Trans></th>
                            <th className="text-right"><Trans>Kosten</Trans></th>
                            <th className="text-right"><Trans>Marge</Trans></th>
                        </tr>
                    </thead>
                    <tbody>
                        {rows.map((row) => (
                            <tr key={row.name}>
                                <td>{row.name}</td>
                                <td className="text-right">{cents(row.revenue_cents)}</td>
                                <td className="text-right">{cents(row.cost_cents)}</td>
                                <td className="text-right font-semibold">{cents(row.margin_cents)}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
        </div>
    );
}

export default function EaAnalyticsPanel({year}: Props) {
    const analytics = useEaAnalytics(year);
    const [isPreparingAnnual, setIsPreparingAnnual] = useState(false);
    const [annualError, setAnnualError] = useState<string | null>(null);

    if (analytics.isLoading) {
        return (
            <div className="card bg-base-100 border border-base-300 shadow-sm" role="status">
                <div className="card-body p-6">
                    <span className="loading loading-spinner loading-md" aria-hidden="true"/>
                    <p className="mt-2"><Trans>Auswertungen werden geladen …</Trans></p>
                </div>
            </div>
        );
    }

    if (analytics.error || !analytics.data) {
        return (
            <div className="card bg-base-100 border border-base-300 shadow-sm" role="alert">
                <div className="card-body p-6">
                    <h2 className="card-title text-primary"><Trans>Auswertungen nicht verfügbar</Trans></h2>
                    <p>
                        <Trans>Die Auswertungen konnten nicht geladen werden. Prüfen Sie Ihre Verbindung und laden Sie sie erneut.</Trans>
                    </p>
                    <div>
                        <button type="button" className="btn btn-primary btn-sm" onClick={() => void analytics.mutate()}>
                            <Trans>Erneut laden</Trans>
                        </button>
                    </div>
                </div>
            </div>
        );
    }

    const data = analytics.data;
    const hasMonths = data.by_month.some(
        (month) => month.income_cents !== 0 || month.expense_cents !== 0 || month.profit_cents !== 0,
    );

    /** #384: Vorbereitung und Download laufen nur aus diesem Klick, nie beim Rendern. */
    const downloadAnnual = async () => {
        if (isPreparingAnnual) return;
        setIsPreparingAnnual(true);
        setAnnualError(null);
        try {
            await prepareEaClosing(year);
            const {blob, filename} = await apiDownload(eaPdfAnnualUrl(year));
            saveDownloadedFile(blob, filename, `Jahresbericht-${year}.pdf`);
        } catch (cause) {
            setAnnualError(monthPdfFailure(
                cause,
                t`Die Jahresübersicht konnte nicht heruntergeladen werden.`,
            ).message);
        } finally {
            setIsPreparingAnnual(false);
        }
    };

    return (
        <div className="card bg-base-100 border border-base-300 shadow-sm">
            <div className="card-body p-6">
                <h2 className="card-title text-primary"><Trans>Auswertungen</Trans></h2>
                <p className="text-sm opacity-70">
                    <Trans>Umsatz und Marge je Kunde und Projekt sowie der Verlauf über das Jahr. Die Werte kommen aus dem Journal und werden nicht im Browser nachgerechnet.</Trans>
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                    <button type="button" className="btn btn-outline btn-sm"
                            data-testid="ea-pdf-annual"
                            aria-busy={isPreparingAnnual}
                            disabled={isPreparingAnnual}
                            onClick={() => void downloadAnnual()}>
                        <Trans>Jahresübersicht als PDF</Trans>
                    </button>
                    <a href={eaExportYearUrl(year, 'signed')}
                       className="btn btn-outline btn-sm"
                       data-testid="ea-export-year-signed"
                       title={t`Signierten Jahresbericht als PDF herunterladen; ohne signierte Fassung meldet der Server einen Fehler`}>
                        <Trans>Signiertes Jahres-PDF herunterladen</Trans>
                    </a>
                    <a href={eaExportYearUrl(year, 'all')}
                       className="btn btn-outline btn-sm"
                       data-testid="ea-export-year-all"
                       title={t`Jahresbericht und alle Belege als ZIP-Archiv herunterladen`}>
                        <Trans>Alles als ZIP herunterladen</Trans>
                    </a>
                </div>
                {isPreparingAnnual && (
                    <p className="alert alert-info text-sm" role="status" data-testid="ea-pdf-annual-working">
                        <span className="loading loading-spinner loading-sm" aria-hidden="true"/>
                        <Trans>Die Jahresübersicht wird vorbereitet …</Trans>
                    </p>
                )}
                {annualError && (
                    <p className="alert alert-warning text-sm" role="alert" data-testid="ea-pdf-annual-error">
                        {annualError}
                    </p>
                )}

                <MarginTable heading={<Trans>Kunden</Trans>} rows={data.by_customer}/>
                <MarginTable heading={<Trans>Projekte</Trans>} rows={data.by_project}/>

                <div className="mt-4">
                    <h3 className="font-semibold"><Trans>Monate</Trans></h3>
                    {!hasMonths ? (
                        <p className="text-sm opacity-70 mt-1">
                            <Trans>Noch keine Monatswerte vorhanden. Sobald Buchungen vorliegen, erscheint der Verlauf hier.</Trans>
                        </p>
                    ) : (
                        <div className="overflow-x-auto">
                            <table className="table table-sm">
                                <thead>
                                    <tr>
                                        <th><Trans>Monat</Trans></th>
                                        <th className="text-right"><Trans>Einnahmen</Trans></th>
                                        <th className="text-right"><Trans>Ausgaben</Trans></th>
                                        <th className="text-right"><Trans>Ergebnis</Trans></th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {data.by_month.map((row) => (
                                        <tr key={row.month}>
                                            <td>{MONTHS[row.month - 1] ?? row.month}</td>
                                            <td className="text-right">{cents(row.income_cents)}</td>
                                            <td className="text-right">{cents(row.expense_cents)}</td>
                                            <td className="text-right font-semibold">{cents(row.profit_cents)}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}
