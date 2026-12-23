import {t} from '@lingui/core/macro';
import {Trans} from '@lingui/react/macro';
import {useState} from 'react';
import type {ApiError} from '../../api';
import {
    saveContractSignerCustomer,
    type ContractSigner,
    type ContractSignerCustomerSaveResult,
} from '../../logic/useContractManagement';

interface Props {
    contractId: string;
    signer: ContractSigner;
    /** Refresh the contract after a successful save (server stays authoritative). */
    onSaved: () => Promise<void>;
}

interface DuplicateCustomer {
    id: string;
    name: string | null;
    email: string | null;
}

interface ExistingDocument {
    sha256: string | null;
    uploadedAt: string | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

const errorReason = (info: unknown): string | null =>
    isRecord(info) && typeof info.reason === 'string' ? info.reason : null;

const confirmationKind = (info: unknown): string | null =>
    isRecord(info) && typeof info.confirmation === 'string' ? info.confirmation : null;

const duplicateCustomers = (info: unknown): DuplicateCustomer[] => {
    if (!isRecord(info) || !Array.isArray(info.duplicates)) return [];
    return info.duplicates.flatMap((entry: unknown) => {
        if (!isRecord(entry) || typeof entry.id !== 'string') return [];
        return [{
            id: entry.id,
            name: typeof entry.name === 'string' ? entry.name : null,
            email: typeof entry.email === 'string' ? entry.email : null,
        }];
    });
};

const existingDocument = (info: unknown): ExistingDocument | null => {
    if (!isRecord(info) || !isRecord(info.existing_document)) return null;
    const document = info.existing_document;
    return {
        sha256: typeof document.sha256 === 'string' ? document.sha256 : null,
        uploadedAt: typeof document.uploaded_at === 'string' ? document.uploaded_at : null,
    };
};

/**
 * Staff-only "Kunde speichern" action on a signer card (#522): stores the
 * already verified identity document on a CRM customer so a returning
 * customer does not upload it again. Only a verified document of a customer
 * party is offered; the server re-checks that, the signer e-mail match, the
 * brand boundary and the replacement confirmation authoritatively.
 */
export default function ContractIdentityCustomerSave({contractId, signer, onSaved}: Props) {
    const [saveCustomer, setSaveCustomer] = useState(false);
    const [email, setEmail] = useState(signer.email ?? '');
    const [needsConfirmation, setNeedsConfirmation] = useState(false);
    const [confirmWithoutEmail, setConfirmWithoutEmail] = useState(false);
    const [duplicates, setDuplicates] = useState<DuplicateCustomer[]>([]);
    const [replacement, setReplacement] = useState<ExistingDocument | null>(null);
    const [replaceConfirmed, setReplaceConfirmed] = useState(false);
    const [error, setError] = useState('');
    const [result, setResult] = useState<ContractSignerCustomerSaveResult | null>(null);
    const [isSaving, setIsSaving] = useState(false);

    // The studio party has its own account; it is never a CRM customer here.
    if (signer.party_kind === 'photographer') {
        return null;
    }

    const hasVerifiedDocument = signer.identity_document_status === 'verified'
        && signer.identity_document_invalidated_at == null;

    if (!hasVerifiedDocument) {
        return null;
    }

    const emailFieldId = `customer-save-email-${signer.id}`;
    const trimmedEmail = email.trim();

    const resetConfirmations = () => {
        setNeedsConfirmation(false);
        setConfirmWithoutEmail(false);
        setDuplicates([]);
        setReplacement(null);
        setReplaceConfirmed(false);
    };

    const handleSave = async (confirm: boolean, replace: boolean) => {
        setIsSaving(true);
        setError('');
        try {
            const saved = await saveContractSignerCustomer(contractId, signer.id, {
                save: true,
                name: signer.name,
                email: trimmedEmail === '' ? null : trimmedEmail,
                confirm_create_without_email: confirm,
                replace_identity_document: replace,
            });
            setResult(saved);
            resetConfirmations();
            await onSaved();
        } catch (err: unknown) {
            const info = err instanceof Error ? (err as ApiError).info : undefined;
            const kind = confirmationKind(info);
            if (kind === 'replace_identity_document') {
                setReplacement(existingDocument(info));
                setReplaceConfirmed(false);
                setNeedsConfirmation(false);
                setDuplicates([]);
            } else if (errorReason(info) === 'confirmation_required') {
                setNeedsConfirmation(true);
                setDuplicates(duplicateCustomers(info));
                setReplacement(null);
                setReplaceConfirmed(false);
            }
            setError(err instanceof Error ? err.message : t`Der Kunde konnte nicht gespeichert werden.`);
        } finally {
            setIsSaving(false);
        }
    };

    const savedName = result?.customer.name || result?.customer.company || t`Unbekannt`;
    const submitDisabled = isSaving
        || (needsConfirmation && !confirmWithoutEmail)
        || (replacement !== null && !replaceConfirmed);

    return (
        <div className="w-full" data-testid={`customer-save-panel-${signer.id}`}>
            {result ? (
                <div role="status" data-testid={`customer-save-success-${signer.id}`}
                     className="alert alert-success alert-soft text-xs items-start">
                    <span className="iconify mdi--check-circle" aria-hidden="true"></span>
                    <div>
                        <p><Trans>Ausweis beim Kunden gespeichert: {savedName}</Trans></p>
                        <p className="opacity-70">
                            {result.created
                                ? <Trans>Neuer Kunde angelegt.</Trans>
                                : <Trans>Bestehender Kunde verwendet.</Trans>}
                        </p>
                        {result.duplicate_warning && (
                            <p data-testid={`customer-save-duplicate-warning-${signer.id}`}
                               className="text-warning mt-1">
                                {result.duplicate_warning}
                            </p>
                        )}
                    </div>
                </div>
            ) : (
                <>
                    <label className="label cursor-pointer justify-start gap-2">
                        <input
                            type="checkbox"
                            data-testid={`customer-save-checkbox-${signer.id}`}
                            className="checkbox checkbox-primary checkbox-sm"
                            checked={saveCustomer}
                            onChange={event => {
                                setSaveCustomer(event.target.checked);
                                setError('');
                            }}
                        />
                        <span className="label-text text-xs"><Trans>Kunde speichern</Trans></span>
                    </label>

                    {saveCustomer && (
                        <div className="mt-2 space-y-2">
                            <label className="label py-1" htmlFor={emailFieldId}>
                                <span className="label-text text-xs font-bold"><Trans>E-Mail-Adresse des Kunden</Trans></span>
                            </label>
                            <input
                                id={emailFieldId}
                                type="email"
                                data-testid={`customer-save-email-${signer.id}`}
                                className="input input-bordered input-sm w-full"
                                value={email}
                                onChange={event => {
                                    setEmail(event.target.value);
                                    setError('');
                                    resetConfirmations();
                                }}
                            />
                            <p className="text-xs opacity-60">
                                <Trans>Die E-Mail-Adresse muss der des Unterzeichners entsprechen; darüber wird ein bestehender Kunde im Brand des Vertrags zugeordnet. Ohne E-Mail-Adresse wird bewusst ein neuer Kunde angelegt.</Trans>
                            </p>

                            {needsConfirmation && (
                                <div role="alert" data-testid={`customer-save-duplicates-${signer.id}`}
                                     className="alert alert-warning alert-soft text-xs items-start">
                                    <span className="iconify mdi--alert-circle" aria-hidden="true"></span>
                                    <div>
                                        <p><Trans>Ohne E-Mail-Adresse wird kein bestehender Kunde automatisch zugeordnet.</Trans></p>
                                        {duplicates.length > 0 && (
                                            <>
                                                <p className="font-bold mt-1"><Trans>Kunden mit demselben Namen:</Trans></p>
                                                <ul className="list-disc list-inside">
                                                    {duplicates.map(duplicate => (
                                                        <li key={duplicate.id}>
                                                            {duplicate.name || t`Unbekannt`}
                                                            {duplicate.email ? ` (${duplicate.email})` : ''}
                                                        </li>
                                                    ))}
                                                </ul>
                                            </>
                                        )}
                                        <label className="label cursor-pointer justify-start gap-2 mt-1">
                                            <input
                                                type="checkbox"
                                                data-testid={`customer-save-confirm-${signer.id}`}
                                                className="checkbox checkbox-warning checkbox-sm"
                                                checked={confirmWithoutEmail}
                                                onChange={event => setConfirmWithoutEmail(event.target.checked)}
                                            />
                                            <span className="label-text text-xs">
                                                <Trans>Ja, ohne E-Mail-Adresse einen neuen Kunden anlegen</Trans>
                                            </span>
                                        </label>
                                    </div>
                                </div>
                            )}

                            {replacement && (
                                <div role="alert" data-testid={`customer-save-replace-${signer.id}`}
                                     className="alert alert-warning alert-soft text-xs items-start">
                                    <span className="iconify mdi--alert-circle" aria-hidden="true"></span>
                                    <div>
                                        <p><Trans>Für diesen Kunden ist bereits ein Ausweisdokument gespeichert.</Trans></p>
                                        {(replacement.sha256 || replacement.uploadedAt) && (
                                            <p className="opacity-70 break-all">
                                                {replacement.sha256 ? `SHA-256: ${replacement.sha256}` : ''}
                                                {replacement.sha256 && replacement.uploadedAt ? ' · ' : ''}
                                                {replacement.uploadedAt ?? ''}
                                            </p>
                                        )}
                                        <label className="label cursor-pointer justify-start gap-2 mt-1">
                                            <input
                                                type="checkbox"
                                                data-testid={`customer-save-replace-confirm-${signer.id}`}
                                                className="checkbox checkbox-warning checkbox-sm"
                                                checked={replaceConfirmed}
                                                onChange={event => setReplaceConfirmed(event.target.checked)}
                                            />
                                            <span className="label-text text-xs">
                                                <Trans>Ja, das vorhandene Ausweisdokument ersetzen</Trans>
                                            </span>
                                        </label>
                                    </div>
                                </div>
                            )}

                            {error && (
                                <div role="alert" data-testid={`customer-save-error-${signer.id}`}
                                     className="alert alert-error alert-soft text-xs">
                                    {error}
                                </div>
                            )}

                            <button
                                type="button"
                                data-testid={`customer-save-submit-${signer.id}`}
                                className="btn btn-primary btn-sm min-h-11"
                                disabled={submitDisabled}
                                onClick={() => void handleSave(confirmWithoutEmail, replaceConfirmed)}
                            >
                                {isSaving
                                    ? <span className="loading loading-spinner loading-xs" aria-hidden="true"></span>
                                    : <span className="iconify mdi--content-save" aria-hidden="true"></span>}
                                <Trans>Kunde speichern</Trans>
                            </button>
                        </div>
                    )}
                </>
            )}

            {signer.customer_id && !result && (
                <p data-testid={`customer-save-linked-${signer.id}`} className="text-xs opacity-60 mt-1">
                    <Trans>Mit CRM-Kunde verknüpft.</Trans>
                </p>
            )}
        </div>
    );
}
