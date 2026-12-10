import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useEffect, useId, useRef, useState } from 'react';
import { apiMutate } from '../../../api';
import { useUI } from '../../components/UIContext';
import ModalShell from '../../components/ModalShell';
import { useGuardedClose } from '../../components/ModalConfirmContext';
import WysiwygEditor from '../../components/WysiwygEditor';
import { SendMailResponse } from '../../../api';

interface EmailComposerModalProps {
    isOpen: boolean;
    onClose: () => void;
    galleryId: string;
    galleryName?: string;
    notifiedCount?: number;
    initialSubject?: string;
    initialBody?: string;
    onSent?: () => void;
}

export default function EmailComposerModal({
    isOpen, onClose, galleryId, galleryName, notifiedCount, initialSubject, initialBody, onSent,
}: EmailComposerModalProps) {
    const defaultSubject = initialSubject ?? 'Neuigkeiten in deiner Galerie: {gallery_name}';
    const defaultBody = initialBody ?? '<p>Hallo {user_name},</p><p>Es gibt Neuigkeiten in deiner Galerie <strong>{gallery_name}</strong>.</p><p><a href="{link}">Hier geht es zur Galerie</a></p>';
    const [mailSubject, setMailSubject] = useState(defaultSubject);
    const [mailBody, setMailBody] = useState(defaultBody);
    const [sendingMail, setSendingMail] = useState(false);
    const [sendError, setSendError] = useState<string | null>(null);
    const [pendingSend, setPendingSend] = useState<{ subject: string; body: string; message: string } | null>(null);
    const { showToast } = useUI();
    const fieldId = useId();
    // AP-20: a manually reopened composer starts from the defaults again —
    // the previously typed text must not survive into the next gallery or
    // session as an unmarked leftover draft. Draft prefill arrives via the
    // parent's keyed remount, which resets state on its own.
    const wasOpenRef = useRef(false);
    useEffect(() => {
        if (isOpen && !wasOpenRef.current) {
            setMailSubject(defaultSubject);
            setMailBody(defaultBody);
            setSendError(null);
            setPendingSend(null);
        }
        wasOpenRef.current = isOpen;
    }, [isOpen, defaultSubject, defaultBody]);
    const isDirty = mailSubject !== defaultSubject || mailBody !== defaultBody;
    const requestClose = useGuardedClose(onClose, isDirty);

    if (!isOpen) return null;

    const handleSendCustomMail = () => {
        if (!galleryId || !mailSubject || !mailBody) return;
        const hasRecipientCount = typeof notifiedCount === 'number' && Number.isFinite(notifiedCount);
        const confirmMessage = hasRecipientCount && galleryName
            ? t`An ${notifiedCount} Abonnent:innen der Galerie ‚${galleryName}‘ senden? Betreff: ‚${mailSubject}‘. Diese E-Mail kann nicht zurückgenommen werden.`
            : hasRecipientCount
                ? t`An ${notifiedCount} Abonnent:innen senden? Betreff: ‚${mailSubject}‘. Diese E-Mail kann nicht zurückgenommen werden.`
                : t`An alle Abonnent:innen dieser Galerie senden? Betreff: ‚${mailSubject}‘. Diese E-Mail kann nicht zurückgenommen werden.`;
        setPendingSend({ subject: mailSubject, body: mailBody, message: confirmMessage });
    };

    const sendConfirmedMail = async () => {
        if (!pendingSend || sendingMail) return;
        const { subject, body } = pendingSend;
        setPendingSend(null);
        setSendingMail(true);
        setSendError(null);
        try {
            const data = await apiMutate<SendMailResponse>(
                `/api/management/galleries/${galleryId}/send-custom-email`, 'POST', 
                { subject, body }
            );
            const notifiedCount = data.notified_count;
            showToast('success', t`Erfolg! ${notifiedCount} E-Mails versendet.`);
            onSent?.();
            onClose();
        } catch (err: unknown) {
            const emailError = err instanceof Error ? err.message : 'Unbekannter Fehler';
            setSendError(emailError);
            showToast('error', t`Fehler: ${emailError}`);
        }
        setSendingMail(false);
    };

    return (
        <>
            <ModalShell
                title={<Trans>Nachricht an Kunden senden</Trans>}
                onClose={onClose}
                isDirty={isDirty}
                className="z-50"
                boxClassName="max-w-3xl"
                footer={
                    <div className="form-actions col-span-full mt-6">
                        <button type="button" className="btn btn-ghost" onClick={requestClose}><Trans>Abbrechen</Trans></button>
                        <button type="button" className="btn btn-primary" disabled={sendingMail || !mailSubject || !mailBody} onClick={handleSendCustomMail}>
                            {sendingMail ? <span className="loading loading-spinner"></span> : <Trans>Nachricht Senden</Trans>}
                        </button>
                    </div>
                }
            >
                {sendError && <p role="alert" className="alert alert-error mb-4">{sendError}</p>}
                <div className="form-control mb-4">
                    <label className="label" htmlFor={`${fieldId}-subject`}><span className="label-text font-bold"><Trans>Betreff</Trans></span></label>
                    <input id={`${fieldId}-subject`} type="text" required value={mailSubject} onChange={e => setMailSubject(e.target.value)} className="input input-bordered w-full"/>
                </div>

                <div className="form-control mb-6">
                    <div className="flex justify-between items-end mb-2">
                        <span className="label p-0"><span className="label-text font-bold"><Trans>Nachricht</Trans></span></span>
                    </div>
                    <span className="label-text-alt opacity-70 whitespace-normal break-words leading-tight inline-block mb-2"><Trans>Variablen:</Trans> <code>{"{user_name}"}</code>, <code>{"{gallery_name}"}</code>, <code>{"{link}"}</code></span>
                    
                    <WysiwygEditor value={mailBody} onChange={setMailBody} ariaLabel={t`Nachricht`} />
                </div>
            </ModalShell>
            {pendingSend !== null && (
                <ModalShell
                    title={<Trans>Nachricht endgültig senden?</Trans>}
                    onClose={() => setPendingSend(null)}
                    testId="email-send-confirm-dialog"
                    footer={
                        <div className="form-actions col-span-full mt-6">
                            <button type="button" className="btn btn-ghost" onClick={() => setPendingSend(null)}>
                                <Trans>Abbrechen</Trans>
                            </button>
                            <button type="button" className="btn btn-warning" disabled={sendingMail} onClick={() => void sendConfirmedMail()}>
                                <Trans>Endgültig senden</Trans>
                            </button>
                        </div>
                    }
                >
                    <p>{pendingSend.message}</p>
                </ModalShell>
            )}
        </>
    );
}
