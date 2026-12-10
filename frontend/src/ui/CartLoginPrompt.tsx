import { Trans } from "@lingui/react/macro";
import { Link } from 'react-router-dom';
import SidebarLoginForm from './components/SidebarLoginForm';

export default function CartLoginPrompt() {
    return (
        <main className="min-h-dvh bg-base-200 flex items-center justify-center p-4">
            <div className="card w-full max-w-md bg-base-100 shadow-2xl">
                <div className="card-body">
                    <h1 className="card-title text-2xl font-bold text-primary">
                        <Trans>Warenkorb</Trans>
                    </h1>
                    <p className="text-sm opacity-70">
                        <Trans>Für den Zugriff auf den Warenkorb müssen Sie sich anmelden.</Trans>
                    </p>
                    <SidebarLoginForm />
                    <Link to="/" className="link link-primary inline-flex min-h-11 items-center justify-center">
                        <Trans>Zur Startseite</Trans>
                    </Link>
                </div>
            </div>
        </main>
    );
}
