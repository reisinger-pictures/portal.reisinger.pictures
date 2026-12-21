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

-- The main instance represents an upgraded install whose one-time legacy
-- migrations already ran; section 16 exercises the credential migration and
-- section 18 the retired password entry with fresh instances and resets these
-- markers there.
local prefs = { useLocal = false, legacyCredentialMigrated = true, legacyPasswordDiscarded = true }
local keychain = {}
-- Record which credential keys the API touches; the origin-scoping checks
-- below assert that localhost never reads the production entry.
local storedKeys = {}
local retrievedKeys = {}

_G.LrPrefs = { prefsForPlugin = function() return prefs end }
_G.LrTasks = {
    pcall = pcall,
    sleep = function(_) end,
    -- The settings actions start an async task; the mock runs it inline.
    startAsyncTask = function(task) task() end,
}
_G.LrPasswords = {
    store = function(key, value)
        keychain[key] = value
        table.insert(storedKeys, key)
        return true
    end,
    retrieve = function(key)
        table.insert(retrievedKeys, key)
        return keychain[key]
    end,
}
-- Runs an optional `during` hook of the queued response while the request is
-- "in flight", simulating a concurrent Lightroom task (for example a useLocal
-- preference change) that mutates Api.baseUrl before the callback returns.
local function respond(response)
    if response.during then response.during() end
    return response.body, response.headers
end

