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

    // Redirecting (or still resolving the brand config): render nothing rather than placeholder data.
    if (isLoading || impressumUrl) {
        return null;
    }

    // Fallback: this brand configures no external Impressum URL, so show an honest operator notice (RT-01).
    return (
        <PageLayout>
            <div className="container mx-auto p-8 max-w-4xl">
                <h1 className="text-4xl font-bold mb-8"><Trans>Impressum</Trans></h1>

                <div className="prose prose-base max-w-none">
                    <p>
                        <Trans>Das vollständige Impressum wird vom Betreiber dieses Portals bereitgestellt.</Trans>
                    </p>

                    {contactEmail && (
                        <p>
                            <Trans>Kontakt:</Trans>{' '}
                            <a href={`mailto:${contactEmail}`} className="link link-primary">{contactEmail}</a>
                        </p>
                    )}

                    <p>
                        <Link to="/" className="link link-primary"><Trans>Zur Startseite des Portals</Trans></Link>
                    </p>

                    <p className="space-y-1">
                        <Trans>Widerrufs-, AGB- und Datenschutzinformationen finden Sie auf den folgenden Seiten:</Trans>
                    </p>
                    <ul className="list-disc list-inside">
                        <li><Link to="/widerruf" className="link link-primary"><Trans>Widerrufsbelehrung</Trans></Link></li>
                        <li><Link to="/license-terms" className="link link-primary"><Trans>AGB &amp; Lizenzbedingungen</Trans></Link></li>
                        <li><Link to="/privacy" className="link link-primary"><Trans>Datenschutzerklärung</Trans></Link></li>
                    </ul>
                </div>
            </div>
        </PageLayout>
    );
}
