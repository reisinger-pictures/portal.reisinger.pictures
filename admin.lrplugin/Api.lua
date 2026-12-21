local LrHttp = import 'LrHttp'
local LrPrefs = import 'LrPrefs'
local LrTasks = import 'LrTasks'
local LrPasswords = import 'LrPasswords'
local json = require "json"

local Api = {}

Api.baseUrl = "https://portal.reisinger.pictures"

-- The portal API token (Sanctum bearer credential) is kept in the
-- OS-protected credential store (macOS Keychain / Windows Credential Manager)
-- via the Lightroom SDK's LrPasswords namespace. Lightroom scopes the key by
-- plug-in ID, so no other plug-in can read it. LrPrefs never holds the secret.
--
-- The key is origin-scoped: the useLocal preference switches Api.baseUrl to the
-- local dev server, and a production token must never be readable from (or
-- sent to) another origin. LrPasswords has no origin isolation of its own.
local CREDENTIAL_KEY = "portalApiToken"
local PRODUCTION_ORIGIN = "https://portal.reisinger.pictures"

-- LrPasswords has no delete operation, so forgetting a token overwrites the
-- keychain entry with this reserved marker. The marker is not a usable bearer
-- credential and getStoredToken() maps it back to nil.
local FORGOTTEN_TOKEN_MARKER = "__rp_api_token_forgotten__"

-- The pre-token plug-in stored the portal password in the keychain under this
-- key. It is retired and never read again, but LrPasswords cannot delete it,
-- so the entry is overwritten with the same forget sentinel.
local LEGACY_PASSWORD_KEY = "portalPassword"

-- One-time discard of the retired password entry. The preference keeps the
-- keychain write to the first run; a failed write leaves the marker unset and
-- retries on the next invocation.
function Api.discardLegacyPasswordEntry()
    local prefs = LrPrefs.prefsForPlugin()
    if prefs.legacyPasswordDiscarded then return true end
    local ok, result = pcall(LrPasswords.store, LEGACY_PASSWORD_KEY, FORGOTTEN_TOKEN_MARKER)
    if not ok or result == false then return false end
    prefs.legacyPasswordDiscarded = true
    return true
end

-- Returns scheme://host[:port] in lower case, or nil when the URL is not
-- absolute. Path, query and fragment do not belong to an origin.
local function normalizedOrigin(url)
    local scheme, rest = tostring(url or ""):match("^(%a[%w+.-]*)://(.*)$")
    if not scheme then return nil end
    local authority = rest:match("^([^/?#]*)")
    if not authority or authority == "" then return nil end
    return string.lower(scheme) .. "://" .. string.lower(authority)
end

-- N4: the historical credential entry predates origin scoping. An old
-- localhost login was stored under the same key the current version treats as
-- production-only, and its origin cannot be reconstructed retroactively. An
-- unmarked legacy entry is therefore discarded exactly once and the user logs
-- in again; after the persisted marker is set the historical key is
-- production's normal entry. The discard talks to LrPasswords directly -
-- going through credentialKey() would recurse into this migration.
--
-- The marker is only persisted once the ambiguous entry is provably gone (or
-- was never a real token). If the keychain cannot be read or overwritten, the
-- migration fails closed for the rest of this process: production resolves to
-- CREDENTIAL_KEY .. ":unmigrated" instead of the ambiguous entry, and a
-- restart retries after the keychain is fixed.
local legacyMigrationChecked = false
local legacyMigrationFailed = false
local function migrateLegacyCredential()
    if legacyMigrationChecked then return end
    legacyMigrationChecked = true
    local prefs = LrPrefs.prefsForPlugin()
    if prefs.legacyCredentialMigrated then return end
    local ok, token = pcall(LrPasswords.retrieve, CREDENTIAL_KEY)
    if not ok then
        legacyMigrationFailed = true
        return
    end
    if type(token) == "string" and token ~= "" and token ~= FORGOTTEN_TOKEN_MARKER then
        local stored, result = pcall(LrPasswords.store, CREDENTIAL_KEY, FORGOTTEN_TOKEN_MARKER)
        if not stored or result == false then
            legacyMigrationFailed = true
            return
        end
    end
    prefs.legacyCredentialMigrated = true
end

