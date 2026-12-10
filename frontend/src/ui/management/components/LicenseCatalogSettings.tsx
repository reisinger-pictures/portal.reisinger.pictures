import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState } from 'react';
import { useLicenseCatalog, LicenseUseCase, LicenseModifier } from '../../../logic/useLicenseCatalog';
import { useUI } from '../../components/UIContext';
import { formatMoney } from '../../../logic/utils';
import { formatGermanEuroInput, parseGermanEuroCents } from '../../../logic/eaPaymentBalancesApi';
import EditableTableRow from './EditableTableRow';

// ES-06: money drafts are German euro text; percent drafts are German
// decimal text. Both parse back at the save boundary, never via float input.
function formatGermanDecimal(value: number): string {
    return new Intl.NumberFormat('de-DE', { maximumFractionDigits: 2 }).format(value);
}

function parseGermanDecimal(raw: string): number | null {
    const normalized = raw.trim().replaceAll('.', '').replace(',', '.');
    if (normalized === '') return null;
    const parsed = Number(normalized);
    return Number.isFinite(parsed) ? parsed : null;
}

type UseCaseDraftData = Omit<Partial<LicenseUseCase>, 'base_price'> & { base_price: string };
type ModifierDraftData = Omit<Partial<LicenseModifier>, 'percent_surcharge'> & { percent_surcharge: string };

interface UseCaseRowProps { uc: LicenseUseCase; onSave: (id: string, data: Partial<LicenseUseCase>) => Promise<void>; onDelete: (id: string) => void }

function toUseCaseDraft(uc: LicenseUseCase): UseCaseDraftData {
    return { ...uc, base_price: formatGermanEuroInput(uc.base_price), is_commercial: uc.is_commercial || false };
}

function toModifierDraft(mod: LicenseModifier): ModifierDraftData {
    return { ...mod, percent_surcharge: formatGermanDecimal(Number(mod.percent_surcharge) || 0) };
}

function getUseCaseDraftVersion(uc: LicenseUseCase): string {
    return JSON.stringify([
        uc.id,
        uc.name,
        uc.description,
        uc.base_price,
        uc.flatrate_tier,
        uc.sort_order,
        uc.is_commercial ?? false,
    ]);
}

function getModifierDraftVersion(mod: LicenseModifier): string {
    return JSON.stringify([
        mod.id,
        mod.name,
        mod.description,
        mod.percent_surcharge,
        mod.is_included_in_flatrate,
        mod.sort_order,
    ]);
}

interface UseCaseDraftState {
    version: string;
    data: UseCaseDraftData;
}

