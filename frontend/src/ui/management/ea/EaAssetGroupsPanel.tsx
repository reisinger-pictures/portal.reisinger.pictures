import { useState } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useUI } from '../../components/UIContext';
import { formatEuro } from '../../../logic/formatCurrency';
import { sortGerman } from '../../../logic/sortGerman';
import {
    assignEaAssetToGroup,
    createEaAssetGroup,
    deleteEaAssetGroup,
    revalidateEa,
    unassignEaAssetFromGroup,
    updateEaAssetGroup,
    useEaAssetGroups,
    useEaAssets,
    type EaAsset,
    type EaAssetGroup,
} from '../../../logic/useEa';

const cents = (value: number): string => formatEuro(value / 100);

/** #57: die API akzeptiert 0–100 in 5-%-Schritten. #235: numeric ascending is a factual order. */
const BUSINESS_SHARES = Array.from({length: 21}, (_, index) => index * 5);

// #121/D-89: a booked AfA year is immutable, so the API rejects a later
// grouping. The same rule as `EaAssetsPanel.hasBookedYear` keeps such assets out
// of the selection instead of answering with a 422.
const hasBookedYear = (asset: EaAsset): boolean =>
    asset.years.some((year) => year.ea_entry_id != null || year.status === 'booked');

// D-133/V091: das Gruppenjahr trägt die eine AfA-Buchung. Das Feld ist im
// geteilten Typ noch optional; ohne `any` strukturell prüfen.
type GroupYear = EaAssetGroup['years'][number];
const bookedEntryId = (year: GroupYear): number | null =>
    'ea_entry_id' in year && typeof year.ea_entry_id === 'number' ? year.ea_entry_id : null;

// Factory, called inside the component: a `t` macro at module scope would be
// evaluated before i18n.activate() (see main.tsx).
const createGroupSchema = () => z.object({
    name: z.string().trim().min(1, t`Bitte einen Gruppennamen angeben`),
    businessShare: z.string().refine((value) => {
        if (value.trim() === '') return false;
        const share = Number(value);
        return Number.isInteger(share) && share >= 0 && share <= 100 && share % 5 === 0;
    }, t`Betriebsanteil in 5-%-Schritten von 0 bis 100 angeben`),
});

type GroupFormValues = z.infer<ReturnType<typeof createGroupSchema>>;

const INITIAL: GroupFormValues = {
    name: '',
    businessShare: '100',
};

