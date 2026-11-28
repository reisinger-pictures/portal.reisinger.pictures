import { useState } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useUI } from '../../components/UIContext';
import { formatEuro } from '../../../logic/formatCurrency';
import { gwgEligible } from '../../../logic/eaAssetGwg';
import {
    attachEaAssetDocument,
    bookEaAssetDepreciation,
    carryOverEaAssets,
    deleteEaAsset,
    detachEaAssetDocument,
    switchEaAssetToLinear,
    useEaAssets,
    useEaDocuments,
    useEaReference,
    type EaAsset,
    type EaAssetDocument,
    type EaCreateAssetPayload,
    type EaEigenbeleg,
    type EaPlanYear,
} from '../../../logic/useEa';
import EaAssetCreateDialog from './EaAssetCreateDialog';
import EaAssetEditDialog from './EaAssetEditDialog';
import EaEigenbelegDialog from './EaEigenbelegDialog';

const cents = (value: number): string => formatEuro(value / 100);

// Offline-Fallback, bis die Referenzantwort den gepinnten Katalogwert liefert.
// Die API ist authoritative (EUE-051); dieser Wert ist nur ein Anzeige-Fallback.
const GWG_LIMIT_FALLBACK_CENTS = 100000;

// EUE-051: wörtlich gepinnter Hinweis aus rules.json (AV!B3). Die Grenze selbst
// kommt aus der Referenz-API; der Text ist ein unveränderliches Artefakt und
// bleibt ausdrücklich nicht blockierend (asset-register.md: das Gut bleibt erfassbar).
const GWG_HINT = '• Unter GWG-Grenze (1000€) - evtl. sofort im A-Blatt erfassen';

// DEG-007: Anzeige der gepinnten Enum-Werte; die Zulässigkeit prüft die API
// gegen das DEG-Artefakt, nicht diese Übersetzung.
const EXCEPTION_LABELS: Record<string, string> = {
    digitalisation: 'Digitalisierung',
    eco: 'Ökologisierung',
    health: 'Gesundheit/Life-Science',
};

type EaAssetScope = 'business' | 'private';

export interface EaAssetsPanelProps {
    year: number;
    /** Directory: business => Anlagenverzeichnis, private => Private Güter. */
    scope: EaAssetScope;
    /** Forwards an entered draft to the other directory (tab switch in the view). */
    onSwitchScope?: (scope: EaAssetScope, draft: EaCreateAssetPayload) => void;
    /** Draft taken over from the other directory's form. */
    prefill?: Partial<EaCreateAssetPayload>;
}

/**
 * D-85: `scope` is authoritative; older cached rows only carry the legacy
 * `is_private_investment` flag and therefore still land in the right directory.
 */
const scopeOf = (asset: EaAsset): EaAssetScope =>
    asset.scope ?? (asset.is_private_investment === true ? 'private' : 'business');

/** #84 fail closed: years that were booked are final and never rewritten. */
const hasBookedYear = (asset: EaAsset): boolean =>
    asset.years.some((year) => year.ea_entry_id != null || year.status === 'booked');

export default function EaAssetsPanel({ year, scope, onSwitchScope, prefill }: EaAssetsPanelProps) {
    const assets = useEaAssets();
    const documents = useEaDocuments(year);
    const reference = useEaReference();
    const { confirm } = useUI();
    const gwgLimitCents = reference.data?.assets?.gwg_limit_cents ?? GWG_LIMIT_FALLBACK_CENTS;
    const [busyId, setBusyId] = useState<number | null>(null);
    const [switchingId, setSwitchingId] = useState<number | null>(null);
    const [editing, setEditing] = useState<EaAsset | null>(null);
    // A draft handed over from the other directory opens the create dialog
    // directly, so the entered values are not lost on the directory switch.
    const [isCreateOpen, setIsCreateOpen] = useState(prefill !== undefined);
    const [eigenbelegTarget, setEigenbelegTarget] = useState<{asset: EaAsset; plan: EaPlanYear} | null>(null);
    const [reason, setReason] = useState('');
    const [message, setMessage] = useState<string | null>(null);
    const [carryOverBusy, setCarryOverBusy] = useState(false);
    const [documentBusyId, setDocumentBusyId] = useState<number | null>(null);
    const [linkSelection, setLinkSelection] = useState<Record<number, string>>({});

    const reasonLabel = t`Begründung`;
    const documentLabel = t`Beleg`;
    const withdrawalTitle = t`Entnahme bei Anschaffung (EUE-055)`;
    const all = assets.data?.assets ?? [];
    const shown = all.filter((asset) => scopeOf(asset) === scope);
    // D-93: the GWG area and the GWG badge share one rule — only the
    // acquisition year, never private assets, strictly below the limit.
    const gwgAssets = shown.filter((asset) => gwgEligible(asset, year, gwgLimitCents));

    const bookAfA = async (asset: EaAsset, plan: EaPlanYear) => {
        setBusyId(asset.id);
        setMessage(null);
        try {
            const result = await bookEaAssetDepreciation(asset.id, plan.year);
            const name = asset.name;
            const planYear = plan.year;
            const receipt = result.entry?.receipt_no ?? '';
            setMessage(result.already_booked
                ? t`AfA ${name} ${planYear} ist bereits gebucht.`
                : t`AfA ${name} ${planYear} wurde gebucht (${receipt}).`);
            void assets.mutate();
        } catch {
            setMessage(t`Die AfA-Buchung konnte nicht erzeugt werden. Bitte erneut versuchen.`);
        } finally {
            setBusyId(null);
        }
    };

    const eigenbelegCreated = (asset: EaAsset, plan: EaPlanYear, eigenbeleg: EaEigenbeleg) => {
        const amount = eigenbeleg.eigenbeleg_cents === null ? '' : cents(eigenbeleg.eigenbeleg_cents);
        const usage = eigenbeleg.usage_percent ?? 0;
        const planYear = plan.year;
        const number = eigenbeleg.eigenbeleg_no ?? '';
        const name = asset.name;
        // D-85: ein Eigenbeleg ist reine Dokumentation — keine Buchung,
        // kein Aufwand, keine Auswirkung auf den Gewinn.
        setMessage(t`Eigenbeleg ${number} für ${name} ${planYear} wurde erzeugt (${amount} bei ${usage} % Nutzung).`);
        void assets.mutate();
    };

    const remove = async (asset: EaAsset) => {
        const name = asset.name;
        if (hasBookedYear(asset)) {
            setMessage(t`${name} hat gebuchte Jahre und kann nicht gelöscht werden.`);
            return;
        }
        const confirmed = await confirm({
            title: t`Anlagegut löschen?`,
            message: t`Soll ${name} wirklich gelöscht werden? Das Anlagegut und seine AfA-Jahre werden entfernt.`,
            confirmText: t`Löschen`,
            confirmColor: 'error',
        });
        if (!confirmed) return;
        setBusyId(asset.id);
        setMessage(null);
        try {
            await deleteEaAsset(asset.id);
            setMessage(t`${name} wurde gelöscht.`);
            void assets.mutate();
        } catch {
            setMessage(t`${name} konnte nicht gelöscht werden. Gebuchte Jahre bleiben unverändert.`);
        } finally {
            setBusyId(null);
        }
    };

    const carryOver = async () => {
        setCarryOverBusy(true);
        setMessage(null);
        try {
            const result = await carryOverEaAssets(year);
            const assetWord = result.created === 1 ? t`Anlage` : t`Anlagen`;
            const created = result.created;
            setMessage(result.created > 0
                ? t`Jahr ${year} übernommen: ${created} ${assetWord} ergänzt.`
                : t`Jahr ${year} ist bereits vollständig übernommen.`);
            void assets.mutate();
        } catch {
            setMessage(t`Das Jahr ${year} konnte nicht übernommen werden. Bitte erneut versuchen.`);
        } finally {
            setCarryOverBusy(false);
        }
    };

    const attach = async (asset: EaAsset) => {
        const selection = linkSelection[asset.id] ?? '';
        const documentId = Number(selection);
        if (selection === '' || !Number.isInteger(documentId)) return;
        setDocumentBusyId(asset.id);
        setMessage(null);
        try {
            const result = await attachEaAssetDocument(asset.id, documentId);
            const originalName = result.document.original_name;
            const name = asset.name;
            setMessage(result.already_linked
                ? t`Beleg ${originalName} ist bereits mit ${name} verknüpft.`
                : t`Beleg ${originalName} wurde mit ${name} verknüpft.`);
            setLinkSelection((previous) => ({...previous, [asset.id]: ''}));
            void assets.mutate();
        } catch {
            setMessage(t`Der Beleg konnte nicht verknüpft werden.`);
        } finally {
            setDocumentBusyId(null);
        }
    };

    const detach = async (asset: EaAsset, document: EaAssetDocument) => {
        setDocumentBusyId(asset.id);
        setMessage(null);
        try {
            await detachEaAssetDocument(asset.id, document.id);
            const originalName = document.original_name;
            const name = asset.name;
            setMessage(t`Beleg ${originalName} wurde von ${name} gelöst.`);
            void assets.mutate();
        } catch {
            setMessage(t`Der Beleg konnte nicht gelöst werden.`);
        } finally {
            setDocumentBusyId(null);
        }
    };

    const switchToLinear = async (asset: EaAsset) => {
        if (reason.trim().length < 5) {
            setMessage(t`Bitte eine Begründung mit mindestens fünf Zeichen angeben.`);
            return;
        }
        setBusyId(asset.id);
        setMessage(null);
        try {
            await switchEaAssetToLinear(asset.id, year, reason.trim());
            setSwitchingId(null);
            setReason('');
            const name = asset.name;
            setMessage(t`${name} wird ab dem gewählten Jahr linear abgeschrieben. Gebuchte Jahre bleiben unverändert.`);
            void assets.mutate();
        } catch {
            setMessage(t`Der Wechsel zur linearen AfA konnte nicht vollzogen werden. Gebuchte Jahre bleiben unverändert.`);
        } finally {
            setBusyId(null);
        }
    };

    // EUE-055 fires when the business share is below 100 % but at least the
    // EUE-054 minimum of 50 %, i.e. any private share above 0 %. Since the
    // backend caps private_use_percent at 50 % through business_share >= 50,
    // a "> 50 %" threshold would be unreachable for every creatable asset.
    // D-85 routes sub-50 % assets to the private directory instead, where the
    // EUE-054 withdrawal question does not apply.
    const withdrawalHint = (plan: EaPlanYear) => plan.private_use_percent > 0 && plan.private_use_percent < 100;

    const scopeTitle = scope === 'business' ? t`Anlagenverzeichnis` : t`Private Güter`;
    const gwgLimitText = cents(gwgLimitCents);

    return (
        <div className="card bg-base-100 border border-base-300 shadow-sm" data-testid="ea-assets-panel" data-scope={scope}>
            <div className="card-body p-6">
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <h2 className="card-title text-primary" data-testid="ea-assets-title">{scopeTitle}</h2>
                    <div className="flex flex-wrap items-center gap-2">
                        <button type="button" className="btn btn-sm btn-primary"
                            onClick={() => setIsCreateOpen(true)} data-testid="ea-asset-create-open">
                            <Trans>Anlagegut anlegen</Trans>
                        </button>
                        <button type="button" className="btn btn-sm btn-outline" disabled={carryOverBusy}
                            onClick={() => void carryOver()}>
                            <Trans>Jahr übernehmen</Trans>
                        </button>
                    </div>
                </div>
                <p className="text-sm opacity-70">
                    {scope === 'business' ? (
                        <Trans>Die AfA wird je Jahr direkt angezeigt. Gebuchte Jahre bleiben unverändert; der Wechsel zur linearen AfA ist einmalig und dauerhaft.</Trans>
                    ) : (
                        <Trans>Private Güter werden linear abgeschrieben. Den Eigenbeleg erzeugt das System automatisch; er ist reine Dokumentation und verändert den Gewinn nicht.</Trans>
                    )}
                </p>

                {message && <p className="alert alert-info mt-3" role="status">{message}</p>}

                {scope === 'business' && gwgAssets.length > 0 && (
                    <section className="mt-6 rounded-box border border-info/40 bg-base-200 p-4" data-testid="ea-gwg-section">
                        <h3 className="font-semibold text-info">
                            <Trans>Geringwertige Wirtschaftsgüter (GWG)</Trans>
                        </h3>
                        <p className="text-sm opacity-70">
                            <Trans>Güter unter der GWG-Grenze können im Erwerbsjahr sofort erfasst werden. Die Grenze kommt aus dem gepinnten Katalog ({gwgLimitText}); der Hinweis blockiert keine Buchung.</Trans>
                        </p>
                        <p className="text-sm text-info mt-1" data-testid="ea-gwg-pinned-hint">{GWG_HINT}</p>
                        <ul className="mt-2 space-y-1 text-sm">
                            {gwgAssets.map((asset) => (
                                <li key={asset.id} className="flex flex-wrap items-center gap-2">
                                    <span className="font-medium">{asset.name}</span>
                                    <span>{cents(asset.cost_cents)}</span>
                                    <span className="opacity-70"><Trans>Anschaffung</Trans> {asset.purchase_date.slice(0, 10)}</span>
                                </li>
                            ))}
                        </ul>
                    </section>
                )}

                {shown.length === 0 ? (
                    <p className="mt-4">
                        {scope === 'business'
                            ? <Trans>Für das Anlagenverzeichnis sind keine Anlagen erfasst.</Trans>
                            : <Trans>Für „Private Güter" sind keine Anlagen erfasst.</Trans>}
                    </p>
                ) : (
                    <div className="overflow-x-auto mt-3">
                        <table className="table table-sm min-w-full" data-testid="ea-assets-table">
                            <thead>
                                <tr>
                                    <th><Trans>Anlagegut</Trans></th>
                                    <th><Trans>Abschreibung</Trans></th>
                                    <th className="text-right"><Trans>Anschaffung</Trans></th>
                                    <th className="text-right"><Trans>AfA {year}</Trans></th>
                                    <th className="text-right"><Trans>Betriebl. Anteil</Trans></th>
                                    <th className="text-right"><Trans>Privatanteil</Trans></th>
                                    <th><Trans>Status</Trans></th>
                                    <th><Trans>Aktion</Trans></th>
                                    <th><Trans>Belege</Trans></th>
                                </tr>
                            </thead>
                            <tbody>
                                {shown.map((asset) => {
                                    const plan = asset.years.find((candidate) => candidate.year === year);
                                    // D-93: GWG nur im Erwerbsjahr, nie für Privatanlagen.
                                    const isGwg = gwgEligible(asset, year, gwgLimitCents);
                                    const switched = asset.switched_to_linear_at != null;
                                    const isPrivate = scopeOf(asset) === 'private';
                                    const booked = hasBookedYear(asset);
                                    const eigenbelegNo = plan?.eigenbeleg_no ?? '';
                                    const eigenbelegDone = plan?.eigenbeleg_no != null || plan?.eigenbeleg_created_at != null;
                                    // Lingui-Makros erlauben im Text nur einfache
                                    // Variablen, keine Ausdrücke oder Property-Zugriffe.
                                    const theoreticalText = plan?.theoretical_depreciation_cents != null
                                        ? cents(plan.theoretical_depreciation_cents)
                                        : (plan ? cents(plan.depreciation_cents) : '—');
                                    const usageText = plan?.usage_percent != null ? `${plan.usage_percent} %` : '—';
                                    const eigenbelegAmountText = plan?.eigenbeleg_cents != null
                                        ? cents(plan.eigenbeleg_cents) : '—';
                                    // DEG-013: "degressiv" ohne Satz, linear als Jahreszahl (kein Prozent).
                                    const methodText = asset.method === 'degressiv'
                                        ? t`degressiv`
                                        : `${asset.useful_life_years} ${t`Jahre`}`;
                                    const hint = asset.switch_hint;
                                    const hintYear = hint?.year ?? 0;
                                    const hintAdvantage = hint ? cents(hint.advantage_cents) : '';
                                    const exceptionLabel = asset.immaterial_exception
                                        ? EXCEPTION_LABELS[asset.immaterial_exception] ?? asset.immaterial_exception
                                        : '';
                                    const bookedTitle = booked ? t`Gebuchte Jahre bleiben unverändert` : undefined;
                                    return (
                                        <tr key={asset.id}>
                                            <td>
                                                <span className="font-medium">{asset.name}</span>
                                                {isGwg && <span className="badge badge-info badge-outline ml-2"><Trans>GWG</Trans></span>}
                                                {isGwg && <span className="ml-2 text-xs text-info" data-testid="ea-gwg-hint">{GWG_HINT}</span>}
                                                {isPrivate && <span className="badge badge-warning badge-outline ml-2"><Trans>Privat</Trans></span>}
                                                {asset.is_used && <span className="badge badge-warning badge-outline ml-2"><Trans>Gebraucht</Trans></span>}
                                                {asset.is_immaterial && <span className="badge badge-info badge-outline ml-2"><Trans>Immateriell</Trans></span>}
                                                {asset.immaterial_exception && (
                                                    <span className="block text-xs text-info mt-1">
                                                        <Trans>Ausnahme: {exceptionLabel}</Trans>
                                                    </span>
                                                )}
                                                {asset.special_depreciation && <span className="badge badge-warning badge-outline ml-2"><Trans>Sonder-AfA</Trans></span>}
                                                {asset.is_electric_vehicle && <span className="badge badge-success badge-outline ml-2"><Trans>Elektroauto</Trans></span>}
                                                {asset.warnings?.map((warning) => (
                                                    <span key={warning.code} className="block text-xs text-warning mt-1">
                                                        {warning.text}
                                                    </span>
                                                ))}
                                                {hint && !isPrivate && (
                                                    <span className="block text-xs text-warning mt-1" role="status">
                                                        <Trans>
                                                            Wechsel zur linearen AfA ab Jahr {hintYear} empfohlen; Vorteil {hintAdvantage}.
                                                        </Trans>
                                                    </span>
                                                )}
                                            </td>
                                            <td data-testid="ea-asset-method">{methodText}</td>
                                            <td className="text-right">{cents(asset.cost_cents)}</td>
                                            <td className="text-right">{plan ? cents(plan.depreciation_cents) : '—'}</td>
                                            <td className="text-right">{plan ? cents(plan.business_use_cents) : '—'}</td>
                                            <td className="text-right">
                                                {plan ? cents(plan.depreciation_cents - plan.business_use_cents) : '—'}
                                            </td>
                                            <td>
                                                {isPrivate ? (
                                                    eigenbelegDone ? (
                                                        <span className="block">
                                                            <span className="badge badge-success badge-outline">
                                                                <Trans>Eigenbeleg {eigenbelegNo}</Trans>
                                                            </span>
                                                            <span className="block text-xs">
                                                                <Trans>
                                                                    Theoretische AfA {theoreticalText} · Nutzung {usageText} · Eigenbeleg {eigenbelegAmountText}
                                                                </Trans>
                                                            </span>
                                                        </span>
                                                    ) : (
                                                        <span className="badge badge-ghost badge-outline"><Trans>Eigenbeleg offen</Trans></span>
                                                    )
                                                ) : (
                                                    plan && plan.ea_entry_id != null ? (
                                                        <span className="badge badge-success badge-outline"><Trans>Gebucht</Trans></span>
                                                    ) : (
                                                        <span className="badge badge-ghost badge-outline"><Trans>Offen</Trans></span>
                                                    )
                                                )}
                                                {plan && !isPrivate && withdrawalHint(plan) && (
                                                    asset.entnahme?.done ? (
                                                        <span className="badge badge-success badge-outline ml-1" title={withdrawalTitle}>
                                                            <Trans>Entnahme erledigt</Trans>
                                                        </span>
                                                    ) : (
                                                        <span className="badge badge-warning badge-outline ml-1" title={withdrawalTitle}>
                                                            <Trans>Entnahme fehlt</Trans>
                                                        </span>
                                                    )
                                                )}
                                                {switched && <span className="badge badge-neutral badge-outline ml-1"><Trans>Linear (fest)</Trans></span>}
                                            </td>
                                            <td>
                                                <div className="flex flex-wrap items-center gap-1">
                                                    {!isPrivate && plan && plan.ea_entry_id == null && (
                                                        <button type="button" className="btn btn-primary btn-xs"
                                                            disabled={busyId === asset.id}
                                                            onClick={() => void bookAfA(asset, plan)}>
                                                            <Trans>AfA buchen</Trans>
                                                        </button>
                                                    )}
                                                    {isPrivate && plan && !eigenbelegDone && (
                                                        <button type="button" className="btn btn-primary btn-xs"
                                                            disabled={busyId === asset.id}
                                                            onClick={() => setEigenbelegTarget({asset, plan})}>
                                                            <Trans>Eigenbeleg erzeugen</Trans>
                                                        </button>
                                                    )}
                                                    <button type="button" className="btn btn-outline btn-xs"
                                                        disabled={booked || busyId === asset.id}
                                                        title={bookedTitle}
                                                        onClick={() => setEditing(asset)}>
                                                        <Trans>Bearbeiten</Trans>
                                                    </button>
                                                    <button type="button" className="btn btn-outline btn-xs text-error"
                                                        disabled={booked || busyId === asset.id}
                                                        title={bookedTitle}
                                                        onClick={() => void remove(asset)}>
                                                        <Trans>Löschen</Trans>
                                                    </button>
                                                    {!isPrivate && asset.method === 'degressiv' && !switched && (
                                                        switchingId === asset.id ? (
                                                            <span className="flex flex-wrap items-center gap-1">
                                                                <label className="sr-only" htmlFor={`reason-${asset.id}`}>{reasonLabel}</label>
                                                                <input id={`reason-${asset.id}`} className="input input-bordered input-xs"
                                                                    value={reason} onChange={(event) => setReason(event.target.value)} />
                                                                <button type="button" className="btn btn-primary btn-xs"
                                                                    disabled={busyId === asset.id || reason.trim().length < 5}
                                                                    onClick={() => void switchToLinear(asset)}>
                                                                    <Trans>Bestätigen</Trans>
                                                                </button>
                                                            </span>
                                                        ) : (
                                                            <button type="button" className="btn btn-outline btn-xs"
                                                                disabled={busyId === asset.id}
                                                                onClick={() => { setSwitchingId(asset.id); setReason(''); }}>
                                                                <Trans>Zu linear wechseln</Trans>
                                                            </button>
                                                        )
                                                    )}
                                                </div>
                                            </td>
                                            <td>
                                                <ul className="text-xs" data-testid="ea-asset-documents">
                                                    {(asset.documents ?? []).map((document) => (
                                                        <li key={document.id} className="flex items-center gap-1">
                                                            <span>{document.original_name}</span>
                                                            <button type="button" className="btn btn-ghost btn-xs"
                                                                disabled={documentBusyId === asset.id}
                                                                onClick={() => void detach(asset, document)}>
                                                                <Trans>Lösen</Trans>
                                                            </button>
                                                        </li>
                                                    ))}
                                                </ul>
                                                <div className="flex flex-wrap items-center gap-1 mt-1">
                                                    <label className="sr-only" htmlFor={`document-${asset.id}`}>{documentLabel}</label>
                                                    <select id={`document-${asset.id}`} className="select select-bordered select-xs"
                                                        value={linkSelection[asset.id] ?? ''}
                                                        onChange={(event) => setLinkSelection((previous) => ({
                                                            ...previous, [asset.id]: event.target.value,
                                                        }))}>
                                                        <option value=""><Trans>Beleg wählen</Trans></option>
                                                        {(documents.data?.documents ?? []).map((document) => (
                                                            <option key={document.id} value={document.id}>
                                                                {document.receipt_no ?? document.original_name}
                                                            </option>
                                                        ))}
                                                    </select>
                                                    <button type="button" className="btn btn-outline btn-xs"
                                                        disabled={documentBusyId === asset.id || (linkSelection[asset.id] ?? '') === ''}
                                                        onClick={() => void attach(asset)}>
                                                        <Trans>Beleg anhängen</Trans>
                                                    </button>
                                                </div>
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                )}

                {isCreateOpen && (
                    <EaAssetCreateDialog
                        year={year}
                        scope={scope}
                        prefill={prefill}
                        onClose={() => setIsCreateOpen(false)}
                        onSwitchScope={onSwitchScope
                            ? (target, draft) => {
                                setIsCreateOpen(false);
                                onSwitchScope(target, draft);
                            }
                            : undefined}
                        onCreated={() => {
                            setIsCreateOpen(false);
                            setMessage(scope === 'private'
                                ? t`Das Anlagegut wurde angelegt. Den Eigenbeleg erzeugt das System im Hintergrund automatisch.`
                                : t`Das Anlagegut wurde angelegt.`);
                            void assets.mutate();
                        }}
                    />
                )}

                {editing && (
                    <EaAssetEditDialog
                        asset={editing}
                        onClose={() => setEditing(null)}
                        onSaved={(saved) => {
                            const name = saved.name;
                            setMessage(t`${name} wurde gespeichert.`);
                            void assets.mutate();
                        }}
                    />
                )}

                {eigenbelegTarget && (
                    <EaEigenbelegDialog
                        asset={eigenbelegTarget.asset}
                        plan={eigenbelegTarget.plan}
                        onClose={() => setEigenbelegTarget(null)}
                        onCreated={(eigenbeleg) => eigenbelegCreated(eigenbelegTarget.asset, eigenbelegTarget.plan, eigenbeleg)}
                    />
                )}
            </div>
        </div>
    );
}
