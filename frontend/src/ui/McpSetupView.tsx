import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useId, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import type { McpToken } from '../api';
import { useAuth } from '../logic/useAuth';
import { copyTextToClipboard } from '../logic/modelContactSheet';
import {
    MCP_TTL_SELECT_VALUES,
    canRevealMcpToken,
    mcpScopesWithinCatalog,
    useMcpAccess,
} from '../logic/useMcpAccess';
import { mcpSetupCopyBlocks, mcpSetupKnownScopes, mcpSetupTtlDays, parseMcpSetupQuery } from '../logic/mcpSetup';
import PageLayout from './components/PageLayout';
import PasswordInput from './components/PasswordInput';
import McpPermissionPicker from './components/McpPermissionPicker';
import McpIpAllowlistEditor from './components/McpIpAllowlistEditor';
import { useUI } from './components/UIContext';

const createSetupFormSchema = () => z.object({
    name: z.string().min(1, t`Bitte gib einen Namen für den Zugang ein.`),
    ttl_days: z.string(),
    scopes: z.array(z.string()).min(1, t`Bitte mindestens eine Berechtigung auswählen.`),
    allowed_ip_ranges: z.array(z.string()),
});
type SetupFormValues = z.infer<ReturnType<typeof createSetupFormSchema>>;

interface McpSetupCopyBlockProps {
    label: string;
    value: string;
    testId: string;
    copyLabel: string;
    copiedLabel: string;
    copied: boolean;
    onCopy: (key: string, value: string) => Promise<void>;
}

/**
 * Secret-bearing copy row: masked by default (PasswordInput), with its own
 * reveal toggle, copy button and polite status announcement.
 */
function McpSetupCopyBlock({ label, value, testId, copyLabel, copiedLabel, copied, onCopy }: McpSetupCopyBlockProps) {
    const inputId = useId();
    return (
        <div className="form-control">
            <label className="label" htmlFor={inputId}>
                <span className="label-text font-bold">{label}</span>
            </label>
            <PasswordInput
                id={inputId}
                data-testid={testId}
                readOnly
                value={value}
                aria-label={label}
                toggleLabels={{ show: t`Wert anzeigen`, hide: t`Wert verbergen` }}
                onClick={event => event.currentTarget.select()}
                resetKey={value}
                className="font-mono text-sm"
                endAction={
                    <button
                        type="button"
                        className="btn btn-ghost btn-square min-h-11"
                        aria-label={copyLabel}
                        title={copyLabel}
                        onClick={() => void onCopy(testId, value)}
                    >
                        <span className="iconify mdi--content-copy text-lg" aria-hidden="true"></span>
                    </button>
                }
            />
            <span role="status" aria-live="polite" className="text-success text-sm mt-1">
                {copied ? copiedLabel : ''}
            </span>
        </div>
    );
}

/**
 * Setup/connect page for `#536`: create a token or explicitly reveal an active
 * one, then copy the MCP URL, CLI login command and MCP client configuration.
 * The secret URL lives only in component state — never in SWR, the URL or a
 * cacheable response. All writes go through the existing self-service API.
 */