function UseCaseRow({ uc, onSave, onDelete }: UseCaseRowProps) {
    const [isEditing, setIsEditing] = useState(false);
    const version = getUseCaseDraftVersion(uc);
    const [draft, setDraft] = useState<UseCaseDraftState>(() => ({
        version,
        data: toUseCaseDraft(uc),
    }));
    // Ignore a draft created for an older SWR snapshot without closing the editor.
    const data = draft.version === version ? draft.data : toUseCaseDraft(uc);
    const setData = (nextData: UseCaseDraftData) => {
        setDraft({ version, data: nextData });
    };
    const { showToast } = useUI();
    const useCaseName = uc.name;

    const handleSave = async () => {
        const cents = parseGermanEuroCents(data.base_price);
        if (cents === null || cents < 0) {
            showToast('error', t`Bitte einen gültigen Preis angeben, z. B. 150,00.`);
            return;
        }
        try {
            await onSave(uc.id, { ...data, base_price: cents });
            showToast('success', t`Grundhonorar aktualisiert`);
            setIsEditing(false);
        } catch {
            showToast('error', t`Fehler beim Speichern`);
        }
    };

    return (
        <EditableTableRow
            isEditing={isEditing}
            onStartEdit={() => {
                setData(toUseCaseDraft(uc));
                setIsEditing(true);
            }}
            onCancel={() => {
                setData(toUseCaseDraft(uc));
                setIsEditing(false);
            }}
            onSave={handleSave}
            onDelete={() => onDelete(uc.id)}
            renderView={() => (
                <>
                    <td>
                        <div className="font-bold text-base">{uc.name}</div>
                        <div className="text-sm opacity-70 mt-1">{uc.description || '-'}</div>
                    </td>
                    <td>
                        <span className="badge badge-sm badge-ghost uppercase font-bold block w-fit">{uc.flatrate_tier}</span>
                        {uc.is_commercial && <div className="text-xs text-warning font-bold mt-1"><Trans>Kommerziell</Trans></div>}
                    </td>
                    <td className="text-right font-mono font-bold text-base">{formatMoney(uc.base_price)}</td>
                </>
            )}
            renderEdit={() => (
                <>
                    <td>
                        <div className="flex flex-col gap-2">
                            <input type="text" className="input input-bordered w-full" value={data.name || ''} onChange={e => setData({...data, name: e.target.value})} placeholder={t`Titel`} />
                            <input type="text" className="input input-bordered w-full text-sm" value={data.description || ''} onChange={e => setData({...data, description: e.target.value})} placeholder={t`Beschreibung`} />
                        </div>
                    </td>
                    <td>
                        <select className="select select-bordered w-full mb-2" value={data.flatrate_tier} onChange={e => setData({...data, flatrate_tier: e.target.value})}>
                            <option value="web">Web</option>
                            <option value="print">Print</option>
                            <option value="original">Original</option>
                        </select>
                        <label className="cursor-pointer flex items-center gap-3 h-12 px-3 rounded-box hover:bg-base-300/50 transition-colors">
                            <input type="checkbox" className="checkbox-primary checkbox" checked={!!data.is_commercial} onChange={e => setData({...data, is_commercial: e.target.checked})} />
                            <span className="label-text text-xs font-bold"><Trans>Kommerzielle Lizenz</Trans></span>
                        </label>
                    </td>
                    <td className="text-right">
                        {/* The currency sign belongs *into* the field: it is the
                            suffix of the price, not a second element standing
                            next to it. The `join` pattern is the one this repo
                            already uses for money fields — the new-use-case
                            form below, the calculator settings, the manual
                            invoice. */}
                        <div className="join">
                            <input type="text" inputMode="decimal" aria-label={t`Grundhonorar Preis für ${useCaseName}`} className="input input-bordered join-item w-24 text-right" value={data.base_price} onChange={e => setData({...data, base_price: e.target.value})} />
                            <span className="join-badge">€</span>
                        </div>
                    </td>
                </>
            )}
        />
    );
}

interface ModifierRowProps { mod: LicenseModifier; onSave: (id: string, data: Partial<LicenseModifier>) => Promise<void>; onDelete: (id: string) => void }

interface ModifierDraftState {
    version: string;
    data: ModifierDraftData;
}

function ModifierRow({ mod, onSave, onDelete }: ModifierRowProps) {
    const [isEditing, setIsEditing] = useState(false);
    const version = getModifierDraftVersion(mod);
    const [draft, setDraft] = useState<ModifierDraftState>(() => ({
        version,
        data: toModifierDraft(mod),
    }));
    // Ignore a draft created for an older SWR snapshot without closing the editor.
    const data = draft.version === version ? draft.data : toModifierDraft(mod);
    const setData = (nextData: ModifierDraftData) => {
        setDraft({ version, data: nextData });
    };
    const { showToast } = useUI();
    const modifierName = mod.name;

    const handleSave = async () => {
        const percent = parseGermanDecimal(data.percent_surcharge);
        if (percent === null || percent < 0) {
            showToast('error', t`Bitte einen gültigen Zuschlag in Prozent angeben, z. B. 12,5.`);
            return;
        }
        try {
            await onSave(mod.id, { ...data, percent_surcharge: percent });
            showToast('success', t`Zuschlag aktualisiert`);
            setIsEditing(false);
        } catch {
            showToast('error', t`Fehler beim Speichern`);
        }
    };

    return (
        <EditableTableRow
            isEditing={isEditing}
            onStartEdit={() => {
                setData(toModifierDraft(mod));
                setIsEditing(true);
            }}
            onCancel={() => {
                setData(toModifierDraft(mod));
                setIsEditing(false);
            }}
            onSave={handleSave}
            onDelete={() => onDelete(mod.id)}
            renderView={() => (
                <>
                    <td>
                        <div className="font-bold text-base">{mod.name}</div>
                        <div className="text-sm opacity-70 mt-1">{mod.description || '-'}</div>
                    </td>
                    <td>
                        {mod.is_included_in_flatrate 
                            ? <div className="text-sm font-bold opacity-70 flex items-center gap-1"><span className="iconify mdi--check text-primary"></span> <Trans>Inkludiert</Trans></div>
                            : <div className="text-sm opacity-50 flex items-center gap-1"><span className="iconify mdi--minus"></span> <Trans>Kostenpflichtig</Trans></div>
                        }
                    </td>
                    <td className="text-right font-mono font-bold text-base">+{Number(mod.percent_surcharge).toFixed(0)} %</td>
                </>
            )}
            renderEdit={() => (
                <>
                    <td>
                        <div className="flex flex-col gap-2">
                            <input type="text" className="input input-bordered w-full" value={data.name || ''} onChange={e => setData({...data, name: e.target.value})} placeholder={t`Titel`} />
                            <input type="text" className="input input-bordered w-full text-sm" value={data.description || ''} onChange={e => setData({...data, description: e.target.value})} placeholder={t`Beschreibung`} />
                        </div>
                    </td>
                    <td>
                        <label className="cursor-pointer flex items-center gap-3 h-12 px-3 rounded-box hover:bg-base-300/50 transition-colors">
                            <input type="checkbox" className="checkbox-primary checkbox" checked={data.is_included_in_flatrate} onChange={e => setData({...data, is_included_in_flatrate: e.target.checked})} />
                            <span className="label-text text-sm font-bold"><Trans>In Flatrates inkludiert</Trans></span>
                        </label>
                    </td>
                    <td className="text-right">
                        <div className="flex justify-end items-center gap-1">
                            <span className="font-bold opacity-70">+</span>
                            <input type="text" inputMode="decimal" aria-label={t`Zuschlag in Prozent für ${modifierName}`} className="input input-bordered w-20 text-right" value={data.percent_surcharge} onChange={e => setData({...data, percent_surcharge: e.target.value})} />
                            <span className="font-bold opacity-70">%</span>
                        </div>
                    </td>
                </>
            )}
        />
    );
}

