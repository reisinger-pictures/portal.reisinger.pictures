import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import {useEffect, useState, useRef} from 'react';
import {useLocation, useNavigate} from 'react-router-dom';
import {usePermissions} from '../../logic/usePermissions';
import {CLOSE_DRAFT_QUERY_PARAM, useContractPrefill} from '../../logic/useContractPrefill';
import {useUI} from '../components/UIContext';
import ErrorMessage from '../components/ErrorMessage';
import WysiwygEditor from '../components/WysiwygEditor';
import AutocompleteInput from '../components/AutocompleteInput';
import InvoiceItemsTable from './components/invoice/InvoiceItemsTable';
import InvoiceDiscountsSection from './components/invoice/InvoiceDiscountsSection';
import InvoiceTotalSummary from './components/invoice/InvoiceTotalSummary';
import ContractIdentityInvalidationDialog from './ContractIdentityInvalidationDialog';
import {moveArrayItemUp, moveArrayItemDown} from '../../logic/utils';
import {
    useContracts,
    createContract,
    updateContract,
    openContract,
    closeContract,
    fetchInstances,
    fetchContract,
    contractDiscountToEditor,
    contractItemToEditor,
    normalizeManagementContract,
    DEFAULT_LEGAL_CLASSIFICATION,
    Contract,
    ContractIdentityDocumentSource,
    BillingDetails,
    LegalClassification,
    WithdrawalExclusionBasis,
} from '../../logic/useContractManagement';
import {
    calculateEditorContractTotal,
    calculateEditorSubtotal,
    serializeContractSnapshot,
} from '../../logic/contractPricing';
import type {Customer, InvoiceItem, InvoiceDiscount} from '../../api';

const emptyBilling: BillingDetails = {
    name: '', company: '', street: '', zip: '', city: '', country: '', email: '', uid: '', birthdate: '',
};

function getEditorTotals(items: InvoiceItem[], discounts: InvoiceDiscount[]): {subtotal: number; total: number} {
    try {
        return {
            subtotal: calculateEditorSubtotal(items) / 100,
            total: calculateEditorContractTotal(items, discounts) / 100,
        };
    } catch {
        // The input controls intentionally allow transient zero/NaN states.
        // Saving still uses the strict serializer and surfaces its error.
        return {subtotal: 0, total: 0};
    }
}

/** Display labels for the persisted FAGG classification (Lingui macro runs inside a function). */
function legalClassificationLabel(value: LegalClassification | null | undefined): string {
    switch (value) {
        case 'consumer_distance':
            return t`Fernabsatzvertrag (Verbraucher)`;
        case 'consumer_off_premises':
            return t`Außerhalb von Geschäftsräumen (Verbraucher)`;
        case 'consumer_no_withdrawal':
            return t`Verbrauchervertrag ohne Rücktrittsrecht`;
        case 'business':
            return t`Unternehmensvertrag (B2B)`;
        default:
            return t`Noch nicht geklärt`;
    }
}

function hasWithdrawalRight(value: LegalClassification | null | undefined): boolean {
    return value === 'consumer_distance' || value === 'consumer_off_premises' || value === 'unclear';
}