-- Credential-store key for an origin. Production keeps the historical key so
-- existing installations stay logged in; every other origin gets its own
-- entry. There is deliberately no fallback between origins. The optional
-- baseUrl lets a caller pin the origin for a whole operation instead of
-- reading the mutable Api.baseUrl again after a yield.
local function credentialKey(baseUrl)
    -- Every credential-store access resolves its key here, so this is the one
    -- choke point that guarantees the legacy migration ran first.
    migrateLegacyCredential()
    local origin = normalizedOrigin(baseUrl or Api.baseUrl)
    if origin == PRODUCTION_ORIGIN then
        if legacyMigrationFailed then
            -- The ambiguous legacy entry survived a failed discard. Never
            -- read or overwrite it again in this process; another origin's
            -- entry is unaffected.
            return CREDENTIAL_KEY .. ":unmigrated"
        end
        return CREDENTIAL_KEY
    end
    if origin == nil then
        return CREDENTIAL_KEY .. ":invalid"
    end
    return CREDENTIAL_KEY .. ":" .. origin
end

-- Per-origin generation of credential writes. A removal increments it, so a
-- validation that snapshotted the previous value cannot restore the token -
-- even from another settings-dialog instance or from ManagerCore.
local credentialEpochs = {}

local function credentialEpochKey(baseUrl)
    return credentialKey(baseUrl)
end

-- Returns the current credential-write generation for an origin. Callers
-- snapshot it before a validation and pass it to Api.storeToken.
function Api.credentialEpoch(origin)
    return credentialEpochs[credentialEpochKey(origin)] or 0
end

-- LrHttp timeout (seconds) waited during each phase of a connection before
-- the request is cancelled. Keeps the UI from hanging on a dead connection.
local REQUEST_TIMEOUT = 60
local UPLOAD_TIMEOUT = 600
Api.REQUEST_TIMEOUT = REQUEST_TIMEOUT
Api.UPLOAD_TIMEOUT = UPLOAD_TIMEOUT

-- A single request may re-authenticate and retry at most once.  The bound is
-- deliberately per request, not per manager: a fresh token can itself expire
-- during a very long export, while a failed request must never loop.
local MAX_AUTH_RETRIES = 1
Api.MAX_AUTH_RETRIES = MAX_AUTH_RETRIES
-- Role discovery gets one additional bounded attempt after a transient
-- transport/server response. Api.call already retries idempotent requests
-- once; this bound covers the separate auth/me decision made by ManagerCore.
local MAX_ROLE_RETRIES = 1
Api.MAX_ROLE_RETRIES = MAX_ROLE_RETRIES
-- Kept as a public compatibility alias for older plug-in test harnesses.
Api.MAX_SESSION_REFRESHES = MAX_AUTH_RETRIES

local function normalizedMethod(method)
    return string.upper(tostring(method or "GET"))
end

local function isIdempotentMethod(method)
    method = normalizedMethod(method)
    return method == "GET" or method == "HEAD" or method == "PUT" or method == "DELETE"
end

function Api.isTransientStatus(status)
    status = tonumber(status) or 0
    return status == 0 or status == 408 or status == 425 or status == 429 or status >= 500
end

-- The upload endpoint is safe to replay only when the client supplies the
-- server's replacement identity. This keeps the generic HTTP helper from
-- repeating a future/non-idempotent POST merely because it uses multipart.
function Api.isIdempotentUpload(formFields)
    local hasReplace = false
    local hasUuid = false
    for _, field in ipairs(formFields or {}) do
        if type(field) == "table" and field.name == "replace" and tostring(field.value) == "1" then
            hasReplace = true
        elseif type(field) == "table" and field.name == "lr_uuid" and field.value ~= nil and tostring(field.value) ~= "" then
            hasUuid = true
        end
    end
    return hasReplace and hasUuid
end

local function isAuthSession(value)
    return type(value) == "table" and value._authSession == true
end

local ORIGIN_CHANGED_MESSAGE = "Die Umgebung wurde gewechselt. Bitte melde dich neu an."

