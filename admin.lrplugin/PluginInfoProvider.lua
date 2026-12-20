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
                        value = LrView.bind { key = "apiToken", bind_to_object = propertyTable },
                        fill_horizontal = 1,
                        immediate = true
                    },
                    f:push_button {
                        title = "Token entfernen",
                        action = function()
                            LrTasks.startAsyncTask(function()
                                if Api.forgetToken() then
                                    propertyTable.apiToken = ""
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
                                local typedToken = propertyTable.apiToken
                                -- An empty field falls back to the saved token in
                                -- the OS credential store (Api.login(nil)).
                                local token = (typedToken and typedToken ~= "") and typedToken or nil
                                local jwt, err, detail = Api.login(token)
                                if jwt then
                                    local stored = true
                                    if token then stored = Api.storeToken(token) end
                                    if stored then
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
