local LrView = import 'LrView'
local LrPrefs = import 'LrPrefs'
local LrTasks = import 'LrTasks'
local LrDialogs = import 'LrDialogs'
local Api = require "Api"

return {
    sectionsForTopOfDialog = function(f, propertyTable)
        local prefs = LrPrefs.prefsForPlugin()
        -- The token field is intentionally left empty; the saved token is read
        -- from the OS credential store only when a connection is tested.
        propertyTable.apiToken = ""
        propertyTable.apiTokenOrigin = nil

        local function clearTypedToken()
            propertyTable.apiToken = ""
            propertyTable.apiTokenOrigin = nil
        end

        return {
            {
                title = "Portal API Einstellungen",

                f:row {
                    f:checkbox {
                        title = "Lokale Entwicklungsumgebung nutzen (localhost:4321)",
                        value = LrView.bind { key = "useLocal", bind_to_object = prefs }
                    }
                },

                f:separator { fill_horizontal = 1 },

                f:row {
                    f:static_text { title = "API-Token:", width = 150 },
                    f:password_field {
                        -- Record the origin at the moment the user edits the
                        -- field, not when the test button runs: the token
                        -- belongs to the environment it was typed in.
                        value = LrView.bind {
                            key = "apiToken",
                            bind_to_object = propertyTable,
                            transform = function(value, fromModel)
                                if fromModel then return value end
                                if value == "" then
                                    propertyTable.apiTokenOrigin = nil
                                    return value
                                end
                                local origin = Api.originFromPrefs()
                                local recordedOrigin = propertyTable.apiTokenOrigin
                                if recordedOrigin ~= nil and recordedOrigin ~= origin then
                                    -- The field was edited/replaced after an
                                    -- environment switch. Never keep or
                                    -- re-attribute the old token: discard it and
                                    -- require a fresh entry under this origin.
                                    propertyTable.apiTokenOrigin = nil
                                    return ""
                                end
                                if recordedOrigin == nil then
                                    propertyTable.apiTokenOrigin = origin
                                end
                                return value
                            end
                        },
                        fill_horizontal = 1,
                        immediate = true
                    },
                    f:push_button {
                        title = "Token entfernen",
                        action = function()
                            LrTasks.startAsyncTask(function()
                                -- The credential store is origin-scoped; remove
                                -- the entry of the origin selected when this
                                -- action started (one snapshot, no re-read).
                                local origin = Api.originFromPrefs()
                                Api.setBaseUrl(origin)
                                if Api.forgetToken(origin) then
                                    -- A pending validation must not restore
                                    -- this token; clearTypedToken bumps the
                                    -- epoch it checks.
                                    clearTypedToken()
                                    LrDialogs.message(
                                        "Token entfernt",
                                        "Der gespeicherte API-Token wurde aus dem Betriebssystem-Schlüsselbund entfernt. Bitte widerrufe ihn zusätzlich im Portal unter Mein Profil → API-Tokens.",
                                        "info"
                                    )
                                else
                                    LrDialogs.message(
                                        "Token konnte nicht entfernt werden",
                                        "Der gespeicherte API-Token konnte nicht aus dem Betriebssystem-Schlüsselbund entfernt werden.",
                                        "critical"
                                    )
                                end
                            end)
                        end
                    }
                },

                f:row {
                    f:spacer { width = 150 },
                    f:push_button {
                        title = "Verbindung testen",
                        action = function()
                            LrTasks.startAsyncTask(function()
                                -- One origin snapshot for the whole action. The
                                -- validation request and the credential-store
                                -- write must both use it, even if useLocal
                                -- changes while LrHttp yields.
                                local origin = Api.originFromPrefs()
                                Api.setBaseUrl(origin)
                                local typedToken = propertyTable.apiToken
                                if typedToken and typedToken ~= "" then
                                    -- A token typed without a recorded origin
                                    -- is conservatively attributed to the
                                    -- origin this action started on; a token
                                    -- with a different recorded origin is
                                    -- never reused.
                                    local typedOrigin = propertyTable.apiTokenOrigin or origin
                                    if typedOrigin ~= origin then
                                        clearTypedToken()
                                        typedToken = nil
                                        LrDialogs.message(
                                            "Umgebung gewechselt",
                                            "Die Umgebung wurde gewechselt. Bitte gib den API-Token erneut ein.",
                                            "warning"
                                        )
                                    else
                                        propertyTable.apiTokenOrigin = typedOrigin
                                    end
                                else
                                    propertyTable.apiTokenOrigin = nil
                                end
                                -- An empty field falls back to the saved token
                                -- of the captured origin (Api.login(nil, origin)).
                                local token = (typedToken and typedToken ~= "") and typedToken or nil
                                -- Credential-store generation, not a dialog-local
                                -- counter: a removal in another dialog instance
                                -- (or ManagerCore) also invalidates this result.
                                local epoch = Api.credentialEpoch(origin)
                                local jwt, err, detail = Api.login(token, origin)
                                if jwt then
                                    local stored = true
                                    if token then stored = Api.storeToken(token, origin, epoch) end
                                    local invalidated = token ~= nil and Api.credentialEpoch(origin) ~= epoch
                                    -- Clear the field so the next test resolves
                                    -- the saved token of the selected origin
                                    -- from the credential store instead of
                                    -- resending this one.
                                    clearTypedToken()
                                    if invalidated then
                                        LrDialogs.message(
                                            "Prüfung verworfen",
                                            "Der API-Token wurde während der Prüfung entfernt. Die Anmeldung wurde nicht gespeichert.",
                                            "info"
                                        )
                                    elseif stored then
                                        LrDialogs.message("Erfolg!", "Verbindung zum Portal erfolgreich hergestellt. Der API-Token wird sicher im Betriebssystem gespeichert.", "info")
                                    else
                                        LrDialogs.message("Verbindung erfolgreich, Token nicht gespeichert", "Die Anmeldung war erfolgreich, der API-Token konnte aber nicht im Betriebssystem-Schlüsselbund gespeichert werden.", "warning")
                                    end
                                else
                                    LrDialogs.message("Fehlgeschlagen", "Fehler: " .. tostring(err) .. "\n\n" .. tostring(detail), "critical")
                                end
                            end)
                        end
                    }
                },

                f:row {
                    f:static_text { title = "Hinweis:", width = 150 },
                    f:static_text { title = "Den API-Token erzeugst du im Portal unter Mein Profil → API-Tokens. Er wird im Betriebssystem-Schlüsselbund gespeichert, nicht in den Plugin-Einstellungen." }
                }
            }
        }
    end
}