-- An in-memory session is bound to the origin it was created on. The useLocal
-- preference can switch Api.baseUrl while a session is alive, and the bearer
-- credential of one origin must never be sent to (or accepted from) another.
-- On a mismatch the in-memory credential is discarded and the session becomes
-- terminal. A session without a recorded origin (nil) adopts the current one
-- on first use. Returns true when the session may talk to Api.baseUrl.
local function bindSessionOrigin(session)
    local current = normalizedOrigin(Api.baseUrl)
    if session.origin == nil then
        session.origin = current
        return true
    end
    if session.origin == current then return true end
    session.jwt = nil
    session.expired = true
    return false
end

function Api.setBaseUrl(url)
    Api.baseUrl = url
end

-- Returns the origin selected by the useLocal preference without mutating
-- Api.baseUrl. Callers snapshot it at the start of an operation (or at edit
-- time) so a stale global cannot misattribute a credential.
function Api.originFromPrefs()
    local prefs = LrPrefs.prefsForPlugin()
    return prefs.useLocal and "http://localhost:4321" or PRODUCTION_ORIGIN
end

-- Returns the origin a credential belongs to: a session is bound to its own
-- recorded origin, any other credential to the normalized current origin.
-- Callers snapshot this once at entry and use the snapshot for URL
-- construction after a yield instead of re-reading Api.baseUrl.
function Api.originOf(credential)
    if isAuthSession(credential) then
        return normalizedOrigin(credential.origin or Api.baseUrl)
    end
    return normalizedOrigin(Api.baseUrl)
end

-- Applies the origin selected by the useLocal preference. The credential store
-- is origin-scoped, so every store/retrieve/forget path resolves the same
-- origin through this helper before touching the keychain.
function Api.syncBaseUrlFromPrefs()
    Api.setBaseUrl(Api.originFromPrefs())
    return Api.baseUrl
end

function Api.getTitle(title)
    return title
end

-- Stores the portal API token in the OS credential store. An explicit baseUrl
-- pins the origin-scoped entry for the whole operation; without it the
-- currently selected origin is used. expectedEpoch is the generation the
-- caller snapshotted before validating: when a removal happened in the
-- meantime the write is refused (false) and the store stays cleared. Passing
-- an empty value is a no-op (LrPasswords has no delete operation); use
-- Api.forgetToken to remove a saved login.
function Api.storeToken(token, baseUrl, expectedEpoch)
    if type(token) ~= "string" or token == "" then
        return false
    end
    local key = credentialKey(baseUrl)
    if expectedEpoch ~= nil and expectedEpoch ~= (credentialEpochs[key] or 0) then
        return false
    end
    local ok, result = pcall(LrPasswords.store, key, token)
    return ok and result ~= false
end

-- Removes the saved login as far as the SDK allows: the keychain entry is
-- overwritten with the sentinel and the origin's credential generation is
-- incremented, so a validation that is still in flight cannot write the token
-- back. An explicit baseUrl pins the origin-scoped entry; without it the
-- currently selected origin is used. The token itself must be revoked in the
-- portal (Mein Profil → API-Tokens); this only forgets the local copy.
function Api.forgetToken(baseUrl)
    local ok, result = pcall(LrPasswords.store, credentialKey(baseUrl), FORGOTTEN_TOKEN_MARKER)
    -- Bump even when the store call failed: the user asked for removal, and a
    -- late validation must not undo it.
    local key = credentialEpochKey(baseUrl)
    credentialEpochs[key] = (credentialEpochs[key] or 0) + 1
    return ok and result ~= false
end

-- Returns the stored portal API token, or nil if none/forgotten/inaccessible.
-- An explicit baseUrl resolves the credential entry of that origin; without it
-- the currently selected origin (Api.baseUrl) is used.
function Api.getStoredToken(baseUrl)
    local ok, token = pcall(LrPasswords.retrieve, credentialKey(baseUrl))
    if ok and type(token) == "string" and token ~= "" and token ~= FORGOTTEN_TOKEN_MARKER then
        return token
    end
    return nil
end

local function appendErrorPart(parts, label, value)
    if value ~= nil and tostring(value) ~= "" then
        table.insert(parts, tostring(label) .. ": " .. tostring(value))
    end
end

