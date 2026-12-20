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
-- plug-in ID, so no other plug-in can read it. Only this key is remembered;
-- LrPrefs never holds the secret itself.
local CREDENTIAL_KEY = "portalApiToken"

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

function Api.setBaseUrl(url)
    Api.baseUrl = url
end

function Api.getTitle(title)
    return title
end

-- Stores the portal API token in the OS credential store. Passing an empty
-- value is a no-op (LrPasswords has no delete operation); use Api.forgetToken
-- to remove a saved login. Returns true on success; a keychain/credential-store
-- error is reported as false.
function Api.storeToken(token)
    if type(token) ~= "string" or token == "" then
        return false
    end
    local ok, result = pcall(LrPasswords.store, CREDENTIAL_KEY, token)
    return ok and result ~= false
end

-- LrPasswords has no delete operation, so forgetting a token overwrites the
-- keychain entry with this reserved marker. The marker is not a usable bearer
-- credential and getStoredToken() maps it back to nil.
local FORGOTTEN_TOKEN_MARKER = "__rp_api_token_forgotten__"

-- Removes the saved login as far as the SDK allows: the keychain entry is
-- overwritten with the sentinel. The token itself must be revoked in the portal
-- (Mein Profil → API-Tokens); this only forgets the local copy.
function Api.forgetToken()
    local ok, result = pcall(LrPasswords.store, CREDENTIAL_KEY, FORGOTTEN_TOKEN_MARKER)
    return ok and result ~= false
end

-- Returns the stored portal API token, or nil if none/forgotten/inaccessible.
function Api.getStoredToken()
    local ok, token = pcall(LrPasswords.retrieve, CREDENTIAL_KEY)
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
-- no HTTP response was received (network error).
function Api.call(endpoint, method, payload, jwt)
    if isAuthSession(jwt) then
        return Api.callWithSession(jwt, endpoint, method, payload)
    end

    method = normalizedMethod(method)
    local headers = {}
    table.insert(headers, { field = "Referer", value = Api.baseUrl })
    if jwt then table.insert(headers, { field = "Authorization", value = "Bearer " .. jwt }) end
    local payloadStr = ""
    if payload ~= nil then
        table.insert(headers, { field = "Content-Type", value = "application/json" })
        payloadStr = json.encode(payload)
    end

    local fullUrl = Api.baseUrl .. endpoint
    -- Only idempotent methods may be retried: replaying a POST could create
    -- duplicate galleries or invites. PUT/DELETE use LrHttp's native method
    -- argument, so no method-override header is needed.
    local isIdempotent = isIdempotentMethod(method)

    local resBody, resHeaders
    for retry = 0, 1 do
        if method == "GET" or method == "HEAD" then
            resBody, resHeaders = LrHttp.get(fullUrl, headers, REQUEST_TIMEOUT)
        else
            local httpMethod = (method == "PUT" or method == "DELETE") and method or "POST"
            resBody, resHeaders = LrHttp.post(fullUrl, payloadStr, headers, httpMethod, REQUEST_TIMEOUT)
        end

        local status = tonumber(resHeaders and resHeaders.status) or 0
        local isTransient = Api.isTransientStatus(status) or (resHeaders and resHeaders.error)
        if retry == 0 and isTransient and isIdempotent then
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
function Api.login(token)
    local prefs = LrPrefs.prefsForPlugin()
    -- Only a missing argument falls back to the protected store; an explicitly
    -- empty submission must stay an error instead of silently reusing a saved
    -- token the user just tried to replace.
    if token == nil then
        token = Api.getStoredToken()
    end
    if type(token) ~= "string" or token == "" then
        return nil, "Kein API-Token eingegeben.", "", nil
    end
    Api.setBaseUrl(prefs.useLocal and "http://localhost:4321" or "https://portal.reisinger.pictures")

    local data, status, resBody, _, errorDetail = Api.call("/api/auth/me", "GET", nil, token)

    if status == 200 then
        return token, nil, nil, 200
    end

    local err = (type(data) == "table" and data.error) or "API-Token ungültig oder abgelaufen."
    local detail = "Status: " .. tostring(status) .. "\nURL: " .. Api.baseUrl .. "/api/auth/me"
    if errorDetail and errorDetail ~= "" then detail = detail .. "\n" .. tostring(errorDetail) end
    if resBody and resBody ~= "" and (not errorDetail or errorDetail == "") then
        detail = detail .. "\nBody: " .. string.sub(resBody, 1, 300)
    end
    return nil, err, detail, status
end

-- Returns resBody, status on success; nil, status, errDetail on failure.
-- Multipart requests are POSTs, so transport retries are enabled only for the
-- replace=1 + lr_uuid contract used by the management uploader.
function Api.uploadMultipart(endpoint, formFields, jwt)
    if isAuthSession(jwt) then
        return Api.uploadWithSession(jwt, endpoint, formFields)
    end

    local fullUrl = Api.baseUrl .. endpoint
    local headers = {
        { field = "Referer", value = Api.baseUrl },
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
        LrTasks.sleep(2)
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
-- another credential.
function Api.createSession(jwt, refresh)
    return {
        _authSession = true,
        jwt = jwt,
        refresh = refresh,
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
function Api.refreshSession(session)
    if not isAuthSession(session) then return nil, "Keine aktive Sitzung.", true end
    if session.expired then return nil, "Sitzung ist abgelaufen.", true end
    if session.refreshing then return nil, "Sitzung wird bereits erneuert.", false end

    session.refreshing = true
    local ok, newJwt, err, detail, status
    if type(session.refresh) == "function" then
        ok, newJwt, err, detail, status = LrTasks.pcall(session.refresh)
    else
        -- No password re-login: re-validate the token from the protected
        -- credential store. A revoked/expired token answers 401 and is terminal.
        ok, newJwt, err, detail, status = LrTasks.pcall(Api.login)
    end
    session.refreshing = false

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
        data, status, resBody, resHeaders, errorDetail = Api.call(endpoint, method, payload, session.jwt)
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
        resBody, status, errDetail = Api.uploadMultipart(endpoint, formFields, session.jwt)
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
function Api.checkRole(jwt)
    local lastData, lastStatus, lastBody, lastHeaders, lastDetail
    for attempt = 0, MAX_ROLE_RETRIES do
        lastData, lastStatus, lastBody, lastHeaders, lastDetail = Api.call("/api/auth/me", "GET", nil, jwt)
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
