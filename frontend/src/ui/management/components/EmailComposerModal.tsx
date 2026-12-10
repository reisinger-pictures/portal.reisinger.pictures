import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState } from 'react';
import { apiMutate } from '../../../api';
import { useUI } from '../../components/UIContext';
import ModalShell from '../../components/ModalShell';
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
    const [mailSubject, setMailSubject] = useState(
        initialSubject ?? 'Neuigkeiten in deiner Galerie: {gallery_name}',
    );
    const [mailBody, setMailBody] = useState(
        initialBody ?? '<p>Hallo {user_name},</p><p>Es gibt Neuigkeiten in deiner Galerie <strong>{gallery_name}</strong>.</p><p><a href="{link}">Hier geht es zur Galerie</a></p>',
    );
    const [sendingMail, setSendingMail] = useState(false);
    const { showToast, confirm } = useUI();

    if (!isOpen) return null;

    const handleSendCustomMail = async () => {
        if (!galleryId || !mailSubject || !mailBody) return;
        const hasRecipientCount = typeof notifiedCount === 'number' && Number.isFinite(notifiedCount);
        const confirmMessage = hasRecipientCount && galleryName
            ? t`An ${notifiedCount} Abonnent:innen der Galerie ‚${galleryName}‘ senden? Betreff: ‚${mailSubject}‘. Diese E-Mail kann nicht zurückgenommen werden.`
            : hasRecipientCount
                ? t`An ${notifiedCount} Abonnent:innen senden? Betreff: ‚${mailSubject}‘. Diese E-Mail kann nicht zurückgenommen werden.`
                : t`An alle Abonnent:innen dieser Galerie senden? Betreff: ‚${mailSubject}‘. Diese E-Mail kann nicht zurückgenommen werden.`;
        if (!(await confirm({
            title: t`Nachricht endgültig senden?`,
            message: confirmMessage,
            confirmText: t`Endgültig senden`,
            confirmColor: 'warning',
        }))) return;
        setSendingMail(true);
        try {
            const data = await apiMutate<SendMailResponse>(
                `/api/management/galleries/${galleryId}/send-custom-email`, 'POST', 
                { subject: mailSubject, body: mailBody }
            );
            const notifiedCount = data.notified_count;
            showToast('success', t`Erfolg! ${notifiedCount} E-Mails versendet.`);
            onSent?.();
            onClose();
        } catch (err: unknown) {
            const emailError = err instanceof Error ? err.message : 'Unbekannter Fehler';
            showToast('error', t`Fehler: ${emailError}`);
        }
        setSendingMail(false);
    };

    return (
        <ModalShell
            title={<Trans>Nachricht an Kunden senden</Trans>}
            onClose={onClose}
            className="z-50"
            boxClassName="max-w-3xl"
            footer={
                <div className="form-actions col-span-full mt-6">
                    <button className="btn btn-ghost" onClick={onClose}><Trans>Abbrechen</Trans></button>
                    <button className="btn btn-primary" disabled={sendingMail || !mailSubject || !mailBody} onClick={handleSendCustomMail}>
                        {sendingMail ? <span className="loading loading-spinner"></span> : <Trans>Nachricht Senden</Trans>}
                    </button>
                </div>
            }
        >
                <div className="form-control mb-4">
                    <label className="label"><span className="label-text font-bold"><Trans>Betreff</Trans></span></label>
                    <input type="text" value={mailSubject} onChange={e => setMailSubject(e.target.value)} className="input input-bordered w-full"/>
                </div>

                <div className="form-control mb-6">
                    <div className="flex justify-between items-end mb-2">
                        <label className="label p-0"><span className="label-text font-bold"><Trans>Nachricht</Trans></span></label>
                    </div>
                    <span className="label-text-alt opacity-70 whitespace-normal break-words leading-tight inline-block mb-2"><Trans>Variablen:</Trans> <code>{"{user_name}"}</code>, <code>{"{gallery_name}"}</code>, <code>{"{link}"}</code></span>
                    
                    <WysiwygEditor value={mailBody} onChange={setMailBody} />
                </div>
        </ModalShell>
    );
}