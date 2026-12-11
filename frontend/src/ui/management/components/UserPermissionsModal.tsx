import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import {useState} from 'react';
import {Role, roleDescription, roleLabel, UserDetailed, UserRole} from '../../../logic/useUsers';
import {FlatGroup, Gallery} from '../../../logic/useGalleries';
import ModalShell from '../../components/ModalShell';

interface UserPermissionsModalProps {
    user: UserDetailed;
    roles?: Role[];
    isOrgAdmin: boolean;
    flatGroups: FlatGroup[];
    flatGalleries: Gallery[];
    onClose: () => void;
    onSave: (id: string, expectedRoleIds: string[], roles: string[], groups: string[], galleries: string[], canEditMeta: boolean, flatrateLevel: string, brand: string | null, canPurchaseUpgrades: boolean) => Promise<void>;
}

const SUPER_ADMIN_ROLE_NAME = UserRole.SUPER_ADMIN;

export default function UserPermissionsModal({
                                                 user,
                                                 roles,
                                                 isOrgAdmin,
                                                 flatGroups,
                                                 flatGalleries,
                                                 onClose,
                                                 onSave
                                             }: UserPermissionsModalProps) {
    const [selRoles, setSelRoles] = useState<string[]>(user.roles.map(r => r.id));
    // D-51/D-56: the role set this editor opened with. It is captured once at
    // mount (the modal is keyed by user id) and sent alongside the desired
    // selection, so the API can refuse a save whose view of the roles went
    // stale — without blocking a deliberate restoration after a fresh load.
    const [expectedRoleIds] = useState<string[]>(() => user.roles.map(r => r.id));
    const [selGroups, setSelGroups] = useState<string[]>(user.gallery_groups.map(g => g.id));
    const [selGalleries, setSelGalleries] = useState<string[]>(user.galleries.map(g => g.id));
    const [roleSearch, setRoleSearch] = useState('');
    const [groupSearch, setGroupSearch] = useState('');
    const [gallerySearch, setGallerySearch] = useState('');

    const [canEditMeta, setCanEditMeta] = useState<boolean>(user.can_edit_metadata || false);
    const [flatrateLevel, setFlatrateLevel] = useState<string>(user.flatrate_level || 'none');
    const [brand, setBrand] = useState<string | null>(user.brand ?? null);
    const [canPurchaseUpgrades, setCanPurchaseUpgrades] = useState<boolean>(user.can_purchase_upgrades ?? false);
    const [isSaving, setIsSaving] = useState(false);
    const [saveError, setSaveError] = useState('');

    const selectableGroupIds = new Set(flatGroups.map(group => group.id));
    const selectableGalleryIds = new Set(flatGalleries.map(gallery => gallery.id));
    const legacyGroups = isOrgAdmin
        ? user.gallery_groups.filter(group => !selectableGroupIds.has(group.id))
        : [];
    // D-43: the offered gallery list carries delivery galleries only. A grant
    // that is already assigned but outside that list (a legacy selection
    // gallery) stays visible and selected, so an unrelated save does not
    // revoke it. Unchecking it removes the grant deliberately.
    const legacyGalleries = user.galleries.filter(gallery => !selectableGalleryIds.has(gallery.id));
    const normalizedRoleSearch = roleSearch.trim().toLocaleLowerCase();
    const normalizedGroupSearch = groupSearch.trim().toLocaleLowerCase();
    const normalizedGallerySearch = gallerySearch.trim().toLocaleLowerCase();
    const filteredRoles = (roles ?? []).filter(role =>
        `${roleLabel(role.name)} ${role.name} ${roleDescription(role.name) ?? ''}`
            .toLocaleLowerCase()
            .includes(normalizedRoleSearch),
    );
    const filteredGroups = flatGroups.filter(group =>
        group.name.toLocaleLowerCase().includes(normalizedGroupSearch),
    );
    const filteredLegacyGroups = legacyGroups.filter(group =>
        group.name.toLocaleLowerCase().includes(normalizedGroupSearch),
    );
    const filteredGalleries = flatGalleries.filter(gallery =>
        gallery.name.toLocaleLowerCase().includes(normalizedGallerySearch),
    );
    const filteredLegacyGalleries = legacyGalleries.filter(gallery =>
        gallery.name.toLocaleLowerCase().includes(normalizedGallerySearch),
    );

    const selectedRoleNames = (roles ?? [])
        .filter(r => selRoles.includes(r.id))
        .map(r => r.name);
    const isSuperAdmin = selectedRoleNames.includes(SUPER_ADMIN_ROLE_NAME);
    // OR-02: granting `org_admin` lets the user administer the organisation
    // (and appoint further org admins), so the selection must carry a visible
    // consequence warning — the same pattern the org-detail default-role
    // warning already uses.
    const hasSelectedOrgAdmin = selectedRoleNames.includes(UserRole.ORG_ADMIN);
    const effectiveBrand: string | null = isSuperAdmin ? null : brand;

    // When toggling roles, adjust brand for the super-admin transition.
    const toggleItem = (arr: string[], setArr: React.Dispatch<React.SetStateAction<string[]>>, id: string) => {
        const newArr = arr.includes(id) ? arr.filter(x => x !== id) : [...arr, id];
        setArr(newArr);

        // Detect super-admin role toggle — only if we know the role names.
        if (!roles) return;
        const toggledRole = roles.find(r => r.id === id);
        if (!toggledRole) return;

        const wouldBeSuperAdmin = (toggledRole.name === SUPER_ADMIN_ROLE_NAME && !arr.includes(id))
            || (toggledRole.name !== SUPER_ADMIN_ROLE_NAME && newArr.some(rId => {
                const r = roles.find(role => role.id === rId);
                return r?.name === SUPER_ADMIN_ROLE_NAME;
            }));

        if (wouldBeSuperAdmin) {
            // Switching TO super-admin → force cross-brand.
            setBrand(null);
        } else if (toggledRole.name === SUPER_ADMIN_ROLE_NAME && arr.includes(id)) {
            // Switching FROM super-admin → reset to default brand.
            setBrand('rp');
        }
    };

    const handleSave = async () => {
        if (isSaving) return;
        setSaveError('');
        setIsSaving(true);
        try {
            await onSave(user.id, expectedRoleIds, selRoles, selGroups, selGalleries, canEditMeta, flatrateLevel, effectiveBrand, canPurchaseUpgrades);
        } catch (error: unknown) {
            // The parent reports the API error; retain the selected permissions.
            setSaveError(error instanceof Error && error.message !== ''
                ? error.message
                : t`Fehler beim Speichern der Rechte.`);
            setIsSaving(false);
            return;
        }
        setIsSaving(false);
        onClose();
    };

    const userNameEdit = user.name;
    // `ModalShell`, not `ModalDialogShell`: this dialog has no <form> at all.
    // Its state lives in `useState` and the save button calls `handleSave`
    // directly, so there is nothing for a submit footer to submit and no
    // `editing`/`isSubmitting` pair to describe. The footer below is therefore
    // this dialog's own, verbatim — only its container changed.
    return (
        <ModalShell
            title={<Trans>{userNameEdit} bearbeiten</Trans>}
            onClose={onClose}
            boxClassName="max-w-4xl"
            scrollableBody
            footer={
                <div className="form-actions col-span-full mt-6">
                    <button type="button" className="btn btn-ghost" onClick={onClose}><Trans>Abbrechen</Trans></button>
                    <button
                        className="btn btn-primary"
                        type="button"
                        disabled={isSaving}
                        onClick={handleSave}
                        aria-describedby={saveError !== '' ? 'permissions-save-error' : undefined}
                    >
                        <Trans>Speichern</Trans>
                    </button>
                </div>
            }
        >
                <p className="opacity-70 mb-6 flex items-center gap-2">
                    <span className="iconify mdi--email-outline"></span> {user.email}
                </p>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
                    <div className="form-control bg-base-200 p-4 rounded-box border border-base-300">
                        <label className="cursor-pointer label justify-start gap-4 hover:opacity-80 transition-opacity">
                            <input type="checkbox" checked={canEditMeta}
                                   onChange={e => setCanEditMeta(e.target.checked)}
                                   className="checkbox checkbox-primary shrink-0"/>
                            <div>
                                <span className="label-text font-bold block"><Trans>Metadaten bearbeiten (IPTC)</Trans></span>
                                <span className="label-text-alt opacity-70 leading-tight block mt-1"><Trans>Erlaubt dem User das Ändern von Bildbeschreibungen.</Trans></span>
                            </div>
                        </label>
                    </div>

                    <div className="form-control">
                        <label className="label"><span
                            className="label-text font-bold"><Trans>Inkludiertes Flatrate-Level</Trans></span></label>
                        <select className="select select-bordered w-full" value={flatrateLevel}
                                onChange={e => setFlatrateLevel(e.target.value)}>
                            <option value="none"><Trans>Keine Flatrate (0.00x)</Trans></option>
                            <option value="web"><Trans>Web / Social-Media bis 2560px (1.00x)</Trans></option>
                            <option value="print"><Trans>Print bis 4000px (2.00x)</Trans></option>
                            <option value="original"><Trans>Original Master-File (4.00x)</Trans></option>
                        </select>
                        <span className="label-text-alt opacity-70 mt-1 pl-1"><Trans>Bestimmt, welche Auflösungen direkt ohne Checkout geladen werden können.</Trans></span>
                    </div>

                    <div className="form-control bg-base-200 p-4 rounded-box border border-base-300">
                        <label className="cursor-pointer label justify-start gap-4 hover:opacity-80 transition-opacity">
                            <input type="checkbox" checked={canPurchaseUpgrades}
                                   onChange={e => setCanPurchaseUpgrades(e.target.checked)}
                                   className="checkbox checkbox-primary shrink-0"/>
                            <div>
                                <span className="label-text font-bold block"><Trans>Upgrades kaufen erlaubt</Trans></span>
                                <span className="label-text-alt opacity-70 leading-tight block mt-1"><Trans>Erlaubt dem User kostenpflichtige Upgrades (höhere Auflösungen) im Checkout zu erwerben.</Trans></span>
                            </div>
                        </label>
                    </div>
                </div>

                <div className="form-control bg-base-200 p-4 rounded-box border border-base-300">
                    <label className="label"><span className="label-text font-bold"><Trans>Brand-Zuweisung</Trans></span></label>
                    <select
                        className="select select-bordered w-full"
                        value={effectiveBrand ?? ''}
                        disabled={isSuperAdmin}
                        onChange={e => setBrand(e.target.value || null)}
                    >
                        <option value=""><Trans>Übergreifend (cross-brand, nur Super-Admin)</Trans></option>
                        <option value="rp"><Trans>Portal (reisinger.pictures)</Trans></option>
                    </select>
                    <span className="label-text-alt opacity-70 mt-1 pl-1">
                        {isSuperAdmin
                            ? t`Super-Administratoren sind immer cross-brand (keine Brand-Bindung).`
                            : t`Jeder Account benötigt eine Brand-Zuweisung (U-02).`}
                    </span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                    <div className="border border-base-300 rounded-box p-4 max-h-80 overflow-y-auto">
                        <div className="sticky top-0 bg-base-100 z-10 pb-2">
                            <h4 className="font-bold mb-2"><Trans>Rollen</Trans></h4>
                            <label htmlFor="permissions-role-search" className="sr-only"><Trans>Rollen durchsuchen</Trans></label>
                            <input id="permissions-role-search" type="search" autoFocus className="input input-bordered input-sm w-full min-h-11"
                                   placeholder={t`Rollen suchen`} value={roleSearch}
                                   onChange={event => setRoleSearch(event.target.value)} />
                        </div>
                        {filteredRoles.map(r => {
                            const description = roleDescription(r.name);
                            return (
                            <div key={r.id}>
                                <label className="label cursor-pointer justify-start gap-3 p-2 rounded hover:bg-base-200 transition-colors">
                                    <input type="checkbox" checked={selRoles.includes(r.id)}
                                           onChange={() => toggleItem(selRoles, setSelRoles, r.id)}
                                           className="checkbox checkbox-primary shrink-0"/>
                                    <span className="label-text">{roleLabel(r.name)}</span>
                                </label>
                                {description && <p className="text-xs opacity-70 pl-2 pb-1">{description}</p>}
                            </div>
                            );
                        })}
                        {(!roles || roles.length === 0) &&
                            <p className="text-sm opacity-50 italic"><Trans>Keine Rollen zuweisbar.</Trans></p>}
                        {roles && roles.length > 0 && filteredRoles.length === 0 &&
                            <p className="text-sm opacity-50 italic"><Trans>Keine passenden Rollen gefunden.</Trans></p>}
                    </div>
                    <div className="border border-base-300 rounded-box p-4 max-h-80 overflow-y-auto">
                        <div className="sticky top-0 bg-base-100 z-10 pb-2">
                            <h4 className="font-bold mb-2"><Trans>Gruppen</Trans></h4>
                            <label htmlFor="permissions-group-search" className="sr-only"><Trans>Gruppen durchsuchen</Trans></label>
                            <input id="permissions-group-search" type="search" className="input input-bordered input-sm w-full min-h-11"
                                   placeholder={t`Gruppen suchen`} value={groupSearch}
                                   onChange={event => setGroupSearch(event.target.value)} />
                        </div>
                        {filteredGroups.map(g => (
                            <label key={g.id} className="label cursor-pointer justify-start gap-3 p-2 rounded hover:bg-base-200 transition-colors">
                                <input type="checkbox" checked={selGroups.includes(g.id)}
                                       onChange={() => toggleItem(selGroups, setSelGroups, g.id)}
                                       className="checkbox checkbox-primary shrink-0"/>
                                <span className="label-text">{'- '.repeat(g.depth)}{g.name}</span>
                            </label>
                        ))}
                        {filteredLegacyGroups.length > 0 && (
                            <div className="mt-3 border-t border-base-300 pt-3">
                                <p role="alert" className="alert alert-info mb-2 py-2 text-sm">
                                    <Trans>Bestehende Freigaben außerhalb des verfügbaren Bereichs bleiben erhalten. Abwählen, um sie zu entfernen.</Trans>
                                </p>
                                {filteredLegacyGroups.map(group => (
                                    <label key={group.id} className="label cursor-pointer justify-start gap-3 p-2 rounded hover:bg-base-200 transition-colors">
                                        <input type="checkbox" checked={selGroups.includes(group.id)}
                                               onChange={() => toggleItem(selGroups, setSelGroups, group.id)}
                                               className="checkbox shrink-0"/>
                                        <span className="label-text">{group.name} <span className="opacity-70"><Trans>(bestehende Freigabe)</Trans></span></span>
                                    </label>
                                ))}
                            </div>
                        )}
                        {filteredGroups.length === 0 && filteredLegacyGroups.length === 0 &&
                            <p className="text-sm opacity-50 italic"><Trans>Keine passenden Gruppen gefunden.</Trans></p>}
                    </div>
                    <div className="border border-base-300 rounded-box p-4 max-h-80 overflow-y-auto">
                        <div className="sticky top-0 bg-base-100 z-10 pb-2">
                            <h4 className="font-bold mb-2"><Trans>Galerien</Trans></h4>
                            <label htmlFor="permissions-gallery-search" className="sr-only"><Trans>Galerien durchsuchen</Trans></label>
                            <input id="permissions-gallery-search" type="search" className="input input-bordered input-sm w-full min-h-11"
                                   placeholder={t`Galerien suchen`} value={gallerySearch}
                                   onChange={event => setGallerySearch(event.target.value)} />
                        </div>
                        {filteredGalleries.map(g => (
                            <label key={g.id} className="label cursor-pointer justify-start gap-3 p-2 rounded hover:bg-base-200 transition-colors">
                                <input type="checkbox" checked={selGalleries.includes(g.id)}
                                       onChange={() => toggleItem(selGalleries, setSelGalleries, g.id)}
                                       className="checkbox checkbox-primary shrink-0"/>
                                <span className="label-text truncate" title={g.name}>{g.name}</span>
                            </label>
                        ))}
                        {filteredLegacyGalleries.length > 0 && (
                            <div className="mt-3 border-t border-base-300 pt-3">
                                <p role="alert" className="alert alert-info mb-2 py-2 text-sm">
                                    <Trans>Bestehende Freigaben außerhalb des verfügbaren Bereichs bleiben erhalten. Abwählen, um sie zu entfernen.</Trans>
                                </p>
                                {filteredLegacyGalleries.map(gallery => (
                                    <label key={gallery.id} className="label cursor-pointer justify-start gap-3 p-2 rounded hover:bg-base-200 transition-colors">
                                        <input type="checkbox" checked={selGalleries.includes(gallery.id)}
                                               onChange={() => toggleItem(selGalleries, setSelGalleries, gallery.id)}
                                               className="checkbox shrink-0"/>
                                        <span className="label-text truncate" title={gallery.name}>{gallery.name} <span className="opacity-70"><Trans>(bestehende Freigabe)</Trans></span></span>
                                    </label>
                                ))}
                            </div>
                        )}
                        {filteredGalleries.length === 0 && filteredLegacyGalleries.length === 0 &&
                            <p className="text-sm opacity-50 italic"><Trans>Keine passenden Galerien gefunden.</Trans></p>}
                    </div>
                </div>

                {hasSelectedOrgAdmin && (
                    <div role="alert" className="alert alert-warning mt-4">
                        <div>
                            <p className="font-bold mb-1"><Trans>Organisationsadministrator zuweisen</Trans></p>
                            <p className="text-sm"><Trans>Mit dieser Rolle kann {userNameEdit} Nutzer in dieser Organisation verwalten und weitere Organisationsadministratoren ernennen. Prüfe die Auswahl sorgfältig, bevor du speicherst.</Trans></p>
                        </div>
                    </div>
                )}
                {saveError !== '' && (
                    <p id="permissions-save-error" role="alert" className="alert alert-error mt-4">
                        {saveError}
                    </p>
                )}
                {isSuperAdmin && (
                    <div role="alert" className="alert alert-warning mt-4">
                        <div>
                            <p className="font-bold mb-1"><Trans>Super-Admin zuweisen</Trans></p>
                            <p className="text-sm"><Trans>Mit dieser Rolle erhält {userNameEdit} umfassenden Zugriff auf alle Bereiche und Marken. Diese Rolle sollte nur ausnahmsweise vergeben werden.</Trans></p>
                        </div>
                    </div>
                )}
        </ModalShell>
    );
}
