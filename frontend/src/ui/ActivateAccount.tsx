import { useEffect, useRef, useState } from 'react';
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useSWRConfig } from 'swr';
import { apiMutate } from '../api';

/**
 * Magic activation link from the activation mail: the one-time token opens a
 * session without a password. The former password-reset form is gone, so the
 * page only reports progress and redirects into the portal on success.
 */
export default function ActivateAccount() {
    const [searchParams] = useSearchParams();
    const token = searchParams.get('token');
    const email = searchParams.get('email');
    const navigate = useNavigate();
    const { mutate } = useSWRConfig();

    const [error, setError] = useState('');
    // One activation request per link, shared across effect runs. StrictMode
    // runs the mount effect twice (effect → cleanup → effect); a per-run
    // request would consume the one-time token in the first run and fail in
    // the second. The promise is the request, so both runs observe one result.
    const activation = useRef<Promise<void> | null>(null);

    useEffect(() => {
        const previousTitle = document.title;
        document.title = `${t`Account aktivieren`} – Reisinger Foto Portal`;
        return () => { document.title = previousTitle; };
    }, []);

    useEffect(() => {
        if (!token || !email) return;

        let cancelled = false;

        activation.current ??= (async () => {
            await apiMutate('/api/auth/activate', 'POST', { email, token });

            // Mutating the SWR cache tells the app it is logged in now.
            await mutate(() => true, undefined, { revalidate: true });
        })();

        void activation.current
            .then(() => {
                if (!cancelled) navigate('/', { replace: true });
            })
            .catch((err: unknown) => {
                if (cancelled) return;
                setError(err instanceof Error
                    ? err.message
                    : t`Der Anmelde-Link ist ungültig oder abgelaufen.`);
            });

        return () => {
            cancelled = true;
        };
    }, [token, email, mutate, navigate]);

    if (!token || !email) {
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
                    {error ? (
                        <>
                            <p role="alert" className="text-error font-semibold">{error}</p>
                            <p><Trans>Der Link ist möglicherweise abgelaufen. Bitte fordere eine neue E-Mail an oder melde dich über SSO an.</Trans></p>
                            <Link to="/" className="btn btn-primary min-h-11"><Trans>Zur Anmeldung</Trans></Link>
                        </>
                    ) : (
                        <p><Trans>Einen Moment, dein Link wird geprüft …</Trans></p>
                    )}
                </div>
            </div>
        </main>
    );
}