-- Returns a bounded, user-displayable error detail. LrHttp documents
-- errorCode/name/nativeCode (not localizedMessage) in its network-error
-- object; keeping this conversion in one place prevents callers from losing
-- timeout/certificate/connection details.
function Api.getErrorDetail(data, status, resBody, resHeaders)
    local parts = {}
    if type(resHeaders) == "table" and type(resHeaders.error) == "table" then
        local errorInfo = resHeaders.error
        appendErrorPart(parts, "Fehler", errorInfo.errorCode)
        appendErrorPart(parts, "Meldung", errorInfo.name)
        appendErrorPart(parts, "Systemcode", errorInfo.nativeCode)
        -- Keep compatibility with older SDK builds that exposed this field.
        appendErrorPart(parts, "Meldung", errorInfo.localizedMessage)
    end
    if #parts > 0 then return table.concat(parts, "; ") end

    if type(data) == "table" and data.error ~= nil and tostring(data.error) ~= "" then
        return tostring(data.error)
    end
    if type(resBody) == "string" and resBody ~= "" then
        return string.sub(resBody, 1, 300)
    end
    if tonumber(status) == 0 then
        return "Keine HTTP-Antwort (Netzwerkfehler oder Timeout)."
    end
    return "HTTP " .. tostring(status or 0)
end

local function decodeBody(resBody)
    if resBody and resBody ~= "" then
        local success, parsed = pcall(json.decode, resBody)
        if success then return parsed end
    end
    return nil
end

-- Returns data, status, resBody, resHeaders, errorDetail. `status` is 0 when
-- no HTTP response was received (network error). The optional baseUrl pins the
-- target origin for this request; it is read once, before any LrHttp yield, so
-- a concurrent preference change cannot redirect URL or Referer. The optional
-- canRetry callback is consulted before a transport retry; a session caller
-- passes its origin gate so an invalidated session is never used for a replay.
function Api.call(endpoint, method, payload, jwt, baseUrl, canRetry)
    if isAuthSession(jwt) then
        return Api.callWithSession(jwt, endpoint, method, payload)
    end

    baseUrl = baseUrl or Api.baseUrl
    method = normalizedMethod(method)
    local headers = {}
    table.insert(headers, { field = "Referer", value = baseUrl })
    if jwt then table.insert(headers, { field = "Authorization", value = "Bearer " .. jwt }) end
    local payloadStr = ""
    if payload ~= nil then
        table.insert(headers, { field = "Content-Type", value = "application/json" })
        payloadStr = json.encode(payload)
    end

    local fullUrl = baseUrl .. endpoint
    -- Only idempotent methods may be retried: replaying a POST could create
    -- duplicate galleries or invites. PUT/DELETE use LrHttp's native method
    -- argument, so no method-override header is needed.
    local isIdempotent = isIdempotentMethod(method)

    local resBody, resHeaders
    for retry = 0, 1 do
        -- Re-check the validity callback immediately before every send after
        -- the first one: an invalidation during LrTasks.sleep must not replay.
        if retry > 0 and canRetry and not canRetry() then break end
        if method == "GET" or method == "HEAD" then
            resBody, resHeaders = LrHttp.get(fullUrl, headers, REQUEST_TIMEOUT)
        else
            local httpMethod = (method == "PUT" or method == "DELETE") and method or "POST"
            resBody, resHeaders = LrHttp.post(fullUrl, payloadStr, headers, httpMethod, REQUEST_TIMEOUT)
        end

        local status = tonumber(resHeaders and resHeaders.status) or 0
        local isTransient = Api.isTransientStatus(status) or (resHeaders and resHeaders.error)
        if retry == 0 and isTransient and isIdempotent then
            -- A session may have been invalidated while the first attempt was
            -- in flight; the callback performs that check and the replay is
            -- skipped when the credential is no longer valid.
            if canRetry and not canRetry() then break end
            LrTasks.sleep(2)
        else
            break
        end
    end

    local status = tonumber(resHeaders and resHeaders.status) or 0
    local data = decodeBody(resBody)
    return data, status, resBody, resHeaders, Api.getErrorDetail(data, status, resBody, resHeaders)
end

