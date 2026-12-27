import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import {useEffect, useState, useRef} from 'react';
import {Link, useLocation, useNavigate} from 'react-router-dom';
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
import ContractIdentityCustomerSave from './ContractIdentityCustomerSave';
import {moveArrayItemUp, moveArrayItemDown} from '../../logic/utils';
import {openPdfPreview} from '../../logic/pdfPreview';
import {
    useContracts,
    createContract,
    updateContract,
    openContract,
    closeContract,
    reopenContract,
    resendContractSignerInvitation,
    addContractSigner,
    addSelfContractSigner,
    getContractSignerLink,
    fetchInstances,
    fetchContract,
    contractDiscountToEditor,
    contractItemToEditor,
    normalizeManagementContract,
    DEFAULT_LEGAL_CLASSIFICATION,
    Contract,
    ContractIdentityDocumentSource,
    ContractSigner,
    LegalClassification,
    WithdrawalExclusionBasis,
} from '../../logic/useContractManagement';
import {
    calculateEditorContractTotal,
    calculateEditorSubtotal,
    serializeContractSnapshot,
} from '../../logic/contractPricing';
import {apiDownload} from '../../api';
import type {Customer, InvoiceItem, InvoiceDiscount} from '../../api';
import {canReopenContract, canResendInvitation, signerDeliveryLabel} from './contractManagementHelpers';

function ContractPdfPreviewButton({onClick, disabled}: {onClick: () => void; disabled: boolean}) {
    return (
        <button type="button" onClick={onClick} disabled={disabled}
                className="btn btn-outline min-h-11" data-testid="contract-pdf-preview">
            {disabled
                ? <span className="loading loading-spinner" aria-hidden="true"></span>
                : <span className="iconify mdi--file-document-outline" aria-hidden="true"></span>}
            <Trans>PDF-Vorschau</Trans>
        </button>
    );
}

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