export default function EaAssetGroupsPanel() {
    const groups = useEaAssetGroups();
    const assets = useEaAssets();
    const { confirm } = useUI();
    const [message, setMessage] = useState<string | null>(null);
    const [creating, setCreating] = useState(false);
    const [busyId, setBusyId] = useState<number | null>(null);
    const [assignments, setAssignments] = useState<Record<number, string>>({});
    const {register, handleSubmit, reset, formState: {errors, isValid}} = useForm<GroupFormValues>({
        resolver: zodResolver(createGroupSchema()),
        defaultValues: INITIAL,
        // `onChange` keeps `isValid` live for the disabled create button. With
        // `onTouched` the last edited field stays untouched until focus moves,
        // so the button remained disabled after all fields were filled (#116).
        mode: 'onChange',
    });

    const list = groups.data?.groups ?? [];
    // Legacy rows without the group field are treated as ungrouped; assets with
    // a booked year are never offered because their grouping is immutable.
    const assignable = (assets.data?.assets ?? []).filter((asset) =>
        (asset.ea_asset_group_id ?? null) === null && !hasBookedYear(asset));
    // #235: sorted render copy; asset order in the API response is not meaningful.
    const sortedAssignable = sortGerman(assignable, (asset) => asset.name);

    const create = async (values: GroupFormValues) => {
        setCreating(true);
        setMessage(null);
        try {
            const result = await createEaAssetGroup({
                name: values.name.trim(),
                business_share: Number(values.businessShare),
            });
            await revalidateEa();
            const name = result.group.name;
            reset(INITIAL);
            setMessage(t`Gruppe ${name} wurde angelegt.`);
        } catch {
            setMessage(t`Die Gruppe konnte nicht angelegt werden. Bitte erneut versuchen.`);
        } finally {
            setCreating(false);
        }
    };

    const changeShare = async (group: {id: number; name: string; business_share: number}, value: string) => {
        const share = Number(value);
        if (!Number.isInteger(share) || share < 0 || share > 100 || share % 5 !== 0) return;
        setBusyId(group.id);
        setMessage(null);
        try {
            await updateEaAssetGroup(group.id, {name: group.name, business_share: share});
            await revalidateEa();
            const name = group.name;
            setMessage(t`Der Betriebsanteil von ${name} wurde auf ${share} % gesetzt.`);
        } catch {
            setMessage(t`Der Betriebsanteil konnte nicht geändert werden.`);
        } finally {
            setBusyId(null);
        }
    };

    const assign = async (group: {id: number}) => {
        const selection = assignments[group.id] ?? '';
        const assetId = Number(selection);
        if (selection === '' || !Number.isInteger(assetId)) return;
        setBusyId(group.id);
        setMessage(null);
        try {
            await assignEaAssetToGroup(group.id, assetId);
            await revalidateEa();
            setAssignments((previous) => ({...previous, [group.id]: ''}));
            setMessage(t`Das Anlagegut wurde der Gruppe zugeordnet.`);
        } catch {
            setMessage(t`Das Anlagegut konnte nicht zugeordnet werden.`);
        } finally {
            setBusyId(null);
        }
    };

    const unassign = async (group: {id: number}, assetId: number) => {
        setBusyId(group.id);
        setMessage(null);
        try {
            await unassignEaAssetFromGroup(group.id, assetId);
            await revalidateEa();
            setMessage(t`Das Anlagegut wurde aus der Gruppe gelöst und wird einzeln abgerechnet.`);
        } catch {
            setMessage(t`Das Anlagegut konnte nicht gelöst werden.`);
        } finally {
            setBusyId(null);
        }
    };

    const remove = async (group: {id: number; name: string; asset_ids: number[]}) => {
        const name = group.name;
        const memberCount = group.asset_ids.length;
        // UX-G01 (#218): eine Abrechnungseinheit samt Mitgliedschaften darf
        // nicht mit einem einzigen Klick verschwinden. Abbrechen ändert nichts.
        const confirmed = await confirm({
            title: t`Gruppe löschen?`,
            message: t`Soll die Gruppe ${name} wirklich gelöscht werden? Sie enthält ${memberCount} Anlagegüter. Die Anlagegüter werden anschließend einzeln abgerechnet.`,
            confirmText: t`Löschen`,
            confirmColor: 'error',
        });
        if (!confirmed) return;
        setBusyId(group.id);
        setMessage(null);
        try {
            await deleteEaAssetGroup(group.id);
            await revalidateEa();
            setMessage(t`Die Gruppe wurde gelöscht. Die Anlagegüter werden einzeln abgerechnet.`);
        } catch {
            setMessage(t`Die Gruppe konnte nicht gelöscht werden.`);
        } finally {
            setBusyId(null);
        }
    };

    return (
        <div className="card bg-base-100 border border-base-300 shadow-sm" data-testid="ea-asset-groups-panel">
            <div className="card-body p-6">
                <h2 className="card-title text-primary"><Trans>Anlagegruppen</Trans></h2>
                <p className="text-sm opacity-70">
                    <Trans>Eine Gruppe ist eine Abrechnungseinheit: Betriebliche Gruppen erzeugen eine Entnahme, private Gruppen je Jahr einen Beleg der Nutzungseinlage und genau eine AfA-Ausgabe-Buchung am 31.12. Belege bleiben an den einzelnen Anlagegütern.</Trans>
                </p>
                <p className="text-sm opacity-70 mt-2">
                    <Trans>Anlagegüter mit einem gebuchten Jahr erscheinen nicht in der Zuordnung: Ihre Jahresbuchung ist abgeschlossen und die Zuordnung bleibt unveränderlich.</Trans>
                </p>

                {message && <p className="alert alert-info mt-3" role="status">{message}</p>}

                <form className="grid grid-cols-1 md:grid-cols-3 gap-4 items-end mt-3" onSubmit={handleSubmit(create)}>
                    <label className="form-control">
                        <span className="label-text"><Trans>Name der Gruppe</Trans></span>
                        <input type="text" className="input input-bordered" {...register('name')} required />
                        {errors.name && <span className="text-error-strong text-xs mt-1">{errors.name.message}</span>}
                    </label>
                    <label className="form-control">
                        <span className="label-text"><Trans>Betriebsanteil</Trans></span>
                        <select className="select select-bordered" {...register('businessShare')} required>
                            {BUSINESS_SHARES.map((share) => (
                                <option key={share} value={share}>{share} %</option>
                            ))}
                        </select>
                        {errors.businessShare && <span className="text-error-strong text-xs mt-1">{errors.businessShare.message}</span>}
                    </label>
                    <button type="submit" className="btn btn-primary" disabled={creating || !isValid}>
                        <Trans>Gruppe anlegen</Trans>
                    </button>
                </form>

                {list.length === 0 ? (
                    <p className="mt-4"><Trans>Es sind noch keine Anlagegruppen angelegt.</Trans></p>
                ) : (
                    <div className="space-y-4 mt-4">
                        {list.map((group) => {
                            const memberCount = group.asset_ids.length;
                            const businessShare = group.business_share;
                            // Legacy groups carry neither field: show zero receipts.
                            const documentCount = group.document_ids
                                ? group.document_ids.length
                                : (group.documents?.length ?? 0);
                            const linkedDocuments = group.documents ?? [];
                            return (
                                <div key={group.id} className="rounded-box border border-base-300 p-4"
                                    data-testid={`ea-asset-group-${group.id}`}>
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                        <div className="flex flex-wrap items-center gap-2">
                                            <span className="font-semibold">{group.name}</span>
                                            <span className={group.scope === 'business'
                                                ? 'badge badge-success'
                                                : 'badge badge-warning'}>
                                                {group.scope === 'business'
                                                    ? <Trans>Betrieblich</Trans>
                                                    : <Trans>Privat</Trans>}
                                            </span>
                                            <span className="text-sm opacity-70">
                                                <Trans>Betriebsanteil: {businessShare} %</Trans>
                                            </span>
                                            <span className="text-sm opacity-70">
                                                <Trans>{memberCount} Anlagegüter</Trans>
                                            </span>
                                        </div>
                                        <button type="button" className="btn btn-error btn-outline btn-sm"
                                            disabled={busyId === group.id}
                                            onClick={() => void remove(group)}>
                                            <Trans>Gruppe löschen</Trans>
                                        </button>
                                    </div>

                                    <div className="flex flex-wrap items-end gap-2 mt-3">
                                        <label className="form-control">
                                            <span className="label-text"><Trans>Betriebsanteil ändern</Trans></span>
                                            <select className="select select-bordered select-sm"
                                                value={group.business_share}
                                                disabled={busyId === group.id}
                                                onChange={(event) => void changeShare(group, event.target.value)}>
                                                {BUSINESS_SHARES.map((share) => (
                                                    <option key={share} value={share}>{share} %</option>
                                                ))}
                                            </select>
                                        </label>
                                        <label className="form-control">
                                            <span className="label-text"><Trans>Anlagegut zuordnen</Trans></span>
                                            <select className="select select-bordered select-sm"
                                                value={assignments[group.id] ?? ''}
                                                disabled={busyId === group.id}
                                                onChange={(event) => setAssignments((previous) => ({
                                                    ...previous, [group.id]: event.target.value,
                                                }))}>
                                                <option value=""><Trans>Anlagegut wählen</Trans></option>
                                                {sortedAssignable.map((asset) => (
                                                    <option key={asset.id} value={asset.id}>{asset.name}</option>
                                                ))}
                                            </select>
                                        </label>
                                        <button type="button" className="btn btn-outline btn-sm"
                                            disabled={busyId === group.id || (assignments[group.id] ?? '') === ''}
                                            onClick={() => void assign(group)}>
                                            <Trans>Zuordnen</Trans>
                                        </button>
                                    </div>

                                    <ul className="mt-3 text-sm" data-testid={`ea-asset-group-members-${group.id}`}>
                                        {group.assets.map((member) => (
                                            <li key={member.id} className="flex flex-wrap items-center justify-between gap-2">
                                                <span>{member.name}</span>
                                                <button type="button" className="btn btn-ghost btn-xs"
                                                    disabled={busyId === group.id}
                                                    onClick={() => void unassign(group, member.id)}>
                                                    <Trans>Entfernen</Trans>
                                                </button>
                                            </li>
                                        ))}
                                    </ul>

                                    <div className="mt-3" data-testid={`ea-asset-group-documents-${group.id}`}>
                                        <h3 className="font-medium"><Trans>Belege</Trans></h3>
                                        <p className="text-sm opacity-70">
                                            <Trans>Eine Gruppe ist eine Abrechnungseinheit: Alle Anlagegüter der hier verknüpften Belege sind Mitglieder dieser Gruppe.</Trans>
                                        </p>
                                        <p className="text-sm">
                                            <Trans>{documentCount} Belege</Trans>
                                        </p>
                                        {linkedDocuments.length === 0 ? (
                                            <p className="text-sm opacity-70"><Trans>Keine Belege zugeordnet.</Trans></p>
                                        ) : (
                                            <ul className="text-sm">
                                                {linkedDocuments.map((document) => (
                                                    <li key={document.id}>{document.receipt_no ?? document.original_name ?? '—'}</li>
                                                ))}
                                            </ul>
                                        )}
                                    </div>

                                    {group.scope === 'nutzungseinlage' && (
                                        <div className="mt-3" data-testid={`ea-asset-group-years-${group.id}`}>
                                            <h3 className="font-medium"><Trans>Belege der Nutzungseinlage der Gruppe</Trans></h3>
                                            {group.years.length === 0 ? (
                                                <p className="text-sm opacity-70"><Trans>Noch keine Belege der Nutzungseinlage erfasst.</Trans></p>
                                            ) : (
                                                <ul className="text-sm">
                                                    {group.years.map((year) => {
                                                        const yearValue = year.year;
                                                        const nutzungseinlageBelegNo = year.nutzungseinlage_beleg_no ?? '—';
                                                        const amount = year.nutzungseinlage_beleg_cents === null
                                                            ? '—' : cents(year.nutzungseinlage_beleg_cents);
                                                        const usage = year.usage_percent === null
                                                            ? '—' : `${year.usage_percent} %`;
                                                        const entryId = bookedEntryId(year);
                                                        return (
                                                            <li key={year.year}>
                                                                <Trans>Jahr {yearValue}: Beleg der Nutzungseinlage {nutzungseinlageBelegNo} · {amount} bei {usage} Nutzung</Trans>
                                                                {entryId !== null && (
                                                                    <span className="badge badge-success badge-xs ml-1"
                                                                        data-testid={`ea-asset-group-year-booked-${yearValue}`}>
                                                                        <Trans>Ausgabe gebucht (#{entryId})</Trans>
                                                                    </span>
                                                                )}
                                                            </li>
                                                        );
                                                    })}
                                                </ul>
                                            )}
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                )}
            </div>
        </div>
    );
}
