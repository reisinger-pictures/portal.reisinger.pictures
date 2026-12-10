import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import WatermarkSettingsCard from './components/WatermarkSettingsCard';
import PricingSettingsTabs from './components/PricingSettingsTabs';
import BillingDetailsCard from './components/BillingDetailsCard';
import BrandSettingsCard from './components/BrandSettingsCard';
import useSWR from 'swr';
import {fetcher, SystemInfo} from '../../api';
import {useState} from 'react';
import {useBillingDetails} from '../../logic/useLicenseTerms';
import {usePermissions} from '../../logic/usePermissions';
import {apiMutate, TestEmailResponse, MollieCheckResponse, MollieCheckFinding, MollieCheckStatus} from '../../api';
import {useUI} from '../components/UIContext';
import CalculatorSettingsCard from './components/CalculatorSettingsCard';

declare const __APP_BUILD_TIME__: string;

const MOLLIE_CHECK_STATUS_STYLES: Record<MollieCheckStatus, { icon: string; text: string }> = {
    ok: { icon: 'mdi--check-circle', text: 'text-success' },
    warn: { icon: 'mdi--alert-circle-outline', text: 'text-warning' },
    fail: { icon: 'mdi--alert-circle', text: 'text-error' }
};


export default function ManagementSettingsView() {
    const {billingDetails, isLoading: termsLoading} = useBillingDetails();
    const {isSuperAdmin} = usePermissions();
    const {data: sysInfo} = useSWR<SystemInfo>('/api/management/settings/system', fetcher);
    const {showToast} = useUI();
    const [sendingTestMail, setSendingTestMail] = useState(false);
    const [mollieChecking, setMollieChecking] = useState(false);
    const [mollieResults, setMollieResults] = useState<MollieCheckFinding[] | null>(null);

    const handleMollieCheck = async () => {
        if (!isSuperAdmin) return;
        setMollieChecking(true);
        try {
            const data = await apiMutate<MollieCheckResponse>('/api/management/settings/mollie-check', 'POST', {});
            setMollieResults(data.checks);
        } catch (err: unknown) {
            setMollieResults(null);
            const mollieError = err instanceof Error ? err.message : t`Unbekannter Fehler`;
            showToast('error', t`Fehler beim Mollie-Verbindungstest: ${mollieError}`);
        }
        setMollieChecking(false);
    };

    const handleSendTestMail = async () => {
        if (!isSuperAdmin) return;
        setSendingTestMail(true);
        try {
            const data = await apiMutate<TestEmailResponse>('/api/management/settings/test-email', 'POST', {});
            const sentTo = data.sent_to;
            showToast('success', t`Test-E-Mail gesendet an ${sentTo}.`);
        } catch (err: unknown) {
            const mailError = err instanceof Error ? err.message : t`Unbekannter Fehler`;
            showToast('error', t`Fehler beim Senden: ${mailError}`);
        }
        setSendingTestMail(false);
    };

    let reactTime = 'Unbekannt';
    if (typeof __APP_BUILD_TIME__ !== 'undefined') {
        reactTime = new Date(__APP_BUILD_TIME__).toLocaleString('de-DE');
    }

    const isImpressumMissing = isSuperAdmin && !termsLoading && (!billingDetails?.bank_holder || !billingDetails?.company_street || !billingDetails?.company_zip || !billingDetails?.company_city || !billingDetails?.bank_iban);

    return (
        <div className="p-4 md:p-10 mx-auto w-full flex flex-col gap-8">
            <div className="border-b border-base-300 pb-4">
                <h1 className="text-4xl font-bold"><Trans>System-Einstellungen</Trans></h1>
            </div>

            <nav aria-label={t`Einstellungsbereiche`} className="flex flex-wrap gap-2">
                {isSuperAdmin && <a href="#settings-prices" className="link link-primary inline-flex min-h-11 items-center rounded-box border border-base-300 px-3"><Trans>Preise</Trans></a>}
                <a href="#settings-billing" className="link link-primary inline-flex min-h-11 items-center rounded-box border border-base-300 px-3"><Trans>Bankverbindung & Impressum</Trans></a>
                {isSuperAdmin && <a href="#settings-brand" className="link link-primary inline-flex min-h-11 items-center rounded-box border border-base-300 px-3"><Trans>Markeneinstellungen</Trans></a>}
                <a href="#settings-watermark" className="link link-primary inline-flex min-h-11 items-center rounded-box border border-base-300 px-3"><Trans>Bildschutz</Trans></a>
                {isSuperAdmin && <a href="#settings-calculator" className="link link-primary inline-flex min-h-11 items-center rounded-box border border-base-300 px-3"><Trans>Paket-Rechner</Trans></a>}
            </nav>

            {isImpressumMissing && (
                <div className="alert alert-error shadow-sm">
                    <span className="iconify mdi--alert-circle text-xl"></span>
                    <div>
                        <h3 className="font-bold"><Trans>Impressum & Bankdaten unvollständig!</Trans></h3>
                        <p className="text-sm"><Trans>Bitte fülle alle Pflichtfelder (*) aus, um den Rechnungs- und
                            Bestellprozess zu aktivieren.</Trans></p>
                    </div>
                </div>
            )}

            {/* ES-11: price edits are super_admin writes server-side — a
                normal admin must not see active editors whose save 403s. */}
            {isSuperAdmin ? (
                <section id="settings-prices" aria-label={t`Preise`} className="scroll-mt-24">
                    <PricingSettingsTabs/>
                </section>
            ) : (
                <p className="text-sm opacity-70" role="status"><Trans>Nur Super-Admins können Preise bearbeiten.</Trans></p>
            )}

            <section id="settings-billing" aria-label={t`Bankverbindung & Impressum`} className="scroll-mt-24">
                <BillingDetailsCard/>
            </section>
            {isSuperAdmin && (
                <section id="settings-brand" aria-label={t`Markeneinstellungen`} className="scroll-mt-24">
                    <BrandSettingsCard/>
                </section>
            )}
            <section id="settings-watermark" aria-label={t`Bildschutz`} className="scroll-mt-24">
                <WatermarkSettingsCard/>
            </section>

            {/* `CalculatorSettingsCard` reads the full (super_admin-only)
                license-terms payload — gate it like `BrandSettingsCard`. */}
            {isSuperAdmin && (
                <section id="settings-calculator" aria-label={t`Paket-Rechner`} className="scroll-mt-24">
                    <CalculatorSettingsCard/>
                </section>
            )}

            {isSuperAdmin && (
                <div className="card bg-base-100 border border-base-300 shadow-sm">
                    <div className="card-body">
                        <h2 className="card-title text-xl"><Trans>SMTP-Verbindungstest</Trans></h2>
                        <p className="text-sm opacity-70"><Trans>Sendet eine Test-E-Mail über den konfigurierten Mailer an deine eigene (Administrator-)Adresse.</Trans></p>
                        <div className="form-actions mt-6">
                            <button
                                className="btn btn-primary"
                                data-testid="send-test-email"
                                disabled={sendingTestMail}
                                onClick={handleSendTestMail}
                            >
                                {sendingTestMail
                                    ? <span className="loading loading-spinner"></span>
                                    : <Trans>Test-E-Mail senden</Trans>}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {isSuperAdmin && (
                <div className="card bg-base-100 border border-base-300 shadow-sm" data-testid="mollie-check-card">
                    <div className="card-body">
                        <h2 className="card-title text-xl"><Trans>Mollie-Verbindungstest</Trans></h2>
                        <p className="text-sm opacity-70"><Trans>Prüft die Mollie-Konfiguration (Schlüssel-Modus, Webhook-URL,
                            Methodenliste, Konto und Zahlungsbereitschaft) — nur bei explizitem Klick.</Trans></p>
                        <div className="form-actions mt-6">
                            <button
                                className="btn btn-primary"
                                data-testid="mollie-check-button"
                                disabled={mollieChecking}
                                onClick={handleMollieCheck}
                            >
                                {mollieChecking
                                    ? <span className="loading loading-spinner"></span>
                                    : <Trans>Verbindung testen</Trans>}
                            </button>
                        </div>
                        {mollieResults && (
                            <ul className="mt-2 flex flex-col gap-1">
                                {mollieResults.map((finding) => (
                                    <li
                                        key={finding.key}
                                        className="flex items-center gap-2 text-sm"
                                        data-testid="mollie-check-result"
                                        data-key={finding.key}
                                        data-status={finding.status}
                                    >
                                        <span className={`iconify ${MOLLIE_CHECK_STATUS_STYLES[finding.status].icon} ${MOLLIE_CHECK_STATUS_STYLES[finding.status].text}`}></span>
                                        <span>{finding.message}</span>
                                    </li>
                                ))}
                            </ul>
                        )}
                    </div>
                </div>
            )}

            <div className="mt-8 pt-8 border-t border-base-300">
                <div
                    className="text-sm opacity-60 font-mono bg-base-200 p-4 rounded-box border border-base-300 shadow-sm leading-relaxed">
                    <div className="text-primary font-bold mb-2 text-base"><Trans>Systeminformationen</Trans></div>
                    <div className="grid grid-cols-2 gap-2">
                        <span className="font-semibold text-primary"><Trans>Datenbank Version:</Trans></span> <span
                        className="font-bold text-primary">{sysInfo ? 'v' + sysInfo.db_version : t`Lädt...`}</span>
                        <span className="font-semibold"><Trans>React Build:</Trans></span> <span>{reactTime}</span>
                        <span className="font-semibold"><Trans>Laravel Update:</Trans></span>
                        <span>{sysInfo ? new Date(sysInfo.laravel_build_time).toLocaleString('de-DE') : t`Lädt...`}</span>
                        {sysInfo && <><span className="font-semibold"><Trans>Backend:</Trans></span> <span><Trans>PHP</Trans> {sysInfo.php_version} / <Trans>Laravel</Trans> {sysInfo.laravel_version}</span></>}
                    </div>
                </div>
            </div>
        </div>
    );
}
