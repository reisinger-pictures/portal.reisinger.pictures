# 28 — E2E-/Test-Image `portal-e2e` (CI)

**Status:** Implementiert (Dockerfile und Rebuild-Workflow vorhanden; der
E2E-Job in `ci.yml` nutzt das Image). Die hier dokumentierte Tag-Referenz
(`portal-e2e:1.65.1`, nie `latest`) ist eine Konfigurationsangabe, kein
Nachweis, dass das veröffentlichte GHCR-Image frisch gebaut oder aktuell
verfügbar ist. Das Alter des Artefakts hinter dem Tag wird maschinell geprüft
(`tests/infrastructure/verify-image-freshness.sh`, INFRA-10); die
Release-/Freshness-Prüfung bleibt unter CR-INF-017/CR-INF-018 offen.

## Problem

Ein direkter Playwright-CI-Lauf lädt Chromium und die zugehörigen
Systemabhängigkeiten erneut herunter. Das ist pro Matrix-Eintrag unnötiger
Overhead, weil die Browser-Version an `@playwright/test` gebunden ist. Das
Test-Image bündelt nur diese Umgebung; Anwendungscode und Abhängigkeiten des
aktuellen Commits werden weiterhin im Job installiert.

## SOLL-Zustand

1. **`deployment/Dockerfile.e2e`** ist ein Derivat von
   `ghcr.io/reisinger-pictures/portal-base:8.6`
   (PHP-8.5-Prod-Runtime inklusive exiftool/ImageMagick/Extensions, Debian
   trixie) und enthält:
   - Composer (Dist-Binary via `COPY --from=composer:2.10.3`)
   - Node.js 26 (offizielles Linux-Binary)
   - die in `frontend/package.json#packageManager` festgelegte pnpm-Version
   - Playwright-Chromium inklusive apt-Abhängigkeiten unter
     `PLAYWRIGHT_BROWSERS_PATH=/ms-playwright`; die Version wird als
     Build-Argument aus der **aufgelösten Lockfile-Version** extrahiert
     (`e2e-image.yml` liest `frontend/pnpm-lock.yaml`, nicht die Range-Untergrenze
     aus dem Manifest — siehe „Versionsbindung — vier Stellen, eine Zahl"). Die
     vier Stellen, die die Zahl tragen, stehen dort.
2. **`.github/workflows/e2e-image.yml`** baut das Image bei Änderungen an
   `deployment/Dockerfile.e2e`, dem Workflow selbst oder
   `frontend/pnpm-lock.yaml` auf `main` sowie wöchentlich und manuell. Es
   publiziert `:latest` und einen versionsgebundenen Tag (`portal-e2e:1.65.1`,
   aus der aufgelösten Lockfile-Version); `ci.yml` pinnt im `container:`-Feld genau
   diesen versionsgebundenen Tag, nie `latest`. Gepinnt wird nicht mehr über
   `@sha256`: ein Digest-Pin friert ein Image auf einen Build ein und brauchte
   für jeden Patch-Release eine manuelle Aktualisierung, sodass ein Base-Image-
   Security-Fix auf dem Tag blieb, während der Job weiter das alte Artefakt
   bootete (siehe `deployment/image-pin-freshness.md`, INFRA-10).
   **Namensraum-Invariante:** `e2e-image.yml` und `base-image.yml` publizieren
   beide über `OWNER: ${{ github.repository_owner }}`, also in den
   **Org-Namespace `ghcr.io/reisinger-pictures/`**. Jeder Konsument
   (`Dockerfile.e2e`, `ci.yml`, `deployment/Dockerfile.backend`, `scripts/`,
   Doku) muss denselben Namespace nennen; ein Verweis auf einen persönlichen
   `ghcr.io`-Namespace stillt den Rebuild aus, weil dort kein neues Image
   ankommt.
   **Rebuild-Reihenfolge:** Da `Dockerfile.e2e` per `FROM` auf den
   `portal-base:8.6`-Tag zeigt, baut jeder `portal-e2e`-Lauf gegen das
   Artefakt, das dieser Tag *zu diesem Zeitpunkt* auflöst. Soll das neue
   `portal-e2e`-Artefakt einen neuen `portal-base` enthalten, muss
   `base-image.yml` **vorher** laufen; ein Build gegen ein veraltetes
   `portal-base`-Artefakt erbt dessen Layer und ist damit kein gültiger
   Rebuild — ein neuer `portal-e2e`-Stand ist erst nach dem nächsten Lauf von
   `e2e-image.yml` gültig. Das ist seit dem Wechsel auf Tags nicht mehr am
   Pin-Wert ablesbar: `verify-image-freshness.sh` misst nur das `created` des
   publizierten `portal-e2e`-Artefakts, nicht dessen geerbte Base. Die
   Reihenfolge bleibt Betreiber-Verantwortung. `workflow_dispatch` baut gegen
   den committeten Stand des Refs, nicht gegen den Working Tree.
3. Der **`e2e`-Job in `ci.yml`** läuft im Test-Image
   (`ghcr.io/reisinger-pictures/portal-e2e:1.65.1`, der in `ci.yml` gepinnte
   versionsgebundene Tag):
   - `composer install` → `php artisan key:generate` →
     `php artisan migrate --force` → `php artisan db:seed --force` →
     `php artisan db:seed --class=E2ELocationSeeder --force` →
     `scout:flush`/`scout:sync-index-settings`/`scout:import` für `Location` →
     `php artisan serve --host=127.0.0.1 --port=8000 --no-reload`.
     Direkt nach dem Checkout wartet der Job mit
     `scripts/wait-for-meilisearch.sh` gegen
     `http://meilisearch:7700/health` auf den Service; der Check ist auf 60
     Sekunden begrenzt und liegt vor jeder Scout-Indexmutation. Dasselbe
     gemeinsame, begrenzte Script verwendet `scripts/e2e-up.sh` für den lokalen
     Compose-Service auf Port 7701. Die Location-Fixture ist versioniert,
     netzwerkfrei und ein expliziter
     Test-Setup-Schritt; `DatabaseSeeder` und der Produktionsstart importieren
     keine GeoNames-Daten. Der wöchentliche, gelockte Produktionsimport bleibt
     davon unabhängig.
   - PostgreSQL-Datenbank und Such-/Maildienste werden im Container-Modus über
     ihre Service-Namen erreicht (`postgres`, `meilisearch`, `mailpit`); die
     `.env`-Overrides werden nur im E2E-Job vorgenommen. `backend/.env.ci`
     bleibt für den separaten Backend-/PHPUnit-Job unverändert.
   - Auch der Backend-/PHPUnit-Job ruft nach dem Checkout dasselbe
     `scripts/wait-for-meilisearch.sh` gegen den auf Port 7701 geöffneten
     Service auf. Dadurch beginnen die Live-Scout-Tests nicht vor verfügbarer
     Search-Engine und nutzen denselben begrenzten 60-Sekunden-Contract.
   - `MAILPIT_API_URL=http://mailpit:8025/api/v1` wird als Job-Env gesetzt;
     lokale E2E-Läufe verwenden den Default `localhost:8025` aus
     `scripts/e2e-up.sh`.
   - `npx playwright install chromium` bleibt ein No-Op-Fallback für eine
     kurzzeitige Versionabweichung zwischen Playwright-Lockfile und Image. Es
     wird nicht mit `--with-deps` aufgerufen, weil die Systemabhängigkeiten im
     Image gebacken sind. **Dauerhaft** ist die Abweichung ausgeschlossen:
     `verify-playwright-version.sh` bricht rot, sobald Pin, `ARG`-Default und
     Lockfile auseinanderlaufen — der Fallback darf nur die kurze Lücke
     schließen, die ein bewusst nachgezogener Pin eröffnet, nicht einen stillen
     Dauerzustand tragen.

## Versionsbindung — vier Stellen, eine Zahl

Die Playwright-Version steht an **vier** Stellen in Code und CI, nicht an drei.
Nur wenn alle vier dieselbe Zahl nennen, fährt der Runner denselben Browser, den
das Image eingebacken hat:

| Stelle | Rolle |
|---|---|
| `frontend/pnpm-lock.yaml`, `importers → devDependencies."@playwright/test"` | die **aufgelöste** Version (`1.65.1`) — die Quelle |
| `frontend/package.json`, `devDependencies."@playwright/test"` | die **Range** (`^1.65.1`) — die Deklaration, kein Pin |
| `deployment/Dockerfile.e2e`, `ARG PLAYWRIGHT_VERSION=1.65.1` | Default für **lokale** Builds; CI überschreibt ihn per `build-args` |
| `.github/workflows/ci.yml`, `container.image` | der **Konsument** — der Teil, den man vergisst |

**Die Regel, die den Wert bestimmt (Stand 2026-10-21):** die aufgelöste
Lockfile-Version ist die Quelle. Der Image-Workflow liest sie aus dem Lockfile,
nicht die Untergrenze der Range aus dem Manifest:

```bash
grep -A2 -E "^[[:space:]]+'@playwright/test':[[:space:]]*$" frontend/pnpm-lock.yaml \
  | sed -n 's/^[[:space:]]*version:[[:space:]]*\([0-9][0-9.]*\).*/\1/p' | head -n1
# 1.65.1
```

**Warum die Range-Untergrenze die falsche Quelle war.** Dependabot (npm,
`/frontend`, **täglich**, `minor-and-patch` gruppiert) aktualisiert bei einer
Version **innerhalb** der deklarierten Range **nur das Lockfile** — belegt: von
sechs offenen Dependabot-Branches für `/frontend` änderten vier ausschließlich
`frontend/pnpm-lock.yaml`. Ein solcher Bump trifft `frontend/pnpm-lock.yaml` in
`paths` → der Rebuild läuft, extrahierte aber wieder die Range-Untergrenze und
backte **denselben** Browser unter **demselben** Tag neu ein. Der E2E-Lauf blieb
grün, weil `ci.yml:661-668` („Verify Playwright browsers (fallback install)") die
abweichende Browserversion pro Lauf nachlädt — **damit war die Zusage des
Test-Images still aufgehoben** („kein Browser-Download pro Run",
`deployment/Dockerfile.e2e:12-16`), ohne dass irgendwo ein Fehler erschien. Der
Versionssprung ist real: Chromium 1234 gehört zu Playwright 1.62.1, 1248 zu
1.64.1 (gemessen mit `npx --yes playwright@<version> install --dry-run chromium`).

**Die vier Stellen sind heute gekoppelt, aber nur drei davon sind abgeleitet.**
Der Image-Workflow leitet Build-Argument und publizierten Tag aus dem Lockfile
ab. Der `ARG`-Default im Dockerfile und der `container.image`-Pin in `ci.yml`
sind **Literale** — GitHub löst `container.image` auf, **bevor** die Schritte
laufen, eine Ableitung im Job wäre unmöglich. Sie stehen deshalb **unter
Vertrag**, nicht unter Ableitung: `tests/infrastructure/verify-playwright-version.sh`
prüft fail-closed, dass

- das Lockfile überhaupt eine auflösbare `@playwright/test`-Version trägt,
- die aufgelöste Version **innerhalb** der deklarierten Range liegt,
- der Image-Workflow die Version aus dem **Lockfile** (nicht aus dem Manifest)
  zieht,
- der `container.image`-Pin in `ci.yml` und der `ARG`-Default im Dockerfile
  dieselbe Zahl nennen wie das Lockfile.

Der Pin ist damit **Handarbeit mit Wächter**: ein Lockfile-only-Bump lässt den
Workflow das Image mit der neuen Browserversion unter dem **neuen** Tag
publizieren, und der Vertrag bricht **rot**, bis der Pin in `ci.yml` (und der
`ARG`-Default im Dockerfile) nachgezogen ist. Das ist die gewollte Reihenfolge:
der Bump der Browserversion soll eine **bewusste** Handlung sein, kein
stiller Nebeneffekt eines Dependabot-Branches.

`tests/infrastructure/verify-image-freshness.sh` liest den konsumierten
`portal-e2e`-Tag **ausschließlich aus `ci.yml`** (`resolve_pin`, fail-closed):
bleibt der Pin zurück, prüft der Frische-Gate ein altes Artefakt, während der
E2E-Job einen fremden Browser bootet.

### Warum diese Version: Named Locks

`lock:` existiert ab `@playwright/test >= 1.63.0` (Skill `playwright-parallel`);
Voraussetzung ist `fullyParallel: true` (in `frontend/playwright.config.ts`
gesetzt). Der Bump ist deshalb **Voraussetzung, nicht Kosmetik**: auf `1.62.1`
wird ein deklariertes `lock:` **still ignoriert** — kein Fehler, kein Hinweis,
die betroffenen Tests laufen weiter gleichzeitig. Ein Lock, das nichts tut, sieht
aus wie eine Konfiguration und ist keine; die Fehlerklasse ist „deklariert und
unwirksam", nicht „unbekannte Option".

## Aktuelle Shard-Strategie

`strategy.matrix.include` in `ci.yml` enthält aktuell (Stand 2026-12-11)
**zweiundzwanzig** Einträge: je vier prefix-basierte Gruppen für Desktop und Mobile
(die EA/Public-Gruppen zusätzlich per `--shard=1/4|2/4|3/4|4/4` innerhalb der
Gruppe geteilt, die übrigen per `--shard=1/2|2/2`), einen
dedizierten seriellen Eintrag und einen eigenen Eintrag `EA (Monatszustand)`
für die Specs mit irreversiblem Monatszustand (#432) — Details und Union-Messung
in `features/e2e-test-strategy.md`. `--shard=x/3` wurde durch stabile
Dateigruppen ersetzt (Issue #103); Playwright teilte nach Dateireihenfolge,
nicht nach Laufzeit.

| Matrix-Eintrag | Projekt | Auswahl (zusätzlich zum gemeinsamen `--grep-invert` der isolierten Suites) | Workers | Tests |
|---|---|---|---:|---:|
| Desktop/Mobile (EA/Public) | je ein Projekt, `--shard=1/4\|2/4\|3/4\|4/4` | `--grep "admin/ea/\|guest/\|brand/\|selection/"`, invertiert zusätzlich die neun Monatszustand-Specs | 2 | 167 je Projekt |
| Desktop/Mobile (Admin) | je ein Projekt, `--shard=1/2\|2/2` | `--grep "admin/"`, `--grep-invert "admin/ea/"` plus die vier seriellen Suiten | 2 | 119 je Projekt |
| Desktop/Mobile (Client) | je ein Projekt, `--shard=1/2\|2/2` | `--grep "client/"`, invertiert die vier seriellen Suiten | 1 | 41 je Projekt |
| Desktop/Mobile (Photographer/Workspace) | je ein Projekt, `--shard=1/2\|2/2` | `--grep-invert "admin/\|client/\|guest/\|brand/\|selection/"` plus die vier seriellen Suiten | 2 | 93 je Projekt |
| serial (isolated suites) | beide Projekte | `--grep "brand-settings\|billing-details\|ea-booking-kinds\|ea-signature-batch"`, ohne `--project` | 1 | 20 |
| EA (Monatszustand) | beide Projekte | `--grep` der neun Monatszustand-Specs (Monat schließen/signieren, Seriennummern), ohne `--project` | 2 | 38 |

Alle Gruppen invertieren die vier seriellen Suiten; die EA/Public-Einträge
invertieren zusätzlich die neun Monatszustand-Specs, die Admin-Einträge
zusätzlich `admin/ea/`.
`ea-booking-kinds` läuft jetzt im seriellen Eintrag: es schreibt die
brandweite Artenliste als Ganzes und überspringt Mobile bereits selbst.
`ea-signature-batch` läuft mit ihm im seriellen Eintrag: es signiert
brandweit alle vollständigen Monate seines Buchungsjahres (2026, weil #404
Zukunftsjahre sperrt) — in der EA/Public-Datenbank würde das die Monate der
daneben laufenden Specs sperren; in der seriellen Datenbank schreibt keine
andere EA-Buchungsspec.

Messgrundlage ist der CI-Run `46183016669` (2026-11-28): Desktop
6m55s / 8m59s / 5m49s, Mobile 5m30s / 8m04s / 5m59s, serial 4m13s. Die alten
2/3-Shards liefen mit `--workers=1` und waren 39 % langsamer als der Median.
Die neue Aufteilung schätzt 3,0 / 5,5 / 4,2 / 5,2 min (Desktop) bei
--workers=2, ausgenommen `client/` mit bewusst `--workers=1`
(Checkout-/Quota-Flakes unter Parallelisierung, Commit `92221256`).
Der Viertel-Split der EA/Public-Gruppen (#460, 2026-12-11) partitioniert
dieselbe Dateiliste nur feiner nach; gemessen im CI-Run `48895620574`
(2026-12-11, Head `6763eb584`, Job-Wandzeiten inkl. Setup): Desktop
3m52s / 4m21s / 3m58s / 4m10s, Mobile 4m48s / 4m52s / 3m44s / 2m50s —
alle unter dem 5-Minuten-Ziel je Shard. Der
25-Minuten-Global-Budget (`1500000` ms) bleibt unverändert. Nach einer
Matrix-Änderung müssen Entry-Dauern gemessen und Matrix, Image-Doku und
E2E-Strategie gemeinsam aktualisiert werden.

## Invarianten (nicht regredieren)

- **Nur die Umgebung einbacken** — niemals App-Code, `node_modules/` oder
  `vendor/`. Tests laufen gegen den aktuellen Commit; Dependencies werden pro
  Commit installiert.
- Die Browser-Version muss zu `@playwright/test` passen. Die vier Stellen, die
  die Zahl tragen, und die Regel für die Range-Untergrenze stehen unter
  „Versionsbindung — vier Stellen, eine Zahl". Der
  `frontend/pnpm-lock.yaml`-Trigger in `e2e-image.yml` erzwingt den
  Image-Rebuild bei Dependabot-Bumps.
- Im Container-Modus werden Daten-Dienste über Service-Namen erreicht; die
  `127.0.0.1`-Umleitungen und Env-Overrides gehören nur zum separaten
  PHPUnit-Job bzw. zum lokalen Setup.
- **Sicherheitsgrenze:** CI verwendet den Playwright-List-Reporter und lädt
  weder HTML-Reports noch `test-results`, Traces, Screenshots oder Videos hoch.
  Solche Dateien können Storage-State, Cookies, Request-Daten oder PII
  enthalten; lokale Reports bleiben auf dem Entwicklerrechner.

## Fallback (nur falls Container-Modus-Probleme auftreten)

Für eine kontrollierte Rückkehr auf einen Runner-Host kann der E2E-Job
alternative Host-Semantik und den im Image enthaltenen Browser-cache nutzen:

```bash
PORTAL_E2E_IMAGE='ghcr.io/reisinger-pictures/portal-e2e:1.65.1'  # Tag aus ci.yml `container.image`
docker create --name pw-cache "$PORTAL_E2E_IMAGE"
docker cp pw-cache:/ms-playwright "$HOME/ms-playwright"
docker rm pw-cache
echo "PLAYWRIGHT_BROWSERS_PATH=$HOME/ms-playwright" >> "$GITHUB_ENV"
```

Ein solcher Fallback ist eine Betriebs-/Workflow-Änderung und muss vor dem
Einsatz als solche verifiziert werden; er darf die im Image gebackene
Umgebung oder die aktuelle Matrix nicht stillschweigend verändern.

## Owner Decisions

### D-23: Documentation-only CI filtering

Documentation-only changes may skip the full CI pipeline: keep `paths` with `'**'` as the sole positive pattern, retain the re-inclusions for `features/infrastructure/**`, `features/ai/**`, `features/security/**` and `features/e2e-test-strategy.md` plus Dependabot manifest/lockfile coverage, and never replace the filter with a blanket Markdown ignore. See [CI workflow](../../.github/workflows/ci.yml).

### D-33: One CI run per head SHA and Dependabot CI secrets

**Retired 2026-11-17** for its Stripe half (D-63 removed the test-mode values); the surviving secret half stays in force: any future secret belongs in Dependabot secrets as well as in Actions secrets and is visible to checked-out PR code. **One CI run per head SHA in the normal case** (extended 2026-12-26): for all same-repo PRs — Dependabot included — the branch push run is authoritative (`CI gate (push)`), and all worker jobs plus `ci-gate` of the `pull_request` run are skipped **only** when `resolve-ci-scope` succeeded and explicitly returned `run_jobs=false` for that exact head SHA (`resolve-ci-scope` itself still runs as the lightweight resolver; a resolver failure, cancellation or missing output therefore fails closed and runs the PR-side matrix). `resolve-ci-scope` short-circuits fork PRs (head repository `full_name != github.repository`, holding even when this repository itself is a fork) to `run_jobs=true` without an API call; for same-repo PRs it makes up to 12 API queries with 5 s sleeps between them (55 s of sleep plus API latency, no wall-clock deadline) to avoid a `synchronize` event racing ahead of push-run visibility. If no push run is visible after that bounded window, on an API error, or in the path-filter gap where a docs-only follow-up push skipped `on.push.paths` while the cumulative PR diff still matches `on.pull_request.paths`, it **fails closed** (`run_jobs=true`) and the PR-side matrix runs (`CI gate (pull_request)`). That bounded timeout is an explicitly accepted race: an authoritative push run that is still not visible after 55 s can overlap with the PR-side matrix, but no head SHA is ever left without CI. `main` has no required status checks (D-3), so skipping the PR-side aggregate cannot strand a PR; `automerge.yml` and `rebuild-on-base.yml` wait on `CI gate (push)`. See [CI workflow](../../.github/workflows/ci.yml).

### D-34: CI evidence for auto-merged Dependabot heads

For an auto-merged Dependabot commit, accept the green Dependabot-branch push run only when its tree matches the merged `main` tree; a manually pushed head still requires green CI for that exact head.
