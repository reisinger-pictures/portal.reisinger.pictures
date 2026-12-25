import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useId, useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Link, useInRouterContext } from 'react-router-dom';
import type { McpRevealResponse, McpToken } from '../api';
import { useAuth } from '../logic/useAuth';
import { copyTextToClipboard } from '../logic/modelContactSheet';
import {
    canRevealMcpToken,
    formatMcpRelativeTime,
    isMcpTokenExpired,
    maskMcpIp,
    mcpScopesWithinCatalog,
    mcpTtlDaysFromSelect,
    mcpTtlSelectForExpiry,
    useMcpAccess,
} from '../logic/useMcpAccess';
import PageLayout from './components/PageLayout';
import ModalShell from './components/ModalShell';
import PasswordInput from './components/PasswordInput';
import McpPermissionPicker from './components/McpPermissionPicker';
import McpIpAllowlistEditor from './components/McpIpAllowlistEditor';
import { useUI } from './components/UIContext';

const createMcpFormSchema = () => z.object({
    name: z.string().min(1, t`Bitte gib einen Namen für den Zugang ein.`),
    ttl_days: z.string(),
    scopes: z.array(z.string()),
    allowed_ip_ranges: z.array(z.string()),
});
type McpFormValues = z.infer<ReturnType<typeof createMcpFormSchema>>;

interface McpCreateResult {
    name: string;
    url: string;
}

function formatMcpDate(value: string | null | undefined): string {
    if (!value) return '—';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '—' : date.toLocaleDateString('de-DE');
}