export default function LicenseCatalogSettings() {
    const { catalog, isLoading, createUseCase, updateUseCase, deleteUseCase, createModifier, updateModifier, deleteModifier } = useLicenseCatalog();
    const { showToast, confirm } = useUI();

    const [newUc, setNewUc] = useState({ name: '', description: '', base_price: '', flatrate_tier: 'web', is_commercial: false });
    const [newMod, setNewMod] = useState({ name: '', description: '', percent_surcharge: '', is_included_in_flatrate: false });

    const handleAddUseCase = async () => {
        if (!newUc.name || !newUc.base_price) { showToast('error', t`Name und Preis sind Pflichtfelder`); return; }
        const cents = parseGermanEuroCents(newUc.base_price);
        if (cents === null || cents < 0) { showToast('error', t`Bitte einen gültigen Preis angeben, z. B. 150,00.`); return; }
        try {
            await createUseCase({ name: newUc.name, description: newUc.description, base_price: cents, flatrate_tier: newUc.flatrate_tier, is_commercial: newUc.is_commercial });
            showToast('success', t`Grundhonorar hinzugefügt`);
            setNewUc({ name: '', description: '', base_price: '', flatrate_tier: 'web', is_commercial: false });
        } catch { showToast('error', t`Fehler beim Speichern`); }
    };

    const handleDeleteUC = async (id: string) => {
        if (await confirm({ title: t`Löschen?`, message: t`Grundhonorar wirklich löschen? Es wird Kunden im Checkout nicht mehr angeboten.`, confirmColor: 'error' })) {
            try {
                await deleteUseCase(id);
                showToast('success', t`Grundhonorar gelöscht`);
            } catch {
                showToast('error', t`Fehler beim Löschen`);
            }
        }
    };

    const handleAddModifier = async () => {
        if (!newMod.name || !newMod.percent_surcharge) { showToast('error', t`Name und Zuschlag sind Pflichtfelder`); return; }
        const percent = parseGermanDecimal(newMod.percent_surcharge);
        if (percent === null || percent < 0) { showToast('error', t`Bitte einen gültigen Zuschlag in Prozent angeben, z. B. 12,5.`); return; }
        try {
            await createModifier({ name: newMod.name, description: newMod.description, percent_surcharge: percent, is_included_in_flatrate: newMod.is_included_in_flatrate });
            showToast('success', t`Zuschlag hinzugefügt`);
            setNewMod({ name: '', description: '', percent_surcharge: '', is_included_in_flatrate: false });
        } catch { showToast('error', t`Fehler beim Speichern`); }
    };

    const handleDeleteMod = async (id: string) => {
        if (await confirm({ title: t`Löschen?`, message: t`Zuschlag wirklich löschen? Er wird Kunden im Checkout nicht mehr angeboten.`, confirmColor: 'error' })) {
            try {
                await deleteModifier(id);
                showToast('success', t`Zuschlag gelöscht`);
            } catch {
                showToast('error', t`Fehler beim Löschen`);
            }
        }
    };

    if (isLoading) return <div className="p-8 text-center"><span className="loading loading-spinner text-primary"></span></div>;

    return (
        <div className="flex flex-col gap-8">
            <div>
                <h2 className="text-2xl font-bold mb-2 flex items-center gap-2">
                    <span className="iconify mdi--format-list-checks text-primary text-3xl"></span> <Trans>Lizenz-Katalog (RSV Modell)</Trans>
                </h2>
                <p className="text-sm opacity-70 max-w-3xl">
                    <Trans>Definiere die Grundhonorare und die modularen Aufschläge (Zuschläge), die deine Kunden im Checkout auswählen können. Alle Einträge werden den Kunden zur Auswahl angeboten.</Trans>
                </p>
            </div>

            <div className="flex flex-col gap-10">
                    
                    {/* Sektion 1: USE CASES */}
                    <div className="bg-base-100">
                        <h3 className="font-bold text-xl text-primary mb-4 flex items-center gap-2">
                            <span className="iconify mdi--numeric-1-box-outline"></span> <Trans>Grundhonorare</Trans>
                        </h3>
                        <div className="overflow-x-auto rounded-box border border-base-300 mb-4 max-h-96 overflow-y-auto">
                            <table className="table table-zebra w-full">
                                <thead className="bg-base-200 sticky top-0 z-10 shadow-sm">
                                    <tr>
                                        <th className="w-3/10"><Trans>Titel & Beschreibung</Trans></th>
                                        <th className="w-1/5"><Trans>Flatrate-Verknüpfung</Trans></th>
                                        <th className="text-right w-1/5"><Trans>Basispreis</Trans></th>
                                        <th className="text-right w-36"><Trans>Aktionen</Trans></th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {catalog?.use_cases.map(uc => (
                                        <UseCaseRow key={uc.id} uc={uc} onSave={updateUseCase} onDelete={handleDeleteUC} />
                                    ))}
                                    {(!catalog?.use_cases || catalog.use_cases.length === 0) && (
                                        <tr>
                                            <td colSpan={4} className="py-10">
                                                <div className="flex flex-col items-center gap-2 opacity-60">
                                                    <span className="iconify mdi--archive-off text-3xl"></span>
                                                    <span className="text-sm font-medium"><Trans>Noch keine Grundhonorare angelegt.</Trans></span>
                                                </div>
                                            </td>
                                        </tr>
                                    )}
                                </tbody>
                            </table>
                        </div>
                        
                        {/* Add New Use Case */}
                        <div className="bg-base-200/50 p-4 rounded-box border border-base-300 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-4">
                            <div className="form-control w-full">
                                <label className="label py-1"><span className="label-text text-sm font-bold"><Trans>Neuer Titel</Trans></span></label>
                                <input type="text" placeholder={t`z.B. PR & Social Media`} value={newUc.name} onChange={e=>setNewUc({...newUc, name: e.target.value})} className="input input-bordered w-full" required />
                            </div>
                            <div className="form-control w-full">
                                <label className="label py-1"><span className="label-text text-sm font-bold"><Trans>Beschreibung</Trans></span></label>
                                <input type="text" placeholder={t`Details zur Lizenz...`} value={newUc.description} onChange={e=>setNewUc({...newUc, description: e.target.value})} className="input input-bordered w-full" />
                            </div>
                            <div className="form-control w-full">
                                <label className="label py-1"><span className="label-text text-sm font-bold"><Trans>Flatrate-Basis</Trans></span></label>
                                <select value={newUc.flatrate_tier} onChange={e=>setNewUc({...newUc, flatrate_tier: e.target.value})} className="select select-bordered w-full" required>
                                    <option value="web">Web</option>
                                    <option value="print">Print</option>
                                    <option value="original">Original</option>
                                </select>
                            </div>
                            <div className="form-control w-full">
                                <label className="label py-1"><span className="label-text text-sm font-bold">&zwnj;</span></label>
                                <label className="h-12 flex items-center cursor-pointer px-3 gap-3 rounded-box hover:bg-base-300/50 transition-colors">
                                    <input type="checkbox" className="checkbox-primary checkbox" checked={newUc.is_commercial} onChange={e=>setNewUc({...newUc, is_commercial: e.target.checked})} />
                                    <span className="label-text font-bold"><Trans>Kommerzielle Lizenz</Trans></span>
                                </label>
                            </div>
                            <div className="form-control w-full">
                                <label className="label py-1"><span className="label-text text-sm font-bold">Preis</span></label>
                                <div className="join w-full">
                                    <input type="text" inputMode="decimal" placeholder={t`z.B. 150,00`} value={newUc.base_price} onChange={e=>setNewUc({...newUc, base_price: e.target.value})} className="input input-bordered join-item w-full" required />
                                    <span className="join-badge">€</span>
                                </div>
                            </div>
                            <div className="form-control w-full">
                                <label className="label py-1"><span className="label-text text-sm font-bold">&zwnj;</span></label>
                                <button onClick={handleAddUseCase} className="btn btn-primary w-full"><span className="iconify mdi--plus"></span> <Trans>Hinzufügen</Trans></button>
                            </div>
                        </div>
                    </div>

                    {/* Sektion 2: MODIFIERS */}
                    <div className="bg-base-100">
                        <h3 className="font-bold text-xl text-primary mb-4 flex items-center gap-2">
                            <span className="iconify mdi--numeric-2-box-outline"></span> <Trans>Zuschläge (Aufschläge in %)</Trans>
                        </h3>
                        <div className="overflow-x-auto rounded-box border border-base-300 mb-4 max-h-96 overflow-y-auto">
                            <table className="table table-zebra w-full">
                                <thead className="bg-base-200 sticky top-0 z-10 shadow-sm">
                                    <tr>
                                        <th className="w-2/5"><Trans>Titel & Beschreibung</Trans></th>
                                        <th className="w-1/5"><Trans>Flatrate Verhalten</Trans></th>
                                        <th className="text-right w-3/20"><Trans>Aufschlag (%)</Trans></th>
                                        <th className="text-right w-36"><Trans>Aktionen</Trans></th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {catalog?.modifiers.map(mod => (
                                        <ModifierRow key={mod.id} mod={mod} onSave={updateModifier} onDelete={handleDeleteMod} />
                                    ))}
                                    {(!catalog?.modifiers || catalog.modifiers.length === 0) && (
                                        <tr>
                                            <td colSpan={4} className="py-10">
                                                <div className="flex flex-col items-center gap-2 opacity-60">
                                                    <span className="iconify mdi--archive-off text-3xl"></span>
                                                    <span className="text-sm font-medium"><Trans>Noch keine Zuschläge angelegt.</Trans></span>
                                                </div>
                                            </td>
                                        </tr>
                                    )}
                                </tbody>
                            </table>
                        </div>

                        {/* Add New Modifier */}
                        <div className="bg-base-200/50 p-4 rounded-box border border-base-300 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-4">
                            <div className="form-control w-full">
                                <label className="label py-1"><span className="label-text text-sm font-bold"><Trans>Neuer Zuschlag</Trans></span></label>
                                <input type="text" placeholder={t`z.B. Titelseite`} value={newMod.name} onChange={e=>setNewMod({...newMod, name: e.target.value})} className="input input-bordered w-full" required />
                            </div>
                            <div className="form-control w-full">
                                <label className="label py-1"><span className="label-text text-sm font-bold"><Trans>Beschreibung</Trans></span></label>
                                <input type="text" placeholder={t`Details...`} value={newMod.description} onChange={e=>setNewMod({...newMod, description: e.target.value})} className="input input-bordered w-full" />
                            </div>
                            <div className="form-control w-full">
                                <label className="label py-1"><span className="label-text text-sm font-bold">&zwnj;</span></label>
                                <label className="h-12 flex items-center cursor-pointer px-3 gap-3 rounded-box hover:bg-base-300/50 transition-colors">
                                    <input type="checkbox" className="checkbox-primary checkbox" checked={newMod.is_included_in_flatrate} onChange={e=>setNewMod({...newMod, is_included_in_flatrate: e.target.checked})} />
                                    <span className="label-text font-bold"><Trans>In Flatrates inkludieren</Trans></span>
                                </label>
                            </div>
                            <div className="form-control w-full">
                                <label className="label py-1"><span className="label-text text-sm font-bold"><Trans>Aufschlag</Trans></span></label>
                                <div className="join w-full">
                                    <input type="text" inputMode="decimal" placeholder={t`z.B. 12,5`} value={newMod.percent_surcharge} onChange={e=>setNewMod({...newMod, percent_surcharge: e.target.value})} className="input input-bordered join-item w-full" required />
                                    <span className="join-badge">%</span>
                                </div>
                            </div>
                            <div className="form-control w-full">
                                <label className="label py-1"><span className="label-text text-sm font-bold">&zwnj;</span></label>
                                <button onClick={handleAddModifier} className="btn btn-primary w-full"><span className="iconify mdi--plus"></span> <Trans>Hinzufügen</Trans></button>
                            </div>
                        </div>
                    </div>

                </div>
            </div>
    );
}
