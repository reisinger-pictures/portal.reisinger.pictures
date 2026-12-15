import { useEffect } from 'react';
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Link } from 'react-router-dom';
import PageLayout from './components/PageLayout';
import { useBrand } from '../logic/useBrand';
import { WITHDRAWAL_FORM_PDF_URL } from '../logic/useWithdrawal';

export default function Widerrufsbelehrung() {
    const { config } = useBrand();
    const contactEmail = config?.from_address ?? null;

    // RT-05: each legal page carries its own document title.
    useEffect(() => {
        const previousTitle = document.title;
        document.title = `${t`Widerrufsbelehrung`} – Reisinger Foto Portal`;
        return () => { document.title = previousTitle; };
    }, []);

    return (
        <PageLayout>
            <div className="container mx-auto p-4 sm:p-8 max-w-3xl">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-4 print:hidden">
                    <Link to="/" className="link link-primary inline-flex min-h-11 items-center gap-1 px-2 -ml-2"><span aria-hidden="true">←</span> <Trans>Zur Startseite</Trans></Link>
                    <div className="flex flex-wrap items-center gap-2">
                        <Link to="/vertrag-widerrufen" className="btn btn-primary btn-sm min-h-11">
                            <span className="iconify mdi--undo-variant" aria-hidden="true"></span>
                            <Trans>Vertrag widerrufen</Trans>
                        </Link>
                        <button type="button" className="btn btn-outline btn-sm min-h-11" onClick={() => window.print()}><Trans>Seite drucken / als PDF speichern</Trans></button>
                    </div>
                </div>
                <h1 className="text-4xl font-bold mb-2"><Trans>Widerrufsbelehrung</Trans></h1>
                <p className="text-sm opacity-70 mb-8"><Trans>Stand: 12.12.2026</Trans></p>

                <div className="prose prose-base">
                    <p className="lead">
                        <Trans>Verbraucher haben bei Verträgen über digitale Inhalte, Fotoprodukte und Dienstleistungen (Shooting-Verträge) das folgende gesetzliche Widerrufsrecht.</Trans>
                    </p>

                    <h2 className="text-2xl font-bold mt-8 mb-4"><Trans>Widerrufsrecht</Trans></h2>
                    <p>
                        <Trans>Sie haben das Recht, binnen vierzehn Tagen ohne Angabe von Gründen diesen Vertrag zu widerrufen. Die Widerrufsfrist beträgt vierzehn Tage ab dem Tag des Vertragsabschlusses.</Trans>
                    </p>

                    <h2 className="text-2xl font-bold mt-8 mb-4"><Trans>Ausübung des Widerrufs</Trans></h2>
                    <p>
                        <Trans>Um Ihr Widerrufsrecht auszuüben, müssen Sie uns (den Betreiber dieses Portals) mittels einer eindeutigen Erklärung über Ihren Entschluss, diesen Vertrag zu widerrufen, informieren. Sie können dafür das unten beschriebene Muster-Widerrufsformular verwenden, das jedoch nicht vorgeschrieben ist. Zur Wahrung der Widerrufsfrist genügt es, dass Sie die Mitteilung über die Ausübung des Widerrufsrechts vor Ablauf der Widerrufsfrist absenden.</Trans>
                    </p>
                    {contactEmail && (
                        <p>
                            <Trans>Sie können Ihren Widerruf auch per E-Mail an</Trans>{' '}
                            <a href={`mailto:${contactEmail}`} className="link link-primary">{contactEmail}</a>{' '}
                            <Trans>erklären.</Trans>
                        </p>
                    )}

                    <h2 className="text-2xl font-bold mt-8 mb-4"><Trans>Folgen des Widerrufs</Trans></h2>
                    <p>
                        <Trans>Wenn Sie diesen Vertrag widerrufen, haben wir Ihnen alle Zahlungen, die wir von Ihnen erhalten haben, einschließlich der Lieferkosten, unverzüglich und spätestens binnen vierzehn Tagen ab dem Tag zurückzuzahlen, an dem die Mitteilung über Ihren Widerruf bei uns eingegangen ist. Für die Rückzahlung verwenden wir dasselbe Zahlungsmittel, das Sie bei der ursprünglichen Transaktion eingesetzt haben, es sei denn, mit Ihnen wurde ausdrücklich etwas anderes vereinbart.</Trans>
                    </p>

                    <h2 className="text-2xl font-bold mt-8 mb-4"><Trans>Erlöschen des Rücktrittsrechts bei digitalen Inhalten</Trans></h2>
                    <p>
                        <Trans>Das Widerrufsrecht erlischt bei Verträgen über die Lieferung digitaler Inhalte, wenn die Ausführung des Vertrages mit Ihrer ausdrücklichen Zustimmung begonnen hat, bevor die Widerrufsfrist abgelaufen ist, und wenn Sie zur Kenntnis genommen haben, dass Sie durch die Zustimmung Ihr Widerrufsrecht verlieren.</Trans>
                    </p>
                    <p>
                        <Trans>Konkret bedeutet dies für Bestellungen in diesem Portal: Wenn Sie beim Kauf Ihrer Fotos der sofortigen Ausführung des Vertrages zustimmen (sofortiger Download unmittelbar nach Zahlungsabschluss) und dies ausdrücklich per Checkbox bestätigen, haben Sie zur Kenntnis genommen, dass Ihr Rücktritts- bzw. Widerrufsrecht mit Beginn des Downloads vorzeitig erlischt.</Trans>
                    </p>

                    <h2 className="text-2xl font-bold mt-8 mb-4"><Trans>Erlöschen des Rücktrittsrechts bei Dienstleistungen</Trans></h2>
                    <p>
                        <Trans>Das Widerrufsrecht erlischt bei Verträgen über Dienstleistungen (§ 18 Abs. 1 Z 1 FAGG), wenn die Leistung mit Ihrer ausdrücklichen Zustimmung vor Ablauf der Widerrufsfrist begonnen und vollständig erbracht wurde und Sie bei der Zustimmung zur Kenntnis genommen haben, dass Sie Ihr Rücktrittsrecht durch die Zustimmung verlieren.</Trans>
                    </p>
                    <p>
                        <Trans>Konkret für Shooting-Verträge in diesem Portal: Wenn Sie bei der Vertragsunterzeichnung gesondert per Checkbox ausdrücklich verlangen, dass der Fotograf bereits vor Ablauf einer gegebenenfalls bestehenden Widerrufsfrist mit der vereinbarten Leistung beginnt, und Sie dabei zur Kenntnis nehmen, dass Ihr Rücktrittsrecht bei vollständiger Leistungserbringung unter den gesetzlich vorgesehenen Voraussetzungen erlischt, gilt Ihr Rücktrittsrecht nach vollständiger Leistungserbringung als erloschen.</Trans>
                    </p>
                    <p>
                        <Trans>Widerrufen Sie, bevor die Leistung vollständig erbracht wurde, schulden Sie für die bereits erbrachten Leistungen den entsprechenden anteiligen Betrag, wenn Sie den vorzeitigen Beginn ausdrücklich verlangt haben. Zwingende gesetzliche Rechte bleiben unberührt.</Trans>
                    </p>

                    <h2 className="text-2xl font-bold mt-8 mb-4"><Trans>Muster-Widerrufsformular</Trans></h2>
                    <p>
                        <Trans>Der österreichische Gesetzgeber stellt ein Muster-Widerrufsformular bereit (Anhang I B zum Fern- und Auswärtsgeschäfte-Gesetz, FAGG). Sie können den Widerruf formlos erklären – etwa per E-Mail an den auf dem Portal angegebenen Kontakt. Das Muster-Widerrufsformular verlangt lediglich die Angabe des Vertrags, die Mitteilung über Ihren Entschluss zum Widerruf sowie Ihren Namen und Ihre Anschrift. Zur Wahrung der Widerrufsfrist genügt die rechtzeitige Absendung der Erklärung.</Trans>
                    </p>

                    {/* VT-17: the model form is a downloadable PDF; using it is
                        optional and every unambiguous declaration suffices. */}
                    <div className="not-prose mt-6 rounded-box border border-base-300 bg-base-100 p-6" data-testid="widerruf-musterformular">
                        <h3 className="font-bold mb-2"><Trans>Muster-Widerrufsformular</Trans></h3>
                        <p className="text-sm opacity-80 mb-4">
                            <Trans>Das Muster-Widerrufsformular ist nicht vorgeschrieben. Du kannst den Widerruf auch formlos erklären – jede eindeutige Erklärung gegenüber dem Anbieter genügt.</Trans>
                        </p>
                        <a href={WITHDRAWAL_FORM_PDF_URL}
                           className="btn btn-outline btn-primary min-h-11"
                           target="_blank"
                           rel="noopener noreferrer"
                           data-testid="withdrawal-form-download">
                            <span className="iconify mdi--file-pdf-box" aria-hidden="true"></span>
                            <Trans>Muster-Widerrufsformular herunterladen (PDF)</Trans>
                        </a>
                    </div>

                    <p className="mt-8">
                        <Trans>Weitere rechtliche Informationen:</Trans>{' '}
                        <Link to="/license-terms" className="link link-primary inline-flex min-h-11 items-center px-1"><Trans>AGB &amp; Lizenzbedingungen</Trans></Link>
                        {' · '}
                        <Link to="/impressum" className="link link-primary inline-flex min-h-11 items-center px-1"><Trans>Impressum</Trans></Link>
                        {' · '}
                        <Link to="/privacy" className="link link-primary inline-flex min-h-11 items-center px-1"><Trans>Datenschutzerklärung</Trans></Link>
                    </p>
                </div>
            </div>
        </PageLayout>
    );
}