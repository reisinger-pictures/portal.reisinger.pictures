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

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

const errorReason = (info: unknown): string | null =>
    isRecord(info) && typeof info.reason === 'string' ? info.reason : null;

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

/**
 * Staff-only "Kunde speichern" action on a signer card (#522): stores the
 * already verified identity document on a CRM customer so a returning
 * customer does not upload it again. Only a verified document is offered; the
 * server re-checks that and the brand boundary authoritatively.
 */
export default function ContractIdentityCustomerSave({contractId, signer, onSaved}: Props) {
    const [saveCustomer, setSaveCustomer] = useState(false);
    const [email, setEmail] = useState(signer.email ?? '');
    const [needsConfirmation, setNeedsConfirmation] = useState(false);
    const [confirmWithoutEmail, setConfirmWithoutEmail] = useState(false);
    const [duplicates, setDuplicates] = useState<DuplicateCustomer[]>([]);
    const [error, setError] = useState('');
    const [result, setResult] = useState<ContractSignerCustomerSaveResult | null>(null);
    const [isSaving, setIsSaving] = useState(false);

    const hasVerifiedDocument = signer.identity_document_status === 'verified'
        && signer.identity_document_invalidated_at == null;

    if (!hasVerifiedDocument) {
        return null;
    }

    const emailFieldId = `customer-save-email-${signer.id}`;
    const trimmedEmail = email.trim();

    const handleSave = async (confirm: boolean) => {
        setIsSaving(true);
        setError('');
        try {
            const saved = await saveContractSignerCustomer(contractId, signer.id, {
                save: true,
                name: signer.name,
                email: trimmedEmail === '' ? null : trimmedEmail,
                confirm_create_without_email: confirm,
            });
            setResult(saved);
            setNeedsConfirmation(false);
            setConfirmWithoutEmail(false);
            setDuplicates([]);
            await onSaved();
        } catch (err: unknown) {
            const info = err instanceof Error ? (err as ApiError).info : undefined;
            if (errorReason(info) === 'confirmation_required') {
                setNeedsConfirmation(true);
                setDuplicates(duplicateCustomers(info));
            }
            setError(err instanceof Error ? err.message : t`Der Kunde konnte nicht gespeichert werden.`);
        } finally {
            setIsSaving(false);
        }
    };

    const savedName = result?.customer.name || result?.customer.company || t`Unbekannt`;
    const submitDisabled = isSaving || (needsConfirmation && !confirmWithoutEmail);

    return (
        <div className="w-full" data-testid="customer-save-panel">
            {result ? (
                <div role="status" data-testid="customer-save-success"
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
                            <p data-testid="customer-save-duplicate-warning" className="text-warning mt-1">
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
                                data-testid="customer-save-email"
                                className="input input-bordered input-sm w-full"
                                value={email}
                                onChange={event => {
                                    setEmail(event.target.value);
                                    setError('');
                                    setNeedsConfirmation(false);
                                    setConfirmWithoutEmail(false);
                                    setDuplicates([]);
                                }}
                            />
                            <p className="text-xs opacity-60">
                                <Trans>Mit E-Mail-Adresse wird ein bestehender Kunde im Brand des Vertrags eindeutig zugeordnet. Ohne E-Mail-Adresse wird bewusst ein neuer Kunde angelegt.</Trans>
                            </p>

                            {needsConfirmation && (
                                <div role="alert" data-testid="customer-save-duplicates"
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
                                                data-testid="customer-save-confirm"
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

                            {error && (
                                <div role="alert" data-testid="customer-save-error" className="alert alert-error alert-soft text-xs">
                                    {error}
                                </div>
                            )}

                            <button
                                type="button"
                                data-testid="customer-save-submit"
                                className="btn btn-primary btn-sm min-h-11"
                                disabled={submitDisabled}
                                onClick={() => void handleSave(confirmWithoutEmail)}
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
                <p data-testid="customer-save-linked" className="text-xs opacity-60 mt-1">
                    <Trans>Mit CRM-Kunde verknüpft.</Trans>
                </p>
            )}
        </div>
    );
}
