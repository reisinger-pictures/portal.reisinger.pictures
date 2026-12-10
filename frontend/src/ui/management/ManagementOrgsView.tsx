import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState } from 'react';
import { useOrgs } from '../../logic/useOrgs';
import { useUI } from '../components/UIContext';
import { Link } from 'react-router-dom';
import { usePermissions } from '../../logic/usePermissions';
import PageLayout from '../components/PageLayout';
import EmptyState from '../components/EmptyState';
import ModalDialogShell from '../components/ModalDialogShell';

export default function ManagementOrgsView() {
    const { orgs, createOrg, isLoading } = useOrgs();
    const { showToast } = useUI();
    const { isAdmin } = usePermissions();

    const [isCreateOpen, setCreateOpen] = useState(false);
    const [newName, setNewName] = useState('');
    const [newDomain, setNewDomain] = useState('');
    const [orgSearch, setOrgSearch] = useState('');
    const [isCreating, setIsCreating] = useState(false);
    const [newDefaultFlatrateLevel, setNewDefaultFlatrateLevel] = useState<'none' | 'web' | 'print' | 'original'>('none');
    const [newAutoJoinPolicy, setNewAutoJoinPolicy] = useState<'immediate' | 'requires_invite' | 'disabled'>('immediate');
    const normalizedOrgSearch = orgSearch.trim().toLocaleLowerCase();
    const filteredOrgs = orgs?.filter(org =>
        `${org.name} ${org.domain ?? ''}`.toLocaleLowerCase().includes(normalizedOrgSearch),
    );

    const handleCreate = async (e: React.FormEvent) => {
        e.preventDefault();
        setIsCreating(true);
        try {
            await createOrg({
                name: newName,
                domain: newDomain || null,
                invoice_frequency: 'immediate',
                default_flatrate_level: newDefaultFlatrateLevel,
                auto_join_policy: newAutoJoinPolicy,
            });
            showToast('success', t`Organisation erstellt`);
            setCreateOpen(false);
            setNewName('');
            setNewDomain('');
            setNewDefaultFlatrateLevel('none');
            setNewAutoJoinPolicy('immediate');
        } catch (err: unknown) {
            showToast('error', err instanceof Error ? err.message : t`Fehler beim Erstellen`);
        } finally {
            setIsCreating(false);
        }
    };

    if (isLoading) return <div className="p-10 flex justify-center"><span className="loading loading-spinner loading-lg"></span></div>;

    return (
        <PageLayout currentView="orgs">
        <div className="p-6 md:p-10 max-w-6xl mx-auto w-full relative">
            <div className="flex justify-between items-center mb-8">
                <div>
                    <h1 className="text-4xl font-bold mb-2"><Trans>Organisationen</Trans></h1>
                    <p className="opacity-70"><Trans>Verwalte Organisationen, deren Mitarbeiter und Sammelrechnungen.</Trans></p>
                </div>
                {isAdmin && <button className="btn btn-primary" onClick={() => setCreateOpen(true)}>+ <Trans>Neue Organisation</Trans></button>}
            </div>

            <div className="form-control mb-6 max-w-xl">
                <label htmlFor="org-search" className="sr-only"><Trans>Organisationen durchsuchen</Trans></label>
                <input
                    id="org-search"
                    type="search"
                    className="input input-bordered w-full min-h-11"
                    placeholder={t`Organisationen suchen`}
                    value={orgSearch}
                    onChange={event => setOrgSearch(event.target.value)}
                />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                {filteredOrgs?.map(org => {
                    const metaGalleryCount = org.gallery_groups_count || 0;
                    const flatrateLevel = org.default_flatrate_level || 'keine';
                    const flatrateLabel = flatrateLevel === 'web' ? t`Web` : flatrateLevel === 'print' ? t`Print` : flatrateLevel === 'original' ? t`Original` : t`Keine`;
                    const autoJoinLabel = org.auto_join_policy === 'requires_invite' ? t`Einladung erforderlich` : org.auto_join_policy === 'disabled' ? t`Deaktiviert` : t`Sofort (automatisch)`;
                    const invoiceFrequency = org.invoice_frequency === 'immediate' ? 'Einzel' : org.invoice_frequency === 'monthly' ? 'Monatlich' : 'Quartal';
                    return (
                    <Link key={org.id} to={`/orgs/${org.id}`} className="card block bg-base-100 border border-base-300 shadow-sm hover:shadow-md transition-shadow focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2">
                        <div className="card-body p-5">
                            <h2 className="card-title text-xl text-primary">{org.name}</h2>
                            {org.domain ? <code className="text-sm bg-base-200 p-1 rounded">@{org.domain}</code> : <span className="text-sm opacity-50 italic"><Trans>Keine Auto-Join Domain</Trans></span>}
                            
                                <div className="flex gap-4 mt-4 text-sm opacity-80">
                                    <div className="flex items-center gap-1"><span className="iconify mdi--account-group"></span> {org.users_count || 0} <Trans>Nutzer</Trans></div>
                                    <div className="flex items-center gap-1"><span className="iconify mdi--folder-multiple"></span> <Trans>{metaGalleryCount} Meta-Galerien</Trans></div>
                                </div>
                                <div className="flex flex-wrap gap-x-4 gap-y-1 mt-2 text-xs opacity-60">
                                    <span><Trans>Flatrate: {flatrateLabel}</Trans></span>
                                    <span><Trans>Rechnung: {invoiceFrequency}</Trans></span>
                                    <span><Trans>Beitritt: {autoJoinLabel}</Trans></span>
                                </div>
                        </div>
                    </Link>
                    );
                })}
                {filteredOrgs?.length === 0 && orgs?.length === 0 && (
                    <EmptyState icon="mdi--domain" title={t`Noch keine Organisationen angelegt.`} className="col-span-full py-12" />
                )}
                {filteredOrgs?.length === 0 && (orgs?.length ?? 0) > 0 && (
                    <p className="col-span-full text-center opacity-70 py-8"><Trans>Keine passenden Organisationen gefunden.</Trans></p>
                )}
            </div>

            {isCreateOpen && (
                <ModalDialogShell
                    title={<Trans>Neue Organisation anlegen</Trans>}
                    onClose={() => setCreateOpen(false)}
                    // Creating only — an existing organisation is deleted from
                    // the detail view, not here, so there is no `onDelete` and
                    // the shell renders no delete button.
                    isSubmitting={isCreating}
                    onSubmit={handleCreate}
                    // No `noValidate` on purpose: the name field is `required`
                    // and this form was written to keep native constraint
                    // validation, so the shell must leave it on.
                >
                            <div className="grid grid-cols-1 gap-4">
                            <div className="form-control">
                                <label className="label" htmlFor="org-new-name"><span className="label-text font-bold"><Trans>Name (z.B. Firma XYZ)</Trans></span></label>
                                <input id="org-new-name" type="text" required value={newName} onChange={e => setNewName(e.target.value)} className="input input-bordered" />
                            </div>
                            <div className="form-control">
                                <label className="label" htmlFor="org-new-domain">
                                        <span className="label-text font-bold"><Trans>Auto-Join Domain</Trans></span>
                                        <span className="label-text-alt opacity-70"><Trans>ohne @</Trans></span>
                                </label>
                                <input id="org-new-domain" type="text" value={newDomain} onChange={e => setNewDomain(e.target.value)} placeholder="firma.de" className="input input-bordered font-mono" />
                            </div>
                            <div className="form-control">
                                <label className="label" htmlFor="org-new-flatrate"><span className="label-text font-bold">Standard-Flatrate-Level</span></label>
                                <select id="org-new-flatrate" value={newDefaultFlatrateLevel} onChange={e => setNewDefaultFlatrateLevel(e.target.value as 'none' | 'web' | 'print' | 'original')} className="select select-bordered">
                                    <option value="none"><Trans>Keine Flatrate</Trans></option>
                                    <option value="web">Web</option>
                                    <option value="print">Print</option>
                                    <option value="original">Original</option>
                                </select>
                            </div>
                            <div className="form-control">
                                <label className="label" htmlFor="org-new-auto-join"><span className="label-text font-bold"><Trans>Auto-Join Policy</Trans></span></label>
                                <select id="org-new-auto-join" value={newAutoJoinPolicy} onChange={e => setNewAutoJoinPolicy(e.target.value as 'immediate' | 'requires_invite' | 'disabled')} className="select select-bordered">
                                <option value="immediate"><Trans>Sofort (automatisch)</Trans></option>
                                <option value="requires_invite"><Trans>Einladung erforderlich</Trans></option>
                                <option value="disabled"><Trans>Deaktiviert</Trans></option>
                                </select>
                                {/* OR-13: "Sofort" silently makes every account
                                    with this domain a member — say so here. */}
                                <p className="text-xs opacity-70 mt-1"><Trans>Sofort (automatisch) bedeutet: Neue Accounts mit dieser E-Mail-Domain werden ohne Einladung Mitglieder dieser Organisation und erhalten die Standardrolle.</Trans></p>
                            </div>
                            </div>
                </ModalDialogShell>
            )}
        </div>
        </PageLayout>
    );
}
