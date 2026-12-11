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

// #440: mirror of `EaAssetGroupService::hasBookedYear()` from the payloads at
// hand — a booked group year (`ea_entry_id`/`status`) or any member asset with
// a booked year makes membership changes, assignment and deletion fail on the
// server, so the panel disables them up front (share change stays, D-136).
const groupYearIsBooked = (year: GroupYear): boolean =>
    bookedEntryId(year) !== null || year.status === 'booked';

const groupHasBookedYear = (group: EaAssetGroup, allAssets: readonly EaAsset[]): boolean => {
    if (group.years.some(groupYearIsBooked)) return true;
    const memberIds = new Set(group.asset_ids);
    return allAssets.some((asset) => memberIds.has(asset.id) && hasBookedYear(asset));
};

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

type EaAssetGroupScope = 'business' | 'nutzungseinlage';

const groupScope = (group: EaAssetGroup): EaAssetGroupScope =>
    group.scope ?? (group.business_share <= 50 ? 'nutzungseinlage' : 'business');

export default function EaAssetGroupsPanel({scope = 'business'}: {
    scope?: EaAssetGroupScope;
}) {
    const groups = useEaAssetGroups();
    const assets = useEaAssets();
    const { confirm } = useUI();
    const initialValues: GroupFormValues = {
        name: '',
        businessShare: scope === 'business' ? '100' : '50',
    };
    // #394/M6: one message line, two tones (like the assets panel) — a
    // rejected action must not render as success (alert-info/role=status).
    const [message, setMessageState] = useState<{text: string; tone: 'info' | 'error'} | null>(null);
    const setMessage = (text: string | null) => setMessageState(text === null ? null : {text, tone: 'info'});
    const setErrorMessage = (text: string | null) => setMessageState(text === null ? null : {text, tone: 'error'});
    const [creating, setCreating] = useState(false);
    const [busyId, setBusyId] = useState<number | null>(null);
    const [assignments, setAssignments] = useState<Record<number, string>>({});
    // AN-04: ein abgebrochener Anteilswechsel muss das gesteuerte Select
    // sichtbar auf den alten Wert zurücksetzen — die Revision remountet es.
    const [shareSelectRevisions, setShareSelectRevisions] = useState<Record<number, number>>({});
    const revertShareSelect = (groupId: number) => {
        setShareSelectRevisions((previous) => ({
            ...previous,
            [groupId]: (previous[groupId] ?? 0) + 1,
        }));
    };
    const {register, handleSubmit, reset, formState: {errors, isValid}} = useForm<GroupFormValues>({
        resolver: zodResolver(createGroupSchema()),
        defaultValues: initialValues,
        // `onChange` keeps `isValid` live for the disabled create button. With
        // `onTouched` the last edited field stays untouched until focus moves,
        // so the button remained disabled after all fields were filled (#116).
        mode: 'onChange',
    });

    const allGroups = groups.data?.groups ?? [];
    const allAssets = assets.data?.assets ?? [];
    const list = allGroups.filter((group) => groupScope(group) === scope);
    // Legacy rows without the group field are treated as ungrouped unless a
    // group payload lists the asset as a member; assets with a booked year are
    // never offered because their grouping is immutable.
    const currentGroupIdOf = (asset: EaAsset): number | null => {
        if (asset.ea_asset_group_id != null) return asset.ea_asset_group_id;
        return allGroups.find((group) => group.asset_ids.includes(asset.id))?.id ?? null;
    };
    // #445 (Owner decision): an already-grouped asset may move straight into
    // another group when BOTH groups are unbooked — the assign endpoint
    // resolves the old membership. A grouped asset whose current group is
    // unknown in the payload, booked, or itself the target stays excluded.
    // #235: sorted render copy; asset order in the API response is not meaningful.
    const assignableForGroup = (target: EaAssetGroup): EaAsset[] => {
        if (groupHasBookedYear(target, allAssets)) return [];
        return sortGerman(allAssets.filter((asset) => {
            if (hasBookedYear(asset)) return false;
            const currentGroupId = currentGroupIdOf(asset);
            if (currentGroupId === null) return true;
            if (currentGroupId === target.id) return false;
            const sourceGroup = allGroups.find((group) => group.id === currentGroupId);
            return sourceGroup !== undefined && !groupHasBookedYear(sourceGroup, allAssets);
        }), (asset) => asset.name);
    };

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
            reset(initialValues);
            setMessage(t`Gruppe ${name} wurde angelegt.`);
        } catch {
            setErrorMessage(t`Die Gruppe konnte nicht angelegt werden. Bitte erneut versuchen.`);
        } finally {
            setCreating(false);
        }
    };

    const changeShare = async (group: {id: number; name: string; business_share: number; asset_ids: number[]}, value: string) => {
        const share = Number(value);
        if (!Number.isInteger(share) || share < 0 || share > 100 || share % 5 !== 0) return;
        const oldShare = group.business_share;
        if (share === oldShare) return;
        const memberCount = group.asset_ids.length;
        const name = group.name;
        // AN-04: wie der Batch braucht auch der Gruppenwechsel eine
        // Bestätigung, die Mitgliederzahl, Alt→Neu und die Wirkung nennt —
        // bei 0 % entstehen weder Beleg noch Buchung (rein privat).
        const effectText = share === 0
            ? t`Bei 0 % ist die Gruppe rein privat – keine Buchung: Es entsteht weder ein Beleg der Nutzungseinlage noch eine Buchung.`
            : t`Der neue Anteil gilt für alle ${memberCount} Anlagegüter der Gruppe.`;
        setBusyId(group.id);
        setMessage(null);
        try {
            const confirmed = await confirm({
                title: t`Betriebsanteil der Gruppe ändern?`,
                message: t`Der Betriebsanteil von ${name} wird für ${memberCount} Anlagegüter von ${oldShare} % auf ${share} % geändert. ${effectText}`,
                confirmText: t`Betriebsanteil ändern`,
                confirmColor: 'primary',
            });
            if (!confirmed) {
                revertShareSelect(group.id);
                return;
            }
            await updateEaAssetGroup(group.id, {name: group.name, business_share: share});
            await revalidateEa();
            setMessage(share === 0
                ? t`Der Betriebsanteil von ${name} wurde auf 0 % gesetzt. Rein privat – keine Buchung.`
                : t`Der Betriebsanteil von ${name} wurde auf ${share} % gesetzt.`);
        } catch {
            revertShareSelect(group.id);
            setErrorMessage(t`Der Betriebsanteil konnte nicht geändert werden.`);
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
            setErrorMessage(t`Das Anlagegut konnte nicht zugeordnet werden.`);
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
            setErrorMessage(t`Das Anlagegut konnte nicht gelöst werden.`);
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
            setErrorMessage(t`Die Gruppe konnte nicht gelöscht werden.`);
        } finally {
            setBusyId(null);
        }
    };

    return (
        <div className="card bg-base-100 border border-base-300 shadow-sm"
            data-testid="ea-asset-groups-panel" data-scope={scope}>
            <div className="card-body p-6">
                <h2 className="card-title text-primary"><Trans>Anlagegruppen</Trans></h2>
                <p className="text-sm opacity-70">
                    <Trans>Eine Gruppe ist eine Abrechnungseinheit: Betriebliche Gruppen erzeugen eine Entnahme, private Gruppen je Jahr einen Beleg der Nutzungseinlage und genau eine AfA-Ausgabe-Buchung am 31.12. – bei 0 % Betriebsanteil entsteht weder ein Beleg noch eine Buchung (rein privat – keine Buchung). Belege bleiben an den einzelnen Anlagegütern.</Trans>
                </p>
                <p className="text-sm opacity-70 mt-2">
                    <Trans>Anlagegüter mit einem gebuchten Jahr erscheinen nicht in der Zuordnung: Ihre Jahresbuchung ist abgeschlossen und die Zuordnung bleibt unveränderlich. Bereits gruppierte Anlagegüter können bei ungebuchten Gruppen direkt in eine andere Gruppe wechseln.</Trans>
                </p>

                {message && (
                    <p className={`alert mt-3 ${message.tone === 'error' ? 'alert-error' : 'alert-info'}`}
                        role={message.tone === 'error' ? 'alert' : 'status'}
                        data-testid={message.tone === 'error' ? 'ea-asset-groups-error' : 'ea-asset-groups-message'}>
                        {message.text}
                    </p>
                )}

                <form className="grid grid-cols-1 md:grid-cols-3 gap-4 items-end mt-3" onSubmit={handleSubmit(create)}>
                    <label className="form-control">
                        <span className="label-text"><Trans>Name der Gruppe</Trans></span>
                        <input type="text" className="input input-bordered min-h-11 md:min-h-0" {...register('name')} required
                            id="ea-asset-group-name"
                            aria-invalid={errors.name ? true : undefined}
                            aria-describedby={errors.name ? 'ea-asset-group-name-error' : undefined} />
                        {errors.name && <span id="ea-asset-group-name-error" className="text-error-strong text-xs mt-1">{errors.name.message}</span>}
                    </label>
                    <label className="form-control">
                        <span className="label-text"><Trans>Betriebsanteil</Trans></span>
                        <select className="select select-bordered min-h-11 md:min-h-0" {...register('businessShare')} required
                            id="ea-asset-group-share"
                            aria-invalid={errors.businessShare ? true : undefined}
                            aria-describedby={errors.businessShare ? 'ea-asset-group-share-error' : undefined}>
                            {BUSINESS_SHARES.map((share) => (
                                <option key={share} value={share}>{share} %</option>
                            ))}
                        </select>
                        {errors.businessShare && <span id="ea-asset-group-share-error" className="text-error-strong text-xs mt-1">{errors.businessShare.message}</span>}
                    </label>
                    <button type="submit" className="btn btn-primary w-full min-h-11 md:min-h-0" disabled={creating || !isValid}>
                        <Trans>Gruppe anlegen</Trans>
                    </button>
                </form>

                {list.length === 0 ? (
                    <p className="mt-4">{scope === 'business'
                        ? <Trans>Es sind noch keine betrieblichen Anlagegruppen angelegt.</Trans>
                        : <Trans>Es sind noch keine privaten Anlagegruppen angelegt.</Trans>}</p>
                ) : (
                    <div className="space-y-4 mt-4">
                        {list.map((group) => {
                            const memberCount = group.asset_ids.length;
                            const businessShare = group.business_share;
                            const resolvedScope = groupScope(group);
                            // Legacy groups carry neither field: show zero receipts.
                            const documentCount = group.document_ids
                                ? group.document_ids.length
                                : (group.documents?.length ?? 0);
                            const linkedDocuments = group.documents ?? [];
                            // #440: a booked group locks deletion, membership and
                            // assignment (server 422); the pure share change stays
                            // enabled (D-136).
                            const booked = groupHasBookedYear(group, allAssets);
                            const assignable = assignableForGroup(group);
                            const bookedReasonId = `ea-asset-group-booked-reason-${group.id}`;
                            const bookedReason = t`Eine Anlagegruppe mit gebuchtem Jahr darf nicht geändert werden.`;
                            return (
                                <div key={group.id} className="rounded-box border border-base-300 p-4"
                                    data-testid={`ea-asset-group-${group.id}`}>
                                    <div className="form-actions">
                                        <div className="flex flex-wrap items-center gap-2">
                                            <span className="font-semibold">{group.name}</span>
                                            <span className={resolvedScope === 'business'
                                                ? 'badge badge-success'
                                                : 'badge badge-warning'}>
                                                {resolvedScope === 'business'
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
                                        <button type="button" className="btn btn-error btn-outline btn-sm w-full min-h-11 md:min-h-0"
                                            disabled={booked || busyId === group.id}
                                            aria-describedby={booked ? bookedReasonId : undefined}
                                            onClick={() => void remove(group)}>
                                            <Trans>Gruppe löschen</Trans>
                                        </button>
                                    </div>

                                    {booked && (
                                        <span id={bookedReasonId} className="block text-xs opacity-70 mt-2"
                                            data-testid="ea-asset-group-booked-reason">
                                            {bookedReason}
                                        </span>
                                    )}

                                    <div className="form-actions-3 mt-3">
                                        <label className="form-control">
                                            <span className="label-text"><Trans>Betriebsanteil ändern</Trans></span>
                                            <select key={shareSelectRevisions[group.id] ?? 0} className="select select-bordered select-sm min-h-11 md:min-h-0"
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
                                            <select className="select select-bordered select-sm min-h-11 md:min-h-0"
                                                value={assignments[group.id] ?? ''}
                                                disabled={booked || busyId === group.id}
                                                aria-describedby={booked ? bookedReasonId : undefined}
                                                onChange={(event) => setAssignments((previous) => ({
                                                    ...previous, [group.id]: event.target.value,
                                                }))}>
                                                <option value=""><Trans>Anlagegut wählen</Trans></option>
                                                {assignable.map((asset) => (
                                                    <option key={asset.id} value={asset.id}>{asset.name}</option>
                                                ))}
                                            </select>
                                        </label>
                                        <button type="button" className="btn btn-outline btn-sm w-full min-h-11 md:min-h-0"
                                            disabled={booked || busyId === group.id || (assignments[group.id] ?? '') === ''}
                                            aria-describedby={booked ? bookedReasonId : undefined}
                                            onClick={() => void assign(group)}>
                                            <Trans>Zuordnen</Trans>
                                        </button>
                                    </div>

                                    <ul className="mt-3 text-sm" data-testid={`ea-asset-group-members-${group.id}`}>
                                        {group.assets.map((member) => (
                                            <li key={member.id} className="flex flex-wrap items-center justify-between gap-2">
                                                <span>{member.name}</span>
                                                <button type="button" className="btn btn-ghost btn-xs min-h-11 md:min-h-0"
                                                    disabled={booked || busyId === group.id}
                                                    aria-describedby={booked ? bookedReasonId : undefined}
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

                                    {resolvedScope === 'nutzungseinlage' && (
                                        <div className="mt-3" data-testid={`ea-asset-group-years-${group.id}`}>
                                            {/* #394/M5: at 0 % group share there is no Beleg — the years read as rein privat, like the card. */}
                                            <h3 className="font-medium">{businessShare === 0
                                                ? <Trans>Nutzungseinlage der Gruppe</Trans>
                                                : <Trans>Belege der Nutzungseinlage der Gruppe</Trans>}
                                            </h3>
                                            {group.years.length === 0 ? (
                                                // NE-13: bei 0 % entstehen nie Belege — der
                                                // Leertext darf keine künftigen Belege versprechen.
                                                businessShare === 0 ? (
                                                    <p className="text-sm opacity-70"><Trans>Rein privat – keine Buchung: Es entstehen keine Belege der Nutzungseinlage.</Trans></p>
                                                ) : (
                                                    <p className="text-sm opacity-70"><Trans>Noch keine Belege der Nutzungseinlage erfasst.</Trans></p>
                                                )
                                            ) : (
                                                <ul className="text-sm">
                                                    {group.years.map((year) => {
                                                        const yearValue = year.year;
                                                        if (businessShare === 0) {
                                                            return (
                                                                <li key={year.year}>
                                                                    <Trans>Jahr {yearValue}: rein privat – keine Buchung</Trans>
                                                                </li>
                                                            );
                                                        }
                                                        const nutzungseinlageBelegNo = year.nutzungseinlage_beleg_no ?? '';
                                                        const amount = year.nutzungseinlage_beleg_cents === null
                                                            ? '—' : cents(year.nutzungseinlage_beleg_cents);
                                                        const usage = year.usage_percent === null
                                                            ? '—' : `${year.usage_percent} %`;
                                                        const entryId = bookedEntryId(year);
                                                        return (
                                                            <li key={year.year}>
                                                                {nutzungseinlageBelegNo !== '' ? (
                                                                    <Trans>Jahr {yearValue}: Beleg der Nutzungseinlage {nutzungseinlageBelegNo} · {amount} bei {usage} Nutzung</Trans>
                                                                ) : (
                                                                    // NE-13: nummerlos heißt hier wie auf der
                                                                    // Karte „Nummer folgt …", nicht ein leeres „—".
                                                                    <Trans>Jahr {yearValue}: Beleg der Nutzungseinlage · Nummer folgt mit der Abschlussvorbereitung · {amount} bei {usage} Nutzung</Trans>
                                                                )}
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
