import { useEffect, useState } from 'react';
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useSWRConfig } from 'swr';
import { apiMutate, fetcher } from '../api';

type LinkState = 'checking' | 'confirmed' | 'invalid';

/**
 * Magic activation link from the activation mail. Opening the link only
 * validates the token (`GET /api/auth/magic/validate`, which prepares a
 * transaction cookie and consumes nothing); the session is created by the
 * explicit confirmation (`POST /api/auth/magic/consume`). This keeps mail
 * scanners and prefetchers from burning the one-time token.
 */
export default function ActivateAccount() {
    const [searchParams] = useSearchParams();
    const token = searchParams.get('token');
    const navigate = useNavigate();
    const { mutate } = useSWRConfig();

    const [linkState, setLinkState] = useState<LinkState>('checking');
    const [error, setError] = useState('');
    const [isSubmitting, setIsSubmitting] = useState(false);

    useEffect(() => {
        const previousTitle = document.title;
        document.title = `${t`Account aktivieren`} – Reisinger Foto Portal`;
        return () => { document.title = previousTitle; };
    }, []);

    useEffect(() => {
        if (!token) return;

        let cancelled = false;
        // Validation is idempotent (it only prepares the transaction cookie),
        // so StrictMode's double mount effect is harmless. The token is never
        // consumed here.
        fetcher(`/api/auth/magic/validate?token=${encodeURIComponent(token)}`)
            .then(() => {
                if (!cancelled) setLinkState('confirmed');
            })
            .catch(() => {
                if (!cancelled) setLinkState('invalid');
            });

        return () => {
            cancelled = true;
        };
    }, [token]);

    const confirm = async () => {
        if (!token || isSubmitting) return;

        setIsSubmitting(true);
        setError('');
        try {
            await apiMutate('/api/auth/magic/consume', 'POST', { token });

            // Mutating the SWR cache tells the app it is logged in now.
            await mutate(() => true, undefined, { revalidate: true });
            navigate('/', { replace: true });
        } catch {
            setError(t`Der Anmelde-Link ist ungültig oder abgelaufen.`);
            setIsSubmitting(false);
        }
    };

    if (!token) {
        return (
            <main className="min-h-dvh flex items-center justify-center p-6">
                <div className="card bg-base-100 shadow-xl max-w-md w-full">
                    <div className="card-body">
                        <h1 className="card-title"><Trans>Ungültiger Anmelde-Link</Trans></h1>
                        <p><Trans>Diesem Link fehlt der Anmelde-Token. Bitte fordere eine neue E-Mail an.</Trans></p>
                        <Link to="/" className="btn btn-primary min-h-11"><Trans>Zur Startseite</Trans></Link>
                    </div>
                </div>
            </main>
        );
    }

    return (
        <main className="min-h-dvh flex items-center justify-center p-6">
            <div className="card bg-base-100 shadow-xl max-w-md w-full">
                <div className="card-body">
                    <h1 className="card-title"><Trans>Account aktivieren</Trans></h1>
                    {linkState === 'checking' && (
                        <p><Trans>Einen Moment, dein Link wird geprüft …</Trans></p>
                    )}
                    {linkState === 'invalid' && (
                        <>
                            <p role="alert" className="text-error font-semibold">
                                <Trans>Der Anmelde-Link ist ungültig oder abgelaufen.</Trans>
                            </p>
                            <p><Trans>Der Link ist möglicherweise abgelaufen. Bitte fordere eine neue E-Mail an oder melde dich über SSO an.</Trans></p>
                            <Link to="/" className="btn btn-primary min-h-11"><Trans>Zur Anmeldung</Trans></Link>
                        </>
                    )}
                    {linkState === 'confirmed' && (
                        <>
                            <p><Trans>Dein Link ist gültig. Bestätige, um dich anzumelden.</Trans></p>
                            {error && <p role="alert" className="text-error font-semibold">{error}</p>}
                            <button
                                type="button"
                                className="btn btn-primary min-h-11"
                                onClick={confirm}
                                disabled={isSubmitting}
                            >
                                {isSubmitting ? <Trans>Einen Moment …</Trans> : <Trans>Jetzt anmelden</Trans>}
                            </button>
                            <Link to="/" className="btn btn-ghost min-h-11"><Trans>Abbrechen</Trans></Link>
                        </>
                    )}
                </div>
            </div>
        </main>
    );
}
