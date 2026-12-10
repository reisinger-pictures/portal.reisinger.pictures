import { useEffect } from 'react';
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Link } from 'react-router-dom';
import PageLayout from './components/PageLayout';
import { useBrand } from '../logic/useBrand';

/**
 * RT-11: public 404 instead of silently bouncing unknown routes to "/".
 * Unknown addresses, the former `/datenschutz`/`/agb`/`/kontakt` aliases and
 * mistyped links land here with the legal pages and a contact path, so a
 * guest never hits a dead end without explanation.
 */
export default function PublicNotFound() {
    const { config } = useBrand();
    const contactEmail = config?.from_address ?? null;

    useEffect(() => {
        const previousTitle = document.title;
        document.title = `${t`Seite nicht gefunden`} – Reisinger Foto Portal`;
        return () => { document.title = previousTitle; };
    }, []);

    return (
        <PageLayout>
            <div className="container mx-auto p-4 sm:p-8 max-w-3xl">
                <h1 className="text-4xl font-bold mb-4"><Trans>Seite nicht gefunden</Trans></h1>
                <div className="prose prose-base">
                    <p className="lead">
                        <Trans>Die gesuchte Seite existiert nicht oder wurde verschoben.</Trans>
                    </p>
                    <p>
                        <Trans>Sie erreichen die wichtigsten Seiten des Portals über diese Links:</Trans>
                    </p>
                    <ul className="list-disc list-inside">
                        <li><Link to="/" className="link link-primary inline-flex min-h-11 items-center px-1"><Trans>Zur Startseite</Trans></Link></li>
                        <li><Link to="/privacy" className="link link-primary inline-flex min-h-11 items-center px-1"><Trans>Datenschutzerklärung</Trans></Link></li>
                        <li><Link to="/license-terms" className="link link-primary inline-flex min-h-11 items-center px-1"><Trans>AGB &amp; Lizenzbedingungen</Trans></Link></li>
                        <li><Link to="/widerruf" className="link link-primary inline-flex min-h-11 items-center px-1"><Trans>Widerrufsbelehrung</Trans></Link></li>
                        <li><Link to="/impressum" className="link link-primary inline-flex min-h-11 items-center px-1"><Trans>Impressum</Trans></Link></li>
                    </ul>
                    {contactEmail && (
                        <p>
                            <Trans>Kontakt:</Trans>{' '}
                            <a href={`mailto:${contactEmail}`} className="link link-primary inline-flex min-h-11 items-center px-1">{contactEmail}</a>
                        </p>
                    )}
                </div>
            </div>
        </PageLayout>
    );
}
