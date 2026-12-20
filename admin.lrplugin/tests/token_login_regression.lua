-- Token-login regression for Api.lua: the portal API token (Sanctum bearer
-- credential) replaces the removed e-mail/password login. Covers a valid
-- token, a 401 rejection, the protected credential store and the absence of
-- legacy password accessors/migration.
--
-- The normal Lightroom `import 'LrXxx'` syntax is rewritten only in this test
-- source so the production file stays Lua 5.1 compatible.
package.path = "./?.lua;" .. package.path

local function readFile(path)
    local file = assert(io.open(path, "rb"))
    local content = file:read("*a")
    file:close()
    return content
end

local function loadApi()
    local source = readFile("Api.lua")
    local imports = {
        { "local LrHttp = import 'LrHttp'", "local LrHttp = _G.LrHttp" },
        { "local LrPrefs = import 'LrPrefs'", "local LrPrefs = _G.LrPrefs" },
        { "local LrTasks = import 'LrTasks'", "local LrTasks = _G.LrTasks" },
        { "local LrPasswords = import 'LrPasswords'", "local LrPasswords = _G.LrPasswords" },
    }
    for _, replacement in ipairs(imports) do
        source = source:gsub(replacement[1], replacement[2], 1)
    end

    if loadstring then
        return assert(loadstring(source, "@Api.lua"))()
    end
    return assert(load(source, "@Api.lua"))()
end

local requests = {}
local responses = {}
local function nextResponse()
    assert(#responses > 0, "mock response queue exhausted")
    return table.remove(responses, 1)
end

local prefs = { useLocal = false }
local keychain = {}

_G.LrPrefs = { prefsForPlugin = function() return prefs end }
_G.LrTasks = { pcall = pcall, sleep = function(_) end }
_G.LrPasswords = {
    store = function(_, value)
        keychain.portalApiToken = value
        return true
    end,
    retrieve = function(_) return keychain.portalApiToken end,
}
_G.LrHttp = {
    get = function(url, headers)
        table.insert(requests, { url = url, headers = headers })
        local response = nextResponse()
        return response.body, response.headers
    end,
    -- Login must never send credentials through a POST again.
    post = function()
        error("login must not POST credentials anymore")
    end,
}

local Api = loadApi()

local function authHeader(headers)
    for _, header in ipairs(headers or {}) do
        if header.field == "Authorization" then return header.value end
    end
    return nil
end

-- 1. Valid token: GET /api/auth/me answers 200 and the token becomes the
-- session bearer credential.
responses = { { body = '{"id":"user-1","is_photographer":true}', headers = { status = 200 } } }
local token, err, _, status = Api.login("valid-token")
assert(token == "valid-token" and err == nil and status == 200, "valid token was not accepted")
assert(#requests == 1 and requests[1].url:match("/api/auth/me$"), "login did not validate through /api/auth/me")
assert(authHeader(requests[1].headers) == "Bearer valid-token", "login did not send the bearer token")

local session = Api.createSession(token, function() return Api.login() end)
responses = { { body = '{"ok":true}', headers = { status = 200 } } }
local data, callStatus = Api.callWithSession(session, "/api/management/galleries", "GET", nil)
assert(callStatus == 200 and data.ok == true, "token session could not call an API endpoint")
assert(authHeader(requests[#requests].headers) == "Bearer valid-token", "session did not use the token")

-- 2. A 401 (revoked/invalid token) is a terminal error: no retry loop, and the
-- returned status lets refreshSession mark the session expired.
responses = { { body = '{"error":"Unauthenticated."}', headers = { status = 401 } } }
local rejectedToken, rejectedErr, rejectedDetail, rejectedStatus = Api.login("revoked-token")
assert(rejectedToken == nil and rejectedStatus == 401, "a 401 token must be rejected")
assert(type(rejectedErr) == "string" and rejectedErr ~= "", "a rejected token must carry an error message")
assert(type(rejectedDetail) == "string" and rejectedDetail:find("401", 1, true), "a rejected token must carry the status detail")

-- The renewal path re-reads the protected store; a stored, revoked token is
-- rejected with 401 and therefore expires the session terminally.
keychain.portalApiToken = "revoked-token"
local expired = Api.createSession("revoked-token")
responses = {
    { headers = { status = 401 } },
    { body = '{"error":"Unauthenticated."}', headers = { status = 401 } },
}
local _, expiredStatus = Api.callWithSession(expired, "/api/management/galleries", "GET", nil)
assert(expiredStatus == 401 and expired.expired, "a 401 token rejection must expire the session")
local callsAfterExpiry = #requests
local _, expiredAgain = Api.callWithSession(expired, "/api/management/galleries", "GET", nil)
assert(expiredAgain == 401 and #requests == callsAfterExpiry, "an expired session must not retry")

-- 3. Stored token: Api.login() without an argument reads the OS credential
-- store, and a successful login persists the token there (never in LrPrefs).
keychain.portalApiToken = "keychain-token"
responses = { { body = '{"id":"user-1"}', headers = { status = 200 } } }
local storedToken = Api.login()
assert(storedToken == "keychain-token", "login did not use the stored token")
assert(authHeader(requests[#requests].headers) == "Bearer keychain-token", "stored token was not sent")

responses = { { body = '{"id":"user-1"}', headers = { status = 200 } } }
assert(Api.login("new-token") == "new-token")
assert(Api.storeToken("new-token") == true, "token could not be stored")
assert(keychain.portalApiToken == "new-token", "the token must be stored in the credential store")
assert(Api.getStoredToken() == "new-token", "the stored token must be readable")
assert(prefs.apiPass == nil and prefs.apiUser == nil, "no legacy password/user may be persisted")

-- 4. Forgetting: LrPasswords has no delete, so the entry is overwritten with
-- a sentinel; the stored token reads as nil and login fails without a request.
assert(Api.forgetToken() == true, "forgetting the token failed")
assert(keychain.portalApiToken ~= nil, "the keychain entry can only be overwritten, not deleted")
assert(Api.getStoredToken() == nil, "a forgotten token must not be readable")
local forgottenRequests = #requests
local forgottenToken, forgottenErr = Api.login()
assert(forgottenToken == nil and type(forgottenErr) == "string", "a forgotten token must not log in")
assert(#requests == forgottenRequests, "a forgotten token must not perform a request")
assert(prefs.apiPass == nil and prefs.apiUser == nil, "forgetting must not persist a password/user")

-- 5. Missing token: a clear error and no HTTP request.
keychain.portalApiToken = nil
local requestCount = #requests
local missingToken, missingErr = Api.login()
assert(missingToken == nil and type(missingErr) == "string", "a missing token must be reported")
assert(#requests == requestCount, "a missing token must not perform a request")

-- 6. The legacy password API is gone; there is no password fallback left.
assert(Api.storePassword == nil, "legacy storePassword must be removed")
assert(Api.getStoredPassword == nil, "legacy getStoredPassword must be removed")
assert(Api.migrateLegacyPassword == nil, "legacy password migration must be removed")

print("Lua token login regression checks passed")
