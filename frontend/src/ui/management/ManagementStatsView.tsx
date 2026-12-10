import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useSearchParams } from 'react-router-dom';
import {useStats} from '../../logic/useStats';
import {Legend, Pie, PieChart, ResponsiveContainer, Tooltip} from 'recharts';
import Pagination from '../components/Pagination';
import ManagementPageShell from '../components/ManagementPageShell';

export default function ManagementStatsView() {
    const [searchParams, setSearchParams] = useSearchParams();
    const page = parseInt(searchParams.get('page') || '1', 10);
    const qualityFilter = searchParams.get('tier');
    
    const {stats, logs, isLoading} = useStats(page, qualityFilter);

    const filteredLogs = logs?.data;

    const rawChartData = stats ? [
        ...stats.domain_stats.map(d => ({name: '@' + d.domain, value: d.count})),
        ...(stats.guest_downloads > 0 ? [{name: 'Anonyme Gäste', value: stats.guest_downloads}] : [])
    ].sort((a, b) => b.value - a.value) : [];

    const COLORS = ['#2A9D8F', '#E9C46A', '#F4A261', '#E76F51', '#264653', '#8AB17D', '#B5838D'];

    const chartData = rawChartData.map((entry, index) => ({
        ...entry,
        fill: COLORS[index % COLORS.length]
    }));

    return (
        <ManagementPageShell
            isLoading={isLoading && !stats}
            title={t`Statistiken & Audit-Logs`}
            action={
                <div role="tablist" aria-label={t`Auflösung filtern`} className="tabs tabs-boxed w-full md:w-auto bg-base-200 border border-base-300 p-1 flex-wrap shadow-sm">
                    <button type="button" role="tab" aria-selected={!qualityFilter} className={`tab ${!qualityFilter ? 'tab-active font-bold' : ''}`} onClick={() => setSearchParams(prev => { prev.delete('tier'); prev.set('page', '1'); return prev; })}><Trans>Alle Auflösungen</Trans></button>
                    <button type="button" role="tab" aria-selected={qualityFilter === 'web'} className={`tab ${qualityFilter === 'web' ? 'tab-active font-bold' : ''}`} onClick={() => setSearchParams(prev => { prev.set('tier', 'web'); prev.set('page', '1'); return prev; })}><Trans>Web</Trans></button>
                    <button type="button" role="tab" aria-selected={qualityFilter === 'print'} className={`tab ${qualityFilter === 'print' ? 'tab-active font-bold' : ''}`} onClick={() => setSearchParams(prev => { prev.set('tier', 'print'); prev.set('page', '1'); return prev; })}><Trans>Print</Trans></button>
                    <button type="button" role="tab" aria-selected={qualityFilter === 'original'} className={`tab ${qualityFilter === 'original' ? 'tab-active font-bold' : ''}`} onClick={() => setSearchParams(prev => { prev.set('tier', 'original'); prev.set('page', '1'); return prev; })}><Trans>Original</Trans></button>
                </div>
            }
            className="p-2 md:p-8"
        >
            <div className="grid grid-cols-2 lg:grid-cols-3 gap-4 *:odd:max-lg:last:col-span-2 mb-8">
                <div className="stat bg-base-100 rounded-box border border-base-300 shadow-sm">
                    <div className="stat-title text-base-content/70"><Trans>Zugeordnete Galerien</Trans></div>
                    <div className="stat-value text-primary">{stats?.galleries_count || 0}</div>
                </div>
                <div className="stat bg-base-100 rounded-box border border-base-300 shadow-sm">
                    <div className="stat-title text-base-content/70"><Trans>Anonyme Gäste</Trans></div>
                    <div className="stat-value text-accent">{stats?.guest_downloads || 0}</div>
                </div>
                <div className="stat bg-base-100 rounded-box border border-base-300 shadow-sm">
                    <div className="stat-title text-base-content/70"><Trans>Downloads Gesamt</Trans></div>
                    <div className="stat-value text-primary">{stats?.total_downloads || 0}</div>
                </div>
            </div>

            <div className="flex flex-col gap-8">
                {/* Volle Breite: Letzte Aktivitäten GANZ OBEN */}
                <div className="card bg-base-100 border border-base-300 shadow-sm h-full">
                    <div className="card-body p-0 overflow-hidden">
                        <div className="p-4 border-b border-base-300 flex items-center gap-2 bg-base-200/50">
                            <span className="iconify mdi--format-list-bulleted text-xl text-primary"></span>
                            <h2 className="font-bold text-lg"><Trans>Letzte Aktivitäten</Trans></h2>
                        </div>
                        <div className="overflow-x-auto scrollbar-thin scrollbar-thumb-base-300">
                            <table className="table table-zebra table-sm md:table-md w-full">
                                <thead>
                                <tr>
                                    <th><Trans>Datum / Zeit</Trans></th>
                                    <th><Trans>Benutzer / Gast</Trans></th>
                                    <th><Trans>Galerie</Trans></th>
                                    <th><Trans>Typ</Trans></th>
                                    <th><Trans>Qualität</Trans></th>
                                </tr>
                                </thead>
                                
                                <tbody>
                                {filteredLogs?.map(log => {
                                    const photoCount = log.payload?.photo_count || '?';
                                    return (
                                    <tr key={log.id}>
                                        <td className="whitespace-nowrap text-sm opacity-70">
                                            {new Date(log.created_at).toLocaleString('de-DE')}
                                        </td>
                                        <td className="font-bold whitespace-nowrap">{log.user_name_snapshot || t`Anonymer Gast`}</td>
                                        <td className="max-w-xs truncate"
                                            title={log.gallery_name_snapshot || '-'}>{log.gallery_name_snapshot || '-'}</td>
                                        <td>
                                            <div className="flex items-center gap-3">
                                                {log.item_type !== 'full_zip' && (
                                                    <div className="relative shrink-0">
                                                        {log.thumb_url ? (
                                                            <img src={log.thumb_url} alt="" className="w-10 h-10 rounded object-cover shadow-sm" />
                                                        ) : (
                                                            <div className="w-10 h-10 bg-base-300 rounded flex items-center justify-center">
                                                                <span className="iconify mdi--image-off opacity-30"></span>
                                                            </div>
                                                        )}
                                                    </div>
                                                )}
                                                <div className="flex flex-col gap-1">
                                                    {log.item_type === 'full_zip' ? (
                                                        <div className="flex items-center gap-2">
                                                            <span className="badge badge-secondary badge-sm font-bold uppercase">ZIP</span>
                                                            <span className="text-sm font-medium whitespace-nowrap opacity-80"><Trans>({photoCount} Bilder)</Trans></span>
                                                        </div>
                                                    ) : (
                                                        <span className="badge badge-ghost badge-sm font-bold uppercase">BILD</span>
                                                    )}
                                                </div>
                                            </div>
                                        </td>
                                        <td>
                                            <div className="flex items-center gap-2">
                                                <span className={`badge badge-sm font-bold ${ log.resolution_tier === 'original' ? 'badge-warning' : log.resolution_tier === 'print' ? 'badge-info' : 'badge-ghost' }`}>
                                                    {log.resolution_tier === 'print' ? t`Print` : log.resolution_tier === 'original' ? t`Original` : t`Web`}
                                                </span>
                                            </div>
                                        </td>
                                    </tr>
                                    );
                                })}
                                {(!filteredLogs || logs?.data.length === 0) && (
                                    <tr>
                                        <td colSpan={5} className="text-center opacity-50 py-8">
                                            <Trans>Noch keine Downloads aufgezeichnet.</Trans>
                                        </td>
                                    </tr>
                                )}
                                </tbody>
                            </table>
                        </div>

                        {logs && (
                            <Pagination page={page} lastPage={logs.last_page} onPageChange={(next) => setSearchParams(prev => { prev.set('page', String(next)); return prev; })} className="p-4 border-t border-base-300 bg-base-200/50" />
                        )}
                    </div>
                </div>

                {/* Halbe Breite: Top Domains und Top Galerien NEBENEINANDER */}
                <div className="grid grid-cols-1 xl:grid-cols-2 gap-8">
                    <div className="card bg-base-100 border border-base-300 shadow-sm h-full">
                        <div className="card-body p-4 md:p-6">
                            <h2 className="card-title text-lg mb-4 flex items-center gap-2">
                                <span className="iconify mdi--domain text-primary"></span> <Trans>Top Domains</Trans>
                            </h2>
                            <div className="bg-base-200 rounded-box border border-base-300 p-2 md:p-4 w-full h-80 flex flex-col justify-center overflow-hidden">
                                {chartData.length > 0 ? (
                                    <ResponsiveContainer width="100%" height="100%" minHeight={100} minWidth={100}>
                                        <PieChart>
                                            <Pie
                                                data={chartData}
                                                cx="50%"
                                                cy="50%"
                                                innerRadius={50}
                                                outerRadius={80}
                                                paddingAngle={5}
                                                dataKey="value"
                                            />
                                            <Tooltip
                                                contentStyle={{
                                                    backgroundColor: 'var(--color-base-100)',
                                                    borderColor: 'var(--color-base-300)',
                                                    borderRadius: '0.5rem',
                                                    color: 'var(--color-base-content)',
                                                    boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1)'
                                                }}
                                                itemStyle={{color: 'var(--color-base-content)', fontWeight: 'bold'}}
                                            />
                                            <Legend verticalAlign="bottom" height={36} wrapperStyle={{ fontSize:"12px" }} />
                                        </PieChart>
                                    </ResponsiveContainer>
                                ) : (
                                    <div
                                        className="flex h-full items-center justify-center opacity-50 text-sm text-center">
                                        <Trans>Noch keine Download-Daten vorhanden.</Trans>
                                    </div>
                                )}
                            </div>
                            {/* ES-08: the chart values must be readable without
                                hover — a plain list next to the pie. */}
                            {chartData.length > 0 && (
                                <ul className="mt-4 flex flex-col gap-1 text-sm" aria-label={t`Downloads pro Domain`}>
                                    {chartData.map(({ name: domainName, value: downloadsCount }) => (
                                        <li key={domainName} className="flex items-center justify-between gap-4">
                                            <span className="truncate min-w-0">{domainName}</span>
                                            <span className="badge badge-primary shrink-0 whitespace-nowrap"><Trans>{downloadsCount} Downloads</Trans></span>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </div>
                    </div>

                    <div className="card bg-base-100 border border-base-300 shadow-sm h-full">
                        <div className="card-body p-4 md:p-6">
                            <h2 className="card-title text-lg mb-4 flex items-center gap-2">
                                <span className="iconify mdi--trophy text-warning"></span> <Trans>Top 5 Galerien</Trans>
                            </h2>
                            <ul className="flex flex-col gap-2">
                                {stats?.top_galleries?.map((g, i) => {
                                    const galleryCount = g.count;
                                    return (
                                    <li key={i} className="bg-base-200 rounded-lg border border-base-300 p-3">
                                        <span className="flex justify-between items-center gap-4">
                                            <span className="truncate min-w-0 font-medium" title={g.name}>{g.name}</span>
                                            <span className="badge badge-primary shrink-0 whitespace-nowrap"><Trans>{galleryCount} Downloads</Trans></span>
                                        </span>
                                    </li>
                                );
                            })}
                                {(!stats?.top_galleries || stats.top_galleries.length === 0) &&
                                    <div className="flex w-full items-center justify-center py-6 opacity-50 text-sm text-center"><Trans>Keine Daten vorhanden.</Trans></div>}
                            </ul>


                        </div>
                    </div>
                </div>

            </div>
        </ManagementPageShell>
    );
}
