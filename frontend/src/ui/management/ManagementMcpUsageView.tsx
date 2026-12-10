import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useState } from 'react';
import { Navigate } from 'react-router-dom';
import type { McpUsageRow, McpUsageUser } from '../../api';
import { usePermissions } from '../../logic/usePermissions';
import {
    formatMcpRelativeTime,
    mcpUsageCsv,
    mcpUsageCsvFilename,
    useMcpUsage,
} from '../../logic/useMcpAccess';
import PageLayout from '../components/PageLayout';

/** The picker needs both identifiers: a name alone is not unique. */
function userLabel(user: McpUsageUser): string {
    const name = user.user_name || user.user_email || user.user_id;

    return user.user_email && user.user_email !== name ? `${name} (${user.user_email})` : name;
}

/**
 * A user-triggered download: the Blob is made from the loaded table rows, so
 * the export cannot contain a field the table has not already received.
 */
function downloadCsv(rows: readonly McpUsageRow[], days: number): void {
    const url = URL.createObjectURL(new Blob([mcpUsageCsv(rows)], {type: 'text/csv;charset=utf-8'}));
    const link = document.createElement('a');
    link.href = url;
    link.download = mcpUsageCsvFilename(days);
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
}

/**
 * Super-admin-only evaluation of MCP calls. The response never carries raw IP
 * addresses; this view deliberately has no column or fallback that could
 * render one even if a backend payload grew an extra field. Its CSV export is
 * built from the same allowlisted row fields.
 */
export default function ManagementMcpUsageView() {
    const { isSuperAdmin } = usePermissions();
    const [days, setDays] = useState(30);
    const [selectedUserId, setSelectedUserId] = useState('');
    const { rows, perUser, perTool, error, isLoading } = useMcpUsage(days, selectedUserId || null, isSuperAdmin);

    if (!isSuperAdmin) return <Navigate to="/" replace/>;

    const selectedUser = perUser.find(user => user.user_id === selectedUserId);

    return (
        <PageLayout currentView="mcp-usage">
            <div className="p-4 md:p-8 w-full max-w-6xl mx-auto">
                <h1 className="text-3xl font-bold"><Trans>MCP-Nutzung</Trans></h1>
                <p className="mt-2 opacity-80">
                    <Trans>
                        Auswertung der MCP-Aufrufe je Nutzer und Zugang. IP-Adressen werden hier nicht angezeigt.
                    </Trans>
                </p>

                <div className="flex flex-wrap gap-4 my-4">
                    <div className="form-control max-w-xs">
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

                    <div className="form-control max-w-xs">
                        <label className="label" htmlFor="mcp-usage-user">
                            <span className="label-text font-bold"><Trans>Nutzer</Trans></span>
                        </label>
                        <select
                            id="mcp-usage-user"
                            className="select select-bordered w-full"
                            value={selectedUserId}
                            onChange={event => setSelectedUserId(event.target.value)}
                        >
                            <option value=""><Trans>Alle Nutzer</Trans></option>
                            {perUser.map(user => (
                                <option key={user.user_id} value={user.user_id}>{userLabel(user)}</option>
                            ))}
                        </select>
                    </div>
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
                    <>
                        <button type="button" className="btn min-h-11 mb-3" onClick={() => downloadCsv(rows, days)}>
                            <Trans>CSV exportieren</Trans>
                        </button>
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
                                        <tr key={`${row.user_id}-${row.token_id ?? 'ohne'}`}>
                                            <td>
                                                <button
                                                    type="button"
                                                    className="text-left min-h-11 px-2"
                                                    onClick={() => setSelectedUserId(row.user_id)}
                                                >
                                                    <span className="font-bold">{row.user_name}</span>
                                                    {row.user_email && <span className="block text-xs opacity-70">{row.user_email}</span>}
                                                </button>
                                            </td>
                                            <td>{row.token_name ?? <Trans>Ohne Zugang</Trans>}</td>
                                            <td>{row.usage_count}</td>
                                            <td>{formatMcpRelativeTime(row.last_used_at) ?? <Trans>Noch nie verwendet</Trans>}</td>
                                            <td className="font-mono text-xs break-all">{row.top_tool ?? '—'}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </>
                )}

                {selectedUserId && !isLoading && !error && (
                    <section aria-label={t`Nutzerauswertung`} className="mt-6 border-t pt-4">
                        <div className="flex flex-wrap items-center gap-4">
                            <h2 className="text-xl font-bold">
                                {selectedUser ? userLabel(selectedUser) : selectedUserId}
                            </h2>
                            <button type="button" className="btn min-h-11" onClick={() => setSelectedUserId('')}>
                                <Trans>Filter zurücksetzen</Trans>
                            </button>
                        </div>
                        <h3 className="mt-4 font-bold"><Trans>Zugänge</Trans></h3>
                        <ul className="mt-1 space-y-1">
                            {rows.map(row => (
                                <li key={row.token_id ?? 'ohne'}>
                                    {row.token_name ?? <Trans>Ohne Zugang</Trans>}
                                    {' — '}{row.usage_count} <Trans>Aufrufe</Trans>
                                    {' · '}<Trans>Top-Tool</Trans>: {row.top_tool ?? '—'}
                                    {' · '}<Trans>Letzte Aktivität</Trans>: {formatMcpRelativeTime(row.last_used_at) ?? '—'}
                                </li>
                            ))}
                            {rows.length === 0 && <li><Trans>Keine Zugänge im Zeitraum</Trans></li>}
                        </ul>
                        <h3 className="mt-4 font-bold"><Trans>Top-Tools</Trans></h3>
                        <ul className="mt-1 space-y-1">
                            {perTool.map(tool => (
                                <li key={`${tool.tool}-${tool.permission}`}>
                                    {tool.tool} — {tool.calls} <Trans>Aufrufe</Trans>
                                </li>
                            ))}
                            {perTool.length === 0 && <li><Trans>Keine Tools im Zeitraum</Trans></li>}
                        </ul>
                    </section>
                )}
            </div>
        </PageLayout>
    );
}