_G.LrHttp = {
    get = function(url, headers)
        table.insert(requests, { url = url, headers = headers })
        return respond(nextResponse())
    end,
    -- Login must never send credentials through a POST again.
    post = function()
        error("login must not POST credentials anymore")
    end,
    postMultipart = function(url, formFields, headers)
        table.insert(requests, { url = url, headers = headers, formFields = formFields })
        return respond(nextResponse())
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

-- 7. Origin-scoped store: the production token must never be read for or sent
-- to another origin. useLocal switches Api.baseUrl to http://localhost:4321.
prefs.useLocal = false
Api.syncBaseUrlFromPrefs()
assert(Api.storeToken("production-token") == true, "production token could not be stored")
assert(keychain.portalApiToken == "production-token", "the production origin must keep the historical key")

prefs.useLocal = true
storedKeys = {}
retrievedKeys = {}
local requestsBeforeLocal = #requests
responses = { { body = '{"id":"user-1"}', headers = { status = 200 } } }
local localToken, localErr = Api.login()
assert(localToken == nil and type(localErr) == "string", "localhost must not log in with the production token")
assert(#requests == requestsBeforeLocal, "the production token must not be sent to localhost")
assert(#retrievedKeys == 1 and retrievedKeys[1] == "portalApiToken:http://localhost:4321",
    "localhost must read only its own credential entry")

-- Storing the local token creates a separate entry and leaves production intact.
assert(Api.storeToken("local-token") == true, "local token could not be stored")
assert(keychain.portalApiToken == "production-token", "a local token must not overwrite the production token")
assert(keychain["portalApiToken:http://localhost:4321"] == "local-token", "local token must use its own key")
assert(storedKeys[#storedKeys] == "portalApiToken:http://localhost:4321", "local token must be stored under the local key")

responses = { { body = '{"id":"user-1"}', headers = { status = 200 } } }
local localLogin = Api.login()
assert(localLogin == "local-token", "localhost must use the local token")
assert(authHeader(requests[#requests].headers) == "Bearer local-token", "localhost sent the wrong token")
assert(requests[#requests].url == "http://localhost:4321/api/auth/me", "localhost login must target the local origin")

-- Switching back restores production without any fallback in between.
prefs.useLocal = false
responses = { { body = '{"id":"user-1"}', headers = { status = 200 } } }
local restoredToken = Api.login()
assert(restoredToken == "production-token", "switching back must restore the production token")
assert(authHeader(requests[#requests].headers) == "Bearer production-token", "production token was not restored")

-- Forgetting the local token overwrites only the local entry.
prefs.useLocal = true
Api.syncBaseUrlFromPrefs()
assert(Api.forgetToken() == true, "forgetting the local token failed")
assert(Api.getStoredToken() == nil, "a forgotten local token must not fall back to production")
assert(keychain.portalApiToken == "production-token", "forgetting localhost must not touch the production entry")
prefs.useLocal = false
Api.syncBaseUrlFromPrefs()
assert(Api.getStoredToken() == "production-token", "the production token must survive a local forget")

-- 8. Origin-bound in-memory sessions (SR-03): once a session is authenticated
-- for one origin, switching useLocal must make it terminal instead of sending
-- its bearer token to the other origin.
prefs.useLocal = true
Api.syncBaseUrlFromPrefs()
assert(Api.storeToken("local-session-token") == true, "local session token could not be stored")
assert(keychain["portalApiToken:http://localhost:4321"] == "local-session-token",
    "local session token must use the local entry")
prefs.useLocal = false
Api.syncBaseUrlFromPrefs()

responses = { { body = '{"id":"user-1"}', headers = { status = 200 } } }
local productionJwt = Api.login()
assert(productionJwt == "production-token", "production login for the session setup failed")
local originSession = Api.createSession(productionJwt, function() return Api.login() end)
local uploadSession = Api.createSession("production-token", function() return Api.login() end)
assert(originSession.origin == "https://portal.reisinger.pictures", "a session must record its origin")

prefs.useLocal = true
Api.syncBaseUrlFromPrefs()
local requestsBeforeSwitch = #requests
-- Queue one response so the old code would fail on the leak assertion (not on
-- an exhausted mock queue); the origin-bound code sends nothing and the
-- unused response is dropped.
responses = { { body = '{"ok":true}', headers = { status = 200 } } }
local switchedData, switchedStatus, _, _, switchedDetail =
    Api.callWithSession(originSession, "/api/management/galleries", "GET", nil)
responses = {}
assert(switchedData == nil and switchedStatus == 401,
    "an origin switch must fail the session request with 401")
assert(originSession.expired == true, "an origin switch must expire the session")
assert(originSession.jwt == nil, "an origin switch must clear the in-memory credential")
assert(type(switchedDetail) == "string" and switchedDetail:find("Umgebung", 1, true),
    "an origin switch must be reported in German")
assert(#requests == requestsBeforeSwitch, "no request may be sent after an origin switch")
assert(keychain["portalApiToken:http://localhost:4321"] == "local-session-token",
    "the failed cross-origin session must not touch the local keychain entry")
assert(keychain.portalApiToken == "production-token",
    "the failed cross-origin session must not touch the production keychain entry")

-- The multipart uploader has the same gate.
local uploadRequestsBefore = #requests
responses = { { body = '{"uploaded":true}', headers = { status = 200 } } }
local uploadBody, uploadStatus, uploadErr = Api.uploadWithSession(
    uploadSession,
    "/api/management/upload",
    {
        { name = "replace", value = "1" },
        { name = "lr_uuid", value = "uuid-origin" },
    }
)
responses = {}
assert(uploadBody == nil and uploadStatus == 401, "an origin switch must fail the upload with 401")
assert(uploadSession.expired == true and uploadSession.jwt == nil,
    "an origin switch must expire and clear the upload session")
assert(type(uploadErr) == "string" and uploadErr:find("Umgebung", 1, true),
    "an origin switch must be reported for uploads too")
assert(#requests == uploadRequestsBefore, "no upload may be sent after an origin switch")

-- A refresh callback must not transplant a token across origins either: the
-- callback resolves the new origin (Api.login syncs from prefs) and returns
-- the local token, which must be discarded for the production-bound session.
prefs.useLocal = false
Api.syncBaseUrlFromPrefs()
local transplantSession = Api.createSession("production-token", function()
    prefs.useLocal = true
    return Api.login()
end)
responses = { { body = '{"id":"user-1"}', headers = { status = 200 } } }
local transplantedJwt, transplantErr, transplantTerminal = Api.refreshSession(transplantSession)
assert(transplantedJwt == nil and transplantTerminal == true,
    "a cross-origin refresh result must be discarded as terminal")
assert(transplantSession.expired == true and transplantSession.jwt == nil,
    "a cross-origin refresh must expire and clear the session")
assert(type(transplantErr) == "string" and transplantErr:find("Umgebung", 1, true),
    "a cross-origin refresh must be reported in German")
assert(authHeader(requests[#requests].headers) == "Bearer local-session-token",
    "the refresh control must actually have validated the local token")
assert(keychain.portalApiToken == "production-token",
    "the cross-origin refresh must not touch the production entry")

-- Positive control: after the switch, a fresh login creates a usable local
-- session; the origin gate must not break ordinary local development.
responses = { { body = '{"ok":true}', headers = { status = 200 } } }
local freshLocalJwt = Api.login()
assert(freshLocalJwt == "local-session-token", "a fresh local login must use the local token")
local freshLocalSession = Api.createSession(freshLocalJwt, function() return Api.login() end)
responses = { { body = '{"ok":true}', headers = { status = 200 } } }
local freshData, freshStatus = Api.callWithSession(freshLocalSession, "/api/management/galleries", "GET", nil)
assert(freshStatus == 200 and freshData.ok == true, "a fresh local session must be usable")
assert(requests[#requests].url == "http://localhost:4321/api/management/galleries",
    "a fresh local session must target localhost")
assert(not freshLocalSession.expired, "a fresh local session must stay valid")

prefs.useLocal = false
Api.syncBaseUrlFromPrefs()

-- A session object without an origin (nil) adopts the current origin on first
-- use instead of being treated as a mismatch.
local unboundSession = { _authSession = true, jwt = "production-token" }
responses = { { body = '{"ok":true}', headers = { status = 200 } } }
assert(select(2, Api.callWithSession(unboundSession, "/api/management/galleries", "GET", nil)) == 200,
    "an unbound session must be usable on the current origin")
assert(unboundSession.origin == "https://portal.reisinger.pictures",
    "an unbound session must adopt the current origin")

-- 9. PluginInfoProvider settings actions: the committed dialog code is loaded
-- with a mocked LrView/LrDialogs environment and exercised through its buttons.
local dialogs = {}
-- LrView.bind returns a binding descriptor in the real SDK; the settings tests
-- invoke its transform explicitly to simulate a user edit.
local mockView = {}
mockView.bind = function(spec) return spec end
local function widget(kind)
    -- Widgets are called with method syntax (f:row { ... }); `self` is the
    -- mocked view factory and the second argument carries the properties.
    return function(_, props)
        props = props or {}
        props._kind = kind
        return props
    end
end
for _, kind in ipairs({ "row", "checkbox", "separator", "static_text", "password_field", "push_button", "spacer", "popup_menu" }) do
    mockView[kind] = widget(kind)
end
_G.LrView = mockView
_G.LrDialogs = {
    message = function(title, text, style)
        table.insert(dialogs, { title = title, text = text, style = style })
    end,
}

local function loadPluginInfoProvider()
    local source = readFile("PluginInfoProvider.lua")
    local imports = {
        { "local LrView = import 'LrView'", "local LrView = _G.LrView" },
        { "local LrPrefs = import 'LrPrefs'", "local LrPrefs = _G.LrPrefs" },
        { "local LrTasks = import 'LrTasks'", "local LrTasks = _G.LrTasks" },
        { "local LrDialogs = import 'LrDialogs'", "local LrDialogs = _G.LrDialogs" },
    }
    for _, replacement in ipairs(imports) do
        source = source:gsub(replacement[1], replacement[2], 1)
    end
    -- Reuse the Api instance under test instead of loading Api.lua again.
    package.loaded.Api = Api
    if loadstring then
        return assert(loadstring(source, "@PluginInfoProvider.lua"))()
    end
    return assert(load(source, "@PluginInfoProvider.lua"))()
end

local function collectButtons(node, buttons)
    if type(node) ~= "table" then return end
    if node._kind == "push_button" then table.insert(buttons, node) end
    for _, child in pairs(node) do
        if type(child) == "table" then collectButtons(child, buttons) end
    end
end

local function findButton(buttons, title)
    for _, button in ipairs(buttons) do
        if button.title == title then return button end
    end
    error("settings button not found: " .. tostring(title))
end

local provider = loadPluginInfoProvider()
local propertyTable = {}
local sections = provider.sectionsForTopOfDialog(mockView, propertyTable)
assert(propertyTable.apiToken == "", "the settings token field must start empty")
local buttons = {}
for _, section in ipairs(sections) do collectButtons(section, buttons) end
local testButton = findButton(buttons, "Verbindung testen")
local removeButton = findButton(buttons, "Token entfernen")

local function collectWidgets(node, kind, found)
    if type(node) ~= "table" then return end
    if node._kind == kind then table.insert(found, node) end
    for _, child in pairs(node) do
        if type(child) == "table" then collectWidgets(child, kind, found) end
    end
end
local function findWidget(kind)
    local found = {}
    for _, section in ipairs(sections) do collectWidgets(section, kind, found) end
    assert(#found == 1, "expected exactly one " .. tostring(kind) .. " widget")
    return found[1]
end
local tokenField = findWidget("password_field")
-- Simulates the user typing into the token field: the view-to-model transform
-- runs with fromModel == false and the binding writes the result into the model.
local function typeToken(value)
    local binding = tokenField.value
    local transformed = binding.transform and binding.transform(value, false) or value
    binding.bind_to_object[binding.key] = transformed
end

-- (c) A normal same-origin test validates the typed token, stores it under the
-- selected origin and succeeds.
prefs.useLocal = false
Api.syncBaseUrlFromPrefs()
keychain.portalApiToken = "production-token"
keychain["portalApiToken:http://localhost:4321"] = "local-token"
propertyTable.apiToken = "typed-production-token"
responses = { { body = '{"id":"user-1"}', headers = { status = 200 } } }
testButton.action()
assert(requests[#requests].url == "https://portal.reisinger.pictures/api/auth/me",
    "a production test must target the production origin")
assert(authHeader(requests[#requests].headers) == "Bearer typed-production-token",
    "a production test must send the typed token")
assert(keychain.portalApiToken == "typed-production-token",
    "a production test must store under the production key")
assert(dialogs[#dialogs].title == "Erfolg!", "a successful test must report success")

-- (b) After a successful validation the field is empty, so the next test
-- resolves the saved token of the selected origin instead of resending this one.
assert(propertyTable.apiToken == "", "a successful validation must clear the typed token field")
assert(propertyTable.apiTokenOrigin == nil, "a successful validation must clear the token origin")

-- (a) Switch useLocal and test again: the production token must neither be sent
-- to localhost nor be stored under the localhost key.
prefs.useLocal = true
local requestsBeforeSwitchTest = #requests
responses = { { body = '{"id":"user-1"}', headers = { status = 200 } } }
testButton.action()
assert(#requests == requestsBeforeSwitchTest + 1, "the switched test must make exactly one request")
local switchedRequest = requests[#requests]
assert(switchedRequest.url == "http://localhost:4321/api/auth/me",
    "the switched test must target localhost")
assert(authHeader(switchedRequest.headers) ~= "Bearer typed-production-token",
    "the production token must never be sent to localhost after a switch")
assert(authHeader(switchedRequest.headers) == "Bearer local-token",
    "the switched test must use the localhost keychain token")
assert(keychain["portalApiToken:http://localhost:4321"] == "local-token",
    "the production token must never be stored under the localhost key")

-- A typed token that was not validated before the environment changed is
-- discarded on the next test; the dialog falls back to the saved token of the
-- selected origin and tells the user to enter the token again.
prefs.useLocal = false
Api.syncBaseUrlFromPrefs()
propertyTable.apiToken = "stale-typed-token"
responses = { { body = '{"error":"invalid"}', headers = { status = 401 } } }
testButton.action()
assert(propertyTable.apiToken == "stale-typed-token", "a failed validation must keep the typed token")
assert(propertyTable.apiTokenOrigin == "https://portal.reisinger.pictures",
    "a typed token must remember the origin it was entered for")

prefs.useLocal = true
local requestsBeforeStaleTest = #requests
responses = { { body = '{"id":"user-1"}', headers = { status = 200 } } }
testButton.action()
local staleRequest = requests[#requests]
assert(#requests == requestsBeforeStaleTest + 1, "the stale test must make exactly one request")
assert(propertyTable.apiToken == "", "a stale typed token must be discarded")
assert(staleRequest.url == "http://localhost:4321/api/auth/me",
    "the stale test must fall back to the current origin")
assert(authHeader(staleRequest.headers) == "Bearer local-token",
    "the stale production token must never be sent to localhost")
assert(keychain["portalApiToken:http://localhost:4321"] == "local-token",
    "the stale production token must never be stored under the localhost key")
local sawEnvironmentWarning = false
for _, dialog in ipairs(dialogs) do
    if dialog.title == "Umgebung gewechselt" then sawEnvironmentWarning = true end
end
assert(sawEnvironmentWarning, "a stale typed token must be reported as an environment change")

-- 10. Asynchronous interleaving: useLocal changes while the refresh request is
-- in flight must not redirect the credential lookup or the validation request.
prefs.useLocal = true
Api.syncBaseUrlFromPrefs()
keychain.portalApiToken = "production-token"
keychain["portalApiToken:http://localhost:4321"] = "local-token"

-- The first request 401s; while it is in flight the environment switches to
-- production, so the unpinned refresh would validate the production token;
-- while THAT request is in flight the environment switches back, so the old
-- post-callback check sees a matching origin and would install the production
-- jwt, which the retry would then send to localhost.
local interleaveSession = Api.createSession("local-token")
local requestsBeforeInterleave = #requests
responses = {
    {
        headers = { status = 401 },
        during = function()
            prefs.useLocal = false
            Api.syncBaseUrlFromPrefs()
        end,
    },
    {
        body = '{"id":"user-1"}',
        headers = { status = 200 },
        during = function()
            prefs.useLocal = true
            Api.syncBaseUrlFromPrefs()
        end,
    },
    { headers = { status = 401 } },
}
local _, interleaveStatus = Api.callWithSession(interleaveSession, "/api/management/galleries", "GET", nil)
assert(interleaveStatus == 401 and interleaveSession.expired == true,
    "a rejected retry must leave the interleaved session expired")
assert(interleaveSession.jwt ~= "production-token",
    "the interleaved refresh must never install the production token")
for index = requestsBeforeInterleave + 1, #requests do
    local request = requests[index]
    assert(not (request.url:match("^http://localhost:4321") and
        authHeader(request.headers) == "Bearer production-token"),
        "the interleaved refresh must never send the production token to localhost")
end
assert(keychain.portalApiToken == "production-token",
    "the interleaved refresh must not touch the production keychain entry")
assert(keychain["portalApiToken:http://localhost:4321"] == "local-token",
    "the interleaved refresh must not touch the localhost keychain entry")

-- The multipart uploader has the same interleaving gate.
local uploadInterleaveSession = Api.createSession("local-token")
local uploadsBeforeInterleave = #requests
responses = {
    {
        headers = { status = 401 },
        during = function()
            prefs.useLocal = false
            Api.syncBaseUrlFromPrefs()
        end,
    },
    {
        body = '{"id":"user-1"}',
        headers = { status = 200 },
        during = function()
            prefs.useLocal = true
            Api.syncBaseUrlFromPrefs()
        end,
    },
    { headers = { status = 401 } },
}
local _, uploadInterleaveStatus = Api.uploadWithSession(uploadInterleaveSession, "/api/management/upload", {
    { name = "replace", value = "1" },
    { name = "lr_uuid", value = "uuid-interleave" },
})
assert(uploadInterleaveStatus == 401 and uploadInterleaveSession.expired == true,
    "a rejected upload retry must leave the interleaved session expired")
assert(uploadInterleaveSession.jwt ~= "production-token",
    "the interleaved upload refresh must never install the production token")
for index = uploadsBeforeInterleave + 1, #requests do
    local request = requests[index]
    assert(not (request.url:match("^http://localhost:4321") and
        authHeader(request.headers) == "Bearer production-token"),
        "the interleaved upload refresh must never send the production token to localhost")
end
assert(keychain.portalApiToken == "production-token",
    "the interleaved upload refresh must not touch the production keychain entry")
assert(keychain["portalApiToken:http://localhost:4321"] == "local-token",
    "the interleaved upload refresh must not touch the localhost keychain entry")

-- Positive control: a normal same-origin refresh still renews the jwt and
-- retries exactly once.
prefs.useLocal = true
Api.syncBaseUrlFromPrefs()
local controlSession = Api.createSession("local-token")
local requestsBeforeControl = #requests
responses = {
    { headers = { status = 401 } },
    { body = '{"id":"user-1"}', headers = { status = 200 } },
    { body = '{"ok":true}', headers = { status = 200 } },
}
local controlData, controlStatus = Api.callWithSession(controlSession, "/api/management/galleries", "GET", nil)
assert(controlStatus == 200 and controlData.ok == true,
    "a same-origin refresh must retry successfully")
assert(controlSession.jwt == "local-token" and not controlSession.expired,
    "a same-origin refresh must renew the session")
assert(#requests == requestsBeforeControl + 3, "a same-origin refresh must retry exactly once")
assert(requests[requestsBeforeControl + 1].url == "http://localhost:4321/api/management/galleries",
    "the first request must target the session origin")
assert(requests[requestsBeforeControl + 2].url == "http://localhost:4321/api/auth/me",
    "the refresh must be validated against the session origin")
assert(authHeader(requests[requestsBeforeControl + 2].headers) == "Bearer local-token",
    "the refresh must read the session origin's credential")
assert(requests[requestsBeforeControl + 3].url == "http://localhost:4321/api/management/galleries",
    "the retry must stay on the session origin")

-- 11. Explicit-origin credential helpers: every credential operation can be
-- pinned to one origin, so a useLocal switch can never redirect a later step.
prefs.useLocal = true
Api.syncBaseUrlFromPrefs()
keychain.portalApiToken = "production-token"
keychain["portalApiToken:http://localhost:4321"] = "local-token"

assert(Api.storeToken("explicit-production-token", "https://portal.reisinger.pictures") == true,
    "explicit storeToken failed")
assert(keychain.portalApiToken == "explicit-production-token",
    "storeToken must use the explicit origin")
assert(keychain["portalApiToken:http://localhost:4321"] == "local-token",
    "storeToken must not touch the other origin")

prefs.useLocal = false
Api.syncBaseUrlFromPrefs()
assert(Api.forgetToken("http://localhost:4321") == true, "explicit forgetToken failed")
assert(Api.getStoredToken("http://localhost:4321") == nil,
    "forgetToken must forget the explicit origin")
assert(keychain.portalApiToken == "explicit-production-token",
    "forgetToken must not touch the other origin")

prefs.useLocal = true
Api.syncBaseUrlFromPrefs()
local explicitSession = Api.createSession("production-token", nil, "https://portal.reisinger.pictures")
assert(explicitSession.origin == "https://portal.reisinger.pictures",
    "createSession must use the explicit origin")
assert(Api.originOf(explicitSession) == "https://portal.reisinger.pictures",
    "originOf must return a session's own origin")
assert(Api.originOf("raw-token") == "http://localhost:4321",
    "originOf must normalize the current origin for a raw credential")

responses = { { body = '{"is_photographer":true}', headers = { status = 200 } } }
local explicitRole = Api.checkRole("production-token", "https://portal.reisinger.pictures")
assert(explicitRole == true, "explicit checkRole failed")
assert(requests[#requests].url == "https://portal.reisinger.pictures/api/auth/me",
    "checkRole must target the explicit origin")
assert(authHeader(requests[#requests].headers) == "Bearer production-token",
    "checkRole must send the given bearer")

responses = { { body = '{"uploaded":true}', headers = { status = 200 } } }
local explicitUpload = Api.uploadMultipart("/api/management/upload", {
    { name = "replace", value = "1" },
    { name = "lr_uuid", value = "uuid-explicit" },
}, "production-token", "https://portal.reisinger.pictures")
assert(explicitUpload == '{"uploaded":true}', "explicit multipart upload failed")
assert(requests[#requests].url == "https://portal.reisinger.pictures/api/management/upload",
    "uploadMultipart must target the explicit origin")
assert(authHeader(requests[#requests].headers) == "Bearer production-token",
    "uploadMultipart must not move the bearer to another origin")

local callbackOrigin, callbackCanRetry
local callbackSession = Api.createSession("local-token", function(sessionOrigin, canRetry)
    callbackOrigin = sessionOrigin
    callbackCanRetry = canRetry
    return "local-token"
end, "http://localhost:4321")
assert(Api.refreshSession(callbackSession) == "local-token", "callback refresh failed")
assert(callbackOrigin == "http://localhost:4321",
    "the refresh callback must receive the session origin")
assert(type(callbackCanRetry) == "function" and callbackCanRetry() == true,
    "the refresh callback must receive the retry gate")

-- 12. The real ManagerCore refresh callback shape: it must use the origin the
-- session hands it, never re-sync the preference, and forward the retry gate.
-- A useLocal switch away and back during the refresh HTTP must not move a
-- credential between origins.
local function managerRefreshCallback(sessionOrigin, canRetry)
    return Api.login(nil, sessionOrigin, canRetry)
end

prefs.useLocal = true
Api.syncBaseUrlFromPrefs()
keychain.portalApiToken = "production-token"
keychain["portalApiToken:http://localhost:4321"] = "local-token"

local requestsBeforeRefresh = #requests
local awayAndBack = Api.createSession("local-token", managerRefreshCallback)
responses = {
    {
        headers = { status = 401 },
        during = function()
            prefs.useLocal = false
            Api.syncBaseUrlFromPrefs()
        end,
    },
    {
        body = '{"id":"user-1"}',
        headers = { status = 200 },
        during = function()
            prefs.useLocal = true
            Api.syncBaseUrlFromPrefs()
        end,
    },
    { body = '{"ok":true}', headers = { status = 200 } },
}
local awayData, awayStatus = Api.callWithSession(awayAndBack, "/api/management/galleries", "GET", nil)
assert(awayStatus == 200 and awayData.ok == true,
    "an away-and-back refresh must still retry successfully")
assert(awayAndBack.jwt == "local-token" and not awayAndBack.expired,
    "an away-and-back refresh must keep the session origin's token")
assert(#requests == requestsBeforeRefresh + 3, "an away-and-back refresh must retry exactly once")
assert(requests[requestsBeforeRefresh + 2].url == "http://localhost:4321/api/auth/me",
    "the refresh must validate against the session origin")
assert(authHeader(requests[requestsBeforeRefresh + 2].headers) == "Bearer local-token",
    "the refresh must use the session origin's credential")
assert(requests[requestsBeforeRefresh + 3].url == "http://localhost:4321/api/management/galleries",
    "the retry must stay on the session origin")

-- Same reproduction for the multipart uploader.
local requestsBeforeUploadRefresh = #requests
local uploadAway = Api.createSession("local-token", managerRefreshCallback)
responses = {
    {
        headers = { status = 401 },
        during = function()
            prefs.useLocal = false
            Api.syncBaseUrlFromPrefs()
        end,
    },
    {
        body = '{"id":"user-1"}',
        headers = { status = 200 },
        during = function()
            prefs.useLocal = true
            Api.syncBaseUrlFromPrefs()
        end,
    },
    { body = '{"uploaded":true}', headers = { status = 200 } },
}
local uploadAwayBody, uploadAwayStatus = Api.uploadWithSession(uploadAway, "/api/management/upload", {
    { name = "replace", value = "1" },
    { name = "lr_uuid", value = "uuid-away" },
})
assert(uploadAwayStatus == 200 and uploadAwayBody == '{"uploaded":true}',
    "an away-and-back upload refresh must retry successfully")
assert(uploadAway.jwt == "local-token" and not uploadAway.expired,
    "an away-and-back upload refresh must keep the session origin's token")
assert(#requests == requestsBeforeUploadRefresh + 3,
    "an away-and-back upload refresh must retry exactly once")
assert(requests[requestsBeforeUploadRefresh + 2].url == "http://localhost:4321/api/auth/me",
    "the upload refresh must validate against the session origin")
assert(authHeader(requests[requestsBeforeUploadRefresh + 2].headers) == "Bearer local-token",
    "the upload refresh must use the session origin's credential")

-- A persistent origin change discards the refreshed credential.
local terminalRefreshSession = Api.createSession("local-token", managerRefreshCallback)
responses = {
    {
        headers = { status = 401 },
        during = function()
            prefs.useLocal = false
            Api.syncBaseUrlFromPrefs()
        end,
    },
    { body = '{"id":"user-1"}', headers = { status = 200 } },
}
local _, terminalRefreshStatus, _, _, terminalRefreshDetail =
    Api.callWithSession(terminalRefreshSession, "/api/management/galleries", "GET", nil)
assert(terminalRefreshStatus == 401, "a persistent origin change must fail the request")
assert(terminalRefreshSession.expired == true and terminalRefreshSession.jwt == nil,
    "a persistent origin change must clear and expire the session")
assert(type(terminalRefreshDetail) == "string" and terminalRefreshDetail:find("Umgebung", 1, true),
    "a persistent origin change must be reported in German")
responses = {}

-- Positive control: the same callback shape refreshes and retries once when
-- the origin does not change.
prefs.useLocal = true
Api.syncBaseUrlFromPrefs()
local controlRefreshSession = Api.createSession("local-token", managerRefreshCallback)
local requestsBeforeCallbackControl = #requests
responses = {
    { headers = { status = 401 } },
    { body = '{"id":"user-1"}', headers = { status = 200 } },
    { body = '{"ok":true}', headers = { status = 200 } },
}
local controlRefreshData, controlRefreshStatus =
    Api.callWithSession(controlRefreshSession, "/api/management/galleries", "GET", nil)
assert(controlRefreshStatus == 200 and controlRefreshData.ok == true,
    "a same-origin callback refresh must retry successfully")
assert(controlRefreshSession.jwt == "local-token" and not controlRefreshSession.expired,
    "a same-origin callback refresh must renew the session")
assert(#requests == requestsBeforeCallbackControl + 3,
    "a same-origin callback refresh must retry exactly once")

-- A late refresh result must never revive a session that a concurrent caller
-- invalidated through the origin gate while the refresh HTTP was in flight.
local function runNestedInvalidation(upload)
    prefs.useLocal = false
    Api.syncBaseUrlFromPrefs()
    keychain.portalApiToken = "production-token"
    local nestedSession = Api.createSession("production-token", managerRefreshCallback)
    local innerStatus
    local requestsBeforeNested = #requests
    responses = {
        { headers = { status = 401 } },
        {
            body = '{"id":"user-1"}',
            headers = { status = 200 },
            during = function()
                -- Inner use of the same session while the refresh is running:
                -- the switched environment trips the origin gate.
                prefs.useLocal = true
                Api.syncBaseUrlFromPrefs()
                local _, status
                if upload then
                    _, status = Api.uploadWithSession(nestedSession, "/api/management/upload", {
                        { name = "replace", value = "1" },
                        { name = "lr_uuid", value = "uuid-nested" },
                    })
                else
                    _, status = Api.callWithSession(nestedSession, "/api/management/galleries", "GET", nil)
                end
                innerStatus = status
                prefs.useLocal = false
                Api.syncBaseUrlFromPrefs()
            end,
        },
        { body = '{"ok":true}', headers = { status = 200 } },
    }
    local _, outerStatus
    if upload then
        _, outerStatus = Api.uploadWithSession(nestedSession, "/api/management/upload", {
            { name = "replace", value = "1" },
            { name = "lr_uuid", value = "uuid-nested" },
        })
    else
        _, outerStatus = Api.callWithSession(nestedSession, "/api/management/galleries", "GET", nil)
    end
    responses = {}
    assert(innerStatus == 401, "the inner call must hit the origin mismatch gate")
    assert(outerStatus == 401, "a late refresh must not revive an invalidated session")
    assert(nestedSession.expired == true, "the invalidated session must stay expired")
    assert(nestedSession.jwt == nil, "the invalidated session must stay credential-free")
    assert(#requests == requestsBeforeNested + 2,
        "no retry may be sent after the invalidation")
end
runNestedInvalidation(false)
runNestedInvalidation(true)

-- A transport-only refresh failure still stays retryable (not expired).
prefs.useLocal = false
Api.syncBaseUrlFromPrefs()
local transportSession = Api.createSession("production-token", function()
    return nil, "Netzwerkfehler", "Status: 0", 0
end)
responses = { { headers = { status = 401 } } }
local _, transportStatus = Api.callWithSession(transportSession, "/api/management/galleries", "GET", nil)
assert(transportStatus == 401 and not transportSession.expired,
    "a transport refresh failure must not be treated as an invalidation")
responses = {}

-- N3: a transport retry must not replay a request after the session was
-- invalidated during the first attempt.
local function runRetryAfterInvalidation(upload)
    prefs.useLocal = false
    Api.syncBaseUrlFromPrefs()
    local retrySession = Api.createSession("production-token", managerRefreshCallback)
    local requestsBefore = #requests
    responses = {
        {
            headers = { status = 503 },
            during = function()
                prefs.useLocal = true
                Api.syncBaseUrlFromPrefs()
            end,
        },
        { body = '{"ok":true}', headers = { status = 200 } },
    }
    local status
    if upload then
        _, status = Api.uploadWithSession(retrySession, "/api/management/upload", {
            { name = "replace", value = "1" },
            { name = "lr_uuid", value = "uuid-retry" },
        })
    else
        _, status = Api.callWithSession(retrySession, "/api/management/galleries", "GET", nil)
    end
    responses = {}
    assert(#requests == requestsBefore + 1,
        "an invalidated session must not retry a transient request")
    assert(status == 503, "the invalidated retry must surface the first response")
    assert(retrySession.expired == true and retrySession.jwt == nil,
        "the retry gate must invalidate the session")
    prefs.useLocal = false
    Api.syncBaseUrlFromPrefs()
end
runRetryAfterInvalidation(false)
runRetryAfterInvalidation(true)

-- Positive controls: without an invalidation the transient retry still runs.
prefs.useLocal = false
Api.syncBaseUrlFromPrefs()
local transientRetrySession = Api.createSession("production-token", managerRefreshCallback)
local requestsBeforeTransient = #requests
responses = {
    { headers = { status = 503 } },
    { body = '{"ok":true}', headers = { status = 200 } },
}
local transientData, transientRetryStatus =
    Api.callWithSession(transientRetrySession, "/api/management/galleries", "GET", nil)
assert(transientRetryStatus == 200 and transientData.ok == true,
    "a transient failure without invalidation must still retry")
assert(#requests == requestsBeforeTransient + 2,
    "a transient failure without invalidation must retry exactly once")
assert(not transientRetrySession.expired, "a retried session must stay valid")

local uploadTransientSession = Api.createSession("production-token", managerRefreshCallback)
local requestsBeforeUploadTransient = #requests
responses = {
    { headers = { status = 503 } },
    { body = '{"uploaded":true}', headers = { status = 200 } },
}
local uploadTransientBody, uploadTransientStatus = Api.uploadWithSession(
    uploadTransientSession, "/api/management/upload", {
        { name = "replace", value = "1" },
        { name = "lr_uuid", value = "uuid-transient" },
    })
assert(uploadTransientStatus == 200 and uploadTransientBody == '{"uploaded":true}',
    "a transient upload failure without invalidation must still retry")
assert(#requests == requestsBeforeUploadTransient + 2,
    "a transient upload failure without invalidation must retry exactly once")
assert(not uploadTransientSession.expired, "a retried upload session must stay valid")

-- N3: an invalidation that happens during the retry sleep must also stop the
-- replay (the callback is consulted again after the sleep).
local function runInvalidationDuringSleep(upload)
    prefs.useLocal = false
    Api.syncBaseUrlFromPrefs()
    local sleepSession = Api.createSession("production-token", managerRefreshCallback)
    local requestsBefore = #requests
    responses = {
        { headers = { status = 503 } },
        { body = '{"ok":true}', headers = { status = 200 } },
    }
    local originalSleep = _G.LrTasks.sleep
    _G.LrTasks.sleep = function(seconds)
        _G.LrTasks.sleep = originalSleep
        -- Another caller invalidates the session while the retry waits.
        sleepSession.expired = true
        return originalSleep(seconds)
    end
    local status
    if upload then
        _, status = Api.uploadWithSession(sleepSession, "/api/management/upload", {
            { name = "replace", value = "1" },
            { name = "lr_uuid", value = "uuid-sleep" },
        })
    else
        _, status = Api.callWithSession(sleepSession, "/api/management/galleries", "GET", nil)
    end
    _G.LrTasks.sleep = originalSleep
    responses = {}
    assert(#requests == requestsBefore + 1,
        "an invalidation during the retry sleep must not replay the request")
    assert(status == 503, "the invalidated retry must surface the first response")
end
runInvalidationDuringSleep(false)
runInvalidationDuringSleep(true)

-- N3: the default refresh re-validates through Api.login, whose GET is
-- transport-retried by Api.call. A nested caller that expires the session
-- during that retry sleep must stop the replay: exactly the original request,
-- the refresh request and the nested request - no fourth.
local function runRefreshRetryInvalidation(upload)
    prefs.useLocal = false
    Api.syncBaseUrlFromPrefs()
    keychain.portalApiToken = "production-token"
    local refreshRaceSession = Api.createSession("production-token")
    local requestsBefore = #requests
    responses = {
        { headers = { status = 401 } },                            -- original request
        { headers = { status = 503 } },                            -- refresh validation
        { headers = { status = 401 } },                            -- nested caller
        { body = '{"id":"user-1"}', headers = { status = 200 } },  -- forbidden refresh replay
        { body = '{"ok":true}', headers = { status = 200 } },
    }
    local originalSleep = _G.LrTasks.sleep
    _G.LrTasks.sleep = function(seconds)
        _G.LrTasks.sleep = originalSleep
        -- A concurrent caller on the same session gets a 401 and expires the
        -- session while the refresh retry waits. A non-idempotent multipart
        -- upload has no auth retry, so it reaches the terminal expiry path.
        local _, innerStatus = Api.uploadWithSession(refreshRaceSession, "/api/management/upload", {
            { name = "lr_uuid", value = "nested-refresh-race" },
        })
        assert(innerStatus == 401, "the nested caller must be rejected")
        return originalSleep(seconds)
    end
    local status
    if upload then
        _, status = Api.uploadWithSession(refreshRaceSession, "/api/management/upload", {
            { name = "replace", value = "1" },
            { name = "lr_uuid", value = "uuid-refresh-race" },
        })
    else
        _, status = Api.callWithSession(refreshRaceSession, "/api/management/galleries", "GET", nil)
    end
    _G.LrTasks.sleep = originalSleep
    responses = {}
    assert(#requests == requestsBefore + 3,
        "an invalidation during the refresh retry sleep must not replay the refresh")
    assert(refreshRaceSession.expired == true,
        "the invalidated refresh session must be expired")
end
runRefreshRetryInvalidation(false)
runRefreshRetryInvalidation(true)

-- Positive control: without an invalidation the refresh transport retry still
-- runs once (refresh 503 -> 200) and the original request is retried.
prefs.useLocal = false
Api.syncBaseUrlFromPrefs()
keychain.portalApiToken = "production-token"
local refreshRetrySession = Api.createSession("production-token")
local requestsBeforeRefreshRetry = #requests
responses = {
    { headers = { status = 401 } },
    { headers = { status = 503 } },
    { body = '{"id":"user-1"}', headers = { status = 200 } },
    { body = '{"ok":true}', headers = { status = 200 } },
}
local refreshRetryData, refreshRetryStatus =
    Api.callWithSession(refreshRetrySession, "/api/management/galleries", "GET", nil)
assert(refreshRetryStatus == 200 and refreshRetryData.ok == true,
    "a refresh transport retry without invalidation must still succeed")
assert(#requests == requestsBeforeRefreshRetry + 4,
    "a refresh transport retry must retry exactly once before the original retry")
assert(authHeader(requests[requestsBeforeRefreshRetry + 3].headers) == "Bearer production-token",
    "the refresh retry must reuse the session origin's credential")
assert(not refreshRetrySession.expired, "a retried refresh session must stay valid")

-- N3: a custom refresh callback shaped exactly like ManagerCore's receives
-- (origin, canRetry) and forwards the gate. A 503 during the refresh plus an
-- invalidation during the retry sleep must not replay the authenticated GET.
local function runCallbackRefreshRetryInvalidation()
    prefs.useLocal = false
    Api.syncBaseUrlFromPrefs()
    keychain.portalApiToken = "production-token"
    local callbackRaceSession = Api.createSession("production-token", managerRefreshCallback)
    local requestsBefore = #requests
    responses = {
        { headers = { status = 401 } },                            -- original request
        { headers = { status = 503 } },                            -- refresh validation
        { headers = { status = 401 } },                            -- nested caller
        { body = '{"id":"user-1"}', headers = { status = 200 } },  -- forbidden refresh replay
        { body = '{"ok":true}', headers = { status = 200 } },
    }
    local requestsAtInvalidation
    local originalSleep = _G.LrTasks.sleep
    _G.LrTasks.sleep = function(seconds)
        _G.LrTasks.sleep = originalSleep
        -- A concurrent non-idempotent upload is rejected with 401 and expires
        -- the session while the refresh retry waits.
        local _, innerStatus = Api.uploadWithSession(callbackRaceSession, "/api/management/upload", {
            { name = "lr_uuid", value = "nested-callback-race" },
        })
        assert(innerStatus == 401, "the nested caller must be rejected")
        requestsAtInvalidation = #requests
        return originalSleep(seconds)
    end
    local _, status = Api.callWithSession(callbackRaceSession, "/api/management/galleries", "GET", nil)
    _G.LrTasks.sleep = originalSleep
    responses = {}
    assert(requestsAtInvalidation == requestsBefore + 3,
        "the nested caller must have sent exactly one request")
    assert(#requests == requestsAtInvalidation,
        "a callback refresh must not replay after invalidation during the sleep")
    for index = requestsAtInvalidation + 1, #requests do
        assert(authHeader(requests[index].headers) ~= "Bearer production-token",
            "no request after the invalidation may carry the bearer")
    end
    assert(callbackRaceSession.expired == true,
        "the invalidated callback refresh session must be expired")
    assert(status == 401, "the invalidated callback refresh must surface the 401")

    -- Positive control: without an invalidation the refresh transport retry
    -- still runs once and the original request is retried.
    prefs.useLocal = false
    Api.syncBaseUrlFromPrefs()
    keychain.portalApiToken = "production-token"
    local retrySession = Api.createSession("production-token", managerRefreshCallback)
    local requestsBeforeRetry = #requests
    responses = {
        { headers = { status = 401 } },
        { headers = { status = 503 } },
        { body = '{"id":"user-1"}', headers = { status = 200 } },
        { body = '{"ok":true}', headers = { status = 200 } },
    }
    local retryData, retryStatus =
        Api.callWithSession(retrySession, "/api/management/galleries", "GET", nil)
    responses = {}
    assert(retryStatus == 200 and retryData.ok == true,
        "a callback refresh transport retry without invalidation must still succeed")
    assert(#requests == requestsBeforeRetry + 4,
        "a callback refresh must retry its 503 exactly once")
    assert(not retrySession.expired, "a retried callback refresh session must stay valid")
end
runCallbackRefreshRetryInvalidation()

-- 13. Settings actions pin one origin per action.
prefs.useLocal = true
Api.syncBaseUrlFromPrefs()
keychain["portalApiToken:http://localhost:4321"] = "local-token"
keychain.portalApiToken = "production-token"
removeButton.action()
assert(Api.getStoredToken("http://localhost:4321") == nil,
    "token removal must forget the origin captured at action start")
assert(keychain.portalApiToken == "production-token",
    "token removal must not touch the other origin")
keychain["portalApiToken:http://localhost:4321"] = "local-token"

-- Typing records the origin at edit time; a later switch before the first
-- test discards the token instead of validating/storing it on the other origin.
prefs.useLocal = false
Api.syncBaseUrlFromPrefs()
propertyTable.apiTokenOrigin = nil
typeToken("typed-under-production")
assert(propertyTable.apiToken == "typed-under-production")
assert(propertyTable.apiTokenOrigin == "https://portal.reisinger.pictures",
    "typing a token must record the origin shown at edit time")
prefs.useLocal = true
local requestsBeforeStaleTyped = #requests
responses = { { body = '{"id":"user-1"}', headers = { status = 200 } } }
testButton.action()
assert(#requests == requestsBeforeStaleTyped + 1,
    "the switched test must make exactly one request")
assert(requests[#requests].url == "http://localhost:4321/api/auth/me",
    "the switched test must target the captured origin")
assert(authHeader(requests[#requests].headers) == "Bearer local-token",
    "a token typed under production must never be sent to localhost")
assert(keychain["portalApiToken:http://localhost:4321"] == "local-token",
    "a production-typed token must never be stored under the localhost key")
assert(keychain.portalApiToken == "production-token",
    "a production-typed token must not touch the production key after a switch")
assert(propertyTable.apiToken == "", "a stale typed token must be cleared")
local sawSwitchWarning = false
for _, dialog in ipairs(dialogs) do
    if dialog.title == "Umgebung gewechselt" and dialog.text
        and dialog.text:find("Bitte gib den API-Token erneut ein", 1, true) then
        sawSwitchWarning = true
    end
end
assert(sawSwitchWarning, "a stale typed token must show the German re-entry warning")

-- A validation that succeeds while the preference switches must store under
-- the origin captured at action start (production), never localhost.
prefs.useLocal = false
Api.syncBaseUrlFromPrefs()
propertyTable.apiTokenOrigin = nil
typeToken("validated-production-token")
assert(propertyTable.apiTokenOrigin == "https://portal.reisinger.pictures")
responses = { {
    body = '{"id":"user-1"}',
    headers = { status = 200 },
    during = function()
        prefs.useLocal = true
        Api.syncBaseUrlFromPrefs()
    end,
} }
testButton.action()
assert(keychain.portalApiToken == "validated-production-token",
    "a validated token must be stored under the origin captured at action start")
assert(keychain["portalApiToken:http://localhost:4321"] == "local-token",
    "a validated production token must never be stored under localhost")
assert(propertyTable.apiToken == "", "a successful validation must clear the field")
prefs.useLocal = false
Api.syncBaseUrlFromPrefs()

-- The checkbox is authoritative at edit time even when Api.baseUrl is stale.
-- Forward: start on localhost, toggle the checkbox to production without
-- syncing, type, toggle back to localhost, test. The typed production token
-- must be discarded instead of being sent to (or stored under) localhost.
local function warningShownSince(index)
    for position = index + 1, #dialogs do
        local dialog = dialogs[position]
        if dialog.title == "Umgebung gewechselt" and dialog.text
            and dialog.text:find("Bitte gib den API-Token erneut ein", 1, true) then
            return true
        end
    end
    return false
end

keychain.portalApiToken = "production-token"
keychain["portalApiToken:http://localhost:4321"] = "local-token"
prefs.useLocal = true
Api.syncBaseUrlFromPrefs() -- global localhost, then the checkbox moves to production
prefs.useLocal = false
propertyTable.apiTokenOrigin = nil
typeToken("typed-production-token")
assert(propertyTable.apiTokenOrigin == "https://portal.reisinger.pictures",
    "a production-typed token must use the checkbox origin, not a stale global")
prefs.useLocal = true -- checkbox back to localhost, no sync
local dialogsBeforeForward = #dialogs
local requestsBeforeForward = #requests
responses = { { body = '{"id":"user-1"}', headers = { status = 200 } } }
testButton.action()
assert(#requests == requestsBeforeForward + 1, "the forward switch test must make exactly one request")
assert(requests[#requests].url == "http://localhost:4321/api/auth/me",
    "the forward switch test must target localhost")
assert(authHeader(requests[#requests].headers) == "Bearer local-token",
    "the production-typed token must not be sent to localhost")
for index = requestsBeforeForward + 1, #requests do
    assert(authHeader(requests[index].headers) ~= "Bearer typed-production-token",
        "a production-typed token must never reach localhost")
end
assert(keychain["portalApiToken:http://localhost:4321"] == "local-token",
    "a production-typed token must never be stored under the localhost key")
assert(keychain.portalApiToken == "production-token",
    "a production-typed token must not touch the production key")
assert(propertyTable.apiToken == "", "a stale production-typed token must be cleared")
assert(warningShownSince(dialogsBeforeForward),
    "a production-typed token used after a switch must show the German warning")

-- Reverse: start on production, toggle the checkbox to localhost without
-- syncing, type, toggle back to production, test. The localhost-typed token
-- must never be sent to (or stored under) production.
prefs.useLocal = false
Api.syncBaseUrlFromPrefs() -- global production, then the checkbox moves to localhost
prefs.useLocal = true
propertyTable.apiTokenOrigin = nil
typeToken("typed-local-token")
assert(propertyTable.apiTokenOrigin == "http://localhost:4321",
    "a localhost-typed token must use the checkbox origin, not a stale global")
prefs.useLocal = false -- checkbox back to production, no sync
local dialogsBeforeReverse = #dialogs
local requestsBeforeReverse = #requests
responses = { { body = '{"id":"user-1"}', headers = { status = 200 } } }
testButton.action()
assert(#requests == requestsBeforeReverse + 1, "the reverse switch test must make exactly one request")
assert(requests[#requests].url == "https://portal.reisinger.pictures/api/auth/me",
    "the reverse switch test must target production")
assert(authHeader(requests[#requests].headers) == "Bearer production-token",
    "the reverse switch test must fall back to the production keychain token")
for index = requestsBeforeReverse + 1, #requests do
    assert(authHeader(requests[index].headers) ~= "Bearer typed-local-token",
        "a localhost-typed token must never reach production")
end
assert(keychain.portalApiToken == "production-token",
    "a localhost-typed token must never be stored under the production key")
assert(keychain["portalApiToken:http://localhost:4321"] == "local-token",
    "a localhost-typed token must not touch the localhost key")
assert(propertyTable.apiToken == "", "a stale localhost-typed token must be cleared")
assert(warningShownSince(dialogsBeforeReverse),
    "a localhost-typed token used after a switch must show the German warning")

-- N1: an edit after an environment switch must never keep or re-attribute the
-- old token. Append, delete, full replacement and paste-over are exercised in
-- both directions; each one must discard the field instead of sending or
-- storing a cross-origin bearer.
local LOCAL_ORIGIN = "http://localhost:4321"
local PRODUCTION_ORIGIN = "https://portal.reisinger.pictures"

keychain.portalApiToken = "production-token"
keychain["portalApiToken:http://localhost:4321"] = "local-token"

local function selectOrigin(origin)
    prefs.useLocal = origin == LOCAL_ORIGIN
    Api.syncBaseUrlFromPrefs()
end

local function runCrossOriginEdit(originA, originB, edit)
    selectOrigin(originA)
    propertyTable.apiTokenOrigin = nil
    typeToken("origin-a-token")
    assert(propertyTable.apiTokenOrigin == originA,
        "the first token must be attributed to the selected origin")

    selectOrigin(originB)
    local forbidden = edit(propertyTable.apiToken)
    assert(propertyTable.apiToken == "",
        "a cross-origin edit must discard the token")
    assert(propertyTable.apiTokenOrigin == nil,
        "a cross-origin edit must discard the recorded origin")

    selectOrigin(originA)
    local requestsBefore = #requests
    local localEntry = keychain["portalApiToken:http://localhost:4321"]
    local productionEntry = keychain.portalApiToken
    responses = { { body = '{"id":"user-1"}', headers = { status = 200 } } }
    testButton.action()
    for index = requestsBefore + 1, #requests do
        local bearer = authHeader(requests[index].headers)
        for _, token in ipairs(forbidden) do
            assert(bearer ~= "Bearer " .. token,
                "a discarded cross-origin token must never be sent")
        end
    end
    assert(keychain["portalApiToken:http://localhost:4321"] == localEntry,
        "a discarded token must never be stored under localhost")
    assert(keychain.portalApiToken == productionEntry,
        "a discarded token must never be stored under production")
end

local editKinds = {
    append = function(value)
        typeToken(value .. "X")
        return { value, value .. "X" }
    end,
    delete = function(value)
        local shorter = value:sub(1, -2)
        typeToken(shorter)
        return { value, shorter }
    end,
    replace = function()
        typeToken("replacement-token")
        return { "replacement-token" }
    end,
    paste = function()
        typeToken("pasted-token")
        return { "pasted-token" }
    end,
}

for _, originPair in ipairs({ { PRODUCTION_ORIGIN, LOCAL_ORIGIN }, { LOCAL_ORIGIN, PRODUCTION_ORIGIN } }) do
    for _, edit in pairs(editKinds) do
        runCrossOriginEdit(originPair[1], originPair[2], edit)
    end
end

-- Same-origin edits keep working: append, delete and replacement stay usable.
selectOrigin(PRODUCTION_ORIGIN)
propertyTable.apiTokenOrigin = nil
typeToken("same-origin-token")
typeToken("same-origin-tokenX")
assert(propertyTable.apiToken == "same-origin-tokenX",
    "a same-origin append must keep the token")
typeToken("same-origin-token")
assert(propertyTable.apiToken == "same-origin-token",
    "a same-origin delete must keep the token")
typeToken("same-origin-replaced")
assert(propertyTable.apiToken == "same-origin-replaced",
    "a same-origin replacement must keep the token")
assert(propertyTable.apiTokenOrigin == PRODUCTION_ORIGIN,
    "same-origin edits must keep the recorded origin")
responses = { { body = '{"id":"user-1"}', headers = { status = 200 } } }
testButton.action()
assert(keychain.portalApiToken == "same-origin-replaced",
    "a same-origin replacement must validate and store normally")

-- A programmatic clear (token removal) must also drop the recorded origin;
-- otherwise the next token inherits the previous environment's attribution.
prefs.useLocal = false
Api.syncBaseUrlFromPrefs()
propertyTable.apiTokenOrigin = nil
typeToken("typed-production-before-remove")
removeButton.action()
assert(propertyTable.apiToken == "" and propertyTable.apiTokenOrigin == nil,
    "token removal must clear the field and its recorded origin")
prefs.useLocal = true
typeToken("typed-local-after-remove")
assert(propertyTable.apiTokenOrigin == "http://localhost:4321",
    "the next token must be attributed to the origin selected at entry")
prefs.useLocal = false
local productionEntryAfterRemove = keychain.portalApiToken
local dialogsBeforeInherit = #dialogs
local requestsBeforeInherit = #requests
responses = { { body = '{"id":"user-1"}', headers = { status = 200 } } }
testButton.action()
assert(#requests == requestsBeforeInherit,
    "a token from another origin must not be validated after a removal")
for index = requestsBeforeInherit + 1, #requests do
    assert(authHeader(requests[index].headers) ~= "Bearer typed-local-after-remove",
        "a localhost token must never be sent to production")
end
assert(keychain.portalApiToken == productionEntryAfterRemove,
    "a localhost token must never be stored under the production key")
assert(propertyTable.apiToken == "", "a mismatched token must be cleared")
assert(warningShownSince(dialogsBeforeInherit),
    "a mismatched token must show the German warning")

-- Reverse direction of the inherited-origin sequence.
prefs.useLocal = true
Api.syncBaseUrlFromPrefs()
propertyTable.apiTokenOrigin = nil
typeToken("typed-local-before-remove")
removeButton.action()
assert(propertyTable.apiToken == "" and propertyTable.apiTokenOrigin == nil,
    "token removal must clear the field and its recorded origin")
prefs.useLocal = false
typeToken("typed-production-after-remove")
assert(propertyTable.apiTokenOrigin == "https://portal.reisinger.pictures",
    "the next token must be attributed to the origin selected at entry")
prefs.useLocal = true
local localEntryAfterRemove = keychain["portalApiToken:http://localhost:4321"]
local dialogsBeforeReverseInherit = #dialogs
local requestsBeforeReverseInherit = #requests
responses = { { body = '{"id":"user-1"}', headers = { status = 200 } } }
testButton.action()
assert(#requests == requestsBeforeReverseInherit,
    "a token from another origin must not be validated after a removal")
for index = requestsBeforeReverseInherit + 1, #requests do
    assert(authHeader(requests[index].headers) ~= "Bearer typed-production-after-remove",
        "a production token must never be sent to localhost")
end
assert(keychain["portalApiToken:http://localhost:4321"] == localEntryAfterRemove,
    "a production token must never be stored under the localhost key")
assert(propertyTable.apiToken == "", "a mismatched token must be cleared")
assert(warningShownSince(dialogsBeforeReverseInherit),
    "a mismatched token must show the German warning")
keychain.portalApiToken = "production-token"
keychain["portalApiToken:http://localhost:4321"] = "local-token"
prefs.useLocal = false
Api.syncBaseUrlFromPrefs()

-- N2: a validation that is in flight when the token is removed must not
-- restore the token or report success.
prefs.useLocal = false
Api.syncBaseUrlFromPrefs()
keychain.portalApiToken = "production-token"
propertyTable.apiTokenOrigin = nil
typeToken("validated-then-removed")
assert(propertyTable.apiTokenOrigin == PRODUCTION_ORIGIN)
local dialogsBeforeRemovalRace = #dialogs
responses = { {
    body = '{"id":"user-1"}',
    headers = { status = 200 },
    during = function()
        -- The removal clears the credential store while the validation HTTP
        -- is still in flight.
        removeButton.action()
    end,
} }
testButton.action()
assert(keychain.portalApiToken ~= "validated-then-removed",
    "a removed token must not be stored again by the in-flight validation")
assert(Api.getStoredToken(PRODUCTION_ORIGIN) == nil,
    "the credential store must stay cleared")
assert(propertyTable.apiToken == "", "the field must stay cleared")
local sawSuccess = false
local sawDiscard = false
for index = dialogsBeforeRemovalRace + 1, #dialogs do
    local dialog = dialogs[index]
    if dialog.title == "Erfolg!" then sawSuccess = true end
    if dialog.title == "Prüfung verworfen" then sawDiscard = true end
end
assert(not sawSuccess, "a discarded validation must not report success")
assert(sawDiscard, "a discarded validation must report its discard")
keychain.portalApiToken = "production-token"
prefs.useLocal = false
Api.syncBaseUrlFromPrefs()

-- The same race across dialog instances: a validation pending in the first
-- dialog must not restore a token that a newly opened dialog removed.
propertyTable.apiTokenOrigin = nil
typeToken("pending-reopen-token")
local reopenedPropertyTable = {}
local reopenedSections = loadPluginInfoProvider().sectionsForTopOfDialog(mockView, reopenedPropertyTable)
local reopenedButtons = {}
for _, section in ipairs(reopenedSections) do collectButtons(section, reopenedButtons) end
local reopenedRemoveButton = findButton(reopenedButtons, "Token entfernen")
local dialogsBeforeReopen = #dialogs
responses = { {
    body = '{"id":"user-1"}',
    headers = { status = 200 },
    during = function()
        reopenedRemoveButton.action()
    end,
} }
testButton.action()
assert(Api.getStoredToken(PRODUCTION_ORIGIN) == nil,
    "a removal in a reopened dialog must win over the pending store")
local sawReopenSuccess = false
for index = dialogsBeforeReopen + 1, #dialogs do
    if dialogs[index].title == "Erfolg!" then sawReopenSuccess = true end
end
assert(not sawReopenSuccess, "a refused store must not report success")
keychain.portalApiToken = "production-token"

-- 14. ManagerCore invocation snapshot: entry baseUrl is authoritative for the
-- whole login sequence (credential read, validation, storage, session, role
-- check), even when another task switches useLocal mid-flight.
local function loadManagerCore()
    local source = readFile("ManagerCore.lua")
    local imports = {
        { "local LrApplication = import 'LrApplication'", "local LrApplication = _G.LrApplication" },
        { "local LrView = import 'LrView'", "local LrView = _G.LrView" },
        { "local LrDialogs = import 'LrDialogs'", "local LrDialogs = _G.LrDialogs" },
        { "local LrTasks = import 'LrTasks'", "local LrTasks = _G.LrTasks" },
        { "local LrHttp = import 'LrHttp'", "local LrHttp = _G.LrHttp" },
        { "local LrBinding = import 'LrBinding'", "local LrBinding = _G.LrBinding" },
        { "local LrExportSession = import 'LrExportSession'", "local LrExportSession = _G.LrExportSession" },
        { "local LrProgressScope = import 'LrProgressScope'", "local LrProgressScope = _G.LrProgressScope" },
        { "local LrFileUtils = import 'LrFileUtils'", "local LrFileUtils = _G.LrFileUtils" },
        { "local LrPathUtils = import 'LrPathUtils'", "local LrPathUtils = _G.LrPathUtils" },
        { "local LrFunctionContext = import 'LrFunctionContext'", "local LrFunctionContext = _G.LrFunctionContext" },
    }
    for _, replacement in ipairs(imports) do
        source = source:gsub(replacement[1], replacement[2], 1)
    end
    source = source:gsub("import 'LrPrefs'", "_G.LrPrefs")
    source = source:gsub("import 'LrColor'", "_G.LrColor")
    if loadstring then
        return assert(loadstring(source, "@ManagerCore.lua"))()
    end
    return assert(load(source, "@ManagerCore.lua"))()
end

_G.LrApplication = {
    activeCatalog = function()
        return { getTargetPhotos = function() return {} end }
    end,
}
_G.LrBinding = { makePropertyTable = function() return { addObserver = function() end } end }
_G.LrFunctionContext = { callWithContext = function(_, callback) callback({}) end }
_G.LrColor = function() return {} end
mockView.column = widget("column")
mockView.osFactory = function() return mockView end
mockView.control_spacing = function() return 5 end
_G.LrDialogs.presentModalDialog = function() return "cancel" end

local savedPreload = {}
local function installPreload(name, loader)
    savedPreload[name] = { preload = package.preload[name], loaded = package.loaded[name] }
    package.loaded[name] = nil
    package.preload[name] = loader
end
installPreload("Api", function() return Api end)
installPreload("Utils", function() return dofile("Utils.lua") end)
installPreload("MetaGalleryDialog", function() return function() end end)
installPreload("GalleryDialog", function() return function() end end)
installPreload("InviteDialog", function() return function() end end)
installPreload("RatingStatusDialog", function() return function() end end)

local function runManagerSequence(mode)
    local requestStart = #requests
    local storeStart = #storedKeys
    local dialogStart = #dialogs

    prefs.useLocal = false
    Api.syncBaseUrlFromPrefs()
    keychain.portalApiToken = "production-token"
    keychain["portalApiToken:http://localhost:4321"] = "local-token"

    local originalStore = _G.LrPasswords.store
    local originalRetrieve = _G.LrPasswords.retrieve
    local firstResponse = { body = '{"id":"user-1"}', headers = { status = 200 } }
    if mode == "store" then
        -- The login yields; another task switches to localhost. The switch
        -- back happens while the validated token is being persisted, so the
        -- mutable global is localhost exactly at the store call.
        _G.LrPasswords.store = function(key, value)
            local ok = originalStore(key, value)
            prefs.useLocal = false
            Api.syncBaseUrlFromPrefs()
            return ok
        end
        firstResponse.during = function()
            prefs.useLocal = true
            Api.syncBaseUrlFromPrefs()
        end
    else
        -- The switch happens before the validation starts: the old unpinned
        -- login would send the production bearer to localhost.
        _G.LrPasswords.retrieve = function(key)
            local value = originalRetrieve(key)
            prefs.useLocal = true
            Api.syncBaseUrlFromPrefs()
            return value
        end
    end

    responses = {
        firstResponse,
        { body = '{"is_photographer":true}', headers = { status = 200 } },
        { body = '{"groups":{},"root_galleries":[{"id":"gallery","name":"Galerie","type":"delivery","full_path":"gallery"}]}', headers = { status = 200 } },
    }

    local ManagerCore = loadManagerCore()
    ManagerCore("delivery", "https://portal.reisinger.pictures")

    _G.LrPasswords.store = originalStore
    _G.LrPasswords.retrieve = originalRetrieve
    responses = {}

    local wrote = {}
    for index = storeStart + 1, #storedKeys do table.insert(wrote, storedKeys[index]) end
    local urls = {}
    for index = requestStart + 1, #requests do
        local request = requests[index]
        table.insert(urls, request.url)
        assert(not (request.url:match("^http://localhost:4321") and
            authHeader(request.headers) == "Bearer production-token"),
            "ManagerCore must never send the production bearer to localhost")
    end
    local titles = {}
    for index = dialogStart + 1, #dialogs do table.insert(titles, dialogs[index].title or "") end

    prefs.useLocal = false
    Api.syncBaseUrlFromPrefs()
    return wrote, urls, titles
end

local storedWrote, storedUrls, storedTitles = runManagerSequence("store")
assert(#storedWrote == 1 and storedWrote[1] == "portalApiToken",
    "ManagerCore must store the validated token under the invocation origin")
for _, url in ipairs(storedUrls) do
    assert(url:match("^https://portal.reisinger.pictures/"),
        "ManagerCore requests must stay on the invocation origin")
end
assert(#storedUrls == 3,
    "ManagerCore must validate, check the role and load the tree on one origin")
assert(#storedTitles == 0, "a completed manager sequence must not report an expired session")

local switchedWrote, switchedUrls, switchedTitles = runManagerSequence("retrieve")
assert(#switchedWrote == 1 and switchedWrote[1] == "portalApiToken",
    "ManagerCore must store under the invocation origin after a persistent switch")
assert(#switchedUrls == 1 and switchedUrls[1]:match("^https://portal.reisinger.pictures/"),
    "after a persistent switch the only request may target the invocation origin")
local sawExpiredSession = false
for _, title in ipairs(switchedTitles) do
    if title == "Sitzung abgelaufen" then sawExpiredSession = true end
end
assert(sawExpiredSession, "a session switched away from its origin must be reported as expired")
assert(keychain["portalApiToken:http://localhost:4321"] == "local-token",
    "ManagerCore must not touch the other origin's credential entry")

-- A removal that runs during the ManagerCore login HTTP must win over the
-- pending credential write.
prefs.useLocal = false
Api.syncBaseUrlFromPrefs()
keychain.portalApiToken = "production-token"
responses = {
    {
        body = '{"id":"user-1"}',
        headers = { status = 200 },
        during = function()
            Api.forgetToken("https://portal.reisinger.pictures")
        end,
    },
    { body = '{"is_photographer":true}', headers = { status = 200 } },
    { body = '{"groups":{},"root_galleries":[{"id":"gallery","name":"Galerie","type":"delivery","full_path":"gallery"}]}', headers = { status = 200 } },
}
local removalManager = loadManagerCore()
removalManager("delivery", "https://portal.reisinger.pictures")
responses = {}
assert(Api.getStoredToken("https://portal.reisinger.pictures") == nil,
    "a removal during the ManagerCore login must win over the pending store")
assert(keychain.portalApiToken ~= "production-token",
    "the removed token must not be restored")
keychain.portalApiToken = "production-token"
prefs.useLocal = false
Api.syncBaseUrlFromPrefs()

for name, saved in pairs(savedPreload) do
    package.preload[name] = saved.preload
    package.loaded[name] = saved.loaded
end

-- 15. InviteDialog: the existing-invite link stays bound to the credential
-- that fetched the list, even when useLocal switches during the invite HTTP.
local function loadInviteDialog()
    local source = readFile("InviteDialog.lua")
    local imports = {
        { "local LrView = import 'LrView'", "local LrView = _G.LrView" },
        { "local LrDialogs = import 'LrDialogs'", "local LrDialogs = _G.LrDialogs" },
        { "local LrBinding = import 'LrBinding'", "local LrBinding = _G.LrBinding" },
        { "local LrFunctionContext = import 'LrFunctionContext'", "local LrFunctionContext = _G.LrFunctionContext" },
        { "local LrTasks = import 'LrTasks'", "local LrTasks = _G.LrTasks" },
    }
    for _, replacement in ipairs(imports) do
        source = source:gsub(replacement[1], replacement[2], 1)
    end
    if loadstring then
        return assert(loadstring(source, "@InviteDialog.lua"))()
    end
    return assert(load(source, "@InviteDialog.lua"))()
end

for _, kind in ipairs({ "group_box", "radio_button", "edit_field" }) do
    mockView[kind] = widget(kind)
end

-- Property table that fires the registered observer on assignment, like the
-- real LrBinding table does.
local inviteProps
_G.LrBinding = {
    makePropertyTable = function()
        local data, observers = {}, {}
        local props = {}
        setmetatable(props, {
            __index = data,
            __newindex = function(_, key, value)
                data[key] = value
                if observers[key] then observers[key]() end
            end,
        })
        props.addObserver = function(_, key, callback) observers[key] = callback end
        inviteProps = props
        return props
    end,
}
_G.LrFunctionContext = { callWithContext = function(_, callback) callback({}) end }

prefs.useLocal = false
Api.syncBaseUrlFromPrefs()
keychain.portalApiToken = "production-token"
keychain["portalApiToken:http://localhost:4321"] = "local-token"
local inviteSession = Api.createSession("production-token", nil, "https://portal.reisinger.pictures")
responses = { {
    body = '[{"id":"invite-1","name":"Gast","token":"production-invite-token"}]',
    headers = { status = 200 },
    during = function()
        prefs.useLocal = true
        Api.syncBaseUrlFromPrefs()
    end,
} }
-- InviteDialog registers the selectedInviteId observer after it starts the
-- invite-list task, so the mock must defer the task like Lightroom does.
local deferredInviteTasks = {}
local inlineStartAsyncTask = _G.LrTasks.startAsyncTask
_G.LrTasks.startAsyncTask = function(task) table.insert(deferredInviteTasks, task) end
loadInviteDialog()("gallery-1", inviteSession)
_G.LrTasks.startAsyncTask = inlineStartAsyncTask
for _, task in ipairs(deferredInviteTasks) do task() end
assert(requests[#requests].url ==
    "https://portal.reisinger.pictures/api/management/galleries/gallery-1/invites",
    "the invite list must be fetched from the session origin")
assert(inviteProps.selectedInviteLink ==
    "https://portal.reisinger.pictures/invite/production-invite-token",
    "the invite link must stay on the origin that fetched the list")
assert(not inviteProps.selectedInviteLink:match("^http://localhost:4321"),
    "a switched environment must never produce a localhost URL with a production invite token")
prefs.useLocal = false
Api.syncBaseUrlFromPrefs()

-- 16. N4: one-time migration of the pre-origin-scoping credential entry. An
-- unmarked legacy entry cannot be attributed to an origin, so it is discarded
-- once and the user logs in again; afterwards the historical key is
-- production's normal entry again.
prefs.useLocal = false
prefs.legacyCredentialMigrated = nil
keychain = {}
storedKeys = {}
retrievedKeys = {}
keychain.portalApiToken = "legacy-local-token"
keychain["portalApiToken:http://localhost:4321"] = "local-entry-token"
local migrationApi = loadApi()
local requestsBeforeMigration = #requests
assert(migrationApi.getStoredToken() == nil,
    "an unmarked legacy entry must not be read for production")
assert(#requests == requestsBeforeMigration,
    "an unmarked legacy entry must not produce a request")
assert(keychain.portalApiToken == "__rp_api_token_forgotten__",
    "the unmarked legacy entry must be discarded once")
assert(prefs.legacyCredentialMigrated == true,
    "the migration marker must be persisted")
assert(migrationApi.getStoredToken("http://localhost:4321") == "local-entry-token",
    "origin-scoped entries must be untouched by the migration")

-- The marker makes the historical key production's normal entry again; a
-- fresh login/store survives the next read.
assert(migrationApi.storeToken("migrated-production-token", "https://portal.reisinger.pictures") == true,
    "a production store after the migration must work")
assert(migrationApi.getStoredToken("https://portal.reisinger.pictures") == "migrated-production-token",
    "the marker must prevent a second discard")
assert(migrationApi.getStoredToken("http://localhost:4321") == "local-entry-token",
    "localhost must stay unaffected after the migration")

-- Reverse: a legacy production token must never be read by the local origin.
prefs.useLocal = true
prefs.legacyCredentialMigrated = nil
keychain.portalApiToken = "legacy-production-token"
keychain["portalApiToken:http://localhost:4321"] = "local-entry-token"
local reverseMigrationApi = loadApi()
local requestsBeforeReverseMigration = #requests
assert(reverseMigrationApi.getStoredToken("http://localhost:4321") == "local-entry-token",
    "the local origin must never read the legacy key")
assert(#requests == requestsBeforeReverseMigration,
    "the legacy production token must not be sent to localhost")
assert(keychain.portalApiToken == "__rp_api_token_forgotten__",
    "the legacy production entry must be discarded once")
assert(prefs.legacyCredentialMigrated == true,
    "the reverse migration must persist the marker")

-- An already-forgotten entry is not clobbered, and the marker is still set.
prefs.legacyCredentialMigrated = nil
keychain.portalApiToken = "__rp_api_token_forgotten__"
local markerMigrationApi = loadApi()
assert(markerMigrationApi.getStoredToken() == nil,
    "a forgotten legacy entry must stay unreadable")
assert(keychain.portalApiToken == "__rp_api_token_forgotten__",
    "the migration must not clobber an already-forgotten entry")
assert(prefs.legacyCredentialMigrated == true,
    "the marker must be set even when there was nothing to discard")

-- 17. N4: a failed legacy discard must fail closed. No marker is persisted,
-- the ambiguous entry is never returned to production, and this process keeps
-- refusing it on later reads. Localhost stays unaffected.
local function runLegacyMigrationFailure(name, storeImpl, retrieveImpl)
    prefs.useLocal = false
    prefs.legacyCredentialMigrated = nil
    keychain = {}
    keychain.portalApiToken = "ambiguous-legacy-token"
    keychain["portalApiToken:http://localhost:4321"] = "local-entry-token"
    local savedStore = _G.LrPasswords.store
    local savedRetrieve = _G.LrPasswords.retrieve
    if storeImpl then _G.LrPasswords.store = storeImpl end
    if retrieveImpl then _G.LrPasswords.retrieve = retrieveImpl end
    local failingApi = loadApi()
    local firstRead = failingApi.getStoredToken()
    _G.LrPasswords.store = savedStore
    _G.LrPasswords.retrieve = savedRetrieve
    assert(firstRead == nil,
        name .. ": the ambiguous legacy token must never be returned to production")
    assert(prefs.legacyCredentialMigrated == nil,
        name .. ": a failed migration must not persist the marker")
    assert(failingApi.getStoredToken() == nil,
        name .. ": a later read in the same process must stay fail-closed")
    assert(keychain.portalApiToken == "ambiguous-legacy-token",
        name .. ": the ambiguous entry must be left untouched")
    assert(failingApi.getStoredToken("http://localhost:4321") == "local-entry-token",
        name .. ": localhost must stay unaffected by the failed migration")
end
runLegacyMigrationFailure("retrieve throws", nil, function() error("keychain unavailable") end)
runLegacyMigrationFailure("store returns false", function() return false end, nil)
runLegacyMigrationFailure("store throws", function() error("keychain locked") end, nil)

-- Control: nothing to discard still marks the migration complete and leaves a
-- normal read working.
prefs.legacyCredentialMigrated = nil
keychain = {}
keychain["portalApiToken:http://localhost:4321"] = "local-entry-token"
local emptyMigrationApi = loadApi()
assert(emptyMigrationApi.getStoredToken() == nil,
    "an absent legacy entry must read as no credential")
assert(prefs.legacyCredentialMigrated == true,
    "an absent legacy entry must complete the migration")
assert(emptyMigrationApi.getStoredToken("http://localhost:4321") == "local-entry-token",
    "localhost must be unaffected when there is nothing to discard")

keychain.portalApiToken = "production-token"
keychain["portalApiToken:http://localhost:4321"] = "local-token"
prefs.useLocal = false
prefs.legacyCredentialMigrated = true
Api.syncBaseUrlFromPrefs()

for _, request in ipairs(requests) do
    assert(not (request.url:match("^http://localhost:4321") and
        authHeader(request.headers) == "Bearer production-token"),
        "the production token must never be sent to localhost")
end

-- 18. The retired plaintext password entry: LrPasswords cannot delete, so the
-- old `portalPassword` keychain entry is overwritten once with the forget
-- sentinel and never read again. A failed overwrite is retried next run.
prefs.legacyCredentialMigrated = true
prefs.legacyPasswordDiscarded = nil
keychain.portalPassword = "legacy-password"
local passwordCleanupApi = loadApi()
assert(passwordCleanupApi.discardLegacyPasswordEntry() == true,
    "the legacy password discard must report success")
assert(keychain.portalPassword == "__rp_api_token_forgotten__",
    "the legacy password entry must be overwritten with the sentinel")
assert(prefs.legacyPasswordDiscarded == true,
    "the legacy password discard must persist its marker")

storedKeys = {}
assert(passwordCleanupApi.discardLegacyPasswordEntry() == true,
    "a repeated discard must be a successful no-op")
assert(#storedKeys == 0,
    "the marked discard must not touch the keychain again")

prefs.legacyPasswordDiscarded = nil
local savedPasswordStore = _G.LrPasswords.store
_G.LrPasswords.store = function() return false end
local failingPasswordApi = loadApi()
assert(failingPasswordApi.discardLegacyPasswordEntry() == false,
    "a failed keychain write must be reported")
assert(prefs.legacyPasswordDiscarded == nil,
    "a failed discard must not persist the marker")
_G.LrPasswords.store = savedPasswordStore
prefs.legacyPasswordDiscarded = true

print("Lua token login regression checks passed")
