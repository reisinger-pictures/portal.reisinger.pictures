import { useEffect, useRef, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import PublicPageLayout from './components/PublicPageLayout';
import ErrorMessage from './components/ErrorMessage';
import { fetchJoinContract, submitJoin, JoinContractResponse } from '../logic/useContractJoin';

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
    const [contract, setContract] = useState<JoinContractResponse | null>(null);

    const [name, setName] = useState('');
    const [email, setEmail] = useState('');
    const [selectedRoles, setSelectedRoles] = useState<string[]>([]);
    const [acceptPrivacy, setAcceptPrivacy] = useState(false);
    const [isJoining, setIsJoining] = useState(false);
    const viewActive = useRef(true);

    useEffect(() => {
        viewActive.current = true;
        return () => { viewActive.current = false; };
    }, []);

    useEffect(() => {
        let active = true;
        fetchJoinContract(token)
            .then(data => {
                if (!active) return;
                setContract(data);
                setLoading(false);
            })
            .catch((err: unknown) => {
                if (!active) return;
                setError(err instanceof Error ? err.message : String(err));
                setErrorCode(errorStatus(err));
                setLoading(false);
            });
        return () => { active = false; };
    }, [token]);

    const handleRoleToggle = (role: string) => {
        if (selectedRoles.includes(role)) {
            setSelectedRoles(selectedRoles.filter(r => r !== role));
        } else {
            if (!contract?.allow_multiple_roles && selectedRoles.length >= 1) {
                setSelectedRoles([role]);
            } else {
                setSelectedRoles([...selectedRoles, role]);
            }
        }
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!token || selectedRoles.length === 0) return;
        setIsJoining(true);
        setError('');
        try {
            const result = await submitJoin(token, name, email, selectedRoles);
            if (viewActive.current) {
                navigate(`/contracts/sign/${result.personal_token}`, { replace: true });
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

    if (error && !contract) return (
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

    // VT-01: the backend join validation requires at least one role from
    // `available_roles` (`roles` is `required|array|min:1` plus
    // `Rule::in(available_roles)`), so a contract without roles can never be
    // joined. Never render the form with a permanently disabled submit for
    // that state; explain it and give a way back/contact instead.
    const hasNoRoles = contract !== null && (contract.available_roles?.length ?? 0) === 0;

    if (hasNoRoles) return (
        <PublicPageLayout>
            <div className="flex h-full items-center justify-center p-4">
                <div className="card w-full max-w-md bg-base-100 shadow-2xl">
                    <div className="card-body">
                        <h2 className="card-title text-2xl mb-1"><Trans>Vertrag beitreten</Trans></h2>
                        <div role="alert" className="alert alert-warning mb-4">
                            <span className="iconify mdi--alert-circle text-xl"></span>
                            <span><Trans>Diesem Vertrag sind noch keine Rollen zugeordnet. Bitte wende dich an den Anbieter.</Trans></span>
                        </div>
                        <p className="text-base-content/70 mb-6"><Trans>Ohne Rolle ist ein Beitritt nicht möglich. Bitte frage den Anbieter, der dir diesen Link geschickt hat, um einen korrigierten Link.</Trans></p>
                        <button type="button" onClick={() => navigate('/')} className="btn btn-primary w-full">
                            <Trans>Zur Startseite</Trans>
                        </button>
                    </div>
                </div>
            </div>
        </PublicPageLayout>
    );

    return (
        <PublicPageLayout>
            <div className="flex h-full items-center justify-center p-4">
                <div className="card w-full max-w-md bg-base-100 shadow-2xl">
                    <div className="card-body">
                        <h2 className="card-title text-2xl mb-1"><Trans>Vertrag beitreten</Trans></h2>
                        <p className="text-base-content/70 mb-6"><Trans>Bitte gib deine Daten an und wähle deine Rolle.</Trans></p>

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

                            <div className="form-control">
                                <label className="label"><span className="label-text font-bold"><Trans>Deine Rolle</Trans></span></label>
                                <p className="text-xs text-base-content/50 mb-2">
                                    {contract?.allow_multiple_roles ? t`Mehrfachauswahl möglich` : t`Bitte wähle eine Rolle`}
                                </p>
                                <div className="flex flex-wrap gap-2">
                                    {contract?.available_roles.map(role => (
                                        <button type="button" key={role}
                                            onClick={() => handleRoleToggle(role)}
                                            aria-pressed={selectedRoles.includes(role)}
                                            className={`btn min-h-11 ${selectedRoles.includes(role) ? 'btn-primary' : 'btn-outline'}`}>
                                            {role}
                                            {selectedRoles.includes(role) && <span className="iconify mdi--check ml-1"></span>}
                                        </button>
                                    ))}
                                </div>
                            </div>

                            <div className="form-control mt-4">
                            <label className="cursor-pointer label justify-start gap-3 p-3 rounded-box hover:bg-base-300/50 transition-colors">
                                <input type="checkbox" required className="checkbox checkbox-primary mt-0.5 shrink-0" checked={acceptPrivacy} onChange={e => setAcceptPrivacy(e.target.checked)} />
                                <span className="label-text text-sm leading-tight">
                                    <Trans>Ich habe die <a href="/privacy" target="_blank" rel="noopener noreferrer" className="link link-primary">Datenschutzerklärung</a> gelesen und akzeptiert.</Trans>
                                </span>
                            </label>
                            </div>

                            <div className="form-control mt-6">
                                <button type="submit" disabled={isJoining || selectedRoles.length === 0} className="btn btn-primary w-full text-lg min-h-11">
                                    {isJoining ? <><span className="loading loading-spinner" aria-hidden="true"></span><span className="sr-only"><Trans>Wird geladen…</Trans></span></> : t`Vertrag ansehen und unterschreiben`}
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            </div>
        </PublicPageLayout>
    );
}