export default function ManagementContractView() {
    // The whole management view is super-admin-only; the invalidation action
    // inherits that gate. The server still authorizes admin/super-admin.
    const {isSuperAdmin} = usePermissions();
    const canInvalidateIdentity = isSuperAdmin;
    const {contracts, isLoading: loadingContracts, mutate: mutateList} = useContracts();
    const {showToast, confirm} = useUI();
    const {targetContractId, draftId, completeDraft, error: prefillError, isLoadingDraft} = useContractPrefill();
    const navigate = useNavigate();
    const {search} = useLocation();

    const [editingContract, setEditingContract] = useState<Contract | null>(null);
    const [isNew, setIsNew] = useState(true);

    const [items, setItems] = useState<InvoiceItem[]>(() => [{type: 'item', description: '', notes: '', qty: 1, price: 0}]);
    const [discounts, setDiscounts] = useState<InvoiceDiscount[]>([]);
    const [termsHtml, setTermsHtml] = useState('');
    const [availableRoles, setAvailableRoles] = useState<string[]>([]);
    const [allowMultipleRoles, setAllowMultipleRoles] = useState(false);
    const [identityDocumentRequired, setIdentityDocumentRequired] = useState(false);
    const [legalClassification, setLegalClassification] = useState<LegalClassification>(DEFAULT_LEGAL_CLASSIFICATION);
    const [withdrawalExclusionBasis, setWithdrawalExclusionBasis] = useState<WithdrawalExclusionBasis | null>(null);
    const [identityDocumentSource, setIdentityDocumentSource] = useState<ContractIdentityDocumentSource | null>(null);
    const [identitySourceQuery, setIdentitySourceQuery] = useState('');
    const [billingDetails, setBillingDetails] = useState<BillingDetails>({...emptyBilling});
    const [closesAt, setClosesAt] = useState('');
    const [contractType, setContractType] = useState<'contract' | 'template'>('contract');
    const [expiresAt, setExpiresAt] = useState('');
    const [instances, setInstances] = useState<Contract[]>([]);
    const [roleInput, setRoleInput] = useState('');
    const [isSaving, setIsSaving] = useState(false);
    const [joinLink, setJoinLink] = useState<string | null>(null);

    const resetForm = () => {
        setItems([{type: 'item', description: '', notes: '', qty: 1, price: 0}]);
        setDiscounts([]);
        setTermsHtml('');
        setAvailableRoles([]);
        setAllowMultipleRoles(false);
        setIdentityDocumentRequired(false);
        setLegalClassification(DEFAULT_LEGAL_CLASSIFICATION);
        setWithdrawalExclusionBasis(null);
        setIdentityDocumentSource(null);
        setIdentitySourceQuery('');
        setBillingDetails({...emptyBilling});
        setClosesAt('');
        setContractType('contract');
        setExpiresAt('');
        setInstances([]);
        setJoinLink(null);
    };

    const loadContract = (contract: Contract) => {
        const normalized = normalizeManagementContract(contract);
        setItems(normalized.items.length > 0 ? normalized.items.map(contractItemToEditor) : [{type: 'item', description: '', notes: '', qty: 1, price: 0}]);
        setDiscounts(normalized.discounts.map(contractDiscountToEditor));
        setTermsHtml(normalized.terms_html || '');
        setAvailableRoles(normalized.available_roles || []);
        setAllowMultipleRoles(normalized.allow_multiple_roles_per_signer);
        setIdentityDocumentRequired(normalized.identity_document_required === true);
        // Legacy rows carry no classification; "unclear" is the honest display
        // and never silently reclassifies the contract as a consumer contract.
        setLegalClassification(normalized.legal_classification ?? 'unclear');
        setWithdrawalExclusionBasis(normalized.withdrawal_exclusion_basis ?? null);
        setIdentityDocumentSource(normalized.identity_document_source ?? null);
        setIdentitySourceQuery('');
        setBillingDetails(normalized.billing_details ?? {...emptyBilling});
        setClosesAt(normalized.closes_at || '');
        setContractType(normalized.type || 'contract');
        setExpiresAt(normalized.expires_at || '');
        setJoinLink(null);
    };

    const instancesReqIdRef = useRef(0);
    const prefillAppliedRef = useRef(false);
    const draftCompletionRef = useRef(false);

    const handleSelectContract = (contract: Contract) => {
        const normalized = normalizeManagementContract(contract);
        setEditingContract(normalized);
        setIsNew(false);
        loadContract(contract);
        if (contract.type === 'template') {
            const reqId = ++instancesReqIdRef.current;
            fetchInstances(contract.id).then(data => {
                if (reqId === instancesReqIdRef.current) setInstances(data);
            }).catch(() => {
                if (reqId === instancesReqIdRef.current) setInstances([]);
            });
        } else {
            setInstances([]);
        }
    };

    const handleIdentityInvalidated = async () => {
        if (!editingContract) return;
        const fresh = await fetchContract(editingContract.id);
        setEditingContract(fresh);
        await mutateList();
    };

    // The link names a contract that may only appear once the list has loaded
    // (and, for close drafts, after the draft request resolves). Selecting it
    // once reuses the existing editor and its normalization path. The handler
    // closes only over stable setters and refs, so the first render's function
    // stays valid; the effect is keyed on data, not on a fresh handler.
    const selectContractRef = useRef(handleSelectContract);

    useEffect(() => {
        if (prefillAppliedRef.current || loadingContracts || isLoadingDraft || targetContractId === null) return;
        prefillAppliedRef.current = true;
        const target = contracts.find(contract => contract.id === targetContractId);
        if (!target) return;
        let cancelled = false;
        queueMicrotask(() => {
            if (!cancelled) selectContractRef.current(target);
        });
        return () => {
            cancelled = true;
        };
    }, [contracts, loadingContracts, isLoadingDraft, targetContractId]);

    const handleNewContract = () => {
        setEditingContract(null);
        setIsNew(true);
        resetForm();
    };

    // VT-01: the backend requires at least one available role — creating a
    // contract (`StoreContractRequest`), saving a role list
    // (`UpdateContractRequest`, `min:1`), opening a contract period and
    // joining (`roles` must be a non-empty subset of `available_roles`) all
    // fail without one. Block here with a clear German message instead of
    // letting the admin create a public join link that dead-ends.
    const rolesRequiredMessage = t`Mindestens eine Rolle ist erforderlich. Bitte füge mindestens eine Rolle hinzu, bevor du speicherst oder die Vertragsperiode startest.`;

    const handleSave = async () => {
        if (availableRoles.length === 0) {
            showToast('error', rolesRequiredMessage);
            return;
        }
        setIsSaving(true);
        try {
            const snapshot = serializeContractSnapshot(items, discounts);
            const payload = {
                items: snapshot.items,
                discounts: snapshot.discounts,
                terms_html: termsHtml,
                available_roles: availableRoles,
                allow_multiple_roles_per_signer: allowMultipleRoles,
                identity_document_required: identityDocumentRequired,
                legal_classification: legalClassification,
                withdrawal_exclusion_basis: legalClassification === 'consumer_no_withdrawal' ? withdrawalExclusionBasis : null,
                identity_document_source_customer_id: identityDocumentSource?.customer_id ?? null,
                billing_details: billingDetails,
                closes_at: closesAt || null,
                type: contractType,
                expires_at: expiresAt || null,
            };

            if (isNew) {
                const created = await createContract(payload);
                setEditingContract(created);
                setIsNew(false);
                showToast('success', t`Vertrag wurde erstellt.`);
            } else if (editingContract) {
                await updateContract(editingContract.id, payload);
                showToast('success', t`Vertrag wurde aktualisiert.`);
            }
            await mutateList();
        } catch (err: unknown) {
            showToast('error', err instanceof Error ? err.message : t`Fehler beim Speichern.`);
        }
        setIsSaving(false);
    };

    // VT-13: a contract period must not start without a readable contract
    // text — signers would otherwise confirm a text they never saw. Saving a
    // draft stays free; the gate sits at "start", mirroring the role gate.
    // Positions stay optional: the backend accepts contracts without items.
    const termsRequiredMessage = t`Bitte hinterlege zuerst einen Vertragstext (Allgemeine Vertragsbedingungen), bevor du die Vertragsperiode startest.`;
    const hasTermsText = termsHtml.replace(/<[^>]*>/g, '').trim().length > 0;

    const handleOpen = async () => {
        if (!editingContract) return;
        if (availableRoles.length === 0) {
            showToast('error', rolesRequiredMessage);
            return;
        }
        if (!hasTermsText) {
            showToast('error', termsRequiredMessage);
            return;
        }
        const isTemplate = editingContract.type === 'template';
        const ok = await confirm({
            title: t`Vertragsperiode starten`,
            message: isTemplate
                ? t`Nach dem Start kann die Vorlage über den Join-Link von mehreren Personen signiert werden. Jeder Unterzeichner erhält eine eigene Vertragsinstanz. Fortfahren?`
                : t`Nach dem Start kann der Vertrag nicht mehr bearbeitet werden. Der generierte Join-Link wird an die Unterzeichner weitergegeben. Fortfahren?`,
            confirmText: t`Starten`,
            confirmColor: 'primary',
        });
        if (!ok) return;
        setIsSaving(true);
        try {
            const result = await openContract(editingContract.id);
            setJoinLink(result.join_link);
            setEditingContract(result.contract);
            showToast('success', t`Vertragsperiode wurde gestartet.`);
            await mutateList();
        } catch (err: unknown) {
            showToast('error', err instanceof Error ? err.message : t`Fehler beim Öffnen.`);
        }
        setIsSaving(false);
    };

    const clearCloseDraftParam = () => {
        const params = new URLSearchParams(search);
        if (!params.has(CLOSE_DRAFT_QUERY_PARAM)) return;
        params.delete(CLOSE_DRAFT_QUERY_PARAM);
        const nextSearch = params.toString();
        navigate({search: nextSearch ? `?${nextSearch}` : ''}, {replace: true});
    };

    const closeDraftCompletionInFlightRef = useRef(false);

    // A closed target alone never proves that this session closed it. The human
    // must confirm the draft explicitly; a failed attempt keeps the parameter.
    const handleConfirmCloseDraft = async () => {
        if (closeDraftCompletionInFlightRef.current || draftCompletionRef.current) return;
        closeDraftCompletionInFlightRef.current = true;
        try {
            // A 409 is tolerated inside the hook, so a resolved call means
            // success or an already-completed draft.
            await completeDraft();
            draftCompletionRef.current = true;
            clearCloseDraftParam();
        } catch {
            showToast('error', t`Der Aktions-Entwurf konnte nicht abgeschlossen werden.`);
        }
        closeDraftCompletionInFlightRef.current = false;
    };

    const handleClose = async () => {
        if (!editingContract) return;
        const ok = await confirm({
            title: t`Vertrag schließen`,
            message: t`Nach dem Schließen können keine weiteren Unterzeichner beitreten oder unterschreiben. Fortfahren?`,
            confirmText: t`Schließen`,
            confirmColor: 'warning',
        });
        if (!ok) return;
        setIsSaving(true);
        try {
            const result = await closeContract(editingContract.id);
            setEditingContract(result.contract);
            showToast('success', t`Vertrag wurde geschlossen.`);
            // `?closeDraft=` names exactly one target contract. Closing any
            // other row must leave the draft untouched, even though the deep
            // link is still present in the URL.
            const closesDraftTarget = draftId !== null
                && targetContractId !== null
                && result.contract.id === targetContractId;
            if (closesDraftTarget && !draftCompletionRef.current) {
                try {
                    // A 409 is tolerated inside the hook, so a resolved call
                    // means success or an already-completed draft.
                    await completeDraft();
                    draftCompletionRef.current = true;
                    clearCloseDraftParam();
                } catch {
                    // Fail closed: keep the parameter and the ref so the human
                    // can retry the draft completion after the error.
                    showToast('error', t`Der Aktions-Entwurf konnte nicht abgeschlossen werden.`);
                }
            }
            await mutateList();
        } catch (err: unknown) {
            showToast('error', err instanceof Error ? err.message : t`Fehler beim Schließen.`);
        }
        setIsSaving(false);
    };

    const handleCopyLink = async () => {
        if (!joinLink) return;
        try {
            await navigator.clipboard.writeText(joinLink);
            showToast('success', t`Link wurde kopiert.`);
        } catch {
            showToast('error', t`Konnte Link nicht kopieren.`);
        }
    };

    const handleAddRole = () => {
        const trimmed = roleInput.trim();
        if (trimmed && !availableRoles.includes(trimmed)) {
            setAvailableRoles(prev => [...prev, trimmed]);
        }
        setRoleInput('');
    };

    const handleRemoveRole = (index: number) => {
        setAvailableRoles(prev => prev.filter((_, i) => i !== index));
    };

    const handleItemChange = (index: number, field: string, value: string | number) => {
        setItems(prev => {
            const next = [...prev];
            next[index] = {...next[index], [field]: value};
            return next;
        });
    };

    const addItem = () => {
        setItems(prev => [...prev, {type: 'item', description: '', notes: '', qty: 1, price: 0}]);
    };

    const removeItem = (index: number) => {
        setItems(prev => prev.filter((_, i) => i !== index));
    };

    const moveItemUp = (index: number) => {
        setItems(prev => moveArrayItemUp(prev, index));
    };

    const moveItemDown = (index: number) => {
        setItems(prev => moveArrayItemDown(prev, index));
    };

    const handleDiscountChange = (index: number, field: string, value: string | number) => {
        setDiscounts(prev => {
            const next = [...prev];
            next[index] = {...next[index], [field]: value};
            return next;
        });
    };

    const addDiscount = () => {
        setDiscounts(prev => [...prev, {type: 'discount_fixed', description: '', notes: '', price: 0}]);
    };

    const removeDiscount = (index: number) => {
        setDiscounts(prev => prev.filter((_, i) => i !== index));
    };

    const moveDiscountUp = (index: number) => {
        setDiscounts(prev => moveArrayItemUp(prev, index));
    };

    const moveDiscountDown = (index: number) => {
        setDiscounts(prev => moveArrayItemDown(prev, index));
    };

    const handleBillingField = (field: keyof BillingDetails, value: string) => {
        setBillingDetails(prev => ({...prev, [field]: value}));
    };

    const {subtotal, total} = getEditorTotals(items, discounts);

    const targetMissing = targetContractId !== null
        && !loadingContracts
        && !isLoadingDraft
        && editingContract?.id !== targetContractId
        && !contracts.some(contract => contract.id === targetContractId);

    const closeDraftTargetAlreadyClosed = draftId !== null
        && targetContractId !== null
        && !loadingContracts
        && !isLoadingDraft
        && contracts.find(contract => contract.id === targetContractId)?.status === 'closed';

    // A consumer contract must not start its service before the withdrawal
    // period ends unless the signer asked for early performance. The server
    // stays authoritative; this banner makes the gap visible to staff.
    const signersMissingEarlyPerformanceDeclaration = (editingContract?.signers ?? []).filter(signer =>
        signer.withdrawal?.available === true
        && signer.withdrawal.open === true
        && (signer.early_performance_requested !== true || signer.early_performance_acknowledged !== true),
    );
    const missingDeclarationEndsAtLabel = signersMissingEarlyPerformanceDeclaration
        .find(signer => signer.withdrawal?.ends_at_label)?.withdrawal?.ends_at_label ?? null;
    const missingDeclarationEndsAtLabelDisplay = missingDeclarationEndsAtLabel ?? '—';
    const showEarlyPerformanceWarning = hasWithdrawalRight(legalClassification)
        && signersMissingEarlyPerformanceDeclaration.length > 0;

    // Whole-contract FAGG withdrawal (#476, option 2): the server derives this
    // from the recorded declarations; display is informational only.
    const contractWithdrawnAt = editingContract?.withdrawal?.received_at ?? null;
    const contractWithdrawnAtLabel = contractWithdrawnAt
        ? new Date(contractWithdrawnAt).toLocaleDateString('de-DE')
        : null;

    const statusBadge = (s: Contract['status']) => {
        const map: Record<string, string> = {
            draft: 'badge-ghost',
            active: 'badge-success',
            closed: 'badge-warning',
            cancelled: 'badge-error',
        };
        const labels: Record<string, string> = {
            draft: t`Entwurf`,
            active: t`Aktiv`,
            closed: t`Geschlossen`,
            cancelled: t`Storniert`,
        };
        return <span className={`badge ${map[s] || 'badge-ghost'} badge-sm`}>{labels[s] || s}</span>;
    };

    if (!isSuperAdmin) return <div className="p-8"><ErrorMessage message={t`Keine Berechtigung.`}/></div>;

    return (
        <div className="p-6 md:p-10 max-w-6xl mx-auto w-full space-y-6">
            {/* Contract list or form toggle */}
            <div className="flex items-center justify-between gap-4 flex-wrap">
                    <h1 className="text-2xl font-bold flex items-center gap-2">
                        <span className="iconify mdi--file-sign text-primary"></span>
                        <Trans>Vertragsmanagement</Trans>
                    </h1>
                    <button onClick={handleNewContract} className="btn btn-primary btn-sm min-h-11">
                        <span className="iconify mdi--plus"></span> <Trans>Neuer Vertrag</Trans>
                    </button>
            </div>

            {(prefillError || targetMissing) && (
                <div role="alert" className="alert alert-error">
                    <span>{prefillError ?? t`Der angegebene Vertrag wurde nicht gefunden.`}</span>
                </div>
            )}

            {closeDraftTargetAlreadyClosed && (
                <div role="status" data-testid="close-draft-confirmation" className="alert alert-info">
                    <span><Trans>Der Vertrag ist bereits geschlossen. Der zugehörige Aktions-Entwurf wurde in dieser Sitzung nicht ausgeführt.</Trans></span>
                    <button type="button" className="btn btn-primary btn-sm min-h-11" onClick={() => void handleConfirmCloseDraft()}>
                        <Trans>Entwurf als ausgeführt markieren</Trans>
                    </button>
                </div>
            )}

            {/* Contract list */}
            {loadingContracts ? (
                <div className="flex justify-center py-12" role="status">
                    <span className="loading loading-spinner loading-lg text-primary" aria-hidden="true"></span>
                    <span className="sr-only"><Trans>Verträge werden geladen…</Trans></span>
                </div>
            ) : (
                <div className="bg-base-100 p-4 rounded-box border border-base-300 shadow-sm">
                    <div className="overflow-x-auto">
                        {contracts.length === 0 ? (
                            <p className="text-sm opacity-50 italic p-4"><Trans>Noch keine Verträge vorhanden.</Trans></p>
                        ) : (
                            <table className="table table-sm w-full min-w-max">
                                <thead>
                                <tr>
                                    <th><Trans>Status</Trans></th>
                                    <th><Trans>Rollen</Trans></th>
                                    <th><Trans>Unterzeichner</Trans></th>
                                    <th><Trans>Typ</Trans></th>
                                    <th><Trans>Erstellt</Trans></th>
                                    <th></th>
                                </tr>
                                </thead>
                                <tbody>
                                {contracts.map(c => (
                                    <tr key={c.id}
                                        className={`cursor-pointer hover:bg-base-200 ${editingContract?.id === c.id ? 'bg-base-200' : ''}`}
                                        onClick={() => handleSelectContract(c)}>
                                        <td>{statusBadge(c.status)}</td>
                                        <td className="font-mono text-xs">{c.available_roles?.join(', ') || '—'}</td>
                                        <td>{c.signers?.length ?? 0}</td>
                                        <td><span className="badge badge-sm">{c.type === 'template' ? t`Vorlage` : t`Vertrag`}</span></td>
                                        <td className="text-xs opacity-60">{new Date(c.created_at).toLocaleDateString('de-DE')}</td>
                                        <td>
                                            {/* VT-19: a real button so keyboard users can open a contract too; the row click stays for mouse/touch. */}
                                            <button type="button"
                                                    aria-label={t`Vertrag öffnen`}
                                                    onClick={event => { event.stopPropagation(); handleSelectContract(c); }}
                                                    className="btn btn-ghost btn-sm min-h-11 min-w-11">
                                                <span className="iconify mdi--chevron-right opacity-40" aria-hidden="true"></span>
                                            </button>
                                        </td>
                                    </tr>
                                ))}
                                </tbody>
                            </table>
                        )}
                    </div>
                    <p className="md:hidden text-xs opacity-60 mt-1"><Trans>Seitlich wischen für weitere Spalten.</Trans></p>
                </div>
            )}

            {/* Form */}
            {(isNew || editingContract !== null) && (
                <div className="space-y-6">
                    {/* Header */}
                    <div className="bg-base-100 p-6 rounded-box border border-base-300 shadow-sm flex items-center justify-between gap-4 flex-wrap">
                        <div>
                            <h2 className="font-bold text-xl">
                                {isNew ? <Trans>Neuen Vertrag erstellen</Trans> : <Trans>Vertrag bearbeiten</Trans>}
                            </h2>
                            {!isNew && (
                                <p className="text-sm opacity-60 mt-1">
                                    {statusBadge(editingContract?.status || 'draft')}
                                    {editingContract?.created_at && (
                                        <span className="ml-3"><Trans>Erstellt:</Trans> {new Date(editingContract.created_at).toLocaleDateString('de-DE')}</span>
                                    )}
                                </p>
                            )}
                        </div>
                    </div>

                    {!isNew && editingContract && (
                        <div className="bg-base-100 p-6 rounded-box border border-base-300 shadow-sm space-y-3"
                             data-testid="contract-withdrawal-status">
                            <div className="flex flex-wrap items-center justify-between gap-3">
                                <div>
                                    <p className="text-sm font-bold"><Trans>Rechtliche Einordnung</Trans></p>
                                    <p className="text-sm opacity-80" data-testid="contract-legal-classification-value">
                                        {legalClassificationLabel(legalClassification)}
                                    </p>
                                </div>
                                {editingContract.contract_number && (
                                    <div className="text-right">
                                        <p className="text-sm font-bold"><Trans>Vertragsnummer</Trans></p>
                                        <p className="font-mono text-sm" data-testid="contract-number">{editingContract.contract_number}</p>
                                    </div>
                                )}
                            </div>
                            {editingContract.withdrawal_instruction_incomplete === true && (
                                <div role="alert" data-testid="withdrawal-instruction-incomplete" className="alert alert-warning">
                                    <span className="iconify mdi--alert-circle text-xl" aria-hidden="true"></span>
                                    <span><Trans>Angaben für die Widerrufsbelehrung unvollständig (Unternehmensdaten in den Einstellungen prüfen).</Trans></span>
                                </div>
                            )}
                            {contractWithdrawnAtLabel && (
                                <div role="alert" data-testid="contract-withdrawn" className="alert alert-error">
                                    <span className="iconify mdi--alert-circle text-xl" aria-hidden="true"></span>
                                    <span>
                                        <Trans>
                                            Widerruf eingegangen am {contractWithdrawnAtLabel}.
                                            Der Widerruf betrifft den gesamten Vertrag.
                                        </Trans>
                                    </span>
                                </div>
                            )}
                            {showEarlyPerformanceWarning && (
                                <div role="alert" data-testid="early-performance-missing-warning" className="alert alert-warning">
                                    <span className="iconify mdi--alert-circle text-xl" aria-hidden="true"></span>
                                    <span>
                                        <Trans>Keine Erklärung zum vorzeitigen Leistungsbeginn. Die Leistung darf vor Ablauf der Rücktrittsfrist (bis {missingDeclarationEndsAtLabelDisplay}) nicht beginnen.</Trans>
                                    </span>
                                </div>
                            )}
                        </div>
                    )}

                    {isNew && (
                        <div className="bg-base-100 p-6 rounded-box border border-base-300 shadow-sm">
                            <h2 className="font-bold text-xl mb-4"><Trans>Vertragstyp</Trans></h2>
                            <div className="flex gap-4">
                                <label className="flex items-center gap-3 cursor-pointer p-3 rounded-box hover:bg-base-300/50 transition-colors">
                                    <input type="radio" name="contractType" value="contract" checked={contractType === 'contract'}
                                           onChange={() => setContractType('contract')}
                                           className="radio radio-primary" />
                                    <div>
                                        <span className="font-bold"><Trans>Standard-Vertrag</Trans></span>
                                        <p className="text-xs opacity-60"><Trans>Mehrere Unterzeichner auf einem Vertrag</Trans></p>
                                    </div>
                                </label>
                                <label className="flex items-center gap-3 cursor-pointer p-3 rounded-box hover:bg-base-300/50 transition-colors">
                                    <input type="radio" name="contractType" value="template" checked={contractType === 'template'}
                                           onChange={() => setContractType('template')}
                                           className="radio radio-primary" />
                                    <div>
                                        <span className="font-bold"><Trans>Vorlage</Trans></span>
                                        <p className="text-xs opacity-60"><Trans>Jeder Unterzeichner erhält eine eigene Instanz</Trans></p>
                                    </div>
                                </label>
                            </div>
                        </div>
                    )}

                    {/* Roles section */}
                    <div className="bg-base-100 p-6 rounded-box border border-base-300 shadow-sm">
                        <h2 className="font-bold text-xl mb-4"><Trans>Rollen (verfügbar für Unterzeichner)</Trans></h2>
                        <div className="flex gap-2 mb-3">
                            <label className="label" htmlFor="contract-role-input"><span className="label-text"><Trans>Neue Rolle</Trans></span></label>
                            <input
                                id="contract-role-input"
                                type="text"
                                value={roleInput}
                                onChange={e => setRoleInput(e.target.value)}
                                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); handleAddRole(); }}}
                                placeholder={t`z.B. Fotograf, Model, Agentur`}
                                className="input input-sm input-bordered flex-1"
                            />
                            <button type="button" onClick={handleAddRole} className="btn btn-sm btn-outline btn-primary min-h-11">
                                + <Trans>Hinzufügen</Trans>
                            </button>
                        </div>
                        <div className="flex flex-wrap gap-2">
                            {availableRoles.map((role, idx) => (
                                <span key={idx} className="badge badge-primary gap-1 py-3 px-3">
                                    {role}
                                    <button type="button" onClick={() => handleRemoveRole(idx)}
                                            aria-label={t`Rolle ${role} entfernen`}
                                            className="ml-1 hover:text-error transition-colors inline-flex items-center justify-center min-h-11 min-w-11">
                                        <span className="iconify mdi--close text-sm"></span>
                                    </button>
                                </span>
                            ))}
                            {availableRoles.length === 0 && (
                                <p className="text-sm opacity-50 italic"><Trans>Keine Rollen definiert. Mindestens eine Rolle muss definiert sein, bevor der Vertrag gespeichert und die Vertragsperiode gestartet werden kann.</Trans></p>
                            )}
                        </div>
                        <p className="text-xs opacity-60 mt-3"><Trans>Unterzeichner wählen beim Beitritt eine der definierten Rollen. Ohne definierte Rolle kann niemand beitreten.</Trans></p>
                        <div className="form-control mt-4">
                            <label className="label cursor-pointer justify-start gap-3 p-3 rounded-box hover:bg-base-300/50 transition-colors">
                                <input type="checkbox" checked={allowMultipleRoles}
                                       onChange={e => setAllowMultipleRoles(e.target.checked)}
                                       className="checkbox checkbox-primary"/>
                                <span className="label-text font-bold"><Trans>Mehrere Rollen pro Unterzeichner erlauben</Trans></span>
                            </label>
                        </div>
                    </div>

                    {/* Identity document section */}
                    <div className="bg-base-100 p-6 rounded-box border border-base-300 shadow-sm">
                        <h2 className="font-bold text-xl mb-4"><Trans>Ausweisdokument</Trans></h2>
                        <label className="label cursor-pointer justify-start gap-3 p-3 rounded-box hover:bg-base-300/50 transition-colors">
                            <input type="checkbox" data-testid="identity-document-required"
                                   checked={identityDocumentRequired}
                                   onChange={e => setIdentityDocumentRequired(e.target.checked)}
                                   className="checkbox checkbox-primary"/>
                            <span className="label-text font-bold"><Trans>Ausweisdokument vor der Online-Unterschrift erforderlich</Trans></span>
                        </label>
                        <p className="text-xs opacity-60 mt-2">
                            <Trans>Das Häkchen wird am Vertrag gespeichert. Ist es gesetzt, blockiert der Online-Sign-Flow die Unterschrift, bis ein Ausweisdokument hochgeladen und geprüft ist (Prüfung 24 Stunden gültig, 18+). Der Vertragseditor kennt die Shooting-Kategorie nicht — die Entscheidung trifft hier bewusst der Ersteller.</Trans>
                        </p>
                        <div className="mt-4 border-t border-base-300 pt-4">
                            <div className="form-control max-w-md">
                                <label className="label py-1" htmlFor="contract-legal-classification">
                                    <span className="label-text text-sm font-bold"><Trans>Rechtliche Einordnung</Trans></span>
                                </label>
                                <select id="contract-legal-classification"
                                        data-testid="contract-legal-classification"
                                        className="select select-sm select-bordered"
                                        value={legalClassification}
                                        onChange={e => setLegalClassification(e.target.value as LegalClassification)}>
                                    <option value="consumer_distance"><Trans>Fernabsatzvertrag (Verbraucher)</Trans></option>
                                    <option value="consumer_off_premises"><Trans>Außerhalb von Geschäftsräumen (Verbraucher)</Trans></option>
                                    <option value="consumer_no_withdrawal"><Trans>Verbrauchervertrag ohne Rücktrittsrecht</Trans></option>
                                    <option value="business"><Trans>Unternehmensvertrag (B2B)</Trans></option>
                                    <option value="unclear"><Trans>Noch nicht geklärt</Trans></option>
                                </select>
                            </div>
                            {legalClassification === 'consumer_no_withdrawal' && (
                                <div className="form-control max-w-md mt-3">
                                    <label className="label py-1" htmlFor="contract-withdrawal-exclusion">
                                        <span className="label-text text-sm font-bold"><Trans>Ausnahme vom Rücktrittsrecht</Trans></span>
                                    </label>
                                    <select id="contract-withdrawal-exclusion"
                                            data-testid="contract-withdrawal-exclusion"
                                            className="select select-sm select-bordered"
                                            value={withdrawalExclusionBasis ?? ''}
                                            onChange={e => setWithdrawalExclusionBasis((e.target.value || null) as WithdrawalExclusionBasis | null)}>
                                        <option value=""><Trans>Bitte auswählen</Trans></option>
                                        <option value="sec18_1_10_leisure_fixed_date"><Trans>Freizeitbetätigung mit festem Termin (§ 18 Abs. 1 Z 10 FAGG)</Trans></option>
                                        <option value="sec18_1_11_digital_content"><Trans>Digitale Inhalte, Ausführung begonnen (§ 18 Abs. 1 Z 11 FAGG)</Trans></option>
                                    </select>
                                </div>
                            )}
                            <p className="text-xs opacity-60 mt-2">
                                <Trans>Die Einordnung entscheidet, ob Unterzeichner ein Rücktrittsrecht erhalten. Ein Preis von 0 Euro oder ein Vertragstitel rechtfertigt keine Ausnahme vom Rücktrittsrecht.</Trans>
                            </p>
                        </div>
                        {identityDocumentRequired && (
                            <div className="mt-4 border-t border-base-300 pt-4">
                                <p className="text-sm font-bold"><Trans>Ausweisdokument aus Kunden-/Modellprofil übernehmen</Trans></p>
                                <p className="text-xs opacity-60 mt-1">
                                    <Trans>Optional: Wähle den Kunden oder das Modell, dessen hinterlegter Ausweis bei der Unterschrift übernommen wird. Die Prüfung läuft dort erneut gegen den Namen des Unterzeichners; passt sie nicht, bleibt der eigene Upload nötig.</Trans>
                                </p>
                                {identityDocumentSource ? (
                                    <div data-testid="identity-document-source" className="mt-3 flex items-center justify-between gap-3 rounded-box bg-base-200 p-3">
                                        <div>
                                            <p className="font-bold text-sm">{identityDocumentSource.name || identityDocumentSource.company || t`Unbekannt`}</p>
                                            <p className="text-xs opacity-70">
                                                {identityDocumentSource.has_model_age_proof || identityDocumentSource.has_identity_document
                                                    ? <Trans>Ausweisdokument hinterlegt</Trans>
                                                    : <Trans>Kein Ausweisdokument hinterlegt</Trans>}
                                            </p>
                                        </div>
                                        <button type="button" data-testid="identity-document-source-clear"
                                                className="btn btn-ghost btn-sm min-h-11"
                                                onClick={() => setIdentityDocumentSource(null)}>
                                            <Trans>Entfernen</Trans>
                                        </button>
                                    </div>
                                ) : (
                                    <div className="form-control mt-3">
                                        <AutocompleteInput<Customer>
                                            label={t`Kunde oder Modell suchen`}
                                            value={identitySourceQuery}
                                            onChange={setIdentitySourceQuery}
                                            endpoint="/api/management/customers?q="
                                            mapResponse={(data) => data.map(c => ({
                                                id: c.id,
                                                title: c.name || c.company || t`Unbekannt`,
                                                subtitle: [
                                                    c.company,
                                                    c.email,
                                                    c.has_model_age_proof || c.has_identity_document ? t`Ausweis hinterlegt` : t`Kein Ausweis hinterlegt`,
                                                ].filter(Boolean).join(' • '),
                                                raw: c,
                                            }))}
                                            onSelect={(c) => {
                                                setIdentitySourceQuery('');
                                                setIdentityDocumentSource({
                                                    customer_id: c.id,
                                                    name: c.name ?? null,
                                                    company: c.company ?? null,
                                                    is_model: c.is_model === true,
                                                    has_identity_document: c.has_identity_document === true,
                                                    has_model_age_proof: c.has_model_age_proof === true,
                                                });
                                            }}
                                        />
                                    </div>
                                )}
                            </div>
                        )}
                    </div>

                    {/* Billing section */}
                    <div className="bg-base-100 p-6 rounded-box border border-base-300 shadow-sm">
                        <details className="group">
                            <summary className="cursor-pointer font-bold text-xl list-none flex items-center gap-2">
                                <span className="iconify mdi--chevron-right group-open:rotate-90 transition-transform"></span>
                                <Trans>Rechnungsempfänger</Trans>
                            </summary>
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-4">
                                <div className="form-control">
                                    <label className="label py-1" htmlFor="contract-billing-name"><span className="label-text text-sm font-bold"><Trans>Name</Trans></span></label>
                                    <input id="contract-billing-name" type="text" value={billingDetails.name || ''}
                                           onChange={e => handleBillingField('name', e.target.value)}
                                           className="input input-sm input-bordered"/>
                                </div>
                                <div className="form-control">
                                    <label className="label py-1" htmlFor="contract-billing-company"><span className="label-text text-sm font-bold"><Trans>Firma</Trans></span></label>
                                    <input id="contract-billing-company" type="text" value={billingDetails.company || ''}
                                           onChange={e => handleBillingField('company', e.target.value)}
                                           className="input input-sm input-bordered"/>
                                </div>
                                <div className="form-control">
                                    <label className="label py-1" htmlFor="contract-billing-street"><span className="label-text text-sm font-bold"><Trans>Straße</Trans></span></label>
                                    <input id="contract-billing-street" type="text" value={billingDetails.street || ''}
                                           onChange={e => handleBillingField('street', e.target.value)}
                                           className="input input-sm input-bordered"/>
                                </div>
                                <div className="form-control">
                                    <label className="label py-1" htmlFor="contract-billing-zip"><span className="label-text text-sm font-bold"><Trans>PLZ</Trans></span></label>
                                    <input id="contract-billing-zip" type="text" value={billingDetails.zip || ''}
                                           onChange={e => handleBillingField('zip', e.target.value)}
                                           className="input input-sm input-bordered"/>
                                </div>
                                <div className="form-control">
                                    <label className="label py-1" htmlFor="contract-billing-city"><span className="label-text text-sm font-bold"><Trans>Stadt</Trans></span></label>
                                    <input id="contract-billing-city" type="text" value={billingDetails.city || ''}
                                           onChange={e => handleBillingField('city', e.target.value)}
                                           className="input input-sm input-bordered"/>
                                </div>
                                <div className="form-control">
                                    <label className="label py-1" htmlFor="contract-billing-country"><span className="label-text text-sm font-bold"><Trans>Land</Trans></span></label>
                                    <input id="contract-billing-country" type="text" value={billingDetails.country || ''}
                                           onChange={e => handleBillingField('country', e.target.value)}
                                           className="input input-sm input-bordered"/>
                                </div>
                                <div className="form-control">
                                    <label className="label py-1" htmlFor="contract-billing-email"><span className="label-text text-sm font-bold"><Trans>E-Mail</Trans></span></label>
                                    <input id="contract-billing-email" type="email" value={billingDetails.email || ''}
                                           onChange={e => handleBillingField('email', e.target.value)}
                                           className="input input-sm input-bordered"/>
                                </div>
                                <div className="form-control">
                                    <label className="label py-1" htmlFor="contract-billing-uid"><span className="label-text text-sm font-bold"><Trans>UID</Trans></span></label>
                                    <input id="contract-billing-uid" type="text" value={billingDetails.uid || ''}
                                           onChange={e => handleBillingField('uid', e.target.value)}
                                           className="input input-sm input-bordered"/>
                                </div>
                                <div className="form-control">
                                    <label className="label py-1" htmlFor="contract-billing-birthdate"><span className="label-text text-sm font-bold"><Trans>Geburtsdatum</Trans></span></label>
                                    <input id="contract-billing-birthdate" type="date" value={billingDetails.birthdate || ''}
                                           onChange={e => handleBillingField('birthdate', e.target.value)}
                                           className="input input-sm input-bordered"/>
                                </div>
                            </div>
                        </details>
                    </div>

                    {/* Vertragsperiode */}
                    <div className="bg-base-100 p-6 rounded-box border border-base-300 shadow-sm">
                        <h2 className="font-bold text-xl mb-4"><Trans>Vertragsperiode</Trans></h2>
                        {contractType === 'template' ? (
                            <div className="form-control">
                                <label className="label py-1" htmlFor="contract-expires-at"><span className="label-text text-sm font-bold"><Trans>Join-Link gültig bis</Trans></span></label>
                                <input id="contract-expires-at" type="date" value={expiresAt}
                                       onChange={e => setExpiresAt(e.target.value)}
                                       className="input input-sm input-bordered"/>
                                <label className="label py-1"><span className="label-text text-xs opacity-60"><Trans>Nach Ablauf kann niemand mehr über den Link beitreten</Trans></span></label>
                            </div>
                        ) : (
                            <div className="form-control">
                                <label className="label py-1" htmlFor="contract-closes-at"><span className="label-text text-sm font-bold"><Trans>Gültig bis</Trans></span></label>
                                <input id="contract-closes-at" type="date" value={closesAt}
                                       onChange={e => setClosesAt(e.target.value)}
                                       className="input input-sm input-bordered"/>
                            </div>
                        )}
                    </div>

                    {/* Items / Discounts (reuse existing invoice components) */}
                    <InvoiceItemsTable
                        items={items}
                        quantityMode="contract"
                        onItemChange={handleItemChange}
                        onAddItem={addItem}
                        onRemoveItem={removeItem}
                        onMoveItemUp={moveItemUp}
                        onMoveItemDown={moveItemDown}
                    />

                    <div className="bg-base-100 p-6 rounded-box border border-base-300 shadow-sm">
                        <InvoiceDiscountsSection
                            discounts={discounts}
                            subtotal={subtotal}
                            onDiscountChange={handleDiscountChange}
                            onAddDiscount={addDiscount}
                            onRemoveDiscount={removeDiscount}
                            onMoveDiscountUp={moveDiscountUp}
                            onMoveDiscountDown={moveDiscountDown}
                        />
                        <InvoiceTotalSummary total={total}/>
                    </div>

                    {/* Terms */}
                    <div className="bg-base-100 p-6 rounded-box border border-base-300 shadow-sm">
                        <h2 className="font-bold text-xl mb-4"><Trans>Allgemeine Vertragsbedingungen</Trans></h2>
                        <p className="text-sm opacity-70 mb-3" role="status" data-testid="contract-terms-hint">
                            <Trans>Erforderlich, bevor die Vertragsperiode startet: Unterzeichner sehen diesen Text als Vertragsinhalt. Ohne Vertragstext kann die Vertragsperiode nicht gestartet werden.</Trans>
                        </p>
                        {!hasTermsText && (
                            <p className="text-sm text-warning mb-3" role="status" data-testid="contract-terms-missing-hint">
                                <Trans>Noch kein Vertragstext hinterlegt.</Trans>
                            </p>
                        )}
                        <WysiwygEditor value={termsHtml} onChange={setTermsHtml}/>
                    </div>

                    {/* Join Link display */}
                    {joinLink && (
                        <div className="bg-base-100 p-6 rounded-box border border-success/30 shadow-sm">
                            <h2 className="font-bold text-xl mb-2 flex items-center gap-2 text-success">
                                <span className="iconify mdi--link-variant"></span>
                                <Trans>Join-Link</Trans>
                            </h2>
                            <p className="text-sm opacity-70 mb-3"><Trans>Teile diesen Link mit den Unterzeichnern:</Trans></p>
                            <div className="join w-full">
                                <input type="text" readOnly value={joinLink} aria-label={t`Join-Link`}
                                       className="input input-bordered join-item w-full font-mono text-sm"/>
                                <button onClick={handleCopyLink} className="btn btn-primary join-item">
                                    <span className="iconify mdi--clipboard-text"></span> <Trans>Kopieren</Trans>
                                </button>
                            </div>
                        </div>
                    )}

                    {/* Signers list */}
                    {editingContract?.signers && editingContract.signers.length > 0 && (
                        <div className="bg-base-100 p-6 rounded-box border border-base-300 shadow-sm">
                            <h2 className="font-bold text-xl mb-4"><Trans>Unterzeichner</Trans></h2>
                            <div className="overflow-x-auto">
                                <table className="table table-sm w-full">
                                    <thead>
                                    <tr>
                                        <th><Trans>Name</Trans></th>
                                        <th><Trans>E-Mail</Trans></th>
                                        <th><Trans>Rollen</Trans></th>
                                        <th><Trans>Status</Trans></th>
                                        <th><Trans>Ausweis</Trans></th>
                                        <th><Trans>Wiederunterschrift bis</Trans></th>
                                        <th><Trans>Unterschrieben am</Trans></th>
                                        {canInvalidateIdentity && <th className="sticky right-0 bg-base-100"><Trans>Aktion</Trans></th>}
                                    </tr>
                                    </thead>
                                    <tbody>
                                    {editingContract.signers.map(s => (
                                        <tr key={s.id}>
                                            <td className="font-medium">{s.name}</td>
                                            <td className="text-sm opacity-70">{s.email}</td>
                                            <td className="text-xs">{s.roles.join(', ') || '—'}</td>
                                            <td>{s.status === 'signed' ? <span className="badge badge-success badge-sm"><Trans>Unterschrieben</Trans></span> : s.status === 'joined' ? <span className="badge badge-info badge-sm"><Trans>Beigetreten</Trans></span> : <span className="badge badge-ghost badge-sm"><Trans>Eingeladen</Trans></span>}</td>
                                            <td className="text-xs">
                                                {s.identity_document_valid === true
                                                    ? <span data-testid="identity-status" className="badge badge-success badge-sm"><Trans>Gültig</Trans></span>
                                                    : s.identity_document_invalidated_at
                                                        ? <span data-testid="identity-status" className="badge badge-error badge-sm"><Trans>Für ungültig erklärt</Trans></span>
                                                        : <span data-testid="identity-status" className="badge badge-ghost badge-sm"><Trans>Kein gültiger Nachweis</Trans></span>}
                                            </td>
                                            <td className="text-xs opacity-60">
                                                {s.identity_document_invalidated_at && editingContract.resign_deadline_at
                                                    ? new Date(editingContract.resign_deadline_at).toLocaleString('de-DE')
                                                    : '—'}
                                            </td>
                                            <td className="text-xs opacity-60">{s.signed_at ? new Date(s.signed_at).toLocaleDateString('de-DE') : '—'}</td>
                                            {canInvalidateIdentity && (
                                                <td className="sticky right-0 bg-base-100" data-testid="signer-action-cell">
                                                    <ContractIdentityInvalidationDialog
                                                        contractId={editingContract.id}
                                                        signer={s}
                                                        onInvalidated={handleIdentityInvalidated}
                                                    />
                                                </td>
                                            )}
                                        </tr>
                                    ))}
                                    </tbody>
                                </table>
                            </div>
                            {/* VT-16: the identity status/deadline columns scroll
                                horizontally on phones, so say so like the main list. */}
                            <p className="md:hidden text-xs opacity-60 mt-1"><Trans>Seitlich wischen für weitere Spalten.</Trans></p>
                        </div>
                    )}

                    {editingContract?.type === 'template' && instances.length > 0 && (
                        <div className="bg-base-100 p-6 rounded-box border border-base-300 shadow-sm">
                            <h2 className="font-bold text-xl mb-4"><Trans>Instanzen</Trans> ({instances.length})</h2>
                            <div className="overflow-x-auto">
                                <table className="table table-sm w-full">
                                    <thead>
                                    <tr>
                                        <th><Trans>Unterzeichner</Trans></th>
                                        <th><Trans>E-Mail</Trans></th>
                                        <th><Trans>Rollen</Trans></th>
                                        <th><Trans>Status</Trans></th>
                                        <th><Trans>Erstellt am</Trans></th>
                                    </tr>
                                    </thead>
                                    <tbody>
                                    {instances.map(inst => {
                                        const instanceSignerName = inst.signers?.[0]?.name || '—';
                                        return (
                                        <tr key={inst.id} className="cursor-pointer hover:bg-base-200" onClick={() => handleSelectContract(inst)}>
                                            <td className="font-medium">
                                                {/* VT-19: real button for keyboard users; row click stays for mouse/touch. */}
                                                <button type="button"
                                                        aria-label={t`Vertrag öffnen: ${instanceSignerName}`}
                                                        onClick={event => { event.stopPropagation(); handleSelectContract(inst); }}
                                                        className="btn btn-ghost btn-sm min-h-11 px-2 normal-case">
                                                    {instanceSignerName}
                                                </button>
                                            </td>
                                            <td className="text-sm opacity-70">{inst.signers?.[0]?.email || '—'}</td>
                                            <td className="text-xs">{inst.signers?.[0]?.roles?.join(', ') || '—'}</td>
                                            <td>{statusBadge(inst.status)}</td>
                                            <td className="text-xs opacity-60">{new Date(inst.created_at).toLocaleDateString('de-DE')}</td>
                                        </tr>
                                        );
                                    })}
                                    </tbody>
                                </table>
                            </div>
                            <p className="md:hidden text-xs opacity-60 mt-1"><Trans>Seitlich wischen für weitere Spalten.</Trans></p>
                        </div>
                    )}

                    {/* Actions */}
                    <div className="form-actions pt-4 pb-20">
                        {(editingContract?.status ?? 'draft') === 'draft' && (
                            <>
                                <button onClick={handleSave} disabled={isSaving}
                                        className="btn btn-primary shadow-xl">
                                    {isSaving ? <span className="loading loading-spinner"></span> : <span className="iconify mdi--content-save"></span>}
                                    {isNew ? <Trans>Vertrag erstellen</Trans> : <Trans>Entwurf speichern</Trans>}
                                </button>
                                {!isNew && (
                                    <button onClick={handleOpen} disabled={isSaving}
                                            className="btn btn-success shadow-xl">
                                        <span className="iconify mdi--play-circle"></span>
                                        <Trans>Vertragsperiode starten</Trans>
                                    </button>
                                )}
                            </>
                        )}
                        {editingContract?.status === 'active' && (
                            <>
                                <button onClick={handleClose} disabled={isSaving}
                                        className="btn btn-warning shadow-xl">
                                    <span className="iconify mdi--stop-circle"></span>
                                        <Trans>Vertrag schließen</Trans>
                                    </button>
                            </>
                        )}
                        {editingContract?.status === 'closed' && (
                            <p className="text-sm opacity-50 italic"><Trans>Dieser Vertrag ist geschlossen und kann nicht mehr bearbeitet werden.</Trans></p>
                        )}
                    </div>
                </div>
            )}
        </div>
    );
}
