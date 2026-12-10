import {t} from '@lingui/core/macro';
import {Trans} from '@lingui/react/macro';
import {useId, useState} from 'react';
import ModalShell from '../components/ModalShell';
import type {ContractSigner} from '../../logic/useContractManagement';
import {
    invalidateContractIdentity,
    type IdentityInvalidationReason,
} from '../../logic/useContractManagement';

interface Props {
    contractId: string;
    signer: ContractSigner;
    onInvalidated: () => Promise<void>;
}

/**
 * Staff-only dialog for #345. The server remains authoritative: this component
 * only collects the mandatory reason and shows the verbatim German error.
 *
 * VT-10: the destructive action is only offered where it can succeed — a
 * currently valid (not yet invalidated) identity document. Otherwise an
 * honest explanation replaces the button instead of a guaranteed 422.
 * VT-09: the dialog itself is a `ModalShell`, so focus trap, Escape,
 * autofocus and focus return come from the shared accessibility contract.
 */
export default function ContractIdentityInvalidationDialog({contractId, signer, onInvalidated}: Props) {
    const [open, setOpen] = useState(false);
    const [reasonCode, setReasonCode] = useState('');
    const [reasonText, setReasonText] = useState('');
    const [restart, setRestart] = useState(false);
    const [error, setError] = useState('');
    const [isSubmitting, setIsSubmitting] = useState(false);
    const descriptionId = useId();
    const signerName = signer.name;

    const reasonLength = reasonText.trim().length;
    const alreadyInvalidated = signer.identity_document_invalidated_at != null;
    const canInvalidate = signer.identity_document_valid === true && !alreadyInvalidated;

    const close = () => setOpen(false);

    const handleSubmit = async () => {
        const text = reasonText.trim();
        if (reasonCode === '') {
            setError(t`Bitte wählen Sie einen Grund aus.`);
            return;
        }
        if (text.length < 10) {
            setError(t`Die Begründung muss mindestens 10 Zeichen lang sein.`);
            return;
        }

        setIsSubmitting(true);
        setError('');
        try {
            await invalidateContractIdentity(contractId, signer.id, {
                reason_code: reasonCode as IdentityInvalidationReason,
                reason_text: text,
                restart,
            });
            setOpen(false);
            setReasonCode('');
            setReasonText('');
            setRestart(false);
            await onInvalidated();
        } catch (err: unknown) {
            setError(err instanceof Error ? err.message : t`Das Ausweisdokument konnte nicht für ungültig erklärt werden.`);
        } finally {
            setIsSubmitting(false);
        }
    };

    if (!canInvalidate) {
        return (
            <span data-testid="identity-invalidate-unavailable" className="text-xs opacity-60">
                {alreadyInvalidated
                    ? <Trans>Bereits für ungültig erklärt</Trans>
                    : <Trans>Kein gültiges Ausweisdokument vorhanden</Trans>}
            </span>
        );
    }

    return (
        <>
            <button
                type="button"
                data-testid="identity-invalidate-button"
                onClick={() => { setError(''); setOpen(true); }}
                className="btn btn-error btn-sm min-h-11"
            >
                <Trans>Ausweis für ungültig erklären</Trans>
            </button>
            {open && (
                <ModalShell
                    title={<Trans>Ausweis für ungültig erklären</Trans>}
                    onClose={close}
                    isDirty={reasonCode !== '' || reasonText.trim() !== '' || restart}
                    descriptionId={descriptionId}
                    noValidate
                    onFormSubmit={event => { event.preventDefault(); void handleSubmit(); }}
                    footer={(
                        <div className="modal-action">
                            <button type="button" className="btn btn-ghost min-h-11" onClick={close}><Trans>Abbrechen</Trans></button>
                            <button
                                type="submit"
                                data-testid="identity-invalidation-confirm"
                                disabled={isSubmitting}
                                className="btn btn-error min-h-11"
                            >
                                <Trans>Für ungültig erklären</Trans>
                            </button>
                        </div>
                    )}
                >
                    <p id={descriptionId} className="text-sm opacity-70 py-2">
                        <Trans>{signerName} erhält denselben persönlichen Link, muss einen neuen Ausweis hochladen und innerhalb von 48 Stunden erneut unterschreiben. Die bisherige Unterschrift wird zurückgesetzt.</Trans>
                    </p>

                    {error && <div role="alert" data-testid="identity-invalidation-error" className="alert alert-error my-2">{error}</div>}

                    <div className="form-control mt-3">
                        <label className="label" htmlFor="identity-invalidation-reason">
                            <span className="label-text"><Trans>Grund</Trans></span>
                        </label>
                        <select
                            id="identity-invalidation-reason"
                            data-testid="identity-invalidation-reason"
                            required
                            autoFocus
                            value={reasonCode}
                            onChange={event => { setReasonCode(event.target.value); setError(''); }}
                            className="select select-bordered w-full"
                        >
                            <option value="">{t`Bitte auswählen`}</option>
                            <option value="document_incorrect">{t`Ausweisdokument unrichtig`}</option>
                            <option value="age_proof_incorrect">{t`Altersnachweis unrichtig`}</option>
                        </select>
                    </div>

                    <div className="form-control mt-3">
                        <label className="label" htmlFor="identity-invalidation-text">
                            <span className="label-text"><Trans>Begründung</Trans></span>
                        </label>
                        <textarea
                            id="identity-invalidation-text"
                            data-testid="identity-invalidation-text"
                            required
                            minLength={10}
                            rows={3}
                            value={reasonText}
                            onChange={event => { setReasonText(event.target.value); setError(''); }}
                            className="textarea textarea-bordered w-full"
                        />
                        <p className="text-xs opacity-60 mt-1" role="status" data-testid="identity-invalidation-reason-count">
                            <Trans>Mindestens 10 Zeichen – {reasonLength} / 10 Zeichen</Trans>
                        </p>
                    </div>

                    <div className="form-control mt-3">
                        <label className="cursor-pointer label justify-start gap-3">
                            <input
                                type="checkbox"
                                data-testid="identity-invalidation-restart"
                                className="checkbox checkbox-primary"
                                checked={restart}
                                onChange={event => setRestart(event.target.checked)}
                            />
                            <span className="label-text"><Trans>Frist neu starten</Trans></span>
                        </label>
                        {restart && (
                            <p className="text-xs opacity-60 ml-9" role="status">
                                <Trans>Die Frist von 48 Stunden beginnt mit dieser Aktion neu (ab jetzt).</Trans>
                            </p>
                        )}
                    </div>
                </ModalShell>
            )}
        </>
    );
}