export default function McpAccessView() {
    "use no memo";
    const inRouter = useInRouterContext();
    const { user, isLoading: authLoading } = useAuth();
    const { showToast } = useUI();
    const enabled = !!user && !authLoading;
    const {
        catalog,
        permissionGroups,
        catalogError,
        catalogLoading,
        tokens,
        tokensError,
        tokensLoading,
        createToken,
        updateToken,
        revokeToken,
        revealToken,
    } = useMcpAccess(enabled);
    const formId = useId();
    const editFormId = useId();
    const nameInputId = `${formId}-name`;
    const ttlSelectId = `${formId}-ttl`;
    const editNameId = `${editFormId}-name`;
    const editTtlId = `${editFormId}-ttl`;
    const [result, setResult] = useState<McpCreateResult | null>(null);
    const [copiedField, setCopiedField] = useState<'create' | 'reveal' | null>(null);
    const [reveal, setReveal] = useState<{tokenName: string; response: McpRevealResponse} | null>(null);
    const [isRevealing, setIsRevealing] = useState(false);
    const [submitError, setSubmitError] = useState<string | null>(null);
    const [pendingRevoke, setPendingRevoke] = useState<McpToken | null>(null);
    const [isRevoking, setIsRevoking] = useState(false);
    const [editingToken, setEditingToken] = useState<McpToken | null>(null);
    const [editName, setEditName] = useState('');
    const [editTtl, setEditTtl] = useState('');
    const [editScopes, setEditScopes] = useState<string[]>([]);
    const [editRanges, setEditRanges] = useState<string[]>([]);
    const [editError, setEditError] = useState<string | null>(null);
    const [isSavingEdit, setIsSavingEdit] = useState(false);

    const mcpFormSchema = createMcpFormSchema();
    const mcpForm = useForm<McpFormValues>({
        resolver: zodResolver(mcpFormSchema),
        defaultValues: {name: '', ttl_days: '', scopes: [], allowed_ip_ranges: []},
    });
    const { errors, isSubmitting } = mcpForm.formState;
    const selectedScopes = useWatch({control: mcpForm.control, name: 'scopes'}) ?? [];
    const allowedIpRanges = useWatch({control: mcpForm.control, name: 'allowed_ip_ranges'}) ?? [];

    const permissionLabels = new Map<string, string>();
    for (const group of permissionGroups) {
        for (const permission of group.permissions) {
            permissionLabels.set(permission.id, permission.label);
        }
    }

    // Lingui messages only accept plain variables, not property accesses.
    const pendingRevokeName = pendingRevoke?.name ?? '';
    const revealTokenName = reveal?.tokenName ?? '';
    const revealCount = reveal?.response.reveal_count ?? 0;

    const scopeSummary = (scopes: string[]): string =>
        scopes.map(id => permissionLabels.get(id) ?? id).join(', ');

    const toggleCreateScope = (id: string) => {
        const next = selectedScopes.includes(id)
            ? selectedScopes.filter(candidate => candidate !== id)
            : [...selectedScopes, id];
        mcpForm.setValue('scopes', next, {shouldDirty: true});
    };

    const setBulkCreateScopes = (ids: readonly string[]) => {
        mcpForm.setValue('scopes', [...ids], {shouldDirty: true});
    };

    const onSubmit = async (values: McpFormValues) => {
        setSubmitError(null);
        // Defense in depth: the backend validates against the live role ceiling
        // too, but an unknown id must never leave this form in the first place.
        if (!mcpScopesWithinCatalog(values.scopes, catalog)) {
            setSubmitError(t`Eine ausgewählte Berechtigung ist nicht verfügbar.`);
            return;
        }
        try {
            const response = await createToken({
                name: values.name,
                ttl_days: mcpTtlDaysFromSelect(values.ttl_days),
                scopes: values.scopes,
                allowed_ip_ranges: values.allowed_ip_ranges,
            });
            setResult({name: values.name, url: response.url});
            setCopiedField(null);
            mcpForm.reset({name: '', ttl_days: '', scopes: [], allowed_ip_ranges: []});
            showToast('success', t`MCP-Zugang erstellt`);
        } catch (cause) {
            const message = cause instanceof Error ? cause.message : t`Zugang konnte nicht erstellt werden.`;
            setSubmitError(message);
            showToast('error', message);
        }
    };

    const copyUrl = async (url: string, field: 'create' | 'reveal') => {
        try {
            await copyTextToClipboard(url);
            showToast('success', t`URL kopiert`);
            setCopiedField(field);
        } catch {
            showToast('error', t`Kopieren nicht möglich. Bitte die URL manuell markieren.`);
        }
    };

    const handleCopy = async () => {
        if (result) await copyUrl(result.url, 'create');
    };

    const handleReveal = async (token: McpToken) => {
        if (isRevealing) return;
        setIsRevealing(true);
        try {
            const response = await revealToken(token.id);
            setReveal({tokenName: token.name, response});
            setCopiedField(null);
        } catch (cause) {
            showToast('error', cause instanceof Error ? cause.message : t`URL konnte nicht angezeigt werden.`);
        } finally {
            setIsRevealing(false);
        }
    };

    const openEdit = (token: McpToken) => {
        setPendingRevoke(null);
        setEditingToken(token);
        setEditName(token.name);
        setEditTtl(mcpTtlSelectForExpiry(token.created_at, token.expires_at));
        setEditScopes([...token.scopes]);
        setEditRanges([...token.allowed_ip_ranges]);
        setEditError(null);
    };

    const toggleEditScope = (id: string) => {
        setEditScopes(previous => previous.includes(id)
            ? previous.filter(candidate => candidate !== id)
            : [...previous, id]);
    };

    const setBulkEditScopes = (ids: readonly string[]) => {
        setEditScopes([...ids]);
    };

    const saveEdit = async () => {
        if (!editingToken || isSavingEdit) return;
        if (editName.trim() === '') {
            setEditError(t`Bitte gib einen Namen für den Zugang ein.`);
            return;
        }
        if (!mcpScopesWithinCatalog(editScopes, catalog)) {
            setEditError(t`Eine ausgewählte Berechtigung ist nicht verfügbar.`);
            return;
        }
        setIsSavingEdit(true);
        setEditError(null);
        try {
            await updateToken({
                id: editingToken.id,
                name: editName,
                ttl_days: mcpTtlDaysFromSelect(editTtl),
                scopes: editScopes,
                allowed_ip_ranges: editRanges,
            });
            showToast('success', t`Zugang aktualisiert`);
            setEditingToken(null);
        } catch (cause) {
            setEditError(cause instanceof Error ? cause.message : t`Zugang konnte nicht aktualisiert werden.`);
        } finally {
            setIsSavingEdit(false);
        }
    };

    const handleRevoke = async () => {
        if (!pendingRevoke || isRevoking) return;
        setIsRevoking(true);
        try {
            await revokeToken(pendingRevoke.id);
            showToast('success', t`Zugang widerrufen`);
            setPendingRevoke(null);
        } catch (cause) {
            showToast('error', cause instanceof Error ? cause.message : t`Zugang konnte nicht widerrufen werden.`);
        } finally {
            setIsRevoking(false);
        }
    };

    return (
        <PageLayout currentView="mcp">
            <div className="p-4 md:p-8 w-full max-w-5xl mx-auto flex flex-col gap-6">
                <header>
                    <h1 className="text-3xl font-bold"><Trans>MCP-Zugänge</Trans></h1>
                    <div className="mt-2">
                        {/* React Router Link inside the SPA; the anchored fallback keeps
                            the existing Router-less unit test working unchanged. */}
                        {inRouter ? (
                            <Link to="/mcp?setup=1" className="link link-primary inline-flex items-center min-h-11">
                                <Trans>MCP-Einrichtung öffnen</Trans>
                            </Link>
                        ) : (
                            <a href="/mcp?setup=1" className="link link-primary inline-flex items-center min-h-11">
                                <Trans>MCP-Einrichtung öffnen</Trans>
                            </a>
                        )}
                    </div>
                    <p className="mt-2 opacity-80">
                        <Trans>
                            Erstelle einen Zugang für deinen KI-Assistenten. Die URL enthält das Secret und ist wie
                            ein Passwort zu behandeln. Du kannst sie über „URL anzeigen“ erneut kopieren; jedes
                            Anzeigen wird protokolliert. Du kannst nur Berechtigungen vergeben, die deine eigene
                            Rolle erlaubt.
                        </Trans>
                    </p>
                </header>

                {authLoading ? (
                    <p role="status"><Trans>Zugänge werden geladen …</Trans></p>
                ) : !user ? (
                    <p role="alert"><Trans>Bitte melde dich an, um Zugänge zu verwalten.</Trans></p>
                ) : (
                    <>
                        <div className="card bg-base-200 border border-base-300">
                            <div className="card-body">
                                <h2 className="card-title text-2xl"><Trans>Neuen Zugang erstellen</Trans></h2>
                                {catalogLoading && <p role="status"><Trans>Berechtigungen werden geladen …</Trans></p>}
                                {catalogError && (
                                    <p role="alert" className="alert alert-error">
                                        <Trans>Berechtigungen konnten nicht geladen werden.</Trans>
                                    </p>
                                )}
                                <form
                                    onSubmit={mcpForm.handleSubmit(onSubmit)}
                                    className="grid grid-cols-1 gap-4"
                                    noValidate
                                >
                                    <div className="form-control">
                                        <label className="label" htmlFor={nameInputId}>
                                            <span className="label-text font-bold"><Trans>Name des Zugangs</Trans></span>
                                        </label>
                                        <input
                                            id={nameInputId}
                                            type="text"
                                            required
                                            placeholder={t`z.B. ChatGPT Reiseplanung`}
                                            {...mcpForm.register('name')}
                                            className={`input input-bordered w-full ${errors.name ? 'input-error' : ''}`}
                                        />
                                        {errors.name && <span className="text-error text-sm mt-1">{errors.name.message}</span>}
                                    </div>

                                    <div className="form-control max-w-xs">
                                        <label className="label" htmlFor={ttlSelectId}>
                                            <span className="label-text font-bold"><Trans>Ablauf</Trans></span>
                                        </label>
                                        <select
                                            id={ttlSelectId}
                                            className="select select-bordered w-full"
                                            {...mcpForm.register('ttl_days')}
                                        >
                                            <option value=""><Trans>Kein Ablauf</Trans></option>
                                            <option value="7"><Trans>7 Tage</Trans></option>
                                            <option value="30"><Trans>30 Tage</Trans></option>
                                            <option value="90"><Trans>90 Tage</Trans></option>
                                            <option value="365"><Trans>365 Tage</Trans></option>
                                        </select>
                                    </div>

                                    <McpPermissionPicker
                                        catalog={catalog}
                                        selected={selectedScopes}
                                        onToggle={toggleCreateScope}
                                        onSetScopes={setBulkCreateScopes}
                                        idPrefix={formId}
                                    />
                                    <McpIpAllowlistEditor
                                        ranges={allowedIpRanges}
                                        onChange={next => mcpForm.setValue('allowed_ip_ranges', next, {shouldDirty: true})}
                                        idPrefix={`${formId}-ip`}
                                    />

                                    {submitError && <p role="alert" className="alert alert-error">{submitError}</p>}
                                    <div>
                                        <button type="submit" disabled={isSubmitting} className="btn btn-primary">
                                            {isSubmitting
                                                ? <span className="loading loading-spinner"></span>
                                                : <Trans>Zugang erstellen</Trans>}
                                        </button>
                                    </div>
                                </form>
                            </div>
                        </div>

                        {result && (
                            <div className="card border border-warning bg-base-100" data-testid="mcp-create-result">
                                <div className="card-body">
                                    <h2 className="card-title text-warning">
                                        <Trans>Zugang erstellt – URL jetzt speichern</Trans>
                                    </h2>
                                    <p role="alert" className="alert alert-warning">
                                        <Trans>
                                            Diese URL enthält das Secret. Bei Verlust kannst du sie über
                                            „URL anzeigen“ erneut abrufen – jeder Abruf wird protokolliert.
                                            Gib sie nicht in Chats, Tickets oder Repositorys ein.
                                        </Trans>
                                    </p>
                                    <p className="text-sm font-bold mt-2"><Trans>URL für den MCP-Client:</Trans></p>
                                    <div className="mt-2 space-y-2">
                                        <PasswordInput
                                            data-testid="mcp-secret-url"
                                            readOnly
                                            value={result.url}
                                            aria-label={t`URL für den MCP-Client:`}
                                            toggleLabels={{ show: t`URL anzeigen`, hide: t`URL verbergen` }}
                                            onClick={event => event.currentTarget.select()}
                                            resetKey={result.url}
                                            className="font-mono text-sm"
                                            endAction={
                                                <button
                                                    type="button"
                                                    className="btn btn-ghost btn-square"
                                                    aria-label={t`URL kopieren`}
                                                    title={t`URL kopieren`}
                                                    onClick={handleCopy}
                                                >
                                                    <span className="iconify mdi--content-copy text-lg" aria-hidden="true"></span>
                                                </button>
                                            }
                                        />
                                        {copiedField === 'create' && (
                                            <span role="status" className="text-success text-sm">
                                                <Trans>URL kopiert</Trans>
                                            </span>
                                        )}
                                    </div>
                                    {/* KZ-10: the URL alone does not answer „what now?“ */}
                                    <ol className="list-decimal list-inside space-y-1 mt-4 text-sm" data-testid="mcp-create-result-next-steps">
                                        <li><Trans>URL kopieren (Button oben).</Trans></li>
                                        <li><Trans>Im KI-Client als MCP-Server beziehungsweise Connector eintragen.</Trans></li>
                                        <li><Trans>Verbindung testen – danach erscheint hier die letzte Nutzung.</Trans></li>
                                    </ol>
                                    <div className="flex flex-wrap gap-2 mt-4">
                                        <button
                                            type="button"
                                            className="btn min-h-11 btn-outline"
                                            onClick={() => setResult(null)}
                                        >
                                            <Trans>Verstanden, ausblenden</Trans>
                                        </button>
                                    </div>
                                </div>
                            </div>
                        )}

                        <div className="card bg-base-200 border border-base-300">
                            <div className="card-body">
                                <h2 className="card-title text-2xl"><Trans>Bestehende Zugänge</Trans></h2>
                                {tokensLoading && <p role="status"><Trans>Zugänge werden geladen …</Trans></p>}
                                {tokensError && (
                                    <p role="alert" className="alert alert-error">
                                        <Trans>Zugänge konnten nicht geladen werden.</Trans>
                                    </p>
                                )}
                                {!tokensLoading && !tokensError && tokens.length === 0 && (
                                    <p className="opacity-70"><Trans>Noch keine Zugänge vorhanden.</Trans></p>
                                )}
                                {!tokensLoading && !tokensError && tokens.length > 0 && (
                                    <ul className="divide-y divide-base-300">
                                        {tokens.map(token => {
                                            const tokenName = token.name;
                                            const tokenExpired = isMcpTokenExpired(token);
                                            const lastUsed = formatMcpRelativeTime(token.last_used_at);
                                            const maskedIp = maskMcpIp(token.last_used_ip_masked);
                                            return (
                                            <li
                                                key={token.id}
                                                data-testid="mcp-token-row"
                                                className="py-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"
                                            >
                                                <div className="min-w-0">
                                                    <p className="font-bold break-words">{token.name}</p>
                                                    <p className="text-sm opacity-70">
                                                        <Trans>Erstellt:</Trans> {formatMcpDate(token.created_at)}
                                                    </p>
                                                    <p className="text-sm opacity-70">
                                                        <Trans>Berechtigungen:</Trans> {scopeSummary(token.scopes)}
                                                    </p>
                                                    <p className="text-sm opacity-70">
                                                        <Trans>Aufrufe:</Trans> {token.usage_count ?? 0}
                                                    </p>
                                                    <p className="text-sm opacity-70">
                                                        <Trans>Letzte Nutzung:</Trans> {lastUsed ?? <Trans>Noch nie verwendet</Trans>}
                                                    </p>
                                                    <p className="text-sm opacity-70">
                                                        <Trans>Letztes Tool:</Trans> {token.last_tool ?? '—'}
                                                    </p>
                                                    <p className="text-sm opacity-70">
                                                        <Trans>Letzte IP:</Trans> {maskedIp ?? '—'}
                                                    </p>
                                                    <p className="text-sm opacity-70">
                                                        <Trans>IP-Beschränkung:</Trans> {token.allowed_ip_ranges.length > 0
                                                            ? token.allowed_ip_ranges.join(', ')
                                                            : <Trans>Keine</Trans>}
                                                    </p>
                                                    <p className="text-sm opacity-70">
                                                        <Trans>Gültig bis:</Trans> {token.expires_at ? formatMcpDate(token.expires_at) : <Trans>Kein Ablauf</Trans>}
                                                    </p>
                                                </div>
                                                {/* KZ-09/KZ-11: actions wrap on narrow screens at
                                                    44px; an expired token reads as such, not „Aktiv“. */}
                                                <div className="flex flex-wrap items-center gap-2 shrink-0">
                                                    <span className={`badge ${token.revoked_at ? 'badge-error' : tokenExpired ? 'badge-warning' : 'badge-success'}`}>
                                                        {token.revoked_at ? <Trans>Widerrufen</Trans> : tokenExpired ? <Trans>Abgelaufen</Trans> : <Trans>Aktiv</Trans>}
                                                    </span>
                                                    {!token.revoked_at && (
                                                        <>
                                                            {canRevealMcpToken(token) && (
                                                                <button
                                                                    type="button"
                                                                    className="btn min-h-11 btn-outline"
                                                                    disabled={isRevealing}
                                                                    aria-label={t`URL von ${tokenName} anzeigen`}
                                                                    onClick={() => handleReveal(token)}
                                                                >
                                                                    <Trans>URL anzeigen</Trans>
                                                                </button>
                                                            )}
                                                            <button
                                                                type="button"
                                                                className="btn min-h-11 btn-outline"
                                                                aria-label={t`Zugang ${tokenName} bearbeiten`}
                                                                onClick={() => openEdit(token)}
                                                            >
                                                                <Trans>Bearbeiten</Trans>
                                                            </button>
                                                            <button
                                                                type="button"
                                                                className="btn min-h-11 btn-error"
                                                                aria-label={t`Zugang ${tokenName} widerrufen`}
                                                                onClick={() => {
                                                                    setEditingToken(null);
                                                                    setPendingRevoke(token);
                                                                }}
                                                            >
                                                                <Trans>Widerrufen</Trans>
                                                            </button>
                                                        </>
                                                    )}
                                                </div>
                                            </li>
                                            );
                                        })}
                                    </ul>
                                )}
                            </div>
                        </div>
                    </>
                )}

                {reveal && (
                    <ModalShell
                        title={<Trans>URL für {revealTokenName} anzeigen</Trans>}
                        onClose={() => setReveal(null)}
                        testId="mcp-reveal-dialog"
                        footer={
                            <div className="form-actions col-span-full mt-6">
                                <button type="button" className="btn btn-ghost" onClick={() => setReveal(null)}>
                                    <Trans>Fertig</Trans>
                                </button>
                            </div>
                        }
                    >
                        <p className="opacity-80">
                            <Trans>
                                Die URL enthält das Secret. Dieser Abruf wurde protokolliert
                                ({revealCount} Aufrufe insgesamt).
                            </Trans>
                        </p>
                        <div className="mt-2 space-y-2">
                            <PasswordInput
                                data-testid="mcp-revealed-url"
                                readOnly
                                value={reveal.response.url}
                                aria-label={t`URL für den MCP-Client:`}
                                toggleLabels={{ show: t`URL anzeigen`, hide: t`URL verbergen` }}
                                onClick={event => event.currentTarget.select()}
                                resetKey={reveal.response.url}
                                className="font-mono text-sm"
                                endAction={
                                    <button
                                        type="button"
                                        className="btn btn-ghost btn-square"
                                        aria-label={t`URL kopieren`}
                                        title={t`URL kopieren`}
                                        onClick={() => void copyUrl(reveal.response.url, 'reveal')}
                                    >
                                        <span className="iconify mdi--content-copy text-lg" aria-hidden="true"></span>
                                    </button>
                                }
                            />
                            {copiedField === 'reveal' && (
                                <span role="status" className="text-success text-sm">
                                    <Trans>URL kopiert</Trans>
                                </span>
                            )}
                        </div>
                    </ModalShell>
                )}

                {pendingRevoke && (
                    <ModalShell
                        title={<Trans>Zugang widerrufen</Trans>}
                        onClose={() => setPendingRevoke(null)}
                        footer={
                            <div className="form-actions col-span-full mt-6">
                                <button type="button" className="btn btn-ghost" onClick={() => setPendingRevoke(null)}>
                                    <Trans>Abbrechen</Trans>
                                </button>
                                <button type="button" className="btn btn-error" disabled={isRevoking} onClick={handleRevoke}>
                                    <Trans>Widerrufen</Trans>
                                </button>
                            </div>
                        }
                    >
                        <p><Trans>Soll der Zugang „{pendingRevokeName}“ wirklich widerrufen werden?</Trans></p>
                        <p className="text-sm opacity-70 mt-2">
                            <Trans>Bestehende Client-Verbindungen verlieren damit sofort ihre Berechtigung.</Trans>
                        </p>
                    </ModalShell>
                )}

                {editingToken && (
                    <ModalShell
                        title={<Trans>Zugang bearbeiten</Trans>}
                        onClose={() => setEditingToken(null)}
                        boxClassName="max-w-3xl"
                        scrollableBody
                        footer={
                            <div className="form-actions col-span-full mt-6">
                                <button type="button" className="btn btn-ghost" onClick={() => setEditingToken(null)}>
                                    <Trans>Abbrechen</Trans>
                                </button>
                                <button type="button" className="btn btn-primary" disabled={isSavingEdit} onClick={saveEdit}>
                                    <Trans>Speichern</Trans>
                                </button>
                            </div>
                        }
                    >
                        <div className="grid grid-cols-1 gap-4">
                            <div className="form-control">
                                <label className="label" htmlFor={editNameId}>
                                    <span className="label-text font-bold"><Trans>Name des Zugangs</Trans></span>
                                </label>
                                <input
                                    id={editNameId}
                                    type="text"
                                    required
                                    value={editName}
                                    onChange={event => setEditName(event.target.value)}
                                    className="input input-bordered w-full"
                                />
                            </div>
                            <div className="form-control max-w-xs">
                                <label className="label" htmlFor={editTtlId}>
                                    <span className="label-text font-bold"><Trans>Ablauf</Trans></span>
                                </label>
                                <select
                                    id={editTtlId}
                                    className="select select-bordered w-full"
                                    value={editTtl}
                                    onChange={event => setEditTtl(event.target.value)}
                                >
                                    <option value=""><Trans>Kein Ablauf</Trans></option>
                                    <option value="7"><Trans>7 Tage</Trans></option>
                                    <option value="30"><Trans>30 Tage</Trans></option>
                                    <option value="90"><Trans>90 Tage</Trans></option>
                                    <option value="365"><Trans>365 Tage</Trans></option>
                                </select>
                                <span className="label-text-alt opacity-70 mt-1 pl-1">
                                    <Trans>„Kein Ablauf“ entfernt ein bestehendes Ablaufdatum.</Trans>
                                </span>
                            </div>
                            <McpPermissionPicker
                                catalog={catalog}
                                selected={editScopes}
                                onToggle={toggleEditScope}
                                onSetScopes={setBulkEditScopes}
                                idPrefix={editFormId}
                                testIdPrefix="mcp-edit-permission"
                            />
                            <McpIpAllowlistEditor
                                ranges={editRanges}
                                onChange={setEditRanges}
                                idPrefix={`${editFormId}-ip`}
                                testIdPrefix="mcp-edit-ip"
                            />
                            {editError && <p role="alert" className="alert alert-error">{editError}</p>}
                        </div>
                    </ModalShell>
                )}
            </div>
        </PageLayout>
    );
}
