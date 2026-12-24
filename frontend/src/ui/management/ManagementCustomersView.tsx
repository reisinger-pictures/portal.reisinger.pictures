import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState } from 'react';
import useSWR from 'swr';
import { fetcher, apiMutate } from '../../api';
import { useUI } from '../components/UIContext';
import ErrorMessage from '../components/ErrorMessage';
import CustomerModal from './components/CustomerModal';
import { formatGermanDate, isValidIsoDate } from './components/germanDateInput';
import { calcAge } from '../../logic/utils';
import { Customer } from '../../api';



export default function ManagementCustomersView() {
    const { data: customers, error, isLoading, mutate } = useSWR<Customer[]>('/api/management/customers', fetcher);
    const { showToast, confirm } = useUI();
    const [searchTerm, setSearchTerm] = useState('');
    const [isModalOpen, setIsModalOpen] = useState(false);
    const [editingCustomer, setEditingCustomer] = useState<Customer | null>(null);

    const handleSave = async (data: Partial<Customer>) => {
        try {
            if (editingCustomer) {
                await apiMutate(`/api/management/customers/${editingCustomer.id}`, 'PUT', data);
                showToast('success', t`Kunde aktualisiert`);
            } else {
                await apiMutate('/api/management/customers', 'POST', data);
                showToast('success', t`Kunde angelegt`);
            }
            mutate();
        } catch (e: unknown) {
            showToast('error', e instanceof Error ? e.message : t`Fehler beim Speichern`);
            throw e;
        }
    };

    const openEdit = (c: Customer) => {
        setEditingCustomer(c);
        setIsModalOpen(true);
    };

    const handleDelete = async (id: string) => {
        if (!(await confirm({ title: t`Kunde löschen?`, message: t`Möchtest du diesen Kunden wirklich aus dem CRM entfernen?`, confirmColor: 'error' }))) return;
        try {
            await apiMutate(`/api/management/customers/${id}`, 'DELETE');
            mutate();
            showToast('success', t`Kunde gelöscht`);
        } catch {
            showToast('error', t`Fehler beim Löschen`);
        }
    };

    if (isLoading) return <div className="p-10 flex justify-center" role="status"><span className="loading loading-spinner loading-lg"></span><span className="sr-only"><Trans>Kunden werden geladen …</Trans></span></div>;
    if (error) return <div className="p-10"><ErrorMessage message={t`Fehler beim Laden der Kunden.`} onRetry={() => void mutate()} /></div>;

    const filtered = customers?.filter(c => 
        (c.name || '').toLowerCase().includes(searchTerm.toLowerCase()) || 
        (c.company || '').toLowerCase().includes(searchTerm.toLowerCase()) ||
        (c.email || '').toLowerCase().includes(searchTerm.toLowerCase())
    );

    const ageLabel = (birthdate?: string | null): string | null => {
        if (!birthdate || !isValidIsoDate(birthdate)) return null;
        const [year, month, day] = birthdate.split('-').map(Number);
        const born = new Date(0);
        born.setFullYear(year, month - 1, day);
        const age = calcAge(born);
        return age >= 0 ? `${age} ${t`Jahre`} (${formatGermanDate(birthdate)})` : null;
    };

    return (
        <div className="p-6 md:p-10 max-w-7xl mx-auto w-full">
            <div className="flex flex-col md:flex-row justify-between items-start md:items-center mb-8 gap-4">
                <div>
                    <h1 className="text-4xl font-bold mb-2"><Trans>Kunden (CRM)</Trans></h1>
                    <p className="opacity-70"><Trans>Verwalte deine Geschäftskontakte für Rechnungen und Angebote.</Trans></p>
                </div>
                <button className="btn btn-primary" onClick={() => { setEditingCustomer(null); setIsModalOpen(true); }}>+ <Trans>Neuer Kunde</Trans></button>
            </div>

            <div className="bg-base-100 border border-base-300 rounded-box p-6 shadow-sm">
                <input
                    type="text"
                    aria-label={t`Kunden suchen`}
                    placeholder={t`Kunden suchen...`}
                    className="input input-bordered w-full md:w-1/2 mb-6"
                    value={searchTerm}
                    onChange={e => setSearchTerm(e.target.value)}
                />

                <div className="overflow-x-auto">
                    <table className="table table-zebra w-full">
                        <thead>
                            <tr>
                                <th><Trans>Name / Firma</Trans></th>
                                <th><Trans>E-Mail</Trans></th>
                                <th><Trans>Ort</Trans></th>
                                <th className="text-right sticky right-0 bg-base-100"><Trans>Aktionen</Trans></th>
                            </tr>
                        </thead>
                        <tbody>
                            {filtered?.map(c => {
                                const customerLabel = c.company || c.name;
                                // Without a company the person's name is the primary label
                                // and age/birthdate belong into the small line; a company
                                // row shows only company + contact person. Neither a missing
                                // company nor a company age produces a dash; the single dash
                                // is the fallback only for a private person without an age.
                                const secondary = (c.company
                                    ? [c.name]
                                    : [ageLabel(c.birthdate)]
                                ).filter((part): part is string => Boolean(part));
                                const smallLabel = c.company ? secondary.join(' · ') : (secondary[0] ?? '-');
                                return (
                                <tr key={c.id}>
                                    <td>
                                        <div className="font-bold">{customerLabel}</div>
                                        {smallLabel !== '' && <div className="text-sm opacity-70">{smallLabel}</div>}
                                    </td>
                                    <td>{c.email || <span className="opacity-30 italic"><Trans>Keine E-Mail</Trans></span>}</td>
                                    <td>{c.zip} {c.city}</td>
                                    {/* KV-04: actions stay pinned on small viewports
                                        instead of scrolling off behind the table. */}
                                    <td className="text-right sticky right-0 [background:inherit]">
                                        <div className="flex justify-end gap-2">
                                            <button className="btn btn-ghost min-h-11 min-w-11 btn-square" title={t`Bearbeiten`} aria-label={t`Kunde ${customerLabel} bearbeiten`} onClick={() => openEdit(c)}><span className="iconify mdi--pencil text-base"></span></button>
                                            <button className="btn btn-ghost min-h-11 min-w-11 btn-square text-error" onClick={() => handleDelete(c.id)} title={t`Löschen`} aria-label={t`Kunde ${customerLabel} löschen`}><span className="iconify mdi--trash-can text-base"></span></button>
                                        </div>
                                    </td>
                                </tr>
                                );
                            })}
                            {filtered?.length === 0 && searchTerm !== '' && (
                                <tr><td colSpan={4} className="text-center py-10">
                                    <p className="opacity-50 mb-3"><Trans>Keine Kunden für diese Suche gefunden.</Trans></p>
                                    <button type="button" className="btn btn-outline min-h-11" onClick={() => setSearchTerm('')}><Trans>Suche zurücksetzen</Trans></button>
                                </td></tr>
                            )}
                            {filtered?.length === 0 && searchTerm === '' && (
                                <tr><td colSpan={4} className="text-center py-10">
                                    <p className="opacity-50 mb-3"><Trans>Noch keine Kunden angelegt.</Trans></p>
                                    <button type="button" className="btn btn-primary min-h-11" onClick={() => { setEditingCustomer(null); setIsModalOpen(true); }}><Trans>Neuen Kunden anlegen</Trans></button>
                                </td></tr>
                            )}
                        </tbody>
                    </table>
                </div>
                <p className="md:hidden text-xs opacity-60 mt-1"><Trans>Seitlich wischen für weitere Spalten.</Trans></p>
            </div>
            <CustomerModal
                key={editingCustomer?.id ?? 'new'}
                isOpen={isModalOpen}
                onClose={() => setIsModalOpen(false)}
                editingCustomer={editingCustomer}
                onSave={handleSave}
                onIdentityDocumentUploaded={() => { void mutate(); }}
            />
        </div>
    );
}