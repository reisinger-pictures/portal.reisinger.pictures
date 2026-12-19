import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import {useRef, useState} from 'react';
import {useNavigate, useParams} from 'react-router-dom';
import {Org, OrgUser, useOrgs} from '../../logic/useOrgs';
import {useUsers, UserRole} from '../../logic/useUsers';
import {FlatGroup} from '../../logic/useGalleries';
import {flattenGroups} from '../../logic/utils';
import {useProtectedGalleries} from '../../logic/useGalleries';
import {usePermissions} from '../../logic/usePermissions';
import {actionDraftExcerpt} from '../../logic/useActionDrafts';
import {useActionDraftPrefill} from '../../logic/useActionDraftPrefill';
import {apiMutate} from '../../api';
import {formatGermanEuroInput, parseGermanEuroCents} from '../../logic/eaPaymentBalancesApi';
import {useUI} from '../components/UIContext';
import ErrorMessage from '../components/ErrorMessage';
import PageLayout from '../components/PageLayout';
import ModalDialogShell from '../components/ModalDialogShell';

function draftText(value: unknown): string {
    return typeof value === 'string' ? value.trim() : '';
}

interface OrgInviteResponse {
    success?: boolean;
    link?: string;
}

interface OrgSettingsProps {
    name: string;
    setName: (v: string) => void;
    domain: string;
    setDomain: (v: string) => void;
    freq: 'immediate' | 'monthly' | 'quarterly';
    setFreq: (v: 'immediate' | 'monthly' | 'quarterly') => void;
    defaultFlatrateLevel: 'none' | 'web' | 'print' | 'original';
    setDefaultFlatrateLevel: (v: 'none' | 'web' | 'print' | 'original') => void;
    sharedFlatrateEuro: string;
    setSharedFlatrateEuro: (v: string) => void;
    autoJoinPolicy: 'immediate' | 'requires_invite' | 'disabled';
    setAutoJoinPolicy: (v: 'immediate' | 'requires_invite' | 'disabled') => void;
    canEditDefaultRole: boolean;
    defaultRoleId: string;
    setDefaultRoleId: (v: string) => void;
    defaultRoleInfo: Org['default_role_info'];
    defaultRoleOptions: Array<{ id: string; name: UserRole; label: string }>;
    isOrgAdminDefaultRole: boolean;
    handleSaveGeneral: (e: React.FormEvent) => void;
}