-- Validates the portal API token (Sanctum bearer credential) against
-- GET /api/auth/me. Returns the token on a 200, otherwise nil plus a
-- user-displayable error, detail and HTTP status (0 for transport failure).
-- The fourth return value lets refreshSession distinguish a definitive auth
-- rejection (401/403) from a timeout/5xx/network error that stays retryable.
-- The optional canRetry gate is forwarded to the validation request, so a
-- caller that owns a session can stop a transport retry after an invalidation.
function Api.login(token, origin, canRetry)
    -- Resolve the origin before reading the store: the stored-token fallback
    -- below must read the entry of the selected origin, never another one.
    -- An explicit origin (session refresh) is pinned for the whole validation:
    -- request URL, Referer and credential-store lookup keep using it even when
    -- useLocal changes while LrHttp yields. Only the unpinned call follows the
    -- preference.
    local requestBaseUrl
    if origin ~= nil then
        requestBaseUrl = tostring(origin)
    else
        requestBaseUrl = Api.syncBaseUrlFromPrefs()
    end
    -- Only a missing argument falls back to the protected store; an explicitly
    -- empty submission must stay an error instead of silently reusing a saved
    -- token the user just tried to replace.
    if token == nil then
        token = Api.getStoredToken(requestBaseUrl)
    end
    if type(token) ~= "string" or token == "" then
        return nil, "Kein API-Token eingegeben.", "", nil
    end

    local data, status, resBody, _, errorDetail = Api.call("/api/auth/me", "GET", nil, token, requestBaseUrl, canRetry)

    if status == 200 then
        return token, nil, nil, 200
    end

    local err = (type(data) == "table" and data.error) or "API-Token ungültig oder abgelaufen."
    local detail = "Status: " .. tostring(status) .. "\nURL: " .. requestBaseUrl .. "/api/auth/me"
    if errorDetail and errorDetail ~= "" then detail = detail .. "\n" .. tostring(errorDetail) end
    if resBody and resBody ~= "" and (not errorDetail or errorDetail == "") then
        detail = detail .. "\nBody: " .. string.sub(resBody, 1, 300)
    end
    return nil, err, detail, status
end

-- Returns resBody, status on success; nil, status, errDetail on failure.
-- Multipart requests are POSTs, so transport retries are enabled only for the
-- replace=1 + lr_uuid contract used by the management uploader. An explicit
-- baseUrl pins URL and Referer for the whole multipart operation; canRetry is
-- consulted before a transport retry (session origin gate).
function Api.uploadMultipart(endpoint, formFields, jwt, baseUrl, canRetry)
    if isAuthSession(jwt) then
        return Api.uploadWithSession(jwt, endpoint, formFields)
    end

    baseUrl = baseUrl or Api.baseUrl
    local fullUrl = baseUrl .. endpoint
    local headers = {
        { field = "Referer", value = baseUrl },
        { field = "Authorization", value = "Bearer " .. jwt }
    }
    local allowRetry = Api.isIdempotentUpload(formFields)

    local function doUpload()
        local resBody, resHeaders = LrHttp.postMultipart(fullUrl, formFields, headers, UPLOAD_TIMEOUT)
        local status = tonumber(resHeaders and resHeaders.status) or 0
        return resBody, status, resHeaders
    end

    local resBody, status, resHeaders = doUpload()
    if allowRetry and (Api.isTransientStatus(status) or (resHeaders and resHeaders.error)) then
        if canRetry and not canRetry() then
            -- The session was invalidated during the first attempt: keep that
            -- response instead of replaying the multipart body.
            return nil, status, Api.getErrorDetail(nil, status, resBody, resHeaders)
        end
        LrTasks.sleep(2)
        if canRetry and not canRetry() then
            -- Invalidated while sleeping: no replay with the cached header.
            return nil, status, Api.getErrorDetail(nil, status, resBody, resHeaders)
        end
        resBody, status, resHeaders = doUpload()
    end

    if status >= 200 and status < 300 then
        return resBody, status
    end

    return nil, status, Api.getErrorDetail(nil, status, resBody, resHeaders)
end

