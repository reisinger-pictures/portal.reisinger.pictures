# AGENTS.md — admin.lrplugin (Lightroom Classic Lua Plugin)

Module-scoped doc for the Lightroom plugin in `admin.lrplugin/`. This is a **separate module** from `frontend/` and `backend/`: plain Lua running inside Lightroom Classic (SDK 8.0), talking to the portal REST API over `LrHttp`.

## Scope

Export-menu plugin ("Reisinger Foto Portal") that lets photographers manage portal galleries directly from Lightroom. Two export-menu items launch the selection and delivery managers; both go through `ManagerCore`. File layout, features and regression harness: [`features/lightroom-plugin.md`](../features/lightroom-plugin.md).

## Lua Conventions

- Lua 5.1 / Lightroom SDK 8.0: `import 'LrXxx'` for SDK modules, `require "Xxx"` for local modules.
- Modules return a function or a table — entry modules return `function(mode, baseUrl) ... end`.
- Auth is a JWT passed as `Authorization: Bearer <jwt>` (see `Api.call`).
- Local dev points at `http://localhost:4321` when the `useLocal` pref is set (`LrPrefs.prefsForPlugin()`), production at `https://portal.reisinger.pictures`.

## Rules

- Code, comments, and commit messages in English; UI strings in German.
- Keep `ManagerCore("<mode>", baseUrl)` as the single entry path for new manager modes.
- Changes here do not affect `frontend/` or `backend/` build/test pipelines.
