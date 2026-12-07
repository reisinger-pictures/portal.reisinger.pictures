import { Trans } from '@lingui/react/macro';
import { useState } from 'react';
import { Navigate } from 'react-router-dom';
import { usePermissions } from '../../logic/usePermissions';
import { formatMcpRelativeTime, useMcpUsage } from '../../logic/useMcpAccess';
import PageLayout from '../components/PageLayout';

/**
 * Super-admin-only evaluation of MCP calls. The response never carries raw IP
 * addresses; this view deliberately has no column or fallback that could
 * render one even if a backend payload grew an extra field.
 */
export default function ManagementMcpUsageView() {
    const { isSuperAdmin } = usePermissions();
    const [days, setDays] = useState(30);
    const { rows, error, isLoading } = useMcpUsage(days, isSuperAdmin);

    if (!isSuperAdmin) return <Navigate to="/" replace/>;

    return (
        <PageLayout currentView="mcp-usage">
            <div className="p-4 md:p-8 w-full max-w-6xl mx-auto">
                <h1 className="text-3xl font-bold"><Trans>MCP-Nutzung</Trans></h1>
                <p className="mt-2 opacity-80">
                    <Trans>
                        Auswertung der MCP-Aufrufe je Nutzer und Zugang. IP-Adressen werden hier nicht angezeigt.
                    </Trans>
                </p>

                <div className="form-control max-w-xs my-4">
                    <label className="label" htmlFor="mcp-usage-days">
                        <span className="label-text font-bold"><Trans>Zeitraum</Trans></span>
                    </label>
                    <select
                        id="mcp-usage-days"
                        className="select select-bordered w-full"
                        value={days}
                        onChange={event => setDays(Number(event.target.value))}
                    >
                        <option value={7}><Trans>Letzte 7 Tage</Trans></option>
                        <option value={30}><Trans>Letzte 30 Tage</Trans></option>
                        <option value={90}><Trans>Letzte 90 Tage</Trans></option>
                    </select>
                </div>

                {error && (
                    <p role="alert" className="alert alert-error">
                        <Trans>Nutzungsdaten konnten nicht geladen werden.</Trans>
                    </p>
                )}
                {isLoading && <p role="status"><Trans>Nutzungsdaten werden geladen …</Trans></p>}
                {!isLoading && !error && rows.length === 0 && (
                    <p className="opacity-70"><Trans>Für diesen Zeitraum liegen keine Nutzungsdaten vor.</Trans></p>
                )}
                {!isLoading && !error && rows.length > 0 && (
                    <div className="overflow-x-auto">
                        <table className="table table-zebra table-sm">
                            <thead>
                                <tr>
                                    <th><Trans>Nutzer</Trans></th>
                                    <th><Trans>Zugang</Trans></th>
                                    <th><Trans>Aufrufe</Trans></th>
                                    <th><Trans>Letzte Nutzung</Trans></th>
                                    <th><Trans>Top-Tool</Trans></th>
                                </tr>
                            </thead>
                            <tbody>
                                {rows.map(row => (
                                    <tr key={`${row.user_id}-${row.token_id}`}>
                                        <td>
                                            <span className="font-bold">{row.user_name}</span>
                                            {row.user_email && <span className="block text-xs opacity-70">{row.user_email}</span>}
                                        </td>
                                        <td>{row.token_name}</td>
                                        <td>{row.usage_count}</td>
                                        <td>{formatMcpRelativeTime(row.last_used_at) ?? <Trans>Noch nie verwendet</Trans>}</td>
                                        <td className="font-mono text-xs break-all">{row.top_tool ?? '—'}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>
        </PageLayout>
    );
}
