import { useEffect, useRef, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import PublicPageLayout from './components/PublicPageLayout';
import ErrorMessage from './components/ErrorMessage';
import { fetchJoinContract, submitJoin } from '../logic/useContractJoin';

/** VT-07: a dead token link must say what happened and what to do next. */
function tokenLoadHint(status: number | null): string {
    if (status === 410) return t`Dieser Link ist abgelaufen. Bitte fordere beim Anbieter, der dir diesen Link geschickt hat, einen neuen Link an.`;
    if (status === 404) return t`Dieser Link ist ungültig. Bitte prüfe den Link oder fordere beim Anbieter, der ihn geschickt hat, einen neuen Link an.`;
    return t`Der Vertrag konnte nicht geladen werden. Bitte versuche es erneut oder wende dich an den Anbieter, der dir diesen Link geschickt hat.`;
}

function errorStatus(err: unknown): number | null {
    if (err instanceof Error && typeof (err as unknown as { status?: unknown }).status === 'number') {
        return (err as unknown as { status: number }).status;
    }
    return null;
}

function ContractLoadingView() {
    return <PublicPageLayout>
        <div className="flex h-full items-center justify-center" role="status">
            <span className="loading loading-spinner loading-lg text-primary" aria-hidden="true"></span>
            <span className="sr-only"><Trans>Vertrag wird geladen…</Trans></span>
        </div>
    </PublicPageLayout>;
}

export default function ContractJoinView() {
    const { token } = useParams<{ token: string }>();

    if (!token) return <ContractLoadingView />;

    // A join token identifies a separate identity/consent scope. Remounting this
    // boundary prevents form state or an old submission from crossing tokens.
    return <ContractJoinTokenView key={token} token={token} />;
}

function ContractJoinTokenView({ token }: { token: string }) {
    const navigate = useNavigate();

    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [errorCode, setErrorCode] = useState<number | null>(null);
    const [loadFailed, setLoadFailed] = useState(false);

    const [name, setName] = useState('');
    const [email, setEmail] = useState('');
    const [partyData, setPartyData] = useState({
        company: '',
        street: '',
        zip: '',
        city: '',
        country: '',
        uid: '',
    });
    const [acceptPrivacy, setAcceptPrivacy] = useState(false);
    const [isJoining, setIsJoining] = useState(false);
    const [submitted, setSubmitted] = useState(false);
    const viewActive = useRef(true);

    useEffect(() => {
        viewActive.current = true;
        return () => { viewActive.current = false; };
    }, []);

    useEffect(() => {
        let active = true;
        // The check is a token/availability probe; the form itself no longer
        // depends on role metadata (#508).
        fetchJoinContract(token)
            .then(() => {
                if (!active) return;
                setLoading(false);
            })
            .catch((err: unknown) => {
                if (!active) return;
                setError(err instanceof Error ? err.message : String(err));
                setErrorCode(errorStatus(err));
                setLoadFailed(true);
                setLoading(false);
            });
        return () => { active = false; };
    }, [token]);

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!token) return;
        setIsJoining(true);
        setError('');
        try {
            await submitJoin(token, name, email, partyData);
            if (viewActive.current) {
                setSubmitted(true);
            }
        } catch (err: unknown) {
            if (viewActive.current) {
                setError(err instanceof Error ? err.message : String(err));
            }
        } finally {
            if (viewActive.current) {
                setIsJoining(false);
            }
        }
    };

    if (loading) return <ContractLoadingView />;

    if (loadFailed) return (
        <PublicPageLayout>
            <div className="flex h-full items-center justify-center p-4">
                <div className="w-full max-w-md">
                    <ErrorMessage message={error} className="shadow-lg mx-auto" />
                    <p className="text-sm text-base-content/70 mt-4" role="status" data-testid="contract-token-load-hint">{tokenLoadHint(errorCode)}</p>
                    <div className="flex flex-wrap gap-2 mt-4">
                        <button type="button" onClick={() => window.location.reload()} className="btn btn-outline min-h-11"><Trans>Erneut versuchen</Trans></button>
                        <button type="button" onClick={() => navigate('/')} className="btn btn-primary min-h-11"><Trans>Zur Startseite</Trans></button>
                    </div>
                </div>
            </div>
        </PublicPageLayout>
    );

    return (
        <PublicPageLayout>
            <div className="flex min-h-full items-center justify-center p-4">
                <div className="card w-full max-w-md bg-base-100 shadow-2xl">
                    <div className="card-body">
                        <h2 className="card-title text-2xl mb-1"><Trans>Vertrag beitreten</Trans></h2>
                        <p className="text-base-content/70 mb-6"><Trans>Bitte gib deine Daten an.</Trans></p>

                        {submitted ? (
                            <div role="status" data-testid="contract-join-mail-sent" className="alert alert-success">
                                <span className="iconify mdi--email-check-outline text-xl" aria-hidden="true"></span>
                                <span><Trans>Wir haben deinen persönlichen Link an {email} gesendet. Bitte öffne ihn aus der E-Mail, um den Vertrag zu unterschreiben.</Trans></span>
                            </div>
                        ) : (
                            <>
                                {error && <ErrorMessage message={error} className="mb-4" />}

                                <form onSubmit={handleSubmit} className="grid grid-cols-1 gap-4">
                                    <div className="form-control">
                                        <label className="label" htmlFor="contract-join-name"><span className="label-text font-bold"><Trans>Dein Name</Trans></span></label>
                                        <input id="contract-join-name" type="text" required value={name} onChange={e => setName(e.target.value)} className="input input-bordered" placeholder={t`z.B. Maria Muster`} />
                                    </div>
                                    <div className="form-control">
                                        <label className="label" htmlFor="contract-join-email"><span className="label-text font-bold"><Trans>Deine E-Mail</Trans></span></label>
                                        <input id="contract-join-email" type="email" required value={email} onChange={e => setEmail(e.target.value)} className="input input-bordered" placeholder={t`maria@beispiel.de`} />
                                    </div>
                                    <fieldset className="grid grid-cols-1 gap-4">
                                        <legend className="font-bold"><Trans>Angaben für den Vertragsparteien-Block</Trans></legend>
                                        <p className="text-sm text-base-content/70"><Trans>Diese optionalen Angaben erscheinen im Vertragsparteien-Block. Du kannst sie auch später auf der Signierseite ergänzen.</Trans></p>
                                        <div className="form-control">
                                            <label className="label" htmlFor="contract-join-company"><span className="label-text font-bold"><Trans>Firma</Trans></span></label>
                                            <input id="contract-join-company" value={partyData.company} onChange={e => setPartyData({...partyData, company: e.target.value})} className="input input-bordered" />
                                        </div>
                                        <div className="form-control">
                                            <label className="label" htmlFor="contract-join-street"><span className="label-text font-bold"><Trans>Straße</Trans></span></label>
                                            <input id="contract-join-street" value={partyData.street} onChange={e => setPartyData({...partyData, street: e.target.value})} className="input input-bordered" />
                                        </div>
                                        <div className="grid grid-cols-2 gap-4">
                                            <div className="form-control">
                                                <label className="label" htmlFor="contract-join-zip"><span className="label-text font-bold"><Trans>PLZ</Trans></span></label>
                                                <input id="contract-join-zip" value={partyData.zip} onChange={e => setPartyData({...partyData, zip: e.target.value})} className="input input-bordered" />
                                            </div>
                                            <div className="form-control">
                                                <label className="label" htmlFor="contract-join-city"><span className="label-text font-bold"><Trans>Ort</Trans></span></label>
                                                <input id="contract-join-city" value={partyData.city} onChange={e => setPartyData({...partyData, city: e.target.value})} className="input input-bordered" />
                                            </div>
                                        </div>
                                        <div className="form-control">
                                            <label className="label" htmlFor="contract-join-country"><span className="label-text font-bold"><Trans>Land</Trans></span></label>
                                            <input id="contract-join-country" value={partyData.country} onChange={e => setPartyData({...partyData, country: e.target.value})} className="input input-bordered" />
                                        </div>
                                        <div className="form-control">
                                            <label className="label" htmlFor="contract-join-uid"><span className="label-text font-bold"><Trans>UID-Nummer</Trans></span></label>
                                            <input id="contract-join-uid" value={partyData.uid} onChange={e => setPartyData({...partyData, uid: e.target.value})} className="input input-bordered" />
                                        </div>
                                    </fieldset>

                                    <div className="form-control mt-4">
                                        <label className="cursor-pointer label justify-start gap-3 p-3 rounded-box hover:bg-base-300/50 transition-colors">
                                            <input type="checkbox" required className="checkbox checkbox-primary mt-0.5 shrink-0" checked={acceptPrivacy} onChange={e => setAcceptPrivacy(e.target.checked)} />
                                            <span className="label-text text-sm leading-tight">
                                                <Trans>Ich habe die <a href="/privacy" target="_blank" rel="noopener noreferrer" className="link link-primary">Datenschutzerklärung</a> gelesen und akzeptiert.</Trans>
                                            </span>
                                        </label>
                                    </div>

                                    <div className="form-control mt-6">
                                        <button type="submit" disabled={isJoining} className="btn btn-primary w-full text-lg min-h-11">
                                            {isJoining ? <><span className="loading loading-spinner" aria-hidden="true"></span><span className="sr-only"><Trans>Wird geladen…</Trans></span></> : t`Link per E-Mail anfordern`}
                                        </button>
                                    </div>
                                </form>
                            </>
                        )}
                    </div>
                </div>
            </div>
        </PublicPageLayout>
    );
}