const OrgSettings = ({name, setName, domain, setDomain, freq, setFreq, defaultFlatrateLevel, setDefaultFlatrateLevel, sharedFlatrateEuro, setSharedFlatrateEuro, autoJoinPolicy, setAutoJoinPolicy, canEditDefaultRole, defaultRoleId, setDefaultRoleId, defaultRoleInfo, defaultRoleOptions, isOrgAdminDefaultRole, handleSaveGeneral}: OrgSettingsProps) => {
    const legacyRoleName = defaultRoleInfo?.name ?? t`Unbekannte Rolle`;
    const legacyRoleId = defaultRoleInfo?.id ?? '';
    const legacyRoleLabel = t`${legacyRoleName} · ${legacyRoleId} (ungültig)`;

    return (
    <form onSubmit={handleSaveGeneral}
          className="grid grid-cols-1 gap-4 bg-base-100 p-6 rounded-box border border-base-300 shadow-sm">
        <h2 className="font-bold text-xl border-b border-base-300 pb-2 mb-4"><Trans>Einstellungen</Trans></h2>
        <div className="form-control">
            <label className="label"><span className="label-text font-bold"><Trans>Organisations-Name</Trans></span></label>
            <input type="text" value={name} onChange={e => setName(e.target.value)} required
                   className="input input-bordered"/>
        </div>
        <div className="form-control">
            <label className="label"><span className="label-text font-bold"><Trans>Auto-Join Domain</Trans></span></label>
            <input type="text" value={domain} onChange={e => setDomain(e.target.value)} placeholder="firma.de"
                   className="input input-bordered font-mono"/>
        </div>
        <div className="form-control">
            <label className="label"><span className="label-text font-bold"><Trans>Rechnungs-Rhythmus</Trans></span></label>
            <select value={freq} onChange={e => setFreq(e.target.value as 'immediate' | 'monthly' | 'quarterly')}
                    className="select select-bordered">
                <option value="immediate"><Trans>Sofort (Einzelrechnung)</Trans></option>
                <option value="monthly"><Trans>Monatlich (Sammelrechnung)</Trans></option>
                <option value="quarterly"><Trans>Quartal (Sammelrechnung)</Trans></option>
            </select>
        </div>
        <div className="form-control">
            <label className="label"><span className="label-text font-bold"><Trans>Standard-Flatrate-Level</Trans></span></label>
            <select value={defaultFlatrateLevel} onChange={e => setDefaultFlatrateLevel(e.target.value as 'none' | 'web' | 'print' | 'original')}
                    className="select select-bordered">
                <option value="none"><Trans>Keine Flatrate</Trans></option>
                <option value="web">Web</option>
                <option value="print">Print</option>
                <option value="original">Original</option>
            </select>
        </div>
        {defaultFlatrateLevel !== 'none' && (
            <div className="form-control">
                <label className="label"><span className="label-text font-bold"><Trans>Geteiltes Flatrate-Budget (€)</Trans></span></label>
                <input type="text" inputMode="decimal" value={sharedFlatrateEuro}
                       onChange={e => setSharedFlatrateEuro(e.target.value)}
                       className="input input-bordered" placeholder={t`z.B. 500,00`}/>
            </div>
        )}
        <div className="form-control">
            <label className="label"><span className="label-text font-bold"><Trans>Auto-Join Policy</Trans></span></label>
            <select value={autoJoinPolicy} onChange={e => setAutoJoinPolicy(e.target.value as 'immediate' | 'requires_invite' | 'disabled')}
                    className="select select-bordered">
                <option value="immediate"><Trans>Sofort (automatisch)</Trans></option>
                <option value="requires_invite"><Trans>Einladung erforderlich</Trans></option>
                <option value="disabled"><Trans>Deaktiviert</Trans></option>
            </select>
            <p className="text-xs opacity-70 mt-1"><Trans>Sofort (automatisch) bedeutet: Neue Accounts mit dieser E-Mail-Domain werden ohne Einladung Mitglieder dieser Organisation und erhalten die Standardrolle.</Trans></p>
        </div>
        {canEditDefaultRole && (
            <fieldset className="fieldset">
                <legend className="fieldset-legend"><Trans>Mitgliederrolle</Trans></legend>
                <label htmlFor="org-default-role" className="label">
                    <span className="label-text font-bold"><Trans>Standardrolle für neue Mitglieder</Trans></span>
                </label>
                <select
                    id="org-default-role"
                    value={defaultRoleId}
                    onChange={event => setDefaultRoleId(event.target.value)}
                    className="select w-full"
                >
                    <option value=""><Trans>Kunde (Standard, nicht explizit gespeichert)</Trans></option>
                    {defaultRoleInfo?.allowed === false && (
                        <option value={defaultRoleInfo.id}>
                            {legacyRoleLabel}
                        </option>
                    )}
                    {defaultRoleOptions.map(option => (
                        <option key={option.id} value={option.id}>{option.label}</option>
                    ))}
                </select>
                {defaultRoleInfo?.allowed === false && (
                    <div role="alert" className="alert alert-warning mt-3">
                        <span>
                            <Trans>Die gespeicherte Standardrolle „{legacyRoleName}“ (ID {legacyRoleId}) ist nicht zulässig. Wähle eine gültige Rolle und speichere, um die Konfiguration zu reparieren.</Trans>
                        </span>
                    </div>
                )}
                {isOrgAdminDefaultRole && (
                    <div role="alert" className="alert alert-warning mt-3">
                        <span>
                            <Trans>Neue Nutzer, die künftig per Domain-Auto-Join beitreten, von einem Organisationsadministrator angelegt oder per Einladung aufgenommen werden, erhalten diese Rolle. Das gilt auch für bereits bestehende Accounts, die per Einladung beitreten. Mit der Rolle „Organisationsadministrator“ können sie Nutzer in dieser Organisation verwalten. Bereits bestehende Mitglieder bleiben unverändert.</Trans>
                        </span>
                    </div>
                )}
            </fieldset>
        )}
        <button type="submit" className="btn btn-primary w-full mt-4"><Trans>Speichern</Trans></button>
    </form>
    );
};

interface OrgInvoicingProps {
    org: Org;
    isGenerating: boolean;
    handleGenerateInvoice: () => void;
}