/** #531: create/edit form on its own page, with the overview separated out. */
export default function ManagementContractEditor() {
    // The whole management view is super-admin-only; the invalidation action
    // inherits that gate. The server still authorizes admin/super-admin.
    const {isSuperAdmin} = usePermissions();
    const canInvalidateIdentity = isSuperAdmin;
    const {contracts, isLoading: loadingContracts, mutate: mutateList} = useContracts();
    const {showToast, confirm} = useUI();
    const {targetContractId, draftId, completeDraft, error: prefillError, isLoadingDraft} = useContractPrefill();
    const navigate = useNavigate();
    const {pathname, search} = useLocation();

    const [editingContract, setEditingContract] = useState<Contract | null>(null);
    const [isNew, setIsNew] = useState(() => pathname === '/admin-contracts/new');
    const [contractTitle, setContractTitle] = useState('');

    const [items, setItems] = useState<InvoiceItem[]>(() => [{type: 'item', description: '', notes: '', qty: 1, price: 0}]);
    const [discounts, setDiscounts] = useState<InvoiceDiscount[]>([]);
    const [termsHtml, setTermsHtml] = useState('');
    const [identityDocumentRequired, setIdentityDocumentRequired] = useState(false);
    const [legalClassification, setLegalClassification] = useState<LegalClassification>(DEFAULT_LEGAL_CLASSIFICATION);
    const [withdrawalExclusionBasis, setWithdrawalExclusionBasis] = useState<WithdrawalExclusionBasis | null>(null);
    const [identityDocumentSource, setIdentityDocumentSource] = useState<ContractIdentityDocumentSource | null>(null);
    const [identitySourceQuery, setIdentitySourceQuery] = useState('');
    const [closesAt, setClosesAt] = useState('');
    const [contractType, setContractType] = useState<'contract' | 'template'>('contract');
    const [expiresAt, setExpiresAt] = useState('');
    const [instances, setInstances] = useState<Contract[]>([]);
    const [isSaving, setIsSaving] = useState(false);
    const [isDownloadingContract, setIsDownloadingContract] = useState(false);
    const [isPreviewingContract, setIsPreviewingContract] = useState(false);
    const [joinLink, setJoinLink] = useState<string | null>(null);
    const [signerCustomer, setSignerCustomer] = useState<Customer | null>(null);
    const [signerCustomerQuery, setSignerCustomerQuery] = useState('');
    const [signerEmail, setSignerEmail] = useState('');
    // null = automatic default (address exists → e-mail, otherwise link);
    // an explicit click always wins over that derivation.
    const [signerDeliveryChoice, setSignerDeliveryChoice] = useState<'email' | 'link' | null>(null);
    const [lastSignerDelivery, setLastSignerDelivery] = useState<'email' | 'link' | null>(null);
    const [lastSignerMailSent, setLastSignerMailSent] = useState(false);
    const [signerSignLink, setSignerSignLink] = useState<string | null>(null);
    const [isAddingSigner, setIsAddingSigner] = useState(false);
    const [isAddingSelfSigner, setIsAddingSelfSigner] = useState(false);
    const [selfSignerError, setSelfSignerError] = useState<string | null>(null);
    const [loadingSignerLinkId, setLoadingSignerLinkId] = useState<string | null>(null);
    const [resendingId, setResendingId] = useState<string | null>(null);
    const [signerLinkPanel, setSignerLinkPanel] = useState<{signerName: string; link: string} | null>(null);
    const [signerLinkError, setSignerLinkError] = useState<string | null>(null);

    const loadContract = (contract: Contract) => {
        const normalized = normalizeManagementContract(contract);
        setContractTitle(normalized.title ?? '');
        setItems(normalized.items.length > 0 ? normalized.items.map(contractItemToEditor) : [{type: 'item', description: '', notes: '', qty: 1, price: 0}]);
        setDiscounts(normalized.discounts.map(contractDiscountToEditor));
        setTermsHtml(normalized.terms_html || '');
        setIdentityDocumentRequired(normalized.identity_document_required === true);
        // Legacy rows carry no classification; "unclear" is the honest display
        // and never silently reclassifies the contract as a consumer contract.
        setLegalClassification(normalized.legal_classification ?? 'unclear');
        setWithdrawalExclusionBasis(normalized.withdrawal_exclusion_basis ?? null);
        setIdentityDocumentSource(normalized.identity_document_source ?? null);
        setIdentitySourceQuery('');
        setClosesAt(normalized.closes_at || '');
        setContractType(normalized.type || 'contract');
        setExpiresAt(normalized.expires_at || '');
        setJoinLink(null);
        setSignerCustomer(null);
        setSignerCustomerQuery('');
        setSignerEmail('');
        setSignerDeliveryChoice(null);
        setLastSignerDelivery(null);
        setLastSignerMailSent(false);
        setSignerSignLink(null);
        setIsAddingSigner(false);
        setIsAddingSelfSigner(false);
        setSelfSignerError(null);
        setLoadingSignerLinkId(null);
        setResendingId(null);
        setSignerLinkPanel(null);
        setSignerLinkError(null);
    };

    const instancesReqIdRef = useRef(0);
    const prefillAppliedRef = useRef(false);
    const pendingTargetIdRef = useRef<string | null>(null);
    const draftCompletionRef = useRef(false);
    const previousPathnameRef = useRef(pathname);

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

    const handleSignerIdentityChanged = async () => {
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
        const target = contracts.find(contract => contract.id === targetContractId);
        if (!target) return;
        // StrictMode runs a mount effect twice and cancels the first microtask.
        // Only mark the prefill applied once the microtask actually executes,
        // otherwise the second run returns before selecting the contract.
        let cancelled = false;
        queueMicrotask(() => {
            if (cancelled) return;
            prefillAppliedRef.current = true;
            selectContractRef.current(target);
        });
        return () => {
            cancelled = true;
        };
    }, [contracts, loadingContracts, isLoadingDraft, targetContractId]);

    // In-place route transitions keep this component mounted: switching to
    // /new starts from a clean creation form, while leaving /new for a
    // ?contract= deep link loads the named contract (the prefill effect covers
    // a list that has not caught up yet, including ?closeDraft=).
    useEffect(() => {
        const previousPathname = previousPathnameRef.current;
        previousPathnameRef.current = pathname;
        if (previousPathname === pathname) return;

        if (pathname === '/admin-contracts/new') {
            prefillAppliedRef.current = false;
            pendingTargetIdRef.current = null;
            draftCompletionRef.current = false;
            let cancelled = false;
            queueMicrotask(() => {
                if (cancelled) return;
                setEditingContract(null);
                setIsNew(true);
                setContractTitle('');
                setItems([{type: 'item', description: '', notes: '', qty: 1, price: 0}]);
                setDiscounts([]);
                setTermsHtml('');
                setIdentityDocumentRequired(false);
                setLegalClassification(DEFAULT_LEGAL_CLASSIFICATION);
                setWithdrawalExclusionBasis(null);
                setIdentityDocumentSource(null);
                setIdentitySourceQuery('');
                setClosesAt('');
                setContractType('contract');
                setExpiresAt('');
                setInstances([]);
                setJoinLink(null);
                setSignerCustomer(null);
                setSignerCustomerQuery('');
                setSignerEmail('');
                setSignerDeliveryChoice(null);
                setLastSignerDelivery(null);
                setLastSignerMailSent(false);
                setSignerSignLink(null);
                setIsAddingSigner(false);
                setIsAddingSelfSigner(false);
                setSelfSignerError(null);
                setLoadingSignerLinkId(null);
                setResendingId(null);
                setSignerLinkPanel(null);
                setSignerLinkError(null);
            });
            return () => {
                cancelled = true;
            };
        }

        if (previousPathname === '/admin-contracts/new' && pathname === '/admin-contracts' && targetContractId !== null) {
            const target = contracts.find(contract => contract.id === targetContractId);
            if (target) {
                pendingTargetIdRef.current = null;
                // The prefill effect above may already have selected this target.
                if (prefillAppliedRef.current) return;
                let cancelled = false;
                queueMicrotask(() => {
                    if (cancelled) return;
                    prefillAppliedRef.current = true;
                    selectContractRef.current(target);
                });
                return () => {
                    cancelled = true;
                };
            }
            if (editingContract !== null) {
                // Post-create navigation: the editor already holds the created
                // contract; a stale list must not revoke the applied prefill.
                prefillAppliedRef.current = true;
                pendingTargetIdRef.current = null;
            } else {
                pendingTargetIdRef.current = targetContractId;
            }
        }
    }, [pathname, contracts, targetContractId, editingContract]);

    // For an in-place /new → ?contract= transition with a stale list, load the
    // pending target once the list catches up (without disturbing an already
    // edited post-create form).
    useEffect(() => {
        const pendingId = pendingTargetIdRef.current;
        if (pendingId === null) return;
        if (pendingId !== targetContractId) {
            pendingTargetIdRef.current = null;
            return;
        }
        if (prefillAppliedRef.current || loadingContracts || isLoadingDraft) return;
        const target = contracts.find(contract => contract.id === pendingId);
        if (!target) return;
        let cancelled = false;
        queueMicrotask(() => {
            if (cancelled) return;
            prefillAppliedRef.current = true;
            pendingTargetIdRef.current = null;
            selectContractRef.current(target);
        });
        return () => {
            cancelled = true;
        };
    }, [contracts, loadingContracts, isLoadingDraft, targetContractId]);

    const persistContract = async (): Promise<Contract | null> => {
        setIsSaving(true);
        try {
            const snapshot = serializeContractSnapshot(items, discounts);
            const payload = {
                title: contractTitle.trim() || null,
                items: snapshot.items,
                discounts: snapshot.discounts,
                terms_html: termsHtml,
                identity_document_required: identityDocumentRequired,
                legal_classification: legalClassification,
                withdrawal_exclusion_basis: legalClassification === 'consumer_no_withdrawal' ? withdrawalExclusionBasis : null,
                identity_document_source_customer_id: identityDocumentSource?.customer_id ?? null,
                closes_at: closesAt || null,
                type: contractType,
                expires_at: expiresAt || null,
            };

            let saved: Contract | null = null;
            if (isNew) {
                const created = await createContract(payload);
                setEditingContract(created);
                setIsNew(false);
                loadContract(created);
                // The URL must follow the created resource: a reload on /new
                // would otherwise mount a blank create form and allow a second POST.
                prefillAppliedRef.current = true;
                navigate(`/admin-contracts?contract=${created.id}`, {replace: true});
                showToast('success', t`Vertrag wurde erstellt.`);
                saved = created;
            } else if (editingContract) {
                const updated = await updateContract(editingContract.id, payload);
                // An active edit can invalidate signatures; refresh the signer
                // state so the warning/final hint reflects the server result.
                if (updated.status === 'active') setEditingContract(normalizeManagementContract(updated));
                showToast('success', t`Vertrag wurde aktualisiert.`);
                saved = updated;
            }
            // The save is authoritative: a failed list refresh must not turn it
            // into an error (the preview tab would close and the toast would lie).
            await mutateList().catch(() => undefined);
            return saved;
        } catch (err: unknown) {
            showToast('error', err instanceof Error ? err.message : t`Fehler beim Speichern.`);
            return null;
        } finally {
            setIsSaving(false);
        }
    };

    const handleSave = async () => {
        await persistContract();
    };

    // Owner decision #517: the preview always saves first (even when nothing
    // is dirty), then opens the read-only signer page in a new tab. The tab is
    // opened synchronously so the popup blocker still sees the click gesture;
    // its location is set only after the save resolved.
    const handlePreview = async () => {
        if (contractType !== 'contract') return;
        const previewTab = window.open('', '_blank');
        const saved = await persistContract();
        if (!saved) {
            previewTab?.close();
            return;
        }
        if (previewTab) {
            previewTab.location.href = `/admin-contracts/preview/${saved.id}`;
        } else {
            showToast('error', t`Der Vorschau-Tab wurde vom Browser blockiert.`);
        }
    };

    // VT-13: a contract period must not start without a readable contract
    // text — signers would otherwise confirm a text they never saw. Saving a
    // draft stays free; the gate sits at "start".
    // Positions stay optional: the backend accepts contracts without items.
    const termsRequiredMessage = t`Bitte hinterlege zuerst einen Vertragstext (Allgemeine Vertragsbedingungen), bevor du den Vertrag zur Unterschrift öffnest.`;
    const hasTermsText = termsHtml.replace(/<[^>]*>/g, '').trim().length > 0;

    const handleOpen = async () => {
        if (!editingContract) return;
        if (!hasTermsText) {
            showToast('error', termsRequiredMessage);
            return;
        }
        const isTemplate = editingContract.type === 'template';
        const ok = await confirm({
            title: t`Vertrag jetzt unterzeichnen`,
            message: isTemplate
                ? t`Nach dem Start kann die Vorlage über den Join-Link von mehreren Personen signiert werden. Jeder Unterzeichner erhält eine eigene Vertragsinstanz. Fortfahren?`
                : t`Nach dem Start beginnt die Signaturphase: Du unterschreibst dabei selbst als Fotograf und die Einladungen an die Kunden mit E-Mail-Zustellung werden versendet. Der Vertrag kann bis zur vollständigen Unterschrift weiter bearbeitet werden; Änderungen machen bereits abgegebene Unterschriften ungültig. Fortfahren?`,
            confirmText: t`Unterzeichnen`,
            confirmColor: 'primary',
        });
        if (!ok) return;
        setIsSaving(true);
        try {
            const result = await openContract(editingContract.id);
            setJoinLink(result.join_link);
            setEditingContract(result.contract);
            showToast('success', t`Vertrag wurde zur Unterzeichnung geöffnet.`);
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

    // Invoice recipient (#510): derived server-side from the first created
    // customer party. The editor only displays it - billing data is never
    // re-entered, and the photographer is never a fallback.
    const customerPartyCount = editingContract?.customer_party_count
        ?? (editingContract?.has_customer_party === true ? 1 : 0);
    const hasCustomerParty = customerPartyCount > 0;
    const billingRecipient = editingContract?.billing_recipient ?? null;
    const legacyBilling = editingContract?.billing_details ?? null;
    const legacyBillingSummary = [
        legacyBilling?.name, legacyBilling?.company, legacyBilling?.street,
        [legacyBilling?.zip, legacyBilling?.city].filter(Boolean).join(' '),
        legacyBilling?.country,
        legacyBilling?.uid ? `UID: ${legacyBilling.uid}` : null,
        legacyBilling?.email,
    ].filter(Boolean).join(' • ');
    const legacyBillingIsEmpty = !legacyBilling
        || Object.values(legacyBilling).every(value => !value);
    const billingLegacyMatchesRecipient = billingRecipient?.email != null
        && legacyBilling?.email != null
        && billingRecipient.email.toLowerCase() === legacyBilling.email.toLowerCase();
    // A customer party without any identity (no name, no e-mail) is refused by
    // the server with a German 422, so the button is gated here as well. Without
    // a customer party the legacy snapshot decides.
    const recipientHasIdentity = billingRecipient == null
        || Boolean(billingRecipient.name || billingRecipient.email);
    const canCloseContract = hasCustomerParty ? recipientHasIdentity : !legacyBillingIsEmpty;
    const billingRecipientLabel = billingRecipient?.name || billingRecipient?.email
        || legacyBilling?.name || legacyBilling?.company || legacyBilling?.email || t`Unbekannt`;

    const handleClose = async () => {
        if (!editingContract) return;
        if (!canCloseContract) {
            showToast('error', hasCustomerParty
                ? t`Kein Rechnungsempfänger: Die Kundenpartei braucht einen Namen oder eine E-Mail-Adresse.`
                : t`Kein Rechnungsempfänger: Füge zuerst eine Kundenpartei hinzu.`);
            return;
        }
        const ok = await confirm({
            title: t`Vertrag schließen`,
            message: t`Nach dem Schließen können keine weiteren Unterzeichner beitreten oder unterschreiben. Rechnungsempfänger: ${billingRecipientLabel}. Fortfahren?`,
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

    // #531: reopen a prematurely closed contract into the draft state.
    const handleReopen = async () => {
        if (!editingContract) return;
        const ok = await confirm({
            title: t`Vertrag wieder öffnen`,
            message: t`Der Vertrag wird wieder in den Entwurfsstatus gesetzt. Bestehende Unterschriften werden zurückgesetzt, damit beim erneuten Veröffentlichen die aktuelle Fassung unterschrieben wird. Eine bereits erstellte Rechnung wird nicht dupliziert. Fortfahren?`,
            confirmText: t`Wieder öffnen`,
            confirmColor: 'warning',
        });
        if (!ok) return;
        setIsSaving(true);
        try {
            const result = await reopenContract(editingContract.id);
            setEditingContract(result.contract);
            loadContract(result.contract);
            showToast('success', t`Vertrag wurde wieder geöffnet und befindet sich jetzt im Entwurfsstatus.`);
            await mutateList();
        } catch (err: unknown) {
            showToast('error', err instanceof Error ? err.message : t`Fehler beim Wiederöffnen.`);
        } finally {
            setIsSaving(false);
        }
    };

    // #531: resend the invitation e-mail to an unsigned e-mail party.
    const handleResendInvitation = async (signerName: string, signerId: string) => {
        if (!editingContract || resendingId !== null) return;
        setResendingId(signerId);
        try {
            await resendContractSignerInvitation(editingContract.id, signerId);
            showToast('success', t`Einladung wurde erneut per E-Mail an ${signerName} eingereiht.`);
        } catch (err: unknown) {
            showToast('error', err instanceof Error ? err.message : t`Fehler beim erneuten Senden.`);
        } finally {
            setResendingId(null);
        }
    };

    // The management archive download stays the complete PDF (all signers and
    // identity pages); only closed contracts are downloadable.
    const handleDownloadContract = async () => {
        if (!editingContract || isDownloadingContract) return;
        setIsDownloadingContract(true);
        try {
            const {blob, filename} = await apiDownload(`/api/management/contracts/${editingContract.id}/download`);
            const objectUrl = URL.createObjectURL(blob);
            const anchor = document.createElement('a');
            anchor.href = objectUrl;
            anchor.download = filename ?? `Vertrag_${editingContract.id}.pdf`;
            anchor.rel = 'noopener';
            document.body.appendChild(anchor);
            anchor.click();
            document.body.removeChild(anchor);
            URL.revokeObjectURL(objectUrl);
        } catch (err: unknown) {
            showToast('error', err instanceof Error ? err.message : t`Fehler beim Herunterladen.`);
        }
        setIsDownloadingContract(false);
    };

    // Side-effect-free PDF preview: the dedicated endpoint generates the same
    // document as the archive download without changing status, signatures,
    // content version or any other persisted state.
    const handlePreviewContract = async () => {
        if (!editingContract || isPreviewingContract) return;
        // Open synchronously inside the click handler so the popup blocker
        // associates the new tab with the user gesture.
        const previewWindow = window.open('', '_blank');
        setIsPreviewingContract(true);
        try {
            const {blob} = await apiDownload(`/api/management/contracts/${editingContract.id}/preview-pdf`);
            openPdfPreview(blob, previewWindow);
        } catch (err: unknown) {
            previewWindow?.close();
            showToast('error', err instanceof Error ? err.message : t`Fehler beim Erstellen der Vorschau.`);
        } finally {
            setIsPreviewingContract(false);
        }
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

    const signerEmailValue = signerEmail.trim();
    const effectiveSignerDelivery: 'email' | 'link' = signerDeliveryChoice ?? (signerEmailValue !== '' ? 'email' : 'link');
    const signerEmailMissing = effectiveSignerDelivery === 'email' && signerEmailValue === '';

    const handleAddSigner = async () => {
        if (!editingContract || !signerCustomer || isAddingSigner || signerEmailMissing) return;
        setIsAddingSigner(true);
        try {
            const result = await addContractSigner(editingContract.id, {
                customer_id: signerCustomer.id,
                delivery: effectiveSignerDelivery,
                ...(signerEmailValue !== '' ? {email: signerEmailValue} : {}),
            });
            setSignerSignLink(result.sign_link);
            setLastSignerDelivery(result.delivery ?? effectiveSignerDelivery);
            setLastSignerMailSent(result.mail_sent === true);
            const fresh = await fetchContract(editingContract.id);
            setEditingContract(fresh);
            await mutateList();
            setSignerCustomer(null);
            setSignerCustomerQuery('');
            setSignerEmail('');
            setSignerDeliveryChoice(null);
            // A draft stores the choice but sends nothing; the toast must not
            // claim a queued invitation.
            showToast('success', result.mail_sent === true
                ? t`Unterzeichner wurde hinzugefügt; die Einladung wurde per E-Mail eingereiht.`
                : (result.delivery ?? effectiveSignerDelivery) === 'email'
                    ? t`Unterzeichner wurde hinzugefügt; die Einladung wird erst nach dem Öffnen des Vertrags versendet.`
                    : t`Unterzeichner wurde hinzugefügt; der Link wird nur angezeigt.`);
        } catch (err: unknown) {
            showToast('error', err instanceof Error ? err.message : t`Fehler beim Hinzufügen des Unterzeichners.`);
        }
        setIsAddingSigner(false);
    };

    const handleCopySignLink = async () => {
        if (!signerSignLink) return;
        try {
            await navigator.clipboard.writeText(signerSignLink);
            showToast('success', t`Link wurde kopiert.`);
        } catch {
            showToast('error', t`Konnte Link nicht kopieren.`);
        }
    };

    // One-click self invitation: the server always assigns "Fotograf" to the
    // studio party (#508), so no role picker is involved here.
    const handleAddSelfSigner = async () => {
        if (!editingContract || isAddingSelfSigner) return;
        setIsAddingSelfSigner(true);
        setSelfSignerError(null);
        try {
            const result = await addSelfContractSigner(editingContract.id);
            setSignerSignLink(result.sign_link);
            setLastSignerDelivery(result.delivery ?? 'email');
            setLastSignerMailSent(false);
            const fresh = await fetchContract(editingContract.id);
            setEditingContract(fresh);
            await mutateList();
            showToast('success', t`Du wurdest als Unterzeichner hinzugefügt.`);
        } catch (err: unknown) {
            setSelfSignerError(err instanceof Error ? err.message : t`Fehler beim Hinzufügen als Unterzeichner.`);
        }
        setIsAddingSelfSigner(false);
    };

    const handleShowSignerLink = async (signer: ContractSigner) => {
        if (!editingContract || loadingSignerLinkId !== null) return;
        setLoadingSignerLinkId(signer.id);
        setSignerLinkError(null);
        setSignerLinkPanel(null);
        try {
            const result = await getContractSignerLink(editingContract.id, signer.id);
            setSignerLinkPanel({signerName: signer.name, link: result.sign_link});
        } catch (err: unknown) {
            setSignerLinkPanel(null);
            setSignerLinkError(err instanceof Error ? err.message : t`Fehler beim Laden des Links.`);
        }
        setLoadingSignerLinkId(null);
    };

    const handleCopyPersonalLink = async () => {
        if (!signerLinkPanel) return;
        try {
            await navigator.clipboard.writeText(signerLinkPanel.link);
            showToast('success', t`Link wurde kopiert.`);
        } catch {
            showToast('error', t`Konnte Link nicht kopieren.`);
        }
    };

    // Lingui messages may only interpolate plain variables, not member
    // expressions, so the values are extracted first.
    const signerLinkButtonLabel = (name: string) => t`Link anzeigen für ${name}`;
    const signerLinkPanelSignerName = signerLinkPanel?.signerName ?? '';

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

    // An edit of an active contract is only possible while not every party has
    // signed. A content change discards existing signatures and opens a
    // 48-hour re-sign window (backend ContractContentInvalidationService), so
    // the editor warns before that happens.
    const contractSigners = editingContract?.signers ?? [];
    const signedSignerCount = contractSigners.filter(signer => signer.status === 'signed').length;
    // Finality mirrors the server (#509): every party signed AND at least one
    // customer party exists. The creator's publish signature alone never
    // finalizes a contract, so adding the customer stays possible.
    const allSignersSigned = editingContract?.is_fully_signed === true;
    const showContractEditInvalidationWarning = editingContract?.status === 'active'
        && signedSignerCount > 0
        && !allSignersSigned;
    const showContractFinalHint = editingContract?.status === 'active' && allSignersSigned;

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
            {/* #531: creation and editing live on their own page, not above the overview. */}
            <div className="flex items-center justify-between gap-4 flex-wrap">
                <div className="flex items-center gap-3">
                    <Link to="/admin-contracts" className="btn btn-ghost btn-sm min-h-11" data-testid="back-to-overview">
                        <span className="iconify mdi--arrow-left" aria-hidden="true"></span>
                        <Trans>Übersicht</Trans>
                    </Link>
                    <h1 className="text-2xl font-bold flex items-center gap-2">
                        <span className="iconify mdi--file-sign text-primary"></span>
                        {isNew ? <Trans>Neuen Vertrag erstellen</Trans> : <Trans>Vertrag bearbeiten</Trans>}
                    </h1>
                </div>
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

            {/* Form */}
            {(isNew || editingContract !== null) && (
                <div className="space-y-6">
                    {/* Header: contract title for the overview (#531) */}
                    <div className="bg-base-100 p-6 rounded-box border border-base-300 shadow-sm space-y-4">
                        <div className="form-control max-w-md">
                            <label className="label py-1" htmlFor="contract-title">
                                <span className="label-text text-sm font-bold"><Trans>Vertragstitel</Trans></span>
                            </label>
                            <input id="contract-title"
                                   type="text"
                                   data-testid="contract-title-input"
                                   value={contractTitle}
                                   onChange={event => setContractTitle(event.target.value)}
                                   placeholder={t`z. B. Herbstshooting 2026`}
                                   className="input input-bordered input-sm"/>
                            <p className="text-xs opacity-60 mt-1">
                                <Trans>Optional. Wird in der Vertragsübersicht angezeigt; ohne Titel dient die Vertragsnummer als Bezeichnung.</Trans>
                            </p>
                        </div>
                        {!isNew && (
                            <p className="text-sm opacity-60">
                                {statusBadge(editingContract?.status || 'draft')}
                                {editingContract?.contract_number && (
                                    <span className="ml-3 font-mono">{editingContract.contract_number}</span>
                                )}
                                {editingContract?.created_at && (
                                    <span className="ml-3"><Trans>Erstellt:</Trans> {new Date(editingContract.created_at).toLocaleDateString('de-DE')}</span>
                                )}
                            </p>
                        )}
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

                    {/* Invoice recipient (#510): derived from the first customer party, read-only. */}
                    {!isNew && editingContract && (
                        <div className="bg-base-100 p-6 rounded-box border border-base-300 shadow-sm"
                             data-testid="contract-billing-recipient">
                            <h2 className="font-bold text-xl mb-4"><Trans>Rechnungsempfänger</Trans></h2>
                            {billingRecipient ? (
                                <div className="space-y-2 text-sm">
                                    <p className="font-bold" data-testid="billing-recipient-name">
                                        {billingRecipient.name || t`Unbekannt`}
                                    </p>
                                    {billingRecipient.email ? (
                                        <p className="opacity-70" data-testid="billing-recipient-email">{billingRecipient.email}</p>
                                    ) : (
                                        <p role="alert" data-testid="billing-recipient-missing-email" className="text-warning">
                                            <Trans>Diese Kundenpartei hat keine E-Mail-Adresse. Die Rechnung entsteht ohne E-Mail-Empfänger; der Fotograf wird nie als Rechnungsempfänger eingesetzt.</Trans>
                                        </p>
                                    )}
                                    {billingRecipient.customer_id == null && (
                                        <p role="alert" data-testid="billing-recipient-no-crm" className="text-warning">
                                            <Trans>Diese Kundenpartei ist nicht mit einem CRM-Kunden verknüpft. Firma und Adresse können daher fehlen.</Trans>
                                        </p>
                                    )}
                                    {customerPartyCount > 1 && (
                                        <p className="text-xs opacity-60" data-testid="billing-recipient-multiple">
                                            <Trans>Mehrere Kundenparteien: Rechnungsempfänger ist die zuerst angelegte Partei.</Trans>
                                        </p>
                                    )}
                                    {billingLegacyMatchesRecipient && !legacyBillingIsEmpty && (
                                        <p className="text-xs opacity-60" data-testid="billing-recipient-legacy-address">
                                            <Trans>Gespeicherte Rechnungsadresse:</Trans> {legacyBillingSummary}
                                        </p>
                                    )}
                                    <p className="text-xs opacity-60">
                                        <Trans>Name und E-Mail stammen aus der Kundenpartei, Firma und Adresse aus dem verknüpften CRM-Datensatz, sofern vorhanden. Übernommen wird beim Abschluss.</Trans>
                                    </p>
                                </div>
                            ) : legacyBillingIsEmpty ? (
                                <div role="alert" data-testid="billing-recipient-missing" className="alert alert-warning">
                                    <span className="iconify mdi--alert-circle text-xl" aria-hidden="true"></span>
                                    <span><Trans>Kein Rechnungsempfänger: Füge dem Vertrag zuerst eine Kundenpartei als Unterzeichner hinzu. Der Fotograf wird nie fakturiert.</Trans></span>
                                </div>
                            ) : (
                                <div className="space-y-1 text-sm" data-testid="billing-recipient-legacy">
                                    <p className="font-bold"><Trans>Legacy-Rechnungsdaten</Trans></p>
                                    <p className="opacity-70" data-testid="billing-recipient-legacy-summary">{legacyBillingSummary}</p>
                                    <p className="text-xs opacity-60">
                                        <Trans>Ohne Kundenpartei bleiben diese bestehenden Rechnungsdaten maßgeblich, sofern sie nicht den Fotografen nennen.</Trans>
                                    </p>
                                </div>
                            )}
                        </div>
                    )}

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
                            <Trans>Erforderlich, bevor du den Vertrag zur Unterschrift öffnest: Unterzeichner sehen diesen Text als Vertragsinhalt. Ohne Vertragstext kann der Vertrag nicht zur Unterschrift geöffnet werden.</Trans>
                        </p>
                        {!hasTermsText && (
                            <p className="text-sm text-warning mb-3" role="status" data-testid="contract-terms-missing-hint">
                                <Trans>Noch kein Vertragstext hinterlegt.</Trans>
                            </p>
                        )}
                        <WysiwygEditor value={termsHtml} onChange={setTermsHtml}/>
                    </div>

                    {/* Group link for parties that have not been added yet */}
                    {joinLink && (
                        <div className="bg-base-100 p-6 rounded-box border border-success/30 shadow-sm">
                            <h2 className="font-bold text-xl mb-2 flex items-center gap-2 text-success">
                                <span className="iconify mdi--link-variant"></span>
                                <Trans>Gruppen-Link</Trans>
                            </h2>
                            <p className="text-sm opacity-70 mb-3">
                                <Trans>Für weitere, noch nicht angelegte Parteien (Gruppe):</Trans>
                            </p>
                            <div className="join w-full">
                                <input type="text" readOnly value={joinLink} aria-label={t`Gruppen-Link`}
                                       className="input input-bordered join-item w-full font-mono text-sm"/>
                                <button onClick={handleCopyLink} aria-label={t`Gruppen-Link kopieren`} className="btn btn-primary join-item min-h-11">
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
                                        <th scope="col"><Trans>Name</Trans></th>
                                        <th scope="col"><Trans>E-Mail</Trans></th>
                                        <th scope="col"><Trans>Status</Trans></th>
                                        <th scope="col"><Trans>Ausweis</Trans></th>
                                        <th scope="col"><Trans>Wiederunterschrift bis</Trans></th>
                                        <th scope="col"><Trans>Unterschrieben am</Trans></th>
                                        {canInvalidateIdentity && <th scope="col" className="sticky right-0 bg-base-100"><Trans>Aktion</Trans></th>}
                                    </tr>
                                    </thead>
                                    <tbody>
                                    {editingContract.signers.map(s => {
                                        const delivery = signerDeliveryLabel(s);
                                        const signerName = s.name;
                                        return (
                                        <tr key={s.id}>
                                            <td className="font-medium">{s.name}</td>
                                            <td className="text-sm opacity-70">
                                                <div className="flex flex-wrap items-center gap-2">
                                                    <span>{s.email ?? t`Keine E-Mail-Adresse`}</span>
                                                    <span data-testid={`signer-delivery-${s.id}`}
                                                          className={delivery === 'email' ? 'badge badge-info badge-sm' : 'badge badge-ghost badge-sm'}>
                                                        {delivery === 'email' ? <Trans>E-Mail</Trans> : <Trans>Link</Trans>}
                                                    </span>
                                                </div>
                                            </td>
                                            <td>{s.status === 'signed' ? <span className="badge badge-success badge-sm"><Trans>Unterschrieben</Trans></span> : s.status === 'joined' ? <span className="badge badge-info badge-sm"><Trans>Beigetreten</Trans></span> : <span className="badge badge-ghost badge-sm"><Trans>Eingeladen</Trans></span>}</td>
                                            <td className="text-xs">
                                                {s.identity_document_valid === true
                                                    ? <span data-testid="identity-status" className="badge badge-success badge-sm"><Trans>Gültig</Trans></span>
                                                    : s.identity_document_invalidated_at
                                                        ? <span data-testid="identity-status" className="badge badge-error badge-sm"><Trans>Für ungültig erklärt</Trans></span>
                                                        : <span data-testid="identity-status" className="badge badge-ghost badge-sm"><Trans>Kein gültiger Nachweis</Trans></span>}
                                            </td>
                                            <td className="text-xs opacity-60">
                                                {(s.identity_document_invalidated_at || s.content_resign_pending) && editingContract.resign_deadline_at
                                                    ? new Date(editingContract.resign_deadline_at).toLocaleString('de-DE')
                                                    : '—'}
                                            </td>
                                            <td className="text-xs opacity-60">{s.signed_at ? new Date(s.signed_at).toLocaleDateString('de-DE') : '—'}</td>
                                            {canInvalidateIdentity && (
                                                <td className="sticky right-0 bg-base-100" data-testid="signer-action-cell">
                                                    <div className="flex flex-col items-start gap-2">
                                                        <ContractIdentityInvalidationDialog
                                                            contractId={editingContract.id}
                                                            signer={s}
                                                            onInvalidated={handleSignerIdentityChanged}
                                                        />
                                                        <ContractIdentityCustomerSave
                                                            contractId={editingContract.id}
                                                            signer={s}
                                                            onSaved={handleSignerIdentityChanged}
                                                        />
                                                        {editingContract.type === 'contract' && s.status !== 'signed' && (
                                                            <button type="button"
                                                                    data-testid={`signer-link-${s.id}`}
                                                                    aria-label={signerLinkButtonLabel(s.name)}
                                                                    className="btn btn-outline btn-sm min-h-11"
                                                                    disabled={loadingSignerLinkId !== null}
                                                                    onClick={() => void handleShowSignerLink(s)}>
                                                                {loadingSignerLinkId === s.id
                                                                    ? <span className="loading loading-spinner loading-xs" aria-hidden="true"></span>
                                                                    : <span className="iconify mdi--link-variant" aria-hidden="true"></span>}
                                                                <Trans>Link anzeigen</Trans>
                                                            </button>
                                                        )}
                                                        {canResendInvitation(editingContract, s) && (
                                                            <button type="button"
                                                                    data-testid={`signer-resend-${s.id}`}
                                                                    aria-label={t`Erneut senden an ${signerName}`}
                                                                    className="btn btn-outline btn-sm min-h-11"
                                                                    disabled={resendingId !== null}
                                                                    onClick={() => void handleResendInvitation(s.name, s.id)}>
                                                                <span className="iconify mdi--email-send" aria-hidden="true"></span>
                                                                <Trans>Erneut senden</Trans>
                                                            </button>
                                                        )}
                                                    </div>
                                                </td>
                                            )}
                                        </tr>
                                        );
                                    })}
                                    </tbody>
                                </table>
                            </div>
                            {/* VT-16: the identity status/deadline columns scroll
                                horizontally on phones, so say so like the main list. */}
                            <p className="md:hidden text-xs opacity-60 mt-1"><Trans>Seitlich wischen für weitere Spalten.</Trans></p>
                            {signerLinkError && (
                                <div role="alert" data-testid="signer-link-error" className="alert alert-error mt-3">
                                    <span>{signerLinkError}</span>
                                </div>
                            )}
                            {signerLinkPanel && (
                                <div data-testid="signer-personal-link-panel" role="status" className="mt-3 rounded-box bg-base-200 p-3">
                                    <p className="text-sm font-bold mb-2">{t`Persönlicher Link für ${signerLinkPanelSignerName}`}</p>
                                    <div className="join w-full">
                                        <input type="text" readOnly value={signerLinkPanel.link}
                                               aria-label={t`Persönlicher Unterschrifts-Link`}
                                               data-testid="signer-personal-link"
                                               className="input input-bordered join-item w-full font-mono text-sm"/>
                                        <button type="button" onClick={() => void handleCopyPersonalLink()}
                                                aria-label={t`Persönlichen Link kopieren`}
                                                className="btn btn-primary join-item min-h-11">
                                            <span className="iconify mdi--clipboard-text" aria-hidden="true"></span>
                                            <Trans>Kopieren</Trans>
                                        </button>
                                    </div>
                                </div>
                            )}
                        </div>
                    )}

                    {/* Add a signer from a customer profile (existing contracts only) */}
                    {!isNew && editingContract
                        && editingContract.type === 'contract'
                        && (editingContract.status === 'draft' || editingContract.status === 'active')
                        && !allSignersSigned && (
                        <div className="bg-base-100 p-6 rounded-box border border-base-300 shadow-sm" data-testid="add-signer-card">
                            <h2 className="font-bold text-xl mb-2"><Trans>Unterzeichner hinzufügen</Trans></h2>
                            <p className="text-sm opacity-60 mb-3">
                                <Trans>Wähle einen Kunden für die Einladung. Die Rolle vergibt das Portal als „Kunde“. Der Unterschrifts-Link wird angezeigt und kann manuell weitergegeben werden.</Trans>
                            </p>
                            {signerCustomer ? (
                                <div data-testid="signer-customer" className="flex items-center justify-between gap-3 rounded-box bg-base-200 p-3">
                                    <div>
                                        <p className="font-bold text-sm">{signerCustomer.name || signerCustomer.company || t`Unbekannt`}</p>
                                        <p className="text-xs opacity-70">{[signerCustomer.company, signerCustomer.email].filter(Boolean).join(' • ')}</p>
                                    </div>
                                    <button type="button" data-testid="signer-customer-clear"
                                            className="btn btn-ghost btn-sm min-h-11"
                                            onClick={() => {
                                                setSignerCustomer(null);
                                                setSignerEmail('');
                                                setSignerDeliveryChoice(null);
                                            }}>
                                        <Trans>Entfernen</Trans>
                                    </button>
                                </div>
                            ) : (
                                <div className="form-control" data-testid="signer-customer-search">
                                    <AutocompleteInput<Customer>
                                        id="signer-customer-search"
                                        label={t`Kunde für Unterzeichner suchen`}
                                        value={signerCustomerQuery}
                                        onChange={setSignerCustomerQuery}
                                        endpoint="/api/management/customers?q="
                                        mapResponse={(data) => data.map(c => ({
                                            id: c.id,
                                            title: c.name || c.company || t`Unbekannt`,
                                            subtitle: [c.company, c.email].filter(Boolean).join(' • '),
                                            raw: c,
                                        }))}
                                        onSelect={(c) => {
                                            setSignerCustomerQuery('');
                                            setSignerCustomer(c);
                                            // Prefill only: the address stays editable and
                                            // the delivery default follows the field.
                                            setSignerEmail(c.email ?? '');
                                        }}
                                    />
                                </div>
                            )}
                            <div className="form-control mt-3">
                                <label className="label py-1" htmlFor="signer-email">
                                    <span className="label-text text-sm font-bold"><Trans>E-Mail-Adresse</Trans></span>
                                </label>
                                <input id="signer-email"
                                       type="email"
                                       data-testid="signer-email"
                                       value={signerEmail}
                                       onChange={event => setSignerEmail(event.target.value)}
                                       className="input input-bordered input-sm"/>
                                <p className="text-xs opacity-60 mt-1">
                                    <Trans>Optional. Bei „Link anzeigen“ erhält diese Partei keine Vertrags-E-Mails, sondern ausschließlich den persönlichen Link.</Trans>
                                </p>
                            </div>
                            <div className="form-control mt-3">
                                <span className="label py-1"><span className="label-text text-sm font-bold"><Trans>Zustellung</Trans></span></span>
                                <div className="flex flex-wrap gap-4">
                                    <label className="label cursor-pointer justify-start gap-2 p-0">
                                        <input type="radio"
                                               name="signer-delivery"
                                               data-testid="signer-delivery-email"
                                               checked={effectiveSignerDelivery === 'email'}
                                               onChange={() => setSignerDeliveryChoice('email')}
                                               className="radio radio-primary radio-sm"/>
                                        <span className="label-text"><Trans>E-Mail senden</Trans></span>
                                    </label>
                                    <label className="label cursor-pointer justify-start gap-2 p-0">
                                        <input type="radio"
                                               name="signer-delivery"
                                               data-testid="signer-delivery-link"
                                               checked={effectiveSignerDelivery === 'link'}
                                               onChange={() => setSignerDeliveryChoice('link')}
                                               className="radio radio-primary radio-sm"/>
                                        <span className="label-text"><Trans>Link anzeigen</Trans></span>
                                    </label>
                                </div>
                                {signerEmailMissing && (
                                    <p className="text-xs text-error mt-1" data-testid="signer-email-required">
                                        <Trans>Für die E-Mail-Zustellung ist eine E-Mail-Adresse erforderlich.</Trans>
                                    </p>
                                )}
                            </div>
                            <button type="button"
                                    data-testid="add-signer-button"
                                    className="btn btn-primary btn-sm min-h-11 mt-4"
                                    disabled={!signerCustomer || isAddingSigner || signerEmailMissing}
                                    onClick={() => void handleAddSigner()}>
                                {isAddingSigner
                                    ? <span className="loading loading-spinner loading-xs"></span>
                                    : <span className="iconify mdi--account-plus"></span>}
                                <Trans>Unterzeichner hinzufügen</Trans>
                            </button>
                            <div className="mt-4 border-t border-base-300 pt-4">
                                <button type="button"
                                        data-testid="add-self-signer-button"
                                        className="btn btn-outline btn-primary btn-sm min-h-11"
                                        disabled={isAddingSelfSigner}
                                        onClick={() => void handleAddSelfSigner()}>
                                    {isAddingSelfSigner
                                        ? <span className="loading loading-spinner loading-xs" aria-hidden="true"></span>
                                        : <span className="iconify mdi--account-plus" aria-hidden="true"></span>}
                                    <Trans>Mich als Unterzeichner hinzufügen</Trans>
                                </button>
                                <p className="text-xs opacity-60 mt-2">
                                    <Trans>Die Rolle wird automatisch als Fotograf vergeben.</Trans>
                                </p>
                                {selfSignerError && (
                                    <div role="alert" data-testid="add-self-signer-error" className="alert alert-error mt-2">
                                        <span>{selfSignerError}</span>
                                    </div>
                                )}
                            </div>
                            {signerSignLink && (
                                <div className="mt-4">
                                    <p className="text-sm font-bold mb-2"><Trans>Unterschrifts-Link</Trans></p>
                                    <div className="join w-full">
                                        <input type="text" readOnly value={signerSignLink} aria-label={t`Unterschrifts-Link`}
                                               data-testid="signer-sign-link"
                                               className="input input-bordered join-item w-full font-mono text-sm"/>
                                        <button type="button" onClick={() => void handleCopySignLink()} aria-label={t`Unterschrifts-Link kopieren`} className="btn btn-primary join-item min-h-11">
                                            <span className="iconify mdi--clipboard-text"></span> <Trans>Kopieren</Trans>
                                        </button>
                                    </div>
                                    <p className="text-xs opacity-60 mt-2">
                                        {lastSignerDelivery === 'email'
                                            ? lastSignerMailSent
                                                ? <Trans>Die Einladung wurde per E-Mail eingereiht. Der Link bleibt als Kopie sichtbar.</Trans>
                                                : <Trans>Der Vertrag ist noch ein Entwurf: Die Einladung wurde noch nicht per E-Mail versendet. Der Link funktioniert erst, sobald der Vertrag geöffnet ist.</Trans>
                                            : <Trans>Es wird keine E-Mail versendet. Der Link funktioniert erst, sobald die Vertragsperiode aktiv ist.</Trans>}
                                    </p>
                                </div>
                            )}
                        </div>
                    )}

                    {editingContract?.type === 'template' && instances.length > 0 && (
                        <div className="bg-base-100 p-6 rounded-box border border-base-300 shadow-sm">
                            <h2 className="font-bold text-xl mb-4"><Trans>Instanzen</Trans> ({instances.length})</h2>
                            <div className="overflow-x-auto">
                                <table className="table table-sm w-full">
                                    <thead>
                                    <tr>
                                        <th scope="col"><Trans>Unterzeichner</Trans></th>
                                        <th scope="col"><Trans>E-Mail</Trans></th>
                                        <th scope="col"><Trans>Status</Trans></th>
                                        <th scope="col"><Trans>Erstellt am</Trans></th>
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
                    <div className="pt-4 pb-20 space-y-3">
                        {showContractEditInvalidationWarning && (
                            <div role="status" data-testid="contract-edit-invalidation-warning" className="alert alert-warning">
                                <span className="iconify mdi--alert-circle text-xl" aria-hidden="true"></span>
                                <span>
                                    <Trans>Dieser Vertrag hat bereits Unterschriften. Beim Speichern werden diese ungültig und alle Parteien müssen die neue Fassung erneut unterschreiben.</Trans>
                                </span>
                            </div>
                        )}
                        {showContractFinalHint && (
                            <p data-testid="contract-final-hint" className="text-sm font-bold text-warning">
                                <Trans>Alle Parteien haben unterschrieben – der Vertrag ist endgültig.</Trans>
                            </p>
                        )}
                        <div className="form-actions">
                            {(editingContract?.status ?? 'draft') === 'draft' && (
                                <>
                                    <button onClick={handleSave} disabled={isSaving}
                                            className="btn btn-primary shadow-xl">
                                        {isSaving ? <span className="loading loading-spinner"></span> : <span className="iconify mdi--content-save"></span>}
                                        {isNew ? <Trans>Vertrag erstellen</Trans> : <Trans>Entwurf speichern</Trans>}
                                    </button>
                                    {contractType === 'contract' && (
                                        <button type="button" onClick={() => void handlePreview()} disabled={isSaving}
                                                className="btn btn-outline shadow-xl" data-testid="contract-preview">
                                            <span className="iconify mdi--eye-outline" aria-hidden="true"></span>
                                            <Trans>Vorschau</Trans>
                                        </button>
                                    )}
                                    {!isNew && (
                                        <button onClick={handleOpen} disabled={isSaving}
                                                className="btn btn-success shadow-xl">
                                            <span className="iconify mdi--play-circle"></span>
                                            <Trans>Vertrag jetzt unterzeichnen</Trans>
                                        </button>
                                    )}
                                    {editingContract && (
                                        <ContractPdfPreviewButton onClick={() => void handlePreviewContract()} disabled={isPreviewingContract} />
                                    )}
                                </>
                            )}
                            {editingContract?.status === 'active' && (
                                <>
                                    <button onClick={handleSave} disabled={isSaving || allSignersSigned}
                                            className="btn btn-primary shadow-xl">
                                        {isSaving ? <span className="loading loading-spinner"></span> : <span className="iconify mdi--content-save"></span>}
                                        <Trans>Änderungen speichern</Trans>
                                    </button>
                                    <button onClick={handleClose} disabled={isSaving || !canCloseContract}
                                            className="btn btn-warning shadow-xl">
                                        <span className="iconify mdi--stop-circle"></span>
                                        <Trans>Vertrag schließen</Trans>
                                    </button>
                                    <ContractPdfPreviewButton onClick={() => void handlePreviewContract()} disabled={isPreviewingContract} />
                                </>
                            )}
                            {editingContract?.status === 'closed' && (
                                <div className="flex flex-wrap items-center gap-3">
                                    <p className="text-sm opacity-50 italic"><Trans>Dieser Vertrag ist geschlossen und kann nicht mehr bearbeitet werden.</Trans></p>
                                    <Link to={`/admin-contracts/view/${editingContract.id}`}
                                          className="btn btn-outline min-h-11" data-testid="contract-view-link">
                                        <span className="iconify mdi--eye-outline" aria-hidden="true"></span>
                                        <Trans>Vertrag ansehen</Trans>
                                    </Link>
                                    <button type="button" onClick={() => void handleDownloadContract()}
                                            disabled={isDownloadingContract}
                                            className="btn btn-primary min-h-11"
                                            data-testid="contract-download">
                                        {isDownloadingContract
                                            ? <span className="loading loading-spinner"></span>
                                            : <span className="iconify mdi--download" aria-hidden="true"></span>}
                                        <Trans>Vertrag herunterladen</Trans>
                                    </button>
                                    <ContractPdfPreviewButton onClick={() => void handlePreviewContract()} disabled={isPreviewingContract} />
                                    {canReopenContract(editingContract) && (
                                        <button type="button" onClick={() => void handleReopen()} disabled={isSaving}
                                                className="btn btn-warning min-h-11" data-testid="contract-reopen-button">
                                            <span className="iconify mdi--reload" aria-hidden="true"></span>
                                            <Trans>Vertrag wieder öffnen</Trans>
                                        </button>
                                    )}
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