export default function McpSetupView() {
    "use no memo";
    const { user, isLoading: authLoading } = useAuth();
    const { showToast } = useUI();
    const enabled = !!user && !authLoading;
    const {
        catalog,
        catalogError,
        catalogLoading,
        tokens,
        tokensError,
        tokensLoading,
        createToken,
        updateToken,
        revealToken,
    } = useMcpAccess(enabled);

    const formId = useId();
    const scopeFormId = useId();
    const nameInputId = `${formId}-name`;
    const ttlSelectId = `${formId}-ttl`;
    const selectedTokenSelectId = `${scopeFormId}-token`;

    // `?token=<id>` preselects an active token; a secret-shaped value is ignored.
    const [searchParams] = useSearchParams();
    const preselectedTokenId = parseMcpSetupQuery(searchParams).tokenId;
    const [selectedTokenId, setSelectedTokenId] = useState<string | null>(preselectedTokenId);
    const [secretUrl, setSecretUrl] = useState<string | null>(null);
    const [secretTokenName, setSecretTokenName] = useState<string>('');
    const [secretSource, setSecretSource] = useState<'created' | 'revealed' | null>(null);
    const [revealCount, setRevealCount] = useState<number | null>(null);
    const [copiedKey, setCopiedKey] = useState<string | null>(null);
    const [isRevealing, setIsRevealing] = useState(false);
    const [submitError, setSubmitError] = useState<string | null>(null);
    const [scopeDraft, setScopeDraft] = useState<string[] | null>(null);
    const [scopeError, setScopeError] = useState<string | null>(null);
    const [scopeNotice, setScopeNotice] = useState<string | null>(null);
    const [isSavingScopes, setIsSavingScopes] = useState(false);

    const setupFormSchema = createSetupFormSchema();
    const setupForm = useForm<SetupFormValues>({
        resolver: zodResolver(setupFormSchema),
        defaultValues: { name: '', ttl_days: '', scopes: [], allowed_ip_ranges: [] },
    });
    const { errors, isSubmitting } = setupForm.formState;
    const selectedScopes = useWatch({ control: setupForm.control, name: 'scopes' }) ?? [];
    const allowedIpRanges = useWatch({ control: setupForm.control, name: 'allowed_ip_ranges' }) ?? [];

    // Expired, revoked or non-revealable tokens are never offered as active
    // here; `?token=` pointing at one produces the "not available" warning.
    const setupTokens = tokens.filter(canRevealMcpToken);
    const selectedToken = setupTokens.find(token => token.id === selectedTokenId) ?? null;
    const canEditScopes = selectedToken !== null && canRevealMcpToken(selectedToken);
    const currentScopes = scopeDraft ?? selectedToken?.scopes ?? [];
    const blocks = secretUrl !== null ? mcpSetupCopyBlocks(secretUrl) : null;
    const preselectedUnavailable = preselectedTokenId !== null
        && selectedToken === null
        && !tokensLoading
        && !tokensError;

    const toggleCreateScope = (id: string) => {
        const next = selectedScopes.includes(id)
            ? selectedScopes.filter(candidate => candidate !== id)
            : [...selectedScopes, id];
        setupForm.setValue('scopes', next, { shouldDirty: true });
    };

    const setBulkCreateScopes = (ids: readonly string[]) => {
        setupForm.setValue('scopes', [...ids], { shouldDirty: true });
    };

    const onSubmit = async (values: SetupFormValues) => {
        setSubmitError(null);
        if (!mcpScopesWithinCatalog(values.scopes, catalog)) {
            setSubmitError(t`Eine ausgewählte Berechtigung ist nicht verfügbar.`);
            return;
        }
        try {
            const response = await createToken({
                name: values.name,
                ttl_days: mcpSetupTtlDays(values.ttl_days),
                scopes: mcpSetupKnownScopes(values.scopes, catalog),
                allowed_ip_ranges: values.allowed_ip_ranges,
            });
            // One-time secret: component state only, never SWR or a URL parameter.
            setSecretUrl(response.url);
            setSecretTokenName(values.name);
            setSecretSource('created');
            setRevealCount(null);
            setCopiedKey(null);
            setSelectedTokenId(response.token);
            setScopeDraft(null);
            setScopeNotice(null);
            setupForm.reset({ name: '', ttl_days: '', scopes: [], allowed_ip_ranges: [] });
            showToast('success', t`MCP-Zugang erstellt`);
        } catch (cause) {
            const message = cause instanceof Error ? cause.message : t`Zugang konnte nicht erstellt werden.`;
            setSubmitError(message);
            showToast('error', message);
        }
    };

    const handleCopy = async (key: string, value: string) => {
        try {
            await copyTextToClipboard(value);
            setCopiedKey(key);
            showToast('success', t`Wert kopiert`);
        } catch {
            setCopiedKey(null);
            showToast('error', t`Kopieren nicht möglich. Bitte den Wert manuell markieren.`);
        }
    };

    const handleReveal = async (token: McpToken) => {
        if (isRevealing) return;
        setIsRevealing(true);
        try {
            // Explicit audited POST (`no-store`); never a GET or query parameter.
            const response = await revealToken(token.id);
            setSecretUrl(response.url);
            setSecretTokenName(token.name);
            setSecretSource('revealed');
            setRevealCount(response.reveal_count);
            setCopiedKey(null);
        } catch (cause) {
            showToast('error', cause instanceof Error ? cause.message : t`URL konnte nicht angezeigt werden.`);
        } finally {
            setIsRevealing(false);
        }
    };

    const selectToken = (id: string) => {
        setSelectedTokenId(id === '' ? null : id);
        // A secret always belongs to exactly one selected token: never carry the
        // previous token's URL, CLI command or client config into another token.
        setSecretUrl(null);
        setSecretTokenName('');
        setSecretSource(null);
        setRevealCount(null);
        setCopiedKey(null);
        setScopeDraft(null);
        setScopeError(null);
        setScopeNotice(null);
    };

    const toggleScope = (id: string) => {
        const next = currentScopes.includes(id)
            ? currentScopes.filter(candidate => candidate !== id)
            : [...currentScopes, id];
        setScopeDraft(next);
        setScopeNotice(null);
    };

    const setBulkScopes = (ids: readonly string[]) => {
        setScopeDraft([...ids]);
        setScopeNotice(null);
    };

    const saveScopes = async () => {
        if (!canEditScopes || !selectedToken || isSavingScopes) return;
        if (currentScopes.length === 0) {
            setScopeError(t`Bitte mindestens eine Berechtigung auswählen.`);
            return;
        }
        if (!mcpScopesWithinCatalog(currentScopes, catalog)) {
            setScopeError(t`Eine ausgewählte Berechtigung ist nicht verfügbar.`);
            return;
        }
        setIsSavingScopes(true);
        setScopeError(null);
        try {
            // PUT updates scopes only; the secret URL is never rotated.
            await updateToken({
                id: selectedToken.id,
                scopes: mcpSetupKnownScopes(currentScopes, catalog),
                allowed_ip_ranges: selectedToken.allowed_ip_ranges,
            });
            setScopeDraft(null);
            setScopeNotice(t`Berechtigungen gespeichert. Die MCP-URL bleibt unverändert und gültig; bestehende Verbindungen funktionieren innerhalb der neu gewählten Berechtigungen weiter.`);
            showToast('success', t`Berechtigungen aktualisiert`);
        } catch (cause) {
            setScopeError(cause instanceof Error ? cause.message : t`Berechtigungen konnten nicht gespeichert werden.`);
        } finally {
            setIsSavingScopes(false);
        }
    };

    const selectedTokenName = selectedToken?.name ?? '';
    const revealCountValue = revealCount ?? 0;

    return (
        <PageLayout currentView="mcp">
            <div className="p-4 md:p-8 w-full max-w-5xl mx-auto flex flex-col gap-6">
                <header>
                    <h1 className="text-3xl font-bold"><Trans>MCP-Einrichtung</Trans></h1>
                    <p className="mt-2 opacity-80">
                        <Trans>
                            Richte deinen KI-Assistenten oder die CLI mit einer widerrufbaren MCP-URL ein.
                            Wähle nur die Berechtigungen aus, die wirklich nötig sind.
                        </Trans>
                    </p>
                    <div className="flex flex-wrap items-center gap-4 mt-3">
                        <Link to="/mcp" className="link link-primary inline-flex items-center min-h-11">
                            <Trans>Zugänge verwalten</Trans>
                        </Link>
                    </div>
                </header>

                {authLoading ? (
                    <p role="status"><Trans>Zugänge werden geladen …</Trans></p>
                ) : !user ? (
                    <p role="alert"><Trans>Bitte melde dich an, um MCP-Zugänge einzurichten.</Trans></p>
                ) : (
                    <>
                        <section className="card bg-base-200 border border-base-300" aria-labelledby={`${formId}-heading`}>
                            <div className="card-body">
                                <h2 id={`${formId}-heading`} className="card-title text-2xl">
                                    <Trans>1. Neuen Zugang erstellen</Trans>
                                </h2>
                                {catalogLoading && <p role="status"><Trans>Berechtigungen werden geladen …</Trans></p>}
                                {catalogError && (
                                    <p role="alert" className="alert alert-error">
                                        <Trans>Berechtigungen konnten nicht geladen werden.</Trans>
                                    </p>
                                )}
                                <form onSubmit={setupForm.handleSubmit(onSubmit)} className="grid grid-cols-1 gap-4" noValidate>
                                    <div className="form-control">
                                        <label className="label" htmlFor={nameInputId}>
                                            <span className="label-text font-bold"><Trans>Name des Zugangs</Trans></span>
                                        </label>
                                        <input
                                            id={nameInputId}
                                            type="text"
                                            required
                                            data-testid="mcp-setup-name"
                                            placeholder={t`z.B. ChatGPT Reiseplanung`}
                                            {...setupForm.register('name')}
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
                                            data-testid="mcp-setup-ttl"
                                            className="select select-bordered w-full"
                                            {...setupForm.register('ttl_days')}
                                        >
                                            {MCP_TTL_SELECT_VALUES.map(value => (
                                                <option key={value} value={value}>
                                                    {value === '' ? t`Kein Ablauf` : t`${value} Tage`}
                                                </option>
                                            ))}
                                        </select>
                                    </div>

                                    <McpPermissionPicker
                                        catalog={catalog}
                                        selected={selectedScopes}
                                        onToggle={toggleCreateScope}
                                        onSetScopes={setBulkCreateScopes}
                                        idPrefix={formId}
                                        testIdPrefix="mcp-setup-permission"
                                    />
                                    {errors.scopes && (
                                        <span role="alert" className="text-error text-sm">{errors.scopes.message}</span>
                                    )}
                                    <McpIpAllowlistEditor
                                        ranges={allowedIpRanges}
                                        onChange={next => setupForm.setValue('allowed_ip_ranges', next, { shouldDirty: true })}
                                        idPrefix={`${formId}-ip`}
                                        testIdPrefix="mcp-setup-ip"
                                    />

                                    {submitError && <p role="alert" className="alert alert-error">{submitError}</p>}
                                    <div>
                                        <button
                                            type="submit"
                                            data-testid="mcp-setup-create"
                                            disabled={isSubmitting}
                                            className="btn btn-primary min-h-11"
                                        >
                                            {isSubmitting
                                                ? <span className="loading loading-spinner"></span>
                                                : <Trans>Zugang erstellen</Trans>}
                                        </button>
                                    </div>
                                </form>
                            </div>
                        </section>

                        <section className="card bg-base-200 border border-base-300" aria-labelledby={`${scopeFormId}-heading`}>
                            <div className="card-body">
                                <h2 id={`${scopeFormId}-heading`} className="card-title text-2xl">
                                    <Trans>2. Bestehenden Zugang auswählen</Trans>
                                </h2>
                                {tokensLoading && <p role="status"><Trans>Zugänge werden geladen …</Trans></p>}
                                {tokensError && (
                                    <p role="alert" className="alert alert-error">
                                        <Trans>Zugänge konnten nicht geladen werden.</Trans>
                                    </p>
                                )}
                                {preselectedUnavailable && (
                                    <p role="alert" className="alert alert-warning">
                                        <Trans>Der vorausgewählte Zugang ist nicht verfügbar. Bitte wähle einen aktiven Zugang aus.</Trans>
                                    </p>
                                )}
                                {!tokensLoading && !tokensError && setupTokens.length === 0 && (
                                    <p className="opacity-70"><Trans>Noch keine Zugänge vorhanden.</Trans></p>
                                )}
                                {!tokensLoading && !tokensError && setupTokens.length > 0 && (
                                    <>
                                        <div className="form-control max-w-md">
                                            <label className="label" htmlFor={selectedTokenSelectId}>
                                                <span className="label-text font-bold"><Trans>Aktiver Zugang</Trans></span>
                                            </label>
                                            <select
                                                id={selectedTokenSelectId}
                                                data-testid="mcp-setup-token-select"
                                                className="select select-bordered w-full"
                                                value={selectedToken?.id ?? ''}
                                                onChange={event => selectToken(event.target.value)}
                                            >
                                                <option value=""><Trans>Zugang auswählen</Trans></option>
                                                {setupTokens.map(token => (
                                                    <option key={token.id} value={token.id}>{token.name}</option>
                                                ))}
                                            </select>
                                        </div>
                                        {selectedToken && (
                                            <div className="flex flex-wrap items-center gap-3 mt-4">
                                                <button
                                                    type="button"
                                                    data-testid="mcp-setup-reveal"
                                                    className="btn btn-primary min-h-11"
                                                    disabled={isRevealing}
                                                    aria-label={t`URL von ${selectedTokenName} anzeigen`}
                                                    onClick={() => void handleReveal(selectedToken)}
                                                >
                                                    <Trans>URL anzeigen</Trans>
                                                </button>
                                            </div>
                                        )}
                                    </>
                                )}
                            </div>
                        </section>

                        {blocks && (
                            <section className="card border border-warning bg-base-100" data-testid="mcp-setup-copy-section" aria-labelledby={`${formId}-copy-heading`}>
                                <div className="card-body">
                                    <h2 id={`${formId}-copy-heading`} className="card-title text-warning">
                                        <Trans>3. URL, CLI-Befehl und Client-Konfiguration für „{secretTokenName}“ kopieren</Trans>
                                    </h2>
                                    <p role="alert" className="alert alert-warning">
                                        <Trans>
                                            Diese URL enthält das Secret und ist wie ein Passwort zu behandeln: nicht in
                                            Chats, Tickets oder Repositorys einfügen. Ein Widerruf des Zugangs beendet
                                            bestehende Verbindungen sofort.
                                        </Trans>
                                    </p>
                                    {secretSource === 'created' && (
                                        <p role="status" className="text-sm opacity-80 mt-2">
                                            <Trans>Die URL wird nur einmal bei der Erstellung angezeigt. Bei Bedarf kannst du sie oben über „URL anzeigen“ erneut abrufen; jeder Abruf wird protokolliert.</Trans>
                                        </p>
                                    )}
                                    {secretSource === 'revealed' && (
                                        <p role="status" className="text-sm opacity-80 mt-2">
                                            <Trans>Dieser Abruf wurde protokolliert ({revealCountValue} Aufrufe insgesamt).</Trans>
                                        </p>
                                    )}

                                    <div className="grid grid-cols-1 gap-4 mt-4">
                                        <McpSetupCopyBlock
                                            label={t`MCP-URL`}
                                            value={blocks.url}
                                            testId="mcp-setup-url"
                                            copyLabel={t`MCP-URL kopieren`}
                                            copiedLabel={t`MCP-URL kopiert`}
                                            copied={copiedKey === 'mcp-setup-url'}
                                            onCopy={handleCopy}
                                        />
                                        <McpSetupCopyBlock
                                            label={t`CLI-Login-Befehl`}
                                            value={blocks.cliLogin}
                                            testId="mcp-setup-cli-command"
                                            copyLabel={t`CLI-Befehl kopieren`}
                                            copiedLabel={t`CLI-Befehl kopiert`}
                                            copied={copiedKey === 'mcp-setup-cli-command'}
                                            onCopy={handleCopy}
                                        />
                                        <p className="text-sm opacity-80">
                                            <Trans>
                                                Der Login-Befehl übergibt das Secret als Argument und kann deshalb in der
                                                Prozessliste oder Shell-Historie sichtbar werden. Bevorzugt ist die
                                                Eingabe über die Standardeingabe:
                                            </Trans>{' '}
                                            <code className="font-mono break-all">{blocks.cliStdin}</code>
                                        </p>
                                        <McpSetupCopyBlock
                                            label={t`MCP-Client-Konfiguration (URL)`}
                                            value={blocks.clientUrlConfig}
                                            testId="mcp-setup-client-config-url"
                                            copyLabel={t`Client-Konfiguration kopieren`}
                                            copiedLabel={t`Client-Konfiguration kopiert`}
                                            copied={copiedKey === 'mcp-setup-client-config-url'}
                                            onCopy={handleCopy}
                                        />
                                        <McpSetupCopyBlock
                                            label={t`MCP-Client-Konfiguration (Bearer-Header)`}
                                            value={blocks.clientBearerConfig}
                                            testId="mcp-setup-client-config-bearer"
                                            copyLabel={t`Bearer-Konfiguration kopieren`}
                                            copiedLabel={t`Bearer-Konfiguration kopiert`}
                                            copied={copiedKey === 'mcp-setup-client-config-bearer'}
                                            onCopy={handleCopy}
                                        />
                                    </div>
                                </div>
                            </section>
                        )}

                        {canEditScopes && selectedToken && (
                            <section className="card bg-base-200 border border-base-300" aria-labelledby={`${scopeFormId}-scopes-heading`}>
                                <div className="card-body">
                                    <h2 id={`${scopeFormId}-scopes-heading`} className="card-title text-2xl">
                                        <Trans>4. Berechtigungen von „{selectedTokenName}“ ändern</Trans>
                                    </h2>
                                    <p className="text-sm opacity-80">
                                        <Trans>
                                            Eine Änderung der Berechtigungen dreht das Secret nicht: die bestehende
                                            MCP-URL bleibt gültig, und verbundene Clients arbeiten innerhalb der
                                            neu gewählten Berechtigungen weiter.
                                        </Trans>
                                    </p>
                                    <McpPermissionPicker
                                        catalog={catalog}
                                        selected={currentScopes}
                                        onToggle={toggleScope}
                                        onSetScopes={setBulkScopes}
                                        idPrefix={`${scopeFormId}-scopes`}
                                        testIdPrefix="mcp-setup-scopes-permission"
                                    />
                                    {scopeError && <p role="alert" className="alert alert-error mt-4">{scopeError}</p>}
                                    {scopeNotice && (
                                        <p role="status" aria-live="polite" data-testid="mcp-setup-scope-notice" className="alert alert-success mt-4">
                                            {scopeNotice}
                                        </p>
                                    )}
                                    <div className="mt-4">
                                        <button
                                            type="button"
                                            data-testid="mcp-setup-save-scopes"
                                            className="btn btn-primary min-h-11"
                                            disabled={isSavingScopes || !canEditScopes}
                                            onClick={() => void saveScopes()}
                                        >
                                            <Trans>Berechtigungen speichern</Trans>
                                        </button>
                                    </div>
                                </div>
                            </section>
                        )}
                    </>
                )}
            </div>
        </PageLayout>
    );
}
