import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import PageLayout from './components/PageLayout';
import { useBrandConfig } from '../logic/useBrand';

export default function Impressum() {
    const { config, isLoading } = useBrandConfig();
    const impressumUrl = config?.impressum_url ?? null;
    const contactEmail = config?.from_address ?? null;

    useEffect(() => {
        if (impressumUrl) {
            window.location.replace(impressumUrl);
        }
    }, [impressumUrl]);

    // RT-05: each legal page carries its own document title.
    useEffect(() => {
        const previousTitle = document.title;
        document.title = `${t`Impressum`} – Reisinger Foto Portal`;
        return () => { document.title = previousTitle; };
    }, []);

    // Redirecting (or still resolving the brand config): render nothing rather than placeholder data.
    if (isLoading || impressumUrl) {
        return null;
    }

    // Fallback: this brand configures no external Impressum URL, so show an honest operator notice (RT-01).
    return (
        <PageLayout>
            <div className="container mx-auto p-4 sm:p-8 max-w-3xl">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-4 print:hidden">
                    <Link to="/" className="link link-primary inline-flex min-h-11 items-center gap-1 px-2 -ml-2"><span aria-hidden="true">←</span> <Trans>Zur Startseite des Portals</Trans></Link>
                    <button type="button" className="btn btn-outline btn-sm min-h-11" onClick={() => window.print()}><Trans>Seite drucken / als PDF speichern</Trans></button>
                </div>
                <h1 className="text-4xl font-bold mb-2"><Trans>Impressum</Trans></h1>
                <p className="text-sm opacity-70 mb-8"><Trans>Stand: 10.12.2026</Trans></p>

                <div className="prose prose-base">
                    <p>
                        <Trans>Das vollständige Impressum wird vom Betreiber dieses Portals bereitgestellt.</Trans>
                    </p>

                    {contactEmail && (
                        <p>
                            <Trans>Kontakt:</Trans>{' '}
                            <a href={`mailto:${contactEmail}`} className="link link-primary">{contactEmail}</a>
                        </p>
                    )}

                    <p className="space-y-1">
                        <Trans>Widerrufs-, AGB- und Datenschutzinformationen finden Sie auf den folgenden Seiten:</Trans>
                    </p>
                    <ul className="list-disc list-inside">
                        <li><Link to="/widerruf" className="link link-primary inline-flex min-h-11 items-center px-1"><Trans>Widerrufsbelehrung</Trans></Link></li>
                        <li><Link to="/license-terms" className="link link-primary inline-flex min-h-11 items-center px-1"><Trans>AGB &amp; Lizenzbedingungen</Trans></Link></li>
                        <li><Link to="/privacy" className="link link-primary inline-flex min-h-11 items-center px-1"><Trans>Datenschutzerklärung</Trans></Link></li>
                    </ul>
                </div>
            </div>
        </PageLayout>
    );
}