-- Creates a small session holder. While the plugin runs, the PAT is held in
-- memory as session.jwt (the value is mutable on renewal); only the at-rest
-- copy lives in the OS keychain. The session never holds a password, and the
-- optional refresh callback re-reads the protected store instead of keeping
-- another credential. The session is bound to `origin` when given (the
-- caller's snapshot for the whole operation), otherwise to the origin that is
-- selected at creation time; a later useLocal switch makes it terminal
-- instead of moving its credential to the other origin.
function Api.createSession(jwt, refresh, origin)
    return {
        _authSession = true,
        jwt = jwt,
        refresh = refresh,
        origin = normalizedOrigin(origin or Api.baseUrl),
        expired = false,
        refreshing = false
    }
end

-- Performs one silent re-validation of the stored API token. The caller
-- (callWithSession or uploadWithSession) owns the one-retry bound; this
-- function never loops. LrTasks.pcall is required because Api.login yields
-- while LrHttp is running; the standard Lua pcall cannot safely cross that
-- yield in Lua 5.1.
--
-- Returns newJwt, errorMessage, terminal. `terminal` is true only for a
-- definitive authentication rejection (HTTP 401/403) or a session that is
-- already expired. A transport failure (timeout, 5xx, network, status 0) is
-- deliberately NOT terminal: the session must stay retryable so a later
-- request can renew once the connection recovers. The per-request retry bound
-- in the callers is unchanged.
--
-- A custom `session.refresh` callback is invoked as
-- `refresh(origin, canRetry)`: `origin` pins every credential and request of
-- the refresh, and `canRetry` must be forwarded to any transport-request call
-- so a retry cannot replay an authenticated request after the session was
-- invalidated.
function Api.refreshSession(session)
    if not isAuthSession(session) then return nil, "Keine aktive Sitzung.", true end
    if session.expired then return nil, "Sitzung ist abgelaufen.", true end
    if session.refreshing then return nil, "Sitzung wird bereits erneuert.", false end

    session.refreshing = true
    local ok, newJwt, err, detail, status
    if type(session.refresh) == "function" then
        -- The callback receives the session origin explicitly; it must never
        -- re-sync the useLocal preference and thereby redirect the credential.
        -- It also receives the retry gate, which it must forward to its
        -- transport requests so an invalidation during the retry sleep stops
        -- the replay. Custom callbacks own the gating of their own requests.
        ok, newJwt, err, detail, status = LrTasks.pcall(session.refresh, session.origin, function()
            return not session.expired
        end)
    else
        -- No password re-login: re-validate the token from the protected
        -- credential store. A revoked/expired token answers 401 and is terminal.
        -- The origin is pinned so the credential lookup and the HTTP request
        -- cannot be redirected by a useLocal change during the LrHttp yield.
        -- The retry gate only checks expiry: the origin is already pinned by
        -- the login request, and a session invalidated during the transport
        -- retry sleep must not send the cached bearer again. Custom refresh
        -- callbacks receive the origin and own the gating of their requests.
        ok, newJwt, err, detail, status = LrTasks.pcall(Api.login, nil, session.origin, function()
            return not session.expired
        end)
    end
    session.refreshing = false

    -- A token obtained for another origin must never be put into this
    -- session, even when the callback reported success.
    local refreshOrigin = normalizedOrigin(Api.baseUrl)
    if session.origin == nil then
        session.origin = refreshOrigin
    elseif refreshOrigin ~= session.origin then
        session.jwt = nil
        session.expired = true
        return nil, ORIGIN_CHANGED_MESSAGE, true
    end

    -- A concurrent invalidation wins over this late result. The origin gate
    -- (or a terminal 401 elsewhere) may have expired the session while the
    -- callback was yielding; a late success must never revive it.
    if session.expired then
        session.jwt = nil
        return nil, "Sitzung ist abgelaufen.", true
    end

    -- The refresh callback may return the login status as its fourth value
    -- (Api.login does). Only an explicit 401/403 marks the session terminal.
    local authRejected = tonumber(status) == 401 or tonumber(status) == 403

    local function failure(message, terminal)
        if terminal then session.expired = true end
        return nil, message, terminal
    end

    if not ok then
        -- A thrown error is a runtime/programming failure, not proof that the
        -- credentials are invalid. Keep the session retryable.
        return failure(tostring(newJwt), false)
    end

    if type(newJwt) == "string" and newJwt ~= "" then
        -- The post-callback check above guarantees that the origin used for
        -- validation (session.origin, pinned) is still the current origin; a
        -- token from another origin is never installed.
        session.jwt = newJwt
        session.expired = false
        return newJwt, nil, false
    end

    return failure(
        err or detail or "Sitzung konnte nicht erneuert werden.",
        authRejected
    )
end

-- Calls an authenticated endpoint and retries exactly once after a bounded
-- re-authentication. Only idempotent methods are replayed after 401; a POST is
-- allowed to reach the server once and then requires explicit re-auth rather
-- than risking a duplicate gallery/invite.
function Api.callWithSession(session, endpoint, method, payload)
    if not isAuthSession(session) then return Api.call(endpoint, method, payload, session) end
    method = normalizedMethod(method)
    if session.expired then return nil, 401, nil, nil, "Sitzung ist abgelaufen." end

    local data, status, resBody, resHeaders, errorDetail
    local allowAuthRetry = isIdempotentMethod(method)
    for retry = 0, MAX_AUTH_RETRIES do
        -- Checked before every attempt, including the retry after a refresh:
        -- a refresh must never transplant the credential to another origin.
        if not bindSessionOrigin(session) then
            return nil, 401, nil, nil, ORIGIN_CHANGED_MESSAGE
        end
        data, status, resBody, resHeaders, errorDetail = Api.call(endpoint, method, payload, session.jwt, session.origin, function()
            -- Consulted before every transport retry; also invalidates the
            -- session when the environment changed in the meantime. An
            -- already expired session must never be replayed.
            return not session.expired and bindSessionOrigin(session)
        end)
        if status ~= 401 or retry >= MAX_AUTH_RETRIES or not allowAuthRetry then break end

        local newJwt, refreshError, refreshTerminal = Api.refreshSession(session)
        if not newJwt then
            -- A transport-only refresh failure must not kill the session; only
            -- a definitive auth rejection is terminal (refreshSession already
            -- set session.expired in that case).
            if refreshTerminal then session.expired = true end
            return data, status, resBody, resHeaders, refreshError or errorDetail
        end
    end
    if status == 401 then session.expired = true end
    return data, status, resBody, resHeaders, errorDetail
end

-- Multipart equivalent of Api.callWithSession. The caller must provide the
-- replace=1 + lr_uuid identity before either a transport or 401 replay is
-- allowed; otherwise the upload is attempted once only.
function Api.uploadWithSession(session, endpoint, formFields)
    if not isAuthSession(session) then return Api.uploadMultipart(endpoint, formFields, session) end
    if session.expired then return nil, 401, "Sitzung ist abgelaufen." end

    local resBody, status, errDetail
    local allowAuthRetry = Api.isIdempotentUpload(formFields)
    for retry = 0, MAX_AUTH_RETRIES do
        -- Same origin gate as Api.callWithSession: no multipart body may be
        -- sent with a credential from another origin.
        if not bindSessionOrigin(session) then
            return nil, 401, ORIGIN_CHANGED_MESSAGE
        end
        resBody, status, errDetail = Api.uploadMultipart(endpoint, formFields, session.jwt, session.origin, function()
            return not session.expired and bindSessionOrigin(session)
        end)
        if status ~= 401 or retry >= MAX_AUTH_RETRIES or not allowAuthRetry then break end

        local newJwt, refreshError, refreshTerminal = Api.refreshSession(session)
        if not newJwt then
            if refreshTerminal then session.expired = true end
            return nil, status, refreshError or errDetail
        end
    end
    if status == 401 then session.expired = true end
    return resBody, status, errDetail
end

-- Returns isAllowed, data, status, errorDetail. A non-200 status is a
-- transient/technical failure, not a role denial; callers must distinguish the
-- two. Role discovery gets one bounded retry for transport/server failures.
-- An explicit baseUrl pins every attempt to the caller's origin snapshot.
function Api.checkRole(jwt, baseUrl)
    local lastData, lastStatus, lastBody, lastHeaders, lastDetail
    for attempt = 0, MAX_ROLE_RETRIES do
        lastData, lastStatus, lastBody, lastHeaders, lastDetail = Api.call("/api/auth/me", "GET", nil, jwt, baseUrl)
        if lastStatus == 200 then
            if type(lastData) == "table"
                and (lastData.is_photographer or lastData.is_admin or lastData.is_super_admin) then
                return true, lastData, lastStatus, nil
            end
            return false, lastData, lastStatus, lastDetail
        end
        if not Api.isTransientStatus(lastStatus) or attempt >= MAX_ROLE_RETRIES then
            return false, lastData, lastStatus, lastDetail
        end
        LrTasks.sleep(1)
    end
    return false, lastData, lastStatus, lastDetail
end

return Api