const OrgInvoicing = ({org, isGenerating, handleGenerateInvoice}: OrgInvoicingProps) => (
    <div className="bg-base-100 p-6 rounded-box border border-base-300 shadow-sm space-y-4 mt-6">
        <h2 className="font-bold text-xl border-b border-base-300 pb-2 mb-4 flex items-center gap-2">
            <span className="iconify mdi--receipt-text text-primary"></span> <Trans>Abrechnung</Trans>
        </h2>
        <div className="flex justify-between items-center">
            <div>
                <div className="font-bold"><Trans>Offene Lieferscheine</Trans></div>
                <div className="text-sm opacity-70"><Trans>Auszustellende Sammelrechnung</Trans></div>
            </div>
            <div className="text-3xl font-mono font-bold text-warning">{org.open_delivery_notes_count || 0}</div>
        </div>
        <button
            onClick={handleGenerateInvoice}
            disabled={!org.open_delivery_notes_count || org.open_delivery_notes_count === 0 || isGenerating}
            className="btn btn-primary w-full mt-4"
        >
            {isGenerating ? <span className="loading loading-spinner"></span> : <Trans>Sammelrechnung erstellen</Trans>}
        </button>
    </div>
);

interface OrgRelationsProps {
    users?: OrgUser[];
    flatGroups: FlatGroup[];
    selUsers: string[];
    setSelUsers: React.Dispatch<React.SetStateAction<string[]>>;
    selGroups: string[];
    setSelGroups: React.Dispatch<React.SetStateAction<string[]>>;
    handleSaveRelations: () => void;
    onOpenInviteModal: () => void;
    toggleId: (arr: string[], setArr: React.Dispatch<React.SetStateAction<string[]>>, toggleId: string) => void;
}

const OrgRelations = ({
                         users,
                         flatGroups,
                         selUsers,
                         setSelUsers,
                         selGroups,
                         setSelGroups,
                         handleSaveRelations,
                          onOpenInviteModal,
                          toggleId
                      }: OrgRelationsProps) => {
    const [userSearch, setUserSearch] = useState('');
    const [groupSearch, setGroupSearch] = useState('');
    const normalizedUserSearch = userSearch.trim().toLocaleLowerCase();
    const normalizedGroupSearch = groupSearch.trim().toLocaleLowerCase();
    const filteredUsers = users?.filter(user =>
        `${user.name} ${user.email}`.toLocaleLowerCase().includes(normalizedUserSearch),
    );
    const filteredGroups = flatGroups.filter(group =>
        group.name.toLocaleLowerCase().includes(normalizedGroupSearch),
    );

    return (
    <div className="bg-base-100 p-6 rounded-box border border-base-300 shadow-sm h-full flex flex-col">
        <div className="flex justify-between items-center border-b border-base-300 pb-2 mb-4">
            <h2 className="font-bold text-xl"><Trans>Zuweisungen</Trans></h2>
            <button onClick={handleSaveRelations} className="btn btn-primary btn-sm min-h-11"><Trans>Zuweisungen speichern</Trans></button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 flex-1 min-h-0">
            <div className="flex flex-col h-full border border-base-300 rounded overflow-hidden">
                <div className="bg-base-200 p-2 flex justify-between items-center shrink-0 border-b border-base-300">
                    <span className="font-bold text-sm"><Trans>Zugeordnete Nutzer</Trans></span>
                    <button className="btn btn-xs btn-primary min-h-11" onClick={onOpenInviteModal}>+ <Trans>Einladen</Trans>
                    </button>
                </div>
                <div className="p-2 overflow-y-auto flex-1 min-h-0 max-h-80">
                    <div className="sticky top-0 z-10 bg-base-100 pb-2">
                        <label htmlFor="org-user-search" className="sr-only"><Trans>Zugeordnete Nutzer durchsuchen</Trans></label>
                        <input
                            id="org-user-search"
                            type="search"
                            className="input input-bordered input-sm w-full min-h-11"
                            placeholder={t`Nutzer suchen`}
                            value={userSearch}
                            onChange={event => setUserSearch(event.target.value)}
                        />
                    </div>
                    {filteredUsers?.map(u => (
                        <label key={u.id}
                               className="label cursor-pointer justify-start gap-3 p-2 rounded hover:bg-base-200 transition-colors">
                            <input type="checkbox" checked={selUsers.includes(u.id)}
                                   onChange={() => toggleId(selUsers, setSelUsers, u.id)}
                                   className="checkbox checkbox-primary shrink-0"/>
                            <div className="min-w-0">
                                <span className="label-text block font-bold truncate">{u.name}</span>{' '}
                                <span className="text-sm opacity-70 block truncate">{u.email}</span>
                            </div>
                        </label>
                    ))}
                    {users && filteredUsers?.length === 0 && <p className="p-2 text-sm opacity-70"><Trans>Keine passenden Nutzer gefunden.</Trans></p>}
                </div>
            </div>

            <div className="flex flex-col h-full border border-base-300 rounded overflow-hidden">
                <div className="bg-base-200 p-2 font-bold text-sm shrink-0 border-b border-base-300"><Trans>Zugewiesene
                    Meta-Galerien</Trans>
                </div>
                <div className="p-2 overflow-y-auto flex-1 min-h-0 max-h-80">
                    <div className="sticky top-0 z-10 bg-base-100 pb-2">
                        <label htmlFor="org-gallery-search" className="sr-only"><Trans>Zugewiesene Meta-Galerien durchsuchen</Trans></label>
                        <input
                            id="org-gallery-search"
                            type="search"
                            className="input input-bordered input-sm w-full min-h-11"
                            placeholder={t`Meta-Galerien suchen`}
                            value={groupSearch}
                            onChange={event => setGroupSearch(event.target.value)}
                        />
                    </div>
                    {filteredGroups.map(g => (
                        <label key={g.id}
                               className="label cursor-pointer justify-start gap-3 p-2 rounded hover:bg-base-200 transition-colors">
                            <input type="checkbox" checked={selGroups.includes(g.id)}
                                   onChange={() => toggleId(selGroups, setSelGroups, g.id)}
                                   className="checkbox checkbox-primary shrink-0"/>
                            <span className="label-text truncate">{'- '.repeat(g.depth)}{g.name}</span>
                        </label>
                    ))}
                    {filteredGroups.length === 0 && <p className="p-2 text-sm opacity-70"><Trans>Keine passenden Meta-Galerien gefunden.</Trans></p>}
                </div>
            </div>
        </div>
    </div>
    );
};

