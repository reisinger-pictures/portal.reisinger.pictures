import { useEffect, useRef, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import PublicPageLayout from './components/PublicPageLayout';
import ErrorMessage from './components/ErrorMessage';
import ContractIdentityUpload from './ContractIdentityUpload';
import { apiDownload } from '../api';
import {
    fetchPreviewContract,
    fetchSignContract,
    saveSignPartyData,
    sendPageExit,
    submitSign,
    SignContractPartyData,
    SignContractResponse,
} from '../logic/useContractJoin';
import { useContractHeartbeat } from '../logic/useContractHeartbeat';
import { calcAge } from '../logic/utils';
import { formatEuro, formatPercent } from '../logic/formatCurrency';
import { sanitizeHtml } from '../logic/sanitizeHtml';
import {
    calculateContractTotal,
    calculateWireLineTotal,
    normalizeContractSnapshot,
} from '../logic/contractPricing';

type ContractItem = SignContractResponse['contract']['items'][number];

function contractItemTotal(item: ContractItem): number {
    return calculateWireLineTotal([item]);
}

function resolveContractTotal(contract: SignContractResponse['contract']): number {
    if (typeof contract.total === 'number' && Number.isSafeInteger(contract.total) && contract.total >= 0) {
        return contract.total;
    }

    // Explicit compatibility boundary for responses predating contract.total.
    // The shared normalizer also rejects unknown/malformed legacy lines.
    const snapshot = normalizeContractSnapshot(contract.items, contract.discounts);
    return calculateContractTotal(snapshot);
}

/** VT-07: classify a dead personal token instead of a bare backend text. */
function tokenLoadHint(status: number | null): string {
    if (status === 410) return t`Dieser Link ist abgelaufen. Bitte fordere beim Anbieter, der dir diesen Link geschickt hat, einen neuen Link an.`;
    if (status === 404) return t`Dieser Link ist ungültig. Bitte prüfe den Link oder fordere beim Anbieter, der ihn geschickt hat, einen neuen Link an.`;
    return t`Der Vertrag konnte nicht geladen werden. Bitte versuche es erneut oder wende dich an den Anbieter, der dir diesen Link geschickt hat.`;
}

const PARTY_DATA_FIELDS = ['company', 'street', 'zip', 'city', 'country', 'uid'] as const;

function partyDataIsIncomplete(partyData: SignContractResponse['party_data']): boolean {
    return !partyData || PARTY_DATA_FIELDS.some(field => !partyData[field]?.trim());
}

function errorStatus(err: unknown): number | null {
    if (err instanceof Error && typeof (err as unknown as { status?: unknown }).status === 'number') {
        return (err as unknown as { status: number }).status;
    }
    return null;
}

/** Preview errors are management errors, not a dead personal signing link. */
function previewLoadHint(status: number | null): string {
    if (status === 401 || status === 403) return t`Du hast keine Berechtigung für diese Vorschau.`;
    if (status === 404) return t`Dieser Vertrag wurde nicht gefunden.`;
    return t`Die Vorschau konnte nicht geladen werden. Bitte versuche es erneut.`;
}

/**
 * 409/410 responses of the content endpoint carry `download_available`
 * (`signed || closed`) in the JSON body, which `handleApiError` exposes as
 * `ApiError.info`. Anything else (network error, 404, malformed body) stays
 * false and simply hides the download action.
 */
function downloadAvailableFromError(err: unknown): boolean {
    if (typeof err !== 'object' || err === null || !('info' in err)) return false;
    const info = (err as { info?: unknown }).info;
    return typeof info === 'object' && info !== null
        && (info as { download_available?: unknown }).download_available === true;
}

function ContractLoadingView() {
    return <PublicPageLayout>
        <div className="flex h-full items-center justify-center" role="status">
            <span className="loading loading-spinner loading-lg text-primary" aria-hidden="true"></span>
            <span className="sr-only"><Trans>Vertrag wird geladen…</Trans></span>
        </div>
    </PublicPageLayout>;
}

export default function ContractSignView({ preview = false }: { preview?: boolean }) {
    const { token, contractId } = useParams<{ token?: string; contractId?: string }>();

    if (preview) {
        if (!contractId) return <ContractLoadingView />;
        return <ContractContentView key={`preview-${contractId}`} preview contractId={contractId} />;
    }

    if (!token) return <ContractLoadingView />;

    // A personal token identifies a separate consent/signing scope. Remounting
    // this boundary prevents any state or in-flight result from crossing tokens.
    return <ContractContentView key={token} token={token} />;
}

function ContractContentView({ token, contractId, preview = false }: {
    token?: string;
    contractId?: string;
    preview?: boolean;
}) {
    const navigate = useNavigate();

    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [errorCode, setErrorCode] = useState<number | null>(null);
    const [data, setData] = useState<SignContractResponse | null>(null);
    const [acceptContract, setAcceptContract] = useState(false);
    const [earlyPerformanceRequested, setEarlyPerformanceRequested] = useState(false);
    const [earlyPerformanceAcknowledged, setEarlyPerformanceAcknowledged] = useState(false);
    const [isSigning, setIsSigning] = useState(false);
    const [signed, setSigned] = useState(false);
    const [contractClosed, setContractClosed] = useState(false);
    const [contentVersion, setContentVersion] = useState<number | null>(null);
    const [isStale, setIsStale] = useState(false);
    const [identityVerified, setIdentityVerified] = useState(false);
    const [downloadAvailable, setDownloadAvailable] = useState(false);
    const [isDownloading, setIsDownloading] = useState(false);
    const [downloadError, setDownloadError] = useState('');
    const [partyDataSaving, setPartyDataSaving] = useState(false);
    const [partyDataError, setPartyDataError] = useState('');
    const [partyDataFormVisible, setPartyDataFormVisible] = useState(false);
    const [savedPartyData, setSavedPartyData] = useState<SignContractPartyData | null>(null);
    const pageExitSent = useRef(false);

    useEffect(() => {
        let active = true;
        const request = preview
            ? fetchPreviewContract(contractId ?? '')
            : fetchSignContract(token ?? '');
        request
            .then(result => {
                if (!active) return;
                setData(result);
                setSavedPartyData(result.party_data ?? null);
                // Sticky: once shown for missing data the form must not vanish
                // when the last missing field is typed (dirty until saved).
                if (partyDataIsIncomplete(result.party_data)) setPartyDataFormVisible(true);
                setContentVersion(result.contract.content_version);
                setLoading(false);
            })
            .catch((err: unknown) => {
                if (!active) return;
                setError(err instanceof Error ? err.message : String(err));
                setErrorCode(errorStatus(err));
                setDownloadAvailable(!preview && downloadAvailableFromError(err));
                setLoading(false);
            });
        return () => { active = false; };
    }, [preview, contractId, token]);

    const handleStale = () => setIsStale(true);
    const handleDownloadAvailable = () => {
        setContractClosed(true);
        setDownloadAvailable(true);
    };
    // The preview never polls: no heartbeat, no stale detection, no audit row.
    useContractHeartbeat(preview ? undefined : token, contentVersion, signed, handleStale, 5000, handleDownloadAvailable);

    useEffect(() => {
        // Page-exit telemetry belongs to a real signing session only.
        if (preview || !token) return;
        pageExitSent.current = false;
        const onPageExit = () => {
            if (pageExitSent.current) return;
            if (document.visibilityState !== 'hidden') return;
            pageExitSent.current = true;
            sendPageExit(token);
        };
        document.addEventListener('visibilitychange', onPageExit);
        return () => {
            document.removeEventListener('visibilitychange', onPageExit);
        };
    }, [preview, token]);

    const partyDataDirty = PARTY_DATA_FIELDS.some(field =>
        (data?.party_data?.[field] ?? '') !== (savedPartyData?.[field] ?? ''));
    const partyDataEditsDisabled = partyDataSaving || isSigning;

    const handleSign = async () => {
        if (preview || !token || contentVersion === null || isSigning || partyDataSaving || partyDataDirty) return;
        setIsSigning(true);
        setError('');
        try {
            await submitSign(token, contentVersion, earlyPerformanceRequested, earlyPerformanceAcknowledged);
            setSigned(true);
        } catch (err: unknown) {
            setError(err instanceof Error ? err.message : String(err));
        } finally {
            setIsSigning(false);
        }
    };

    const handlePartyDataSave = async (adoptExisting = false) => {
        if (preview || !token || !data || partyDataSaving || isSigning) return;
        setPartyDataSaving(true);
        setPartyDataError('');
        try {
            const result = await saveSignPartyData(
                token,
                adoptExisting
                    ? { adopt_existing: true }
                    : {
                        company: data.party_data?.company ?? null,
                        street: data.party_data?.street ?? null,
                        zip: data.party_data?.zip ?? null,
                        city: data.party_data?.city ?? null,
                        country: data.party_data?.country ?? null,
                        uid: data.party_data?.uid ?? null,
                    },
            );
            setPartyDataFormVisible(true);
            setSavedPartyData(result.party_data ?? null);
            setData(current => current
                ? {
                    ...current,
                    contract: {
                        ...current.contract,
                        parties: result.parties,
                    },
                    party_data: result.party_data,
                    existing_customer_match: result.existing_customer_match,
                }
                : current);
        } catch (err: unknown) {
            setPartyDataError(err instanceof Error ? err.message : String(err));
        } finally {
            setPartyDataSaving(false);
        }
    };

    /**
     * Download the signed contract through this party's personal token. The
     * backend authorizes the token itself (signed party or closed contract);
     * the button is only the UI offer.
     */
    const handleDownload = async () => {
        if (preview || !token || isDownloading) return;
        setIsDownloading(true);
        setDownloadError('');
        try {
            const {blob, filename} = await apiDownload(`/api/contracts/sign/${encodeURIComponent(token)}/download`);
            const objectUrl = URL.createObjectURL(blob);
            const anchor = document.createElement('a');
            anchor.href = objectUrl;
            anchor.download = filename ?? 'Vertrag.pdf';
            anchor.rel = 'noopener';
            document.body.appendChild(anchor);
            anchor.click();
            document.body.removeChild(anchor);
            URL.revokeObjectURL(objectUrl);
        } catch (err: unknown) {
            setDownloadError(err instanceof Error ? err.message : String(err));
        } finally {
            setIsDownloading(false);
        }
    };

    const downloadAction = (
        <div className="mt-4 flex flex-col items-center gap-2">
            <button type="button" onClick={() => void handleDownload()} disabled={isDownloading}
                    className="btn btn-outline min-h-11" data-testid="contract-download">
                {isDownloading
                    ? <span className="loading loading-spinner"></span>
                    : <span className="iconify mdi--download" aria-hidden="true"></span>}
                <Trans>Vertrag als PDF herunterladen</Trans>
            </button>
            {downloadError && <p className="text-error text-sm" role="alert">{downloadError}</p>}
        </div>
    );

    if (loading) return <ContractLoadingView />;

    if (error && !data) return (
        <PublicPageLayout>
            <div className="flex h-full items-center justify-center p-4 flex-col">
                <ErrorMessage message={error} className="max-w-md shadow-lg mx-auto" />
                <p className="text-sm text-base-content/70 mt-4 max-w-md text-center" role="status" data-testid="contract-token-load-hint">{preview ? previewLoadHint(errorCode) : tokenLoadHint(errorCode)}</p>
                <div className="flex flex-wrap gap-2 mt-4 justify-center">
                    <button type="button" onClick={() => window.location.reload()} className="btn btn-outline min-h-11"><Trans>Erneut versuchen</Trans></button>
                    <button onClick={() => navigate('/')} className="btn btn-ghost min-h-11"><Trans>Zurück zur Startseite</Trans></button>
                </div>
                {!preview && downloadAvailable && downloadAction}
            </div>
        </PublicPageLayout>
    );

    if (signed && !preview) {
        const signerName = data?.signer.name;
        const signerEmail = data?.signer.email;
        return (
            <PublicPageLayout>
                <div className="flex h-full items-center justify-center p-4">
                    <div className="card w-full max-w-md bg-base-100 shadow-2xl">
                        <div className="card-body text-center">
                            <span className="iconify mdi--check-circle text-success text-6xl mx-auto"></span>
                            <h2 className="card-title text-2xl justify-center mt-4"><Trans>Vertrag unterschrieben!</Trans></h2>
                            <p className="text-base-content/70"><Trans>Vielen Dank, {signerName}.</Trans></p>
                            <div role="status" data-testid="contract-signed-next-step">
                                <p className="text-base-content/70 mt-2"><Trans>Deine Unterschrift ist gespeichert.</Trans></p>
                                {signerEmail
                                    ? <p className="text-base-content/70"><Trans>Deine unterschriftsbezogenen Bestätigungs- und Vertragsdokumente werden nach deiner Unterschrift per E-Mail an {signerEmail} gesendet.</Trans></p>
                                    : <p className="text-base-content/70"><Trans>Ohne E-Mail-Adresse können wir dir keine Bestätigung senden. Du kannst deinen unterschriebenen Vertrag aber jederzeit über den Download-Button herunterladen.</Trans></p>}
                            </div>
                            {downloadAction}
                            <button type="button" onClick={() => navigate('/')} className="btn btn-primary mt-4 min-h-11"><Trans>Zur Startseite</Trans></button>
                        </div>
                    </div>
                </div>
            </PublicPageLayout>
        );
    }

    const items = data?.contract.items ?? [];
    const discounts = data?.contract.discounts ?? [];
    const grandTotal = data ? resolveContractTotal(data.contract) : 0;
    // The contract-wide deadline only concerns the signer whose document was
    // invalidated; a co-signer must not be told to re-upload (#345).
    const identityDocumentOnFile = data?.contract.identity_document_on_file === true;
    const identityGateSatisfied = identityVerified || identityDocumentOnFile;
    const withdrawal = data?.contract.withdrawal;
    const earlyPerformance = data?.contract.early_performance;
    const withdrawalNotStarted = withdrawal?.available === true
        && (withdrawal.ends_at === null || withdrawal.ends_at_label === null);
    const withdrawalEndsAtLabel = withdrawal?.ends_at_label ?? '—';
    const partyData = data?.party_data;
    const partyDataNeedsInput = partyDataIsIncomplete(partyData);


    const resignDeadline = data?.signer.resign_required === true && data.contract.resign_deadline_at
        ? new Date(data.contract.resign_deadline_at).toLocaleString('de-DE')
        : null;
    // Older payloads carry no reason; the identity hint is the established one.
    const resignReason = data?.signer.resign_reason ?? 'identity';

    return (
        <PublicPageLayout>
            <div className="max-w-4xl mx-auto p-4 md:p-10 space-y-8">
                {preview && (
                    <div role="status" data-testid="contract-preview-banner" className="alert alert-info text-info-content shadow-lg">
                        <span className="iconify mdi--eye-outline text-xl" aria-hidden="true"></span>
                        <span><Trans>Vorschau: So sieht der Kunde den Vertrag. Es wird nichts unterschrieben oder versendet.</Trans></span>
                    </div>
                )}
                <div className="card bg-base-100 shadow-xl">
                    <div className="card-body">
                        <h1 className="text-3xl font-bold"><Trans>Vertrag</Trans></h1>
                        <div className="divider"></div>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
                            <div data-testid="contract-signer-info">
                                <p className="font-bold text-base-content/60"><Trans>Unterzeichner</Trans></p>
                                <p>{data?.signer.name}</p>
                                <p>{data?.signer.email ?? t`Keine E-Mail-Adresse`}</p>
                            </div>
                            <div>
                                <p className="font-bold text-base-content/60"><Trans>Rolle</Trans></p>
                                <p>{(data?.signer.roles ?? []).join(', ')}</p>
                            </div>
                        </div>
                        {/* Hinweis aus dem Sign-Payload; die Sperre ist
                            serverseitig im Sign-Endpunkt (#344). */}
                        {data?.contract.identity_document_required && (
                            <div className="alert alert-info text-info-content mt-4" role="status" data-testid="contract-identity-required-explainer">
                                <span className="iconify mdi--information-outline text-xl"></span>
                                <div>
                                    <p className="font-bold"><Trans>Warum ein Ausweis erforderlich ist</Trans></p>
                                    <p className="text-sm mt-1"><Trans>Für diesen Vertrag musst du dich mit einem gültigen Ausweisdokument ausweisen und mindestens 18 Jahre alt sein. Geprüft wird automatisch, ob der Name auf dem Ausweis mit deinem Namen als Unterzeichner übereinstimmt und ob ein gültiges Geburtsdatum mit einem Alter ab 18 Jahren erkannt wird. Die automatische Prüfung ersetzt keine manuelle Kontrolle durch das Studio.</Trans></p>
                                    <p className="text-sm mt-1"><Trans>Ein abgelehntes Dokument wird nicht gespeichert. Ein geprüftes Dokument wird verschlüsselt und privat gespeichert und kann nur von berechtigten Studio-Mitarbeitenden eingesehen werden. Ohne geprüften Ausweis kannst du nicht unterschreiben; eine erfolgreiche Prüfung ist 24 Stunden gültig.</Trans></p>
                                    <p className="text-sm mt-1"><Trans>Wenn die Prüfung fehlschlägt, korrigiere das Foto (vollständig im Bild, gerade, ohne Blendung) oder wähle eine andere Datei und versuche es erneut. Wenn es weiterhin nicht klappt, wende dich an das Studio.</Trans></p>
                                    {identityDocumentOnFile && !identityVerified && (
                                        <p className="text-sm mt-1"><Trans>Ein hinterlegtes Ausweisdokument wird bei der Unterschrift erneut geprüft. Du kannst stattdessen auch ein eigenes Dokument hochladen.</Trans></p>
                                    )}
                                </div>
                            </div>
                        )}
                        {resignDeadline && (
                            <div role="status" data-testid="resign-deadline-hint" className="alert alert-warning mt-4">
                                <span className="iconify mdi--alert-circle text-xl"></span>
                                <span>
                                    {resignReason === 'content'
                                        ? <Trans>Der Vertrag wurde geändert. Bitte prüfe den aktuellen Vertragsinhalt und unterschreibe erneut bis {resignDeadline}.</Trans>
                                        : <Trans>Dein Ausweis wurde für ungültig erklärt. Bitte lade einen neuen Ausweis hoch und unterschreibe erneut bis {resignDeadline}.</Trans>}
                                </span>
                            </div>
                        )}
                    </div>
                </div>

                {data?.contract.parties && data.contract.parties.length > 0 && (
                    <section className="card bg-base-100 shadow-xl" data-testid="contract-parties">
                        <div className="card-body">
                            <h2 className="text-xl font-bold"><Trans>Vertragsparteien</Trans></h2>
                            <ul className="space-y-4">
                                {data.contract.parties.map((party, index) => (
                                    <li key={`${party.kind}-${index}`} className="text-sm">
                                        <p><strong>{party.kind === 'photographer' ? t`Fotograf` : t`Kunde`}:</strong> {party.name}</p>
                                        {party.kind === 'customer' && (
                                            <div className="ml-4">
                                                {party.company && <p>{party.company}</p>}
                                                {party.street && <p>{party.street}</p>}
                                                {(party.zip || party.city) && <p>{[party.zip, party.city].filter(Boolean).join(' ')}</p>}
                                                {party.country && <p>{party.country}</p>}
                                                {party.uid && <p><Trans>UID:</Trans> {party.uid}</p>}
                                            </div>
                                        )}
                                    </li>
                                ))}
                            </ul>
                        </div>
                    </section>
                )}

                {!preview && !signed && data?.signer.party_kind === 'customer'
                    && data.signer.status !== 'signed' && (partyDataNeedsInput || partyDataFormVisible || partyDataDirty) && (
                    <section className="card bg-base-100 shadow-xl" data-testid="contract-party-data-form">
                        <div className="card-body">
                            <h2 className="text-xl font-bold"><Trans>Angaben zur Vertragspartei</Trans></h2>
                            <p className="text-sm text-base-content/70"><Trans>Diese Angaben erscheinen im Vertragsparteien-Block. Sie sind optional und können vor deiner Unterschrift ergänzt werden.</Trans></p>
                            {partyDataError && <ErrorMessage message={partyDataError} className="mb-2" />}
                            {data.existing_customer_match && (
                                <button
                                    type="button"
                                    disabled={partyDataEditsDisabled || partyDataDirty}
                                    onClick={() => void handlePartyDataSave(true)}
                                    className="btn btn-outline min-h-11"
                                    data-testid="contract-party-data-adopt"
                                >
                                    <Trans>Gespeicherte Kundendaten übernehmen</Trans>
                                </button>
                            )}
                            <div className="grid grid-cols-1 gap-3">
                                {([
                                    ['company', t`Firma`],
                                    ['street', t`Straße`],
                                    ['zip', t`PLZ`],
                                    ['city', t`Ort`],
                                    ['country', t`Land`],
                                    ['uid', t`UID-Nummer`],
                                ] as const).map(([field, label]) => (
                                    <div className="form-control" key={field}>
                                        <label className="label" htmlFor={`contract-party-${field}`}>
                                            <span className="label-text font-bold">{label}</span>
                                        </label>
                                        <input
                                            id={`contract-party-${field}`}
                                            disabled={partyDataEditsDisabled}
                                            value={data.party_data?.[field] ?? ''}
                                            onChange={event => setData(current => current
                                                ? {
                                                    ...current,
                                                    party_data: {
                                                        company: null,
                                                        street: null,
                                                        zip: null,
                                                        city: null,
                                                        country: null,
                                                        uid: null,
                                                        ...current.party_data,
                                                        [field]: event.target.value,
                                                    },
                                                }
                                                : current)}
                                            className="input input-bordered"
                                        />
                                    </div>
                                ))}
                            </div>
                            <button
                                type="button"
                                disabled={partyDataEditsDisabled}
                                onClick={() => void handlePartyDataSave()}
                                className="btn btn-primary min-h-11"
                                data-testid="contract-party-data-save"
                            >
                                {partyDataSaving ? <span className="loading loading-spinner" aria-hidden="true"></span> : <Trans>Angaben speichern</Trans>}
                            </button>
                        </div>
                    </section>
                )}

                <div className="card bg-base-100 shadow-xl">
                    <div className="card-body">
                        <h2 className="text-xl font-bold mb-4"><Trans>Vertragsinhalt</Trans></h2>
                        {data?.contract.terms_html?.trim() ? (
                            <div className="editor-content prose max-w-none" dangerouslySetInnerHTML={{ __html: sanitizeHtml(data.contract.terms_html) }} />
                        ) : (
                            <div className="alert alert-warning" role="status" data-testid="contract-terms-missing">
                                <span className="iconify mdi--alert-circle text-xl"></span>
                                <span><Trans>Für diesen Vertrag wurde kein Vertragstext hinterlegt. Bitte wende dich an das Studio, bevor du unterschreibst.</Trans></span>
                            </div>
                        )}
                    </div>
                </div>

                {items.length > 0 && (
                    <div className="card bg-base-100 shadow-xl">
                        <div className="card-body">
                            <h2 className="text-xl font-bold mb-4"><Trans>Leistungen / Positionen</Trans></h2>
                            <div className="overflow-x-auto">
                                <table className="table table-zebra w-full">
                                    <thead>
                                        <tr>
                                            <th><Trans>Position</Trans></th>
                                            <th className="text-right"><Trans>Menge</Trans></th>
                                            <th className="text-right"><Trans>Preis</Trans></th>
                                            <th className="text-right"><Trans>Gesamt</Trans></th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {items.map((item, i) => (
                                            <tr key={i}>
                                                <td>
                                                    <strong>{item.description}</strong>
                                                    {item.notes && <><br /><small className="text-base-content/50">{item.notes}</small></>}
                                                </td>
                                                <td className="text-right">{item.qty}</td>
                                                <td className="text-right">{formatEuro(item.price / 100)}</td>
                                                <td className="text-right">{formatEuro(contractItemTotal(item) / 100)}</td>
                                            </tr>
                                        ))}
                                        {discounts.length > 0 && (
                                            <tr><td colSpan={4} className="text-right font-bold pt-4"><Trans>Zwischensumme</Trans></td></tr>
                                        )}
                                        {discounts.map((d, i) => (
                                            <tr key={`d-${i}`}>
                                                <td colSpan={2}>{d.description}</td>
                                                <td className="text-right text-error">
                                                    {d.type === 'discount_percent' ? formatPercent(d.price) : formatEuro(d.price / 100)}
                                                </td>
                                                <td className="text-right text-error">-</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                    <tfoot>
                                        <tr className="text-lg font-bold">
                                            <td colSpan={3} className="text-right"><Trans>Gesamtbetrag</Trans></td>
                                            <td className="text-right">{formatEuro(grandTotal / 100)}</td>
                                        </tr>
                                    </tfoot>
                                </table>
                            </div>
                        </div>
                    </div>
                )}

                {/* Legacy/invoice snapshot only (#510): new contracts derive
                    the recipient from a customer party at close, so the sign
                    view shows nothing until then. */}
                {data?.contract.billing_details && Object.values(data.contract.billing_details).some(v => v) && (
                    <div className="card bg-base-100 shadow-xl">
                        <div className="card-body">
                            <h2 className="text-xl font-bold mb-4"><Trans>Rechnungsempfänger</Trans></h2>
                            <div className="grid grid-cols-2 gap-2 text-sm">
                                {data.contract.billing_details.name && <><span className="font-bold"><Trans>Name:</Trans></span><span>{data.contract.billing_details.name}</span></>}
                                {data.contract.billing_details.company && <><span className="font-bold"><Trans>Firma:</Trans></span><span>{data.contract.billing_details.company}</span></>}
                                {data.contract.billing_details.street && <><span className="font-bold"><Trans>Straße:</Trans></span><span>{data.contract.billing_details.street}</span></>}
                                {data.contract.billing_details.zip && <><span className="font-bold"><Trans>PLZ:</Trans></span><span>{data.contract.billing_details.zip}</span></>}
                                {data.contract.billing_details.city && <><span className="font-bold"><Trans>Ort:</Trans></span><span>{data.contract.billing_details.city}</span></>}
                                {data.contract.billing_details.email && <><span className="font-bold"><Trans>E-Mail:</Trans></span><span>{data.contract.billing_details.email}</span></>}
                                {(() => {
                                    const bd = data.contract.billing_details.birthdate;
                                    if (!bd) return null;
                                    const birthDate = new Date(bd);
                                    const age = calcAge(birthDate);
                                    const birthDateLabel = birthDate.toLocaleDateString('de-DE');
                                    return <><span className="font-bold">Alter:</span><span><Trans>{age} Jahre (geb. {birthDateLabel})</Trans></span></>;
                                })()}
                            </div>
                        </div>
                    </div>
                )}

                {isStale && (
                    <div className="alert alert-warning shadow-xl" role="alert">
                        <span className="iconify mdi--alert-circle text-xl"></span>
                        <div>
                            <h3 className="font-bold"><Trans>Vertrag wurde geändert</Trans></h3>
                            <p className="text-sm"><Trans>Dieser Vertrag wurde nach dem Öffnen bearbeitet. Bitte lade die Seite neu, um die aktuelle Version zu lesen und zu unterschreiben.</Trans></p>
                            <button onClick={() => window.location.reload()} className="btn btn-warning mt-2 min-h-11">
                                <Trans>Seite neu laden</Trans>
                            </button>
                        </div>
                    </div>
                )}

                {!preview && contractClosed && (
                    <div className="alert alert-info shadow-xl" role="alert" data-testid="contract-closed-alert">
                        <span className="iconify mdi--information-outline text-xl" aria-hidden="true"></span>
                        <div>
                            <p><Trans>Dieser Vertrag ist abgeschlossen. Du kannst ihn als PDF herunterladen.</Trans></p>
                            {downloadAction}
                        </div>
                    </div>
                )}

                {!preview && token && data?.contract.identity_document_required === true && (
                    <ContractIdentityUpload
                        personalToken={token}
                        onVerified={document => setIdentityVerified(document !== null)}
                    />
                )}

                {!preview && withdrawal && (withdrawal.available || withdrawal.instruction_text) && (
                    <div className="card bg-base-100 shadow-xl" data-testid="contract-withdrawal">
                        <div className="card-body">
                            <h2 className="text-xl font-bold"><Trans>Widerruf und Rücktritt</Trans></h2>
                            {withdrawal.available && (
                                <div className="space-y-3" data-testid="contract-withdrawal-window">
                                    {withdrawalNotStarted ? (
                                        <p className="text-sm font-medium">
                                            <Trans>Die Rücktrittsfrist beginnt mit der Unterzeichnung.</Trans>
                                        </p>
                                    ) : (
                                        <>
                                            <p className="text-sm font-medium">
                                                <Trans>Rücktrittsfrist bis {withdrawalEndsAtLabel}</Trans>
                                            </p>
                                            {!withdrawal.open && (
                                                <p className="text-sm text-base-content/70" role="status" data-testid="contract-withdrawal-window-ended">
                                                    <Trans>Die Rücktrittsfrist ist abgelaufen. Ein Widerruf ist über die gesetzlichen Grenzen hinaus nicht mehr möglich.</Trans>
                                                </p>
                                            )}
                                        </>
                                    )}
                                    <a href={withdrawal.function_url ?? '/vertrag-widerrufen'}
                                       className="btn btn-warning min-h-11 w-full sm:w-auto">
                                        <span className="iconify mdi--undo-variant" aria-hidden="true"></span>
                                        <Trans>Vertrag widerrufen</Trans>
                                    </a>
                                    <p className="text-xs text-base-content/70">
                                        <Trans>Die Verwendung des Muster-Widerrufsformulars ist nicht vorgeschrieben. Jede eindeutige Erklärung gegenüber dem Anbieter genügt.</Trans>
                                    </p>
                                </div>
                            )}
                            {withdrawal.instruction_text && (
                                <details className="mt-2" data-testid="contract-withdrawal-instruction">
                                    <summary className="cursor-pointer font-bold inline-flex min-h-11 items-center">
                                        <Trans>Widerrufsbelehrung</Trans>
                                    </summary>
                                    <div className="prose prose-sm max-w-none mt-2 whitespace-pre-wrap"
                                         data-testid="contract-withdrawal-instruction-text">{withdrawal.instruction_text}</div>
                                    {withdrawal.model_form_text && (
                                        <div className="prose prose-sm max-w-none mt-4 border-t border-base-300 pt-4 whitespace-pre-wrap"
                                             data-testid="contract-withdrawal-model-form-text">{withdrawal.model_form_text}</div>
                                    )}
                                </details>
                            )}
                        </div>
                    </div>
                )}

                <div className="card bg-base-100 shadow-xl border-2 border-primary/30">
                    <div className="card-body">
                        <h2 className="text-xl font-bold mb-4 text-primary"><Trans>Verbindliche Unterzeichnung</Trans></h2>

                        {!preview && error && <ErrorMessage message={error} className="mb-4" />}

                        <div className="mb-4" data-testid="contract-legal-links">
                            <h3 className="font-bold mb-1"><Trans>Rechtliche Texte</Trans></h3>
                            <p className="text-sm text-base-content/70"><Trans>Bitte lies diese Texte, bevor du unterschreibst:</Trans></p>
                            <ul className="list-none p-0 m-0">
                                <li><a href="/widerruf" target="_blank" rel="noopener noreferrer" className="link link-primary inline-flex items-center min-h-11"><Trans>Widerrufsbelehrung</Trans></a></li>
                                <li><a href="/privacy" target="_blank" rel="noopener noreferrer" className="link link-primary inline-flex items-center min-h-11"><Trans>Datenschutzerklärung</Trans></a></li>
                            </ul>
                        </div>

                        <div className="alert alert-info text-info-content mb-4">
                            <span className="iconify mdi--information-outline text-xl"></span>
                            <span><Trans>Mit deiner Unterschrift bestätigst du, den Vertrag gelesen zu haben und akzeptierst alle Bedingungen. Deine IP-Adresse und der Zeitpunkt werden im Audit-Trail protokolliert. Details stehen in der </Trans><a href="/privacy" target="_blank" rel="noopener noreferrer" className="link underline font-semibold text-current"><Trans>Datenschutzerklärung</Trans></a><Trans>.</Trans></span>
                        </div>

                        {preview && (
                            <p className="text-sm text-base-content/70" data-testid="contract-preview-readonly">
                                <Trans>In der Vorschau ist keine Unterschrift möglich. Es werden keine Daten gespeichert oder versendet.</Trans>
                            </p>
                        )}

                        {!preview && (
                        <div className="form-control">
                            <label className="cursor-pointer label justify-start gap-3 p-3 rounded-box hover:bg-base-300/50 transition-colors">
                                <input type="checkbox" required disabled={partyDataEditsDisabled} className="checkbox checkbox-primary mt-0.5 shrink-0" checked={acceptContract} onChange={e => setAcceptContract(e.target.checked)} />
                                <span className="label-text font-medium">
                                    <Trans>Ich habe den oben angezeigten Vertrag gelesen und stimme diesem Vertrag sowie der Widerrufsbelehrung verbindlich zu.</Trans>
                                </span>
                            </label>
                        </div>
                        )}

                        {!preview && earlyPerformance && (
                            <div className="mt-4" data-testid="contract-early-performance-consent">
                                <h3 className="font-bold mb-1"><Trans>Vorzeitiger Leistungsbeginn</Trans></h3>
                                <p className="text-sm text-base-content/70 mb-2">
                                    <Trans>Die Leistung darf nur dann vor Ablauf der Rücktrittsfrist beginnen, wenn du den vorzeitigen Leistungsbeginn im ersten Kästchen ausdrücklich verlangst.</Trans>
                                </p>
                                <div className="form-control">
                                    <label className="cursor-pointer label justify-start gap-3 p-3 rounded-box hover:bg-base-300/50 transition-colors">
                                        <input type="checkbox" disabled={partyDataEditsDisabled} className="checkbox checkbox-primary mt-0.5 shrink-0"
                                               checked={earlyPerformanceRequested}
                                               onChange={e => setEarlyPerformanceRequested(e.target.checked)} />
                                        <span className="label-text font-medium">
                                            {earlyPerformance.request_text}
                                        </span>
                                    </label>
                                </div>
                                <div className="form-control mt-2">
                                    <label className="cursor-pointer label justify-start gap-3 p-3 rounded-box hover:bg-base-300/50 transition-colors">
                                        <input type="checkbox" disabled={partyDataEditsDisabled} className="checkbox checkbox-primary mt-0.5 shrink-0"
                                               checked={earlyPerformanceAcknowledged}
                                               onChange={e => setEarlyPerformanceAcknowledged(e.target.checked)} />
                                        <span className="label-text font-medium">
                                            {earlyPerformance.acknowledgement_text}
                                        </span>
                                    </label>
                                </div>
                            </div>
                        )}

                        {!preview && (
                        <div className="mt-6 flex flex-col items-end">
                            {isStale && <p className="text-warning text-sm text-right mb-2"><Trans>Bitte Seite neu laden, um den aktualisierten Vertrag zu unterschreiben.</Trans></p>}
                            {data?.contract.identity_document_required === true && !identityGateSatisfied && (
                                <p className="text-warning text-sm text-right mb-2"><Trans>Bitte zuerst ein gültiges Ausweisdokument hochladen.</Trans></p>
                            )}
                            <button
                                onClick={handleSign}
                                disabled={isSigning || partyDataSaving || partyDataDirty || !acceptContract || isStale || contractClosed
                                    || (data?.contract.identity_document_required === true && !identityGateSatisfied)}
                                className="btn btn-primary btn-lg min-h-11"
                            >
                                {isSigning ? <span className="loading loading-spinner"></span> : ''}
                                {grandTotal > 0 ? t`Zahlungspflichtig abschließen` : t`Verbindlich unterschreiben`}
                            </button>
                        </div>
                        )}
                    </div>
                </div>
            </div>
        </PublicPageLayout>
    );
}
