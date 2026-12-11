let refreshPromise: Promise<boolean> | null = null;

const REFRESH_ENDPOINT = '/api/auth/refresh';
const CSRF_COOKIE_NAME = 'XSRF-TOKEN';
const CSRF_HEADER_NAME = 'X-XSRF-TOKEN';
/**
 * Auth bootstrap/termination requests are the only generic-helper exceptions.
 * Retrying them from their own 401 would recurse into refresh (or create a
 * pointless second login/logout attempt); `useAuth.logout` owns its one-shot
 * refresh explicitly.
 */
const AUTH_ENDPOINTS_WITHOUT_REFRESH = new Set([
    '/api/auth/refresh',
    '/api/auth/login',
    '/api/auth/register',
    '/api/auth/logout',
    '/api/auth/reset-password',
]);

/**
 * Keep auth-flow classification independent of query strings and trailing
 * slashes. The browser owns the refresh credential; it must only be sent by
 * the browser with `credentials: 'include'` and is never inspected by JS.
 */
const normalizedApiPath = (url: string): string => {
    try {
        return new URL(url, 'http://localhost').pathname.replace(/\/+$/, '') || '/';
    } catch {
        return url.split(/[?#]/, 1)[0]?.replace(/\/+$/, '') || '/';
    }
};

const shouldAttemptRefresh = (url: string): boolean =>
    !AUTH_ENDPOINTS_WITHOUT_REFRESH.has(normalizedApiPath(url));

export const csrfHeaders = (): Record<string, string> => {
    if (typeof document === 'undefined') return {};

    const prefix = `${CSRF_COOKIE_NAME}=`;
    const cookie = document.cookie
        .split(';')
        .map(part => part.trim())
        .find(part => part.startsWith(prefix));
    if (!cookie) return {};

    try {
        const token = decodeURIComponent(cookie.slice(prefix.length));
        return token ? {[CSRF_HEADER_NAME]: token} : {};
    } catch {
        return {};
    }
};

const isUnsafeMethod = (method: string): boolean =>
    !['GET', 'HEAD', 'OPTIONS'].includes(method.toUpperCase());

/**
 * Fetch rejects with an AbortError when a caller cancels a request.  It is a
 * control-flow signal, not a transport failure, so API helpers must rethrow it
 * unchanged instead of normalising it into the generic network error.
 */
const isAbortError = (error: unknown): boolean =>
    typeof error === 'object' && error !== null && 'name' in error && error.name === 'AbortError';

const isJsonObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

const NETWORK_ERROR_MESSAGE = 'Netzwerkfehler: Keine Verbindung zum Server.';

/**
 * A signal can be aborted while a fetch mock (or a cached response) resolves
 * successfully. Check the signal at the boundaries so a cancelled caller is
 * never allowed to continue into refresh, retry, or response parsing.
 */
const throwIfAborted = (signal: AbortSignal | undefined): void => {
    if (!signal?.aborted) return;
    if (signal.reason !== undefined) throw signal.reason;
    throw new DOMException('The operation was aborted.', 'AbortError');
};

export type GlobalErrorCallback = (status: number, message: string) => void;
export interface ApiError extends Error {
    status?: number;
    info?: unknown;
}
let globalErrorCallback: GlobalErrorCallback | null = null;
export const setGlobalErrorCallback = (cb: GlobalErrorCallback | null) => { globalErrorCallback = cb; };


export const refreshAuthSession = (): Promise<boolean> => {
    if (refreshPromise) return refreshPromise;

    const request = (async (): Promise<boolean> => {
        try {
            const res = await fetch(REFRESH_ENDPOINT, {
                method: 'POST',
                headers: {
                    'Accept': 'application/json',
                    'Content-Type': 'application/json',
                    ...csrfHeaders(),
                },
                credentials: 'include'
            });

            return res.ok;
        } catch (error) {
            if (isAbortError(error)) throw error;
            return false;
        }
    })();

    refreshPromise = request;
    // The refresh is single-flight. Cleanup is registered after assigning the
    // promise so even a synchronously throwing fetch mock cannot leave stale
    // state behind.  The rejection callback is intentional: preserving an
    // AbortError must not create an unhandled rejection in the bookkeeping
    // promise.
    const clearRefreshPromise = () => {
        if (refreshPromise === request) {
            refreshPromise = null;
        }
    };
    void request.then(clearRefreshPromise, clearRefreshPromise);

    return request;
};

/**
 * All authenticated request helpers use this boundary for their initial and
 * retry fetches. Keeping the conversion in one place prevents a raw transport
 * exception (especially on a retry) from bypassing the global error channel.
 * AbortError is deliberately rethrown by identity: it is control flow, not a
 * transport failure.
 */
const fetchWithNetworkErrorHandling = async (url: string, init: RequestInit): Promise<Response> => {
    throwIfAborted(init.signal ?? undefined);
    try {
        return await fetch(url, init);
    } catch (error) {
        if (isAbortError(error)) throw error;
        if (init.signal?.aborted) throwIfAborted(init.signal);
        const networkError = new Error(NETWORK_ERROR_MESSAGE) as ApiError;
        networkError.status = 0;
        globalErrorCallback?.(0, networkError.message);
        throw networkError;
    }
};

/**
 * Run a request and, at most once, refresh an expired portal session and
 * replay it. The refresh is intentionally shared without inheriting a
 * caller's AbortSignal: cancelling one request must not cancel refreshes used
 * by other callers. The caller's signal is checked before and after the shared
 * refresh so that caller is stopped at the correct boundary.
 */
const fetchWithRefresh = async (url: string, init: RequestInit): Promise<Response> => {
    const signal = init.signal ?? undefined;
    let res = await fetchWithNetworkErrorHandling(url, init);

    if (res.status === 401 && shouldAttemptRefresh(url)) {
        throwIfAborted(signal);
        const success = await refreshAuthSession();
        throwIfAborted(signal);
        if (success) {
            res = await fetchWithNetworkErrorHandling(url, init);
            throwIfAborted(signal);
        }
    }

    throwIfAborted(signal);
    return res;
};

const getHeaders = (): Record<string, string> => ({
    'Content-Type': 'application/json',
    'Accept': 'application/json'
});

const handleApiError = async (res: Response) => {
    let errorMsg = `HTTP Fehler ${res.status}`;
    let errorInfo: unknown;
    const contentType = res.headers.get('content-type');

    if (contentType && contentType.includes('application/json')) {
        try {
            const parsed: unknown = await res.json();
            if (isJsonObject(parsed)) {
                errorInfo = parsed;
                if (typeof parsed.error === 'string' && parsed.error.length > 0) {
                    errorMsg = parsed.error;
                } else if (typeof parsed.message === 'string' && parsed.message.length > 0) {
                    errorMsg = parsed.message;
                }
            } else {
                errorInfo = {body: parsed};
            }
        } catch (parseError) {
            if (isAbortError(parseError)) throw parseError;
            errorInfo = { parseError: String(parseError) };
        }
    } else {
        // Non-JSON error bodies are frequently produced by proxies, PHP
        // warnings or framework debug output and can contain internal details
        // (stack traces, SQL, paths). Drain the body for connection hygiene,
        // but never promote it to a user-visible error message or error info.
        try {
            await res.text();
        } catch (parseError) {
            if (isAbortError(parseError)) throw parseError;
        }
    }
    
    const error = new Error(errorMsg) as ApiError;
    error.info = errorInfo;
    error.status = res.status;

    throw error;
};

export interface ApiRequestOptions {
    signal?: AbortSignal;
}

export const fetcher = async <T>(url: string, options: ApiRequestOptions = {}): Promise<T> => {
    const requestOptions: RequestInit = {
        headers: getHeaders(),
        credentials: 'include',
        ...(options.signal ? { signal: options.signal } : {})
    };
    const res = await fetchWithRefresh(url, requestOptions);

    if (!res.ok) {
        await handleApiError(res);
    }

    const contentType = res.headers.get('content-type');
    const text = await res.text();
    if (contentType && contentType.includes('application/json')) {
        try {
            return text ? JSON.parse(text) : {} as T;
        } catch {
            throw new Error('Server-Antwort konnte nicht als JSON verarbeitet werden.');
        }
    }
    
    throw new Error('Server hat kein valides JSON zurückgegeben.');
};

/**
 * Multipart counterpart of `apiMutate`. Sends a `FormData` body without a
 * `Content-Type` header so the browser can set the multipart boundary.
 * Reuses the same 401-refresh and error-normalisation paths as `fetcher`.
 * The typed FormData contract keeps the body replayable for the one retry;
 * callers must not substitute a one-shot stream here.
 */
export const apiUpload = async <T>(url: string, body: FormData, options: ApiRequestOptions = {}): Promise<T> => {
    const requestOptions: RequestInit = {
        method: 'POST',
        headers: { 'Accept': 'application/json', ...csrfHeaders() },
        credentials: 'include',
        body,
        ...(options.signal ? { signal: options.signal } : {})
    };
    const res = await fetchWithRefresh(url, requestOptions);

    if (!res.ok) {
        await handleApiError(res);
    }

    const contentType = res.headers.get('content-type');
    const text = await res.text();
    if (contentType && contentType.includes('application/json')) {
        try {
            return text ? JSON.parse(text) : {} as T;
        } catch {
            throw new Error('Server-Antwort konnte nicht als JSON verarbeitet werden.');
        }
    }

    throw new Error('Server hat kein valides JSON zurückgegeben.');
};

export interface ApiMutateOptions extends ApiRequestOptions {
    headers?: Record<string, string>;
}

export const apiMutate = async <T>(
    url: string,
    method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    body?: unknown,
    options: ApiMutateOptions = {}
): Promise<T> => {
    const requestOptions: RequestInit = {
        method,
        headers: {...getHeaders(), ...options.headers, ...csrfHeaders()},
        credentials: 'include',
        body: body ? JSON.stringify(body) : undefined,
        ...(options.signal ? { signal: options.signal } : {})
    };
    const res = await fetchWithRefresh(url, requestOptions);

    if (!res.ok) {
        await handleApiError(res);
    }

    const contentType = res.headers.get('content-type');
    const text = await res.text();
    if (contentType && contentType.includes('application/json')) {
        try {
            return text ? JSON.parse(text) : {} as T;
        } catch {
            throw new Error('Server-Antwort konnte nicht als JSON verarbeitet werden.');
        }
    }
    
    throw new Error('Server hat kein valides JSON zurückgegeben.');
};

export interface DownloadedFile {
    blob: Blob;
    /** Server-provided filename from `Content-Disposition`, if present. */
    filename: string | null;
}

/**
 * Parse the `filename` parameter of a `Content-Disposition` header. The
 * RFC 5987 extended form (`filename*=UTF-8''…`) takes precedence over the
 * plain `filename=…` form.
 */
export function filenameFromContentDisposition(header: string | null): string | null {
    if (!header) return null;

    const extended = header.match(/filename\*=UTF-8''([^;]+)/i);
    if (extended) {
        try {
            return decodeURIComponent(extended[1].trim().replace(/^"|"$/g, ''));
        } catch {
            return null;
        }
    }

    const simple = header.match(/filename="?([^";]+)"?/i);
    return simple ? simple[1].trim() : null;
}

export interface ApiDownloadOptions extends ApiRequestOptions {
    method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    headers?: Record<string, string>;
    body?: BodyInit | null;
    /**
     * Override the default accept header. Binary downloads default to
     * PDF/octet-stream, but image sources (e.g. AI metadata compression) must
     * advertise an image type so a content-negotiating delivery layer does not
     * answer with 406 or a non-image representation.
     */
    accept?: string;
}

/**
 * Authenticated binary download (e.g. PDF streams). Unlike `fetcher`, it
 * returns the raw `Blob` plus the server-provided filename and reuses the same
 * 401-refresh and error-normalisation paths. The optional method/body keeps
 * binary generation endpoints on that same pipeline without weakening the
 * JSON-only `apiMutate` contract.
 */
export const apiDownload = async (
    url: string,
    options: ApiDownloadOptions = {}
): Promise<DownloadedFile> => {
    const method = options.method ?? (options.body !== undefined && options.body !== null ? 'POST' : 'GET');
    const wantsPdf = options.accept === undefined;
    const requestOptions: RequestInit = {
        headers: {
            'Accept': options.accept ?? 'application/pdf, application/octet-stream',
            ...options.headers,
            ...(isUnsafeMethod(method) ? csrfHeaders() : {}),
        },
        credentials: 'include',
        method,
        ...(options.body !== undefined ? { body: options.body } : {}),
        ...(options.signal ? { signal: options.signal } : {})
    };

    const res = await fetchWithRefresh(url, requestOptions);

    if (!res.ok) {
        await handleApiError(res);
    }

    // #272: ein gefolgter 302 zum SPA liefert 200 text/html. Ohne diesen
    // Guard speichert apiDownload die HTML-Seite als PDF-Datei. Bild- und
    // PEM-Downloads (eigener accept-Header) behalten ihr bestehendes Verhalten.
    const contentType = (res.headers.get('content-type') ?? '').split(';', 1)[0]?.trim().toLowerCase() ?? '';
    if (contentType === 'text/html') {
        throw new Error('Die Antwort enthält keine herunterladbare Datei. Bitte versuchen Sie es erneut.');
    }
    if (wantsPdf && contentType !== 'application/pdf' && contentType !== 'application/octet-stream') {
        throw new Error('Die Antwort enthält kein PDF. Bitte versuchen Sie es erneut.');
    }

    const blob = await res.blob();
    return { blob, filename: filenameFromContentDisposition(res.headers.get('content-disposition')) };
};

// --- Global Data Contracts ---
export interface Customer { id: string; name: string; company?: string | null; email?: string | null; birthdate?: string | null; street?: string | null; zip?: string | null; city?: string | null; country?: string | null; uid?: string | null; is_model?: boolean; /** Presence flags only; the encrypted path never reaches the client (#351). */ has_identity_document?: boolean; has_model_age_proof?: boolean; }
/**
 * Upload (or replace) the encrypted identity document on a customer record
 * (#351). The response carries presence flags only, never the storage path.
 */
export async function uploadCustomerIdentityDocument(id: string, file: File): Promise<Customer> {
    const body = new FormData();
    body.append('document', file);
    const data = await apiUpload<{ success: boolean; customer: Customer }>(
        `/api/management/customers/${encodeURIComponent(id)}/identity-document`,
        body,
    );
    return data.customer;
}

/**
 * Stream an already stored identity document for inline preview or attachment
 * download (#354). The `Accept` header is required: the endpoint answers with
 * the stored image/PDF type, so the PDF-only binary default must not apply.
 */
export async function downloadCustomerIdentityDocument(
    id: string,
    download = false,
): Promise<DownloadedFile> {
    const query = download ? '?download=1' : '';
    return apiDownload(
        `/api/management/customers/${encodeURIComponent(id)}/identity-document${query}`,
        { accept: 'image/*,application/pdf' },
    );
}

export interface Product { id: string; type: 'item' | 'discount_fixed' | 'discount_percent'; name: string; description?: string | null; price: number; }
export interface Gallery {
    id: string;
    name: string;
    slug: string;
    full_path: string;
    type: 'selection' | 'delivery';
    is_live: boolean;
    is_public: boolean;
    is_free_download?: boolean | null;
    is_editorial_only?: boolean | null;
    is_hidden?: boolean | null;
    restricted_photographers?: boolean | null;
    effective_restricted_photographers?: boolean;
    effective_is_free_download?: boolean;
    allow_client_metadata_edit?: boolean;
    apply_metadata_to_photos?: boolean;
    allow_custom_quotes?: boolean;
    default_title?: string;
    default_description?: string;
    default_keywords?: string;
    default_location?: string;
    default_city?: string;
    default_state?: string;
    default_country?: string;
    default_iso_country?: string;
    gallery_group_id?: string | null;
    expires_at?: string | null;
    created_at?: string;
    org_ids?: string[];
    brand?: string | null;
    licensing_mode?: string | null;
    effective_licensing_mode?: string;
    volume_preset_id?: number | null;
}

export interface VolumePresetTier {
    position: number;
    min_quantity: number;
    price_cents: number;
}

export interface VolumePreset {
    /** `volume_presets.id` — a bigint primary key, delivered as a JSON number. */
    id: number;
    name: string;
    is_default: boolean;
    tiers: VolumePresetTier[];
}

// Canonical auth-context user (`/api/auth/me`). `roles` is the role-name list.
// Use `UserDetailed` (logic/useUsers) for the management endpoint's richer shape.
export interface User {
    id: string;
    guest_id?: string | null;
    name: string;
    email: string;
    billing_name?: string | null;
    billing_company?: string | null;
    billing_street?: string | null;
    billing_zip?: string | null;
    billing_city?: string | null;
    metadata_copyright?: string | null;
    ftp_slug?: string | null;
    brand?: string | null;
    is_cross_brand?: boolean;
    is_super_admin: boolean;
    is_admin: boolean;
    is_photographer: boolean;
    is_org_admin?: boolean;
    /** The actor's own organization (#429), for display only; both null without one. The delegation scope in `AuthMeUser.org_scope` stays org-admin-only. */
    org_id?: string | null;
    org_name?: string | null;
    is_power_user?: boolean;
    is_pending: boolean;
    can_edit_metadata: boolean;
    flatrate_level?: 'none' | 'web' | 'print' | 'original';
    can_purchase_upgrades?: boolean;
    roles: string[];
    missing_watermark?: boolean;
    ai_is_unconfigured?: boolean;
    transient_galleries?: string[];
    transient_meta_galleries?: string[];
    my_galleries?: Gallery[];
    photographer_galleries?: Gallery[];
    photographer_gallery_groups?: Array<{ id: string; name: string }>;
}

/**
 * The delegation boundary of an organization admin, resolved server-side by
 * the same code the authorization reader uses. `null` for every other actor.
 */
export interface OrgScope {
    /** Organization id used to request the server-filtered assignment options. */
    org_id?: string;
    /** Delivery galleries inside the org's delegation scope. */
    gallery_ids: string[];
    /** Broad group scope: what the organisation may manage. */
    gallery_group_ids: string[];
    /**
     * Narrower set of groups an org admin may newly grant to a user. The server
     * enforces exactly this set in `UserController::update`, so the user editor
     * must offer no more than this. Optional because fixtures and older
     * `/api/auth/me` payloads may predate the field; missing means "offer
     * nothing", which fails closed.
     */
    assignable_gallery_group_ids?: string[];
}

/** Fields guaranteed by the `/api/auth/me` contract. */
export interface AuthMeUser extends User {
    guest_id: string | null;
    billing_name: string | null;
    billing_company: string | null;
    billing_street: string | null;
    billing_zip: string | null;
    billing_city: string | null;
    brand: string | null;
    is_cross_brand: boolean;
    is_org_admin: boolean;
    is_power_user: boolean;
    can_purchase_upgrades: boolean;
    transient_galleries: string[];
    transient_meta_galleries: string[];
    photographer_gallery_groups: Array<{ id: string; name: string }>;
    org_scope?: OrgScope | null;
}
/**
 * MCP self-service contracts (D-139). The catalog is already capped at the
 * caller's live roles by the backend; it is the frontend's ceiling as well.
 *
 * Exact `GET /api/mcp/catalog` payload (McpAccessController::catalog): a flat
 * permission list — there is deliberately no `groups` field. The German display
 * labels are derived in `useMcpAccess` from the stable permission ids.
 */
export interface McpCatalogTool {
    name: string;
    description: string;
    annotations: {
        readOnlyHint?: boolean;
        destructiveHint?: boolean;
        openWorldHint?: boolean;
    };
}

export interface McpCatalogPermission {
    id: string;
    tools: McpCatalogTool[];
}

export interface McpCatalog {
    permissions: McpCatalogPermission[];
    ttl_days_max: number;
}

/** A token as listed by `/api/mcp/tokens` — never contains the secret. */
export interface McpToken {
    id: string;
    name: string;
    brand: string | null;
    scopes: string[];
    allowed_ip_ranges: string[];
    created_at: string;
    last_used_at: string | null;
    /** Number of authenticated MCP requests made with this token. */
    usage_count: number;
    /** The most recently called tool name, or null before the first call. */
    last_tool: string | null;
    /** Already redacted by the server; the view masks it again defensively. */
    last_used_ip_masked: string | null;
    expires_at: string | null;
    revoked_at: string | null;
    /** True only when a decryptable, hash-verified copy of the secret exists. */
    secret_available: boolean;
}

/** A row of the super-admin usage evaluation (`GET /api/management/mcp/usage`). */
export interface McpUsageRow {
    user_id: string;
    user_name: string;
    user_email?: string | null;
    token_id: string | null;
    token_name: string | null;
    usage_count: number;
    last_used_at: string | null;
    top_tool: string | null;
}

export interface McpUsageUser {
    user_id: string;
    user_name: string | null;
    user_email: string | null;
    calls: number;
    ok: number;
    denied: number;
    error: number;
    last_used_at: string | null;
}

export interface McpUsageToken {
    token_id: string | null;
    name: string | null;
    calls: number;
    ok: number;
    denied: number;
    error: number;
    last_used_at: string | null;
}

export interface McpUsageTool {
    tool: string;
    permission: string;
    calls: number;
    ok: number;
    denied: number;
    error: number;
}

export interface McpUsageResponse {
    rows: McpUsageRow[];
    days?: number;
    /** Echo of the active user filter, or null for the brand-wide overview. */
    user_id?: string | null;
    per_user?: McpUsageUser[];
    per_token?: McpUsageToken[];
    per_tool?: McpUsageTool[];
    daily?: {day: string; calls: number}[];
}

/**
 * The single response that carries the MCP URL (which contains the secret) at
 * creation: the flat token row plus `token` (its id) and `url`.
 */
export interface McpCreateResponse extends McpToken {
    /** Id of the new token; the URL embeds the secret, never the hash. */
    token: string;
    url: string;
}

/** Audited re-copy: never rotated, never cached (`Cache-Control: no-store`). */
export interface McpRevealResponse {
    token: string;
    secret: string;
    url: string;
    revealed_at: string;
    reveal_count: number;
}

export interface TextSnippet { id: string; title: string; shortcut?: string | null; content_html: string; }
export interface OrderItem { id?: string; order_id?: string; photo_id?: string; tier: string; price: number; use_case_id?: string; qty?: number; filename?: string; notes?: string; row_total?: number; type?: string; description?: string; calculated_percentage?: number | string; }
export interface InvoiceItem { type: string; description: string; notes: string; qty: number; price: number; row_total?: number; filename?: string; tier?: string; }
export interface InvoiceDiscount { type: string; description: string; notes: string; price: number; calculated_percentage?: number | string; row_total?: number; filename?: string; tier?: string; }

export interface DocumentFormData {
    type: string;
    invoice_number: string;
    date: string;
    due_date: string;
    service_date: string;
    validity: string;
    customer_name: string;
    customer_company: string;
    customer_street: string;
    customer_zip: string;
    customer_city: string;
    customer_country: string;
    customer_email: string;
    customer_uid: string;
    terms_html: string;
    [key: string]: string;
}

export interface InvoiceCustomerDetails {
    items?: OrderItem[];
    quote_message?: string;
    [key: string]: unknown;
}

export interface InvoiceSnapshot { id?: string; invoice_number: string; total_gross: string | number; total_net: string | number; tax_rate: number; created_at: string; customer_details: string | InvoiceCustomerDetails; }
export interface Order { id: string; user_id?: string; status: string; is_quote_request: boolean | number; total_net?: string | number; total_gross?: string | number; tax_rate: number; payment_method?: string; billing_name?: string; billing_company?: string; billing_street?: string; billing_zip?: string; billing_city?: string; created_at: string; updated_at: string; user?: { id?: string; name?: string; email?: string; }; invoice_snapshot?: InvoiceSnapshot; items?: OrderItem[]; workflow_project_id?: string | null; workflow_project?: { id: string; name: string | null } | null; }
export interface CheckoutResponse { success?: boolean; payment_pending?: boolean; requires_action?: boolean; client_secret?: string; checkout_url?: string | null; invoice_number?: string | null; order_id?: string; status?: string; poll_url?: string; }

/**
 * Owner-scoped payment state of one order. `status` is the order status,
 * `payment_status` the last verified provider attempt. The UI trusts `paid`
 * only when the server reports it; the redirect parameters are presentation.
 */
export interface OrderPaymentStatus {
    order_id: string;
    status: string;
    invoice_number?: string | null;
    payment_status?: string | null;
    payment_ambiguous?: boolean;
    retryable?: boolean;
    checkout_url?: string | null;
}
export interface RedeemInviteResponse { full_path?: string; message?: string; requires_mail_verification?: boolean; }
export interface SendMailResponse { success: boolean; notified_count: number; }
export interface TestEmailResponse { success: boolean; sent_to: string; }
export type MollieCheckStatus = 'ok' | 'warn' | 'fail';
export interface MollieCheckFinding { key: string; status: MollieCheckStatus; message: string; }
export interface MollieCheckResponse { checks: MollieCheckFinding[]; }
export interface GenerateInviteResponse { success: boolean; link: string; }
export interface InviteData { id: string; name: string; token: string; }
export interface RatingData { lr_uuid?: string; filename?: string; avg_rating?: number; all_comments?: string; thumb_url?: string; user_id?: string; name?: string; email?: string; rated_count?: number; }
export interface MailpitMessage { ID: string; To: { Address: string }[]; HTML?: string; }
export interface SystemInfo { laravel_build_time: string; php_version: string; laravel_version: string; db_version?: string; }
export interface BreadcrumbItem { name: string; type?: string; full_path?: string; }

/**
 * Management action drafts: a business action is prepared with a pre-filled
 * payload, a human reviews it, then continues in the real domain UI. There is
 * deliberately no generic send endpoint in this contract.
 */
export type ActionDraftAction = 'quote' | 'invite' | 'gallery_mail' | 'collective_invoice' | 'contract_close';
export type ActionDraftStatus = 'draft' | 'sent' | 'published' | 'cancelled';

export interface ActionDraft {
    id: string;
    /** Machine value; unknown future actions stay visible as their raw id. */
    action: string;
    /** Raw server status; `actionDraftDisplayStatus` derives the display state. */
    status: string;
    /** Short summary / target of the business action. */
    summary: string;
    created_at: string;
    created_by: string | null;
    /** Human-readable creator (name, else e-mail); never a raw UUID. */
    created_by_label?: string | null;
    sent_at: string | null;
    /** Optional server-provided excerpt of the payload for compact lists. */
    payload_excerpt?: string | null;
}

/** Full row from `GET /api/management/action-drafts/{id}`. */
export interface ActionDraftDetail extends ActionDraft {
    payload: Record<string, unknown>;
    sent_by?: string | null;
}

export interface ActionDraftDetailResponse {
    draft: ActionDraftDetail;
    confirmation_url: string;
}

/** `payload_preview` is already sanitized/rendered by the server; the UI sanitizes again. */
export interface ActionDraftPreview {
    action: string;
    summary: string;
    payload_preview: string;
    confirmation_url: string;
}

export interface ActionDraftCreateInput {
    action: ActionDraftAction;
    payload: Record<string, unknown>;
    summary?: string;
}

export interface ActionDraftUpdateInput {
    payload?: Record<string, unknown>;
    summary?: string;
}

export const ACTION_DRAFTS_ENDPOINT = '/api/management/action-drafts';

export const fetchActionDrafts = (): Promise<{ drafts: ActionDraft[] }> =>
    fetcher<{ drafts: ActionDraft[] }>(ACTION_DRAFTS_ENDPOINT);

export const createActionDraft = (input: ActionDraftCreateInput): Promise<{ draft: ActionDraft; confirmation_url: string }> =>
    apiMutate<{ draft: ActionDraft; confirmation_url: string }>(ACTION_DRAFTS_ENDPOINT, 'POST', input);

export const updateActionDraft = (id: string, input: ActionDraftUpdateInput): Promise<{ draft: ActionDraft }> =>
    apiMutate<{ draft: ActionDraft }>(`${ACTION_DRAFTS_ENDPOINT}/${encodeURIComponent(id)}`, 'PUT', input);

export const fetchActionDraft = (id: string): Promise<ActionDraftDetailResponse> =>
    fetcher<ActionDraftDetailResponse>(`${ACTION_DRAFTS_ENDPOINT}/${encodeURIComponent(id)}`);

export const previewActionDraft = (id: string): Promise<ActionDraftPreview> =>
    fetcher<ActionDraftPreview>(`${ACTION_DRAFTS_ENDPOINT}/${encodeURIComponent(id)}/preview`);

export const deleteActionDraft = (id: string): Promise<{ success: boolean }> =>
    apiMutate<{ success: boolean }>(`${ACTION_DRAFTS_ENDPOINT}/${encodeURIComponent(id)}`, 'DELETE');

/** Human confirmation that the action was performed; sends nothing itself. */
export const completeActionDraft = (id: string): Promise<ActionDraftDetailResponse> =>
    apiMutate<ActionDraftDetailResponse>(`${ACTION_DRAFTS_ENDPOINT}/${encodeURIComponent(id)}/complete`, 'POST');

/** Human cancellation: the draft will not be executed. */
export const cancelActionDraft = (id: string): Promise<ActionDraftDetailResponse> =>
    apiMutate<ActionDraftDetailResponse>(`${ACTION_DRAFTS_ENDPOINT}/${encodeURIComponent(id)}/cancel`, 'POST');

/** Management trash: soft-deleted rows, grouped by their domain. */
export type TrashDomain =
    | 'workflow_project'
    | 'workflow_photo_job'
    | 'action_draft'
    | 'ea_invoice_preparation'
    | 'ea_entry'
    | 'gallery_group'
    | 'product'
    | 'text_snippet'
    | 'coupon'
    | 'lightroom_catalog';

export interface TrashItem {
    /** Some domains use a bigint key delivered as a JSON number. */
    id: string | number;
    label: string;
    deleted_at: string | null;
    deleted_by: string | null;
    /** Human-readable actor (name, else e-mail); never a raw UUID. */
    deleted_by_label?: string | null;
    domain: TrashDomain;
}

export interface TrashListResponse {
    items: TrashItem[];
}

export interface TrashRestoreResponse {
    restored: true;
    item: TrashItem;
}

export const TRASH_ENDPOINT = '/api/management/trash';

export const fetchTrash = (domain: TrashDomain): Promise<TrashListResponse> =>
    fetcher<TrashListResponse>(`${TRASH_ENDPOINT}?domain=${encodeURIComponent(domain)}`);

export const restoreTrashItem = (domain: TrashDomain, id: string | number): Promise<TrashRestoreResponse> =>
    apiMutate<TrashRestoreResponse>(
        `${TRASH_ENDPOINT}/${encodeURIComponent(domain)}/${encodeURIComponent(String(id))}/restore`,
        'POST',
    );
