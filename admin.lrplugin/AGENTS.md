# AGENTS.md — admin.lrplugin (Lightroom Classic Lua Plugin)
Module in `admin.lrplugin/` — **separate** from `frontend/`/`backend/` (unaffected by their build/test pipelines): plain Lua in Lightroom Classic (SDK 8.0) against the portal REST API over `LrHttp`. Layout/features/regression harness: [`../features/lightroom-plugin.md`](../features/lightroom-plugin.md), `tests/run.sh` here.

## Scope
Export-menu plugin ("Reisinger Foto Portal"): photographers manage portal galleries from Lightroom; selection + delivery managers both launch via `ManagerCore`.

## Lua Conventions
* Lua 5.1/SDK 8.0: `import 'LrXxx'` (SDK), `require "Xxx"` (local). Modules return function/table; entry modules return `function(mode, baseUrl) ... end`.
* Auth: JWT as `Authorization: Bearer <jwt>` (see `Api.call`). Local (`useLocal` pref, `LrPrefs.prefsForPlugin()`): `http://localhost:4321`; production: `https://portal.reisinger.pictures`.

## Rules
* Code, comments, commit messages English; UI strings German.
* Keep `ManagerCore("<mode>", baseUrl)` as the single entry path for new manager modes.