export default function ManagementOrgDetailView() {
    // `?inviteDraft=` prefills this view's invite form; `?collectiveInvoiceDraft=`
    // carries the draft text into the invoice confirmation on this org page.
    const invitePrefill = useActionDraftPrefill('inviteDraft');
    const invoicePrefill = useActionDraftPrefill('collectiveInvoiceDraft');
    const {id} = useParams<{ id: string }>();
    const navigate = useNavigate();
    const {showToast, confirm} = useUI();
    const {
        org,
        isLoading,
        updateOrg,
        deleteOrg,
        syncUsers,
        syncGroups,
        generateCollectiveInvoice
    } = useOrgs(id);
    const {users, roles} = useUsers();
    const {tree} = useProtectedGalleries();
    const {isAdmin, isSuperAdmin, isOrgAdmin, orgScope} = usePermissions();

    const [name, setName] = useState('');
    const [domain, setDomain] = useState('');
    const [freq, setFreq] = useState<'immediate' | 'monthly' | 'quarterly'>('immediate');
    const [defaultFlatrateLevel, setDefaultFlatrateLevel] = useState<'none' | 'web' | 'print' | 'original'>('none');
    const [sharedFlatrateEuro, setSharedFlatrateEuro] = useState('');
    const [autoJoinPolicy, setAutoJoinPolicy] = useState<'immediate' | 'requires_invite' | 'disabled'>('immediate');
    const [defaultRoleId, setDefaultRoleId] = useState('');

    const [selUsers, setSelUsers] = useState<string[]>([]);
    const [selGroups, setSelGroups] = useState<string[]>([]);
    const [isInviteModalOpen, setInviteModalOpen] = useState(false);
    const [inviteError, setInviteError] = useState('');
    const [inviteEmail, setInviteEmail] = useState('');
    const [isInviting, setIsInviting] = useState(false);
    const [onlyCreateLink, setOnlyCreateLink] = useState(false);
    const [createdInviteLink, setCreatedInviteLink] = useState('');
    const [appliedInviteDraftId, setAppliedInviteDraftId] = useState('');

    const inviteType = draftText(invitePrefill.payload.invite_type);
    const inviteOrgTarget = draftText(invitePrefill.payload.org_id);
    const invitePrefillActive = invitePrefill.draft?.action === 'invite'
        && (inviteType === '' || inviteType === 'org')
        && inviteOrgTarget === (id ?? '');
    const invitePrefillNotice = invitePrefill.draft !== null && !invitePrefillActive
        ? t`Der Einladungs-Entwurf gehört zu einer anderen Aktion oder Organisation. Es wurde nichts unternommen.`
        : '';

    const invoiceDraftOrgId = draftText(invoicePrefill.payload.org_id);
    const invoicePrefillActive = invoicePrefill.draft?.action === 'collective_invoice'
        && invoiceDraftOrgId === (id ?? '');
    const invoicePrefillNotice = invoicePrefill.draft !== null && !invoicePrefillActive
        ? t`Der Sammelrechnungs-Entwurf gehört zu einer anderen Aktion oder Organisation. Es wurde nichts erstellt.`
        : '';
    const invoiceSubject = draftText(invoicePrefill.payload.subject);
    const invoiceBody = actionDraftExcerpt(draftText(invoicePrefill.payload.body), 500);

    // Same render-time sync as the org fields below: the draft arrives after
    // the first render, and applying it once keeps a human edit in place.
    if (invitePrefillActive && appliedInviteDraftId !== invitePrefill.draft?.id) {
        setAppliedInviteDraftId(invitePrefill.draft?.id ?? '');
        setInviteEmail(draftText(invitePrefill.payload.email) || draftText(invitePrefill.payload.model_email));
        setOnlyCreateLink(draftText(invitePrefill.payload.delivery) === 'copy_link');
        setCreatedInviteLink('');
        setInviteError('');
        setInviteModalOpen(true);
    }
    const completedInviteDraftIdRef = useRef('');
    const closeInviteModal = () => {
        setInviteModalOpen(false);
        setInviteError('');
        if (invitePrefillActive && completedInviteDraftIdRef.current !== invitePrefill.draft?.id) {
            showToast('info', t`Der Entwurf wurde nicht ausgeführt.`);
        }
        invitePrefill.clearParam();
    };
    const openInviteModal = () => {
        setInviteError('');
        setInviteModalOpen(true);
    };

    const completedInvoiceDraftIdRef = useRef('');
    const clearInvoicePrefill = () => {
        if (invoicePrefillActive && completedInvoiceDraftIdRef.current !== invoicePrefill.draft?.id) {
            showToast('info', t`Der Entwurf wurde nicht ausgeführt.`);
        }
        invoicePrefill.clearParam();
    };

    const [prevOrgId, setPrevOrgId] = useState<string | null>(null);
    if (org && org.id !== prevOrgId) {
        setPrevOrgId(org.id);
        setName(org.name);
        setDomain(org.domain || '');
        setFreq(org.invoice_frequency);
        setDefaultFlatrateLevel(org.default_flatrate_level || 'none');
        setSharedFlatrateEuro(
            org.shared_flatrate_cents ? formatGermanEuroInput(org.shared_flatrate_cents) : '',
        );
        setAutoJoinPolicy(org.auto_join_policy || 'immediate');
        setDefaultRoleId(org.default_role_id ?? '');
        setSelUsers(org.users?.map(u => u.id) || []);
        setSelGroups(org.gallery_groups?.map(g => g.id) || []);
    }

    const handleSaveGeneral = async (e: React.FormEvent) => {
        e.preventDefault();
        // The field is euros for the user; the payload stays whole cents. An
        // empty field keeps the previous "no budget" value of 0, while malformed
        // or negative text must never be silently written as 0 or NaN.
        const sharedFlatrateCents = sharedFlatrateEuro.trim() === ''
            ? 0
            : parseGermanEuroCents(sharedFlatrateEuro);
        if (sharedFlatrateCents === null || sharedFlatrateCents < 0) {
            showToast('error', t`Bitte einen gültigen Betrag in Euro angeben, z. B. 1.250,50.`);
            return;
        }
        try {
            const data: Partial<Org> = {
                name,
                domain: domain || null,
                invoice_frequency: freq,
                default_flatrate_level: defaultFlatrateLevel,
                shared_flatrate_cents: sharedFlatrateCents,
                auto_join_policy: autoJoinPolicy,
            };
            if (defaultRoleId !== (org?.default_role_id ?? '')) {
                data.default_role_id = defaultRoleId || null;
            }
            await updateOrg(id!, data);
            showToast('success', t`Organisation aktualisiert.`);
        } catch (err: unknown) {
            showToast('error', err instanceof Error ? err.message : String(err));
        }
    };

    const handleSaveRelations = async () => {
        try {
            await syncUsers(id!, selUsers);
            await syncGroups(id!, selGroups);
            showToast('success', t`Zuweisungen gespeichert.`);
        } catch (err: unknown) {
            showToast('error', err instanceof Error ? err.message : String(err));
        }
    };

    const handleInvite = async (e: React.FormEvent) => {
        e.preventDefault();
        setInviteError('');
        setIsInviting(true);
        try {
            const response = await apiMutate<OrgInviteResponse | undefined>(
                `/api/management/orgs/${id}/invites`, 'POST',
                {email: inviteEmail, send_email: !onlyCreateLink},
            );
            if (onlyCreateLink) {
                const link = response?.link ?? '';
                if (link === '') {
                    const message = t`Es wurde kein Einladungslink zurückgegeben.`;
                    setInviteError(message);
                    showToast('error', message);
                    return;
                }
                setCreatedInviteLink(link);
                showToast('success', t`Einladungslink erstellt. Bitte selbst kopieren und teilen.`);
            } else {
                showToast('success', t`Einladung erfolgreich versendet.`);
                setInviteModalOpen(false);
                setInviteEmail('');
            }
            if (invitePrefillActive) {
                completedInviteDraftIdRef.current = invitePrefill.draft?.id ?? '';
                void invitePrefill.completeDraft();
            }
        } catch (err: unknown) {
            const message = err instanceof Error && err.message !== ''
                ? err.message
                : t`Fehler beim Versenden der Einladung.`;
            setInviteError(message);
            showToast('error', message);
        } finally {
            setIsInviting(false);
        }
    };

    const copyInviteLink = async () => {
        try {
            await navigator.clipboard.writeText(createdInviteLink);
            showToast('success', t`Link kopiert.`);
        } catch {
            showToast('error', t`Konnte Link nicht kopieren.`);
        }
    };

    const handleDelete = async () => {
        if (await confirm({
            title: t`Organisation löschen?`,
            message: t`Wirklich löschen? Zuweisungen gehen verloren, Mitglieder werden abgelöst und org-gegebene Rechte (Standardrolle, Flatrate, Upgrade-Erlaubnis) werden entzogen. Nutzer und Ordner bleiben erhalten.`,
            confirmColor: 'error'
        })) {
            await deleteOrg(id!);
            navigate('/orgs');
        }
    };

    const [isGenerating, setIsGenerating] = useState(false);

    const handleGenerateInvoice = async () => {
        const draftContext = invoicePrefillActive
            ? [invoiceSubject, invoiceBody].filter(part => part !== '').join(' — ')
            : '';
        const standardMessage = t`Ausstehende Lieferscheine werden nun gebündelt, eine P-Rechnungsnummer erzeugt und als PDF an deine E-Mail versendet.`;
        // The draft text is context for the human confirmation, never an
        // instruction to the server: the generation route takes only the org id.
        const message = draftContext === ''
            ? standardMessage
            : `${standardMessage}\n\n${t`Angaben aus dem Entwurf:`} ${draftContext}`;
        if (await confirm({
            title: t`Sammelrechnung erstellen?`,
            message,
            confirmText: t`Erstellen`,
            confirmColor: 'primary'
        })) {
            setIsGenerating(true);
            try {
                const res = await generateCollectiveInvoice(id!);
                const invoiceNumber = res.invoice_number;
                const processedOrders = res.processed_orders;
                showToast('success', t`Sammelrechnung ${invoiceNumber} mit ${processedOrders} Positionen erfolgreich erstellt.`);
                if (invoicePrefillActive) {
                    completedInvoiceDraftIdRef.current = invoicePrefill.draft?.id ?? '';
                    await invoicePrefill.completeDraft();
                }
            } catch (err: unknown) {
                showToast('error', err instanceof Error ? err.message : String(err) || 'Fehler bei der Erstellung.');
            } finally {
                setIsGenerating(false);
            }
        }
    };

    const toggleId = (arr: string[], setArr: React.Dispatch<React.SetStateAction<string[]>>, toggleId: string) => {
        setArr(arr.includes(toggleId) ? arr.filter(x => x !== toggleId) : [...arr, toggleId]);
    };

    const defaultRoleLabels = [
        {name: UserRole.CLIENT, label: t`Kunde (explizite Rolle)`},
        {name: UserRole.POWER_USER, label: t`Power-User`},
        {name: UserRole.ORG_ADMIN, label: t`Organisationsadministrator`},
    ];
    const defaultRoleOptions = defaultRoleLabels.flatMap(({name, label}) => {
        const role = roles?.find(candidate => candidate.name === name);
        return role ? [{id: role.id, name: role.name, label}] : [];
    });
    const isOrgAdminDefaultRole = defaultRoleOptions.some(
        option => option.id === defaultRoleId && option.name === UserRole.ORG_ADMIN,
    );

    if (isLoading) return <div className="p-10 flex justify-center"><span
        className="loading loading-spinner loading-lg"></span></div>;
    if (!org) return <div className="p-10"><ErrorMessage message={t`Organisation nicht gefunden.`}/></div>;

    const flatGroups = tree ? flattenGroups(tree.groups) : [];
    const inviteNotice = invitePrefill.error?.message ?? invitePrefillNotice;
    const invoiceNotice = invoicePrefill.error?.message ?? invoicePrefillNotice;

    // SEC-20261018-02: an org admin may only manage the groups the org already
    // owns (the server rejects attaching an out-of-scope group). The tree is
    // permission-filtered but still renders ancestors and groups that merely
    // contain an org gallery, so the delegation list is narrowed explicitly.
    // Fails closed: no server scope means no offered groups.
    const visibleGroups = isOrgAdmin
        ? [
            ...flatGroups.filter(group => orgScope?.gallery_group_ids.includes(group.id) ?? false),
            ...(orgScope
                ? (org.gallery_groups ?? [])
                    .filter(group => !flatGroups.some(flatGroup => flatGroup.id === group.id))
                    .map(group => ({id: group.id, name: group.name, depth: 0, is_public: null}))
                : []),
        ]
        : flatGroups;

    return (
        <PageLayout currentView="orgs">
            <div className="p-6 md:p-10 max-w-6xl mx-auto w-full relative">
                {inviteNotice !== '' && (
                    <div role="alert" className="alert alert-error mb-6">
                        <span>{inviteNotice}</span>
                        <button type="button" className="btn btn-ghost btn-sm" onClick={invitePrefill.clearParam}>
                            <Trans>Hinweis schließen</Trans>
                        </button>
                    </div>
                )}
                {invoiceNotice !== '' && (
                    <div role="alert" className="alert alert-error mb-6">
                        <span>{invoiceNotice}</span>
                        <button type="button" className="btn btn-ghost btn-sm" onClick={clearInvoicePrefill}>
                            <Trans>Hinweis schließen</Trans>
                        </button>
                    </div>
                )}
                {invoicePrefillActive && (
                    <section className="alert alert-info mb-6" data-testid="collective-invoice-prefill">
                        <div>
                            <p className="font-bold"><Trans>Vorbefüllte Sammelrechnung aus dem Entwurf</Trans></p>
                            {invoiceSubject !== '' && (
                                <p data-testid="collective-invoice-prefill-subject">{invoiceSubject}</p>
                            )}
                            {invoiceBody !== '' && (
                                <p data-testid="collective-invoice-prefill-body">{invoiceBody}</p>
                            )}
                            <p className="text-sm opacity-80">
                                <Trans>Prüfe die Angaben und erstelle die Sammelrechnung über die Schaltfläche in der Abrechnung.</Trans>
                            </p>
                        </div>
                        <button type="button" className="btn btn-ghost btn-sm" onClick={clearInvoicePrefill}>
                            <Trans>Hinweis schließen</Trans>
                        </button>
                    </section>
                )}
                <div className="flex items-center gap-4 mb-8">
                    <button onClick={() => navigate('/orgs')} className="btn btn-circle btn-ghost shrink-0"><span
                        className="iconify mdi--arrow-left text-2xl"></span></button>
                    <div>
                        <h1 className="text-3xl font-bold">{org.name}</h1>
                        <p className="opacity-70"><Trans>Organisations-Verwaltung</Trans></p>
                    </div>
                    {(isAdmin || isSuperAdmin) && (
                        <button onClick={handleDelete} className="btn btn-outline btn-error btn-sm min-h-11 ml-auto"><Trans>Löschen</Trans></button>
                    )}
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
                    <div className="lg:col-span-1 space-y-6">
                                    <OrgSettings name={name} setName={setName} domain={domain} setDomain={setDomain} freq={freq}
                                    setFreq={setFreq}
                                     defaultFlatrateLevel={defaultFlatrateLevel} setDefaultFlatrateLevel={setDefaultFlatrateLevel}
                                     sharedFlatrateEuro={sharedFlatrateEuro} setSharedFlatrateEuro={setSharedFlatrateEuro}
                                     autoJoinPolicy={autoJoinPolicy} setAutoJoinPolicy={setAutoJoinPolicy}
                                     canEditDefaultRole={isAdmin || isSuperAdmin} defaultRoleId={defaultRoleId}
                                     setDefaultRoleId={setDefaultRoleId} defaultRoleInfo={org.default_role_info ?? null}
                                     defaultRoleOptions={defaultRoleOptions} isOrgAdminDefaultRole={isOrgAdminDefaultRole}
                                     handleSaveGeneral={handleSaveGeneral}/>
                        <OrgInvoicing org={org} isGenerating={isGenerating}
                                         handleGenerateInvoice={handleGenerateInvoice}/>
                    </div>
                    <div className="lg:col-span-2">
                        <OrgRelations users={users} flatGroups={visibleGroups} selUsers={selUsers}
                                          setSelUsers={setSelUsers} selGroups={selGroups} setSelGroups={setSelGroups}
                                          handleSaveRelations={handleSaveRelations}
                                          onOpenInviteModal={openInviteModal} toggleId={toggleId}/>
                    </div>
                </div>
            </div>

            {isInviteModalOpen && (
                <ModalDialogShell
                    title={<Trans>Nutzer in Organisation einladen</Trans>}
                    onClose={closeInviteModal}
                    // Inviting only — no delete action for an existing member,
                    // so there is no `onDelete` and the shell renders no delete
                    // button.
                    isSubmitting={isInviting}
                    onSubmit={handleInvite}
                    // No `noValidate` on purpose: the e-mail field is `required`
                    // and this form was written to keep native constraint
                    // validation, so the shell must leave it on.
                    submitText={onlyCreateLink ? t`Link erzeugen` : t`Einladung Senden`}
                >
                        <p className="text-sm opacity-70 mb-4">
                            {onlyCreateLink
                                ? <Trans>Es wird nur ein Einladungslink erzeugt. Du kopierst ihn und teilst ihn selbst.</Trans>
                                : <Trans>Der Nutzer erhält eine E-Mail mit einem Link, um seinen Account zu aktivieren, und wird automatisch dieser Organisation zugewiesen.</Trans>}
                        </p>
                        <div className="grid grid-cols-1 gap-4">
                            {inviteError !== '' && (
                                <p id="org-invite-error" role="alert" className="alert alert-error">
                                    {inviteError}
                                </p>
                            )}
                            <div className="form-control">
                                <label className="label" htmlFor="org-invite-email"><span
                                    className="label-text font-bold"><Trans>E-Mail Adresse</Trans></span></label>
                                <input id="org-invite-email" type="email" required autoFocus value={inviteEmail}
                                       aria-invalid={inviteError !== '' ? true : undefined}
                                       aria-describedby={inviteError !== '' ? 'org-invite-error' : undefined}
                                       onChange={e => {
                                           setInviteEmail(e.target.value);
                                           setInviteError('');
                                       }}
                                        className="input input-bordered w-full" placeholder={t`kollege@firma.de`}/>
                            </div>
                            <label className="label cursor-pointer justify-start gap-3">
                                <input type="checkbox" className="checkbox checkbox-primary"
                                       checked={onlyCreateLink}
                                       onChange={e => {
                                           setOnlyCreateLink(e.target.checked);
                                           setCreatedInviteLink('');
                                       }}
                                       aria-label={t`Nur Link erzeugen (keine E-Mail)`}/>
                                <span className="label-text"><Trans>Nur Link erzeugen (keine E-Mail)</Trans></span>
                            </label>
                            {createdInviteLink !== '' && (
                                <div className="rounded-box border border-success p-3" data-testid="org-invite-created-link">
                                    <p className="font-bold text-success mb-2"><Trans>Einladungslink (zum Kopieren)</Trans></p>
                                    <div className="flex gap-2">
                                        <input type="text" readOnly value={createdInviteLink}
                                               aria-label={t`Einladungslink`}
                                               className="input input-bordered input-sm w-full font-mono"
                                               onFocus={e => e.currentTarget.select()}/>
                                        <button type="button" className="btn btn-sm btn-success text-white"
                                                onClick={() => void copyInviteLink()}><Trans>Kopieren</Trans></button>
                                    </div>
                                </div>
                            )}
                        </div>
                </ModalDialogShell>
            )}
        </PageLayout>
    );
}
