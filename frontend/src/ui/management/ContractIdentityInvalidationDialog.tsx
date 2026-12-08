import {t} from '@lingui/core/macro';
import {Trans} from '@lingui/react/macro';
import {useState} from 'react';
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
 */
export default function ContractIdentityInvalidationDialog({contractId, signer, onInvalidated}: Props) {
    const [open, setOpen] = useState(false);
    const [reasonCode, setReasonCode] = useState('');
    const [reasonText, setReasonText] = useState('');
    const [restart, setRestart] = useState(false);
    const [error, setError] = useState('');
    const [isSubmitting, setIsSubmitting] = useState(false);
    const signerName = signer.name;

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
            setReasonText('');
            setRestart(false);
            await onInvalidated();
        } catch (err: unknown) {
            setError(err instanceof Error ? err.message : t`Das Ausweisdokument konnte nicht für ungültig erklärt werden.`);
        } finally {
            setIsSubmitting(false);
        }
    };

    return (
        <>
            <button
                type="button"
                data-testid="identity-invalidate-button"
                onClick={() => { setError(''); setOpen(true); }}
                className="btn btn-error btn-xs"
            >
                <Trans>Ausweis für ungültig erklären</Trans>
            </button>
            {open && (
                <div className="modal modal-open" role="dialog" aria-modal="true" aria-label={t`Ausweis für ungültig erklären`}>
                    <div className="modal-box">
                        <h3 className="font-bold text-lg"><Trans>Ausweis für ungültig erklären</Trans></h3>
                        <p className="text-sm opacity-70 py-2">
                            <Trans>{signerName} erhält denselben persönlichen Link und hat 48 Stunden Zeit für eine erneute Unterschrift.</Trans>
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
                        </div>

                        <div className="modal-action">
                            <button type="button" className="btn btn-ghost" onClick={() => setOpen(false)}><Trans>Abbrechen</Trans></button>
                            <button
                                type="button"
                                data-testid="identity-invalidation-confirm"
                                disabled={isSubmitting}
                                onClick={handleSubmit}
                                className="btn btn-error"
                            >
                                <Trans>Für ungültig erklären</Trans>
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </>
    );
}
