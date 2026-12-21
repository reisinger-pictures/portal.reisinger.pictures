import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useBrand } from '../../logic/useBrand';
import { useUI } from './UIContext';

/**
 * Fixed German texts for the fixed backend error codes of the OIDC callback.
 * The backend never reflects IdP-provided text, so this map is complete.
 */
function ssoErrorMessage(code: string): string {
    switch (code) {
        case 'sso_disabled':
        case 'sso_not_configured':
            return t`Die SSO-Anmeldung ist derzeit nicht verfügbar.`;
        case 'invalid_state':
            return t`Die SSO-Anmeldung ist abgelaufen. Bitte erneut versuchen.`;
        case 'account_exists':
            return t`Für diese E-Mail-Adresse existiert bereits ein Konto. Bitte wende dich an den Support, damit SSO verknüpft wird.`;
        case 'email_unverified':
            return t`Deine E-Mail-Adresse ist beim Identity-Provider nicht verifiziert.`;
        case 'brand_mismatch':
        case 'reserved_account':
            return t`Dieser Account ist für ein anderes Portal registriert.`;
        case 'discovery_failed':
        case 'token_exchange_failed':
            // The IdP is unreachable or stopped answering mid-login. Existing
            // sessions are unaffected: the IdP is only contacted at login.
            return t`Die Anmeldung ist derzeit nicht möglich: Der Identity-Provider ist nicht erreichbar. Bitte versuche es später erneut.`;
        case 'idp_error':
            return t`Die Anmeldung beim Identity-Provider ist fehlgeschlagen.`;
        default:
            return t`SSO-Anmeldung fehlgeschlagen. Bitte erneut versuchen.`;
    }
}

/**
 * The only interactive login of the web app: SSO via the central IdP.
 * There is deliberately no password form - not even as a fallback.
 */
export default function SidebarLoginForm() {
    const { features } = useBrand();
    const [searchParams] = useSearchParams();
    const ssoError = searchParams.get('sso_error');
    const { showToast } = useUI();
    const announcedError = useRef<string | null>(null);

    // The failed login comes back as a full-page redirect, so there is no
    // handler where this could live. The toast matters on mobile: the drawer
    // closes on navigation and would hide the inline alert below.
    useEffect(() => {
        if (ssoError && announcedError.current !== ssoError) {
            announcedError.current = ssoError;
            showToast('error', ssoErrorMessage(ssoError));
        }
    }, [ssoError, showToast]);

    return (
        <div className="p-6 pb-4 border-b border-base-300 bg-base-200">
            <h3 className="font-bold mb-3 flex items-center gap-2"><span className="iconify mdi--login"></span> <Trans>Anmelden</Trans></h3>
            {ssoError && <p id="sidebar-sso-error" role="alert" className="text-sm text-error font-semibold leading-tight mb-3">{ssoErrorMessage(ssoError)}</p>}
            {features.sso_oidc ? (
                <a href="/api/auth/oidc/redirect" className="btn btn-primary min-h-11 w-full" data-testid="sso-login-button">
                    <span className="mdi--shield-account text-lg" aria-hidden="true"></span>
                    <Trans>Mit SSO anmelden</Trans>
                </a>
            ) : (
                <p className="text-sm opacity-70"><Trans>Die Anmeldung ist derzeit nicht verfügbar.</Trans></p>
            )}
        </div>
    );
}
