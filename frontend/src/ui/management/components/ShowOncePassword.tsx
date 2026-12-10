import { useEffect, useRef, useState } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from "@lingui/react/macro";

/**
 * The show-once password.
 *
 * Held in the caller's component state and nowhere else: no SWR cache, no
 * storage, no navigation state. Unmounting the owning card — closing the view or
 * navigating away — drops the value and its DOM node with it, so there is
 * nothing to clean up by hand and nothing that can survive into the next mount.
 * The dismiss button removes it while the card stays open, which is the only way
 * a password could otherwise linger on a shared screen.
 *
 * Shared deliberately: a slug change is a password reset (`FtpCredentialService`),
 * so the profile form and the FTP inbox receive the same one-time secret and must
 * present it with the same warning. A second, drifting copy of this markup is
 * exactly how one of the two paths would end up without the "shown once" notice.
 */
export default function ShowOncePassword({password, notice, onDismiss}: {password: string; notice: string; onDismiss: () => void}) {
    const [copyStatus, setCopyStatus] = useState<string | null>(null);
    const headingRef = useRef<HTMLHeadingElement | null>(null);

    // AP-17: move keyboard/AT focus to the one-time secret when it appears
    // instead of leaving it below the form for tab order to discover. The
    // role="status" announcement stays as the screen-reader summary.
    useEffect(() => {
        headingRef.current?.focus();
    }, []);

    const copyPassword = async () => {
        try {
            await navigator.clipboard.writeText(password);
            setCopyStatus(t`Passwort kopiert`);
        } catch {
            setCopyStatus(t`Kopieren nicht möglich. Bitte markiere das Passwort und kopiere es manuell.`);
        }
    };

    return (
        <div className="alert alert-warning shadow-sm mt-3" role="status">
            <span className="iconify mdi--key-outline text-xl"></span>
            <div className="flex-1">
                <h3 ref={headingRef} tabIndex={-1} className="font-bold outline-none"><Trans>Neues Kamera-Passwort</Trans></h3>
                <code className="font-mono text-lg font-bold select-all break-all">{password}</code>
                <p className="text-sm mt-1">{notice}</p>
                <div className="mt-2 flex flex-wrap gap-2">
                    <button type="button" className="btn btn-outline min-h-11" onClick={() => void copyPassword()}>
                        <Trans>Passwort kopieren</Trans>
                    </button>
                    <button type="button" className="btn btn-outline min-h-11" onClick={onDismiss}><Trans>Verstanden, ausblenden</Trans></button>
                </div>
                {copyStatus && <p role="status" className="mt-1 text-sm">{copyStatus}</p>}
            </div>
        </div>
    );
}
