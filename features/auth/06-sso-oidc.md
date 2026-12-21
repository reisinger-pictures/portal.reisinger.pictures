---
domain: auth
topic: sso-oidc
status: active
---

# SSO über Authentik (OIDC)

## 1. Zweck und Abgrenzung

OIDC-Login über Authentik ist der **einzige interaktive Login** der
Web-Oberfläche; der frühere Passwort-Login (inkl. Registrierung, Passwort-Reset
und „Passwort vergessen“) wurde vollständig entfernt. Passwortlose Einmal-Links
(Aktivierungs-Magic-Link, Invites, Modell-Zugang) bleiben bestehen und öffnen
weiterhin Sitzungen ohne Passwort. Authentifizierung ist zentral (IdP liefert
Identität), Autorisierung bleibt lokal: Rollen, Brands, Mandanten und
Galerie-Rechte kommen weiterhin aus der Portal-Datenbank, nie aus einem
IdP-Claim (D-78).

Nicht-Ziele: kein Gate vor kundenöffentlichen Routen, keine Rollenverwaltung im
IdP, kein Umbau des Invite-/Gast-Flows.

SSO identifiziert die Person; die Browser-Session autorisiert den Request. Ihr
Cookie-, TTL-, Rotations- und Revoke-Vertrag steht in
[Roles & Access Management §8](01-roles-and-access.md). Das ID-Token ist ein
echtes JWT, aber nie das Session-Credential.

## 2. Flags und Rollback

Zwei Schalter:

| Schalter | Ort | Wirkung |
|---|---|---|
| `OIDC_ENABLED` | `config/services.php` → `services.oidc.enabled` | Deployment-weiter Hauptschalter, standardmäßig aus |
| `features.sso_oidc` | `config/brands.php`, per Brand auch als `brand_config.features.sso_oidc` in `settings` überschreibbar | Brand-Schalter, standardmäßig an (`SSO_OIDC_ENABLED`) |

Ein Login wird nur angeboten, wenn **beide** an sind. SSO gilt für Staff **und**
Kunden auf derselben technischen Basis (Owner-Entscheidung 2026-12-18): Die
Rolle entscheidet weiterhin lokal, SSO identifiziert nur die Person. Anonyme
Zugänge (Galerie-Links, Invites, Kontaktbögen, Vertragslinks) brauchen keinen
Login und bleiben unverändert öffentlich. Die FTP-/SFTPGo-Anmeldung der Kameras
ist ein davon unabhängiger Gerätekanal und wird von SSO nicht berührt.

Rollback ist `features.sso_oidc=false` (Brand-Schalter): bestehende
Browser-Sessions (`rp_session`) bleiben gültig, `external_identities` bleibt
liegen (additive Migration, kein Datenverlust). `OIDC_ENABLED=false` ist in
Produktion kein startbarer Zustand mehr: `deployment/validate-production-env.sh`
verlangt `OIDC_ENABLED=true` samt Issuer, Client und Redirect-URI, weil SSO der
einzige Web-Login ist. Eine Abschaltung wäre damit eine bewusste Code-/Deploy-
Änderung, kein Runtime-Schalter. Da es keinen Passwort-Login gibt, ist bei
abgeschaltetem SSO nur noch ein bestehender Magic Link oder eine noch gültige
Sitzung ein Einstieg – die Abschaltung ist deshalb eine bewusste
Betriebsentscheidung, kein stiller Fallback.

## 3. Ablauf

1. `GET /api/auth/oidc/redirect` erzeugt serverseitig `state`, `nonce` und
   PKCE-Verifier, legt sie mit Ablaufzeit im Cache ab und setzt eine
   kurzlebige httpOnly-Transaktions-Cookie `rp_oidc_tx` (SameSite=Lax). Die
   Antwort ist ein Redirect zum Authorization-Endpoint mit
   `code_challenge_method=S256`.
2. Nach dem Login beim IdP kommt `GET /api/auth/oidc/callback?code&state`.
   Der Callback liest die Cookie, konsumiert die Transaktion **einmalig**
   (Replay ist damit ungültig), prüft `state` und Brand-Kontext, tauscht den
   Code per PKCE-Verifier gegen Tokens und validiert das ID-Token.
3. Bei Erfolg wird dieselbe Browser-Session wie beim Aktivierungs-Magic-Link
   geöffnet (`rp_session`, Produktion `__Host-rp_session`; eine bereits
   vorhandene Session wird zuvor widerrufen) und der Browser zur
   Frontend-URL der Brand geleitet. Bei Fehler: Redirect auf
   `/?sso_error=<code>` mit festen Codes; IdP-Text wird nie reflektiert.

ID-Token-Prüfung (lokal, fail-closed): RS256-Signatur gegen JWKS, `iss` exakt
gegen `OIDC_ISSUER`, `aud` enthält `OIDC_CLIENT_ID` (bei mehreren Audiences
zusätzlich `azp`), `exp`/`nbf`/`iat` mit konfigurierbarer Toleranz, `nonce`
exakt. Andere Algorithmen (auch `none`) werden abgelehnt. Discovery- und
JWKS-Dokument werden kurz gecacht; `iss` der Discovery muss zu `OIDC_ISSUER`
passen.

## 4. Verknüpfung und neue Nutzer

Identität ist das Paar `(issuer, subject)` in `external_identities`,
**niemals** die E-Mail-Adresse. Reihenfolge im Callback:

1. Bestehende Verknüpfung gewinnt → lokaler Account.
2. Ist der Browser bereits angemeldet, wird die Identität **explizit** an
   diesen Account verknüpft.
3. Existiert bereits ein lokaler Account mit derselben E-Mail und bestätigt
   der IdP die E-Mail als verifiziert (`email_verified`), wird die Identität an
   diesen Account verknüpft (Owner-Entscheidung 2026-12-21, Logzeile
   `auth.oidc_identity_linked`). Marken- und Reserviert-Prüfungen laufen
   **vor** der Verknüpfung. Ohne verifizierte E-Mail wird abgelehnt
   (`email_unverified`); `account_exists` bleibt nur für Wettläufe zweier
   gleichzeitiger Callbacks.
4. Unbekannte Identität mit verifizierter E-Mail (`email_verified`) und ohne
   lokalen Account: Es wird ein passwortloser, **pending** Account angelegt
   (derselbe Ausgangszustand wie bei einem per Admin angelegten Account) und
   verknüpft. Eine
   unverifizierte oder fehlende E-Mail wird abgelehnt (`email_unverified`).

Der IdP vergibt dabei keine Rolle. Ein neuer SSO-Account hat keine Rollen und
keine Galerie-Zuordnung, bis ein Admin sie vergibt oder eine Einladung greift.

Nach der Verknüpfung laufen dieselben Portal-Prüfungen wie beim Magic Link:
reservierter Null-Brand-Actor wird abgelehnt, fremde Brand → 403 ohne Tokens;
ein Cross-Brand-Super-Admin (Brand `null`) passiert.

## 5. Super-Admin

Super-Admin bleibt eine lokale DB-Rolle (`user_roles`); kein IdP-Gruppen- oder
E-Mail-Claim kann sie erzeugen. Owner-Entscheidung 2026-12-18: **kein
Break-Glass-Passwort** unter SSO.

- `php artisan admin:grant-super-admin <E-Mail>` vergibt die Rolle an einen
  **bestehenden** Account, idempotent und mit Audit-Logzeile. Es legt keinen
  Account an und ist kein Automatismus.
- Es gibt keinen Passwort-Login mehr, auch nicht als Break-Glass für
  Super-Admins; die Rolle schützt nichts vor dem IdP-Ausfall.
- Konsequenz: Ist der IdP nicht erreichbar, kommt der Admin nicht über das
  Portal herein. Wiederherstellung ist dann eine Server-Aktion, keine
  Hintertür im Login: `php artisan admin:unlink-oidc <E-Mail>` entfernt die
  SSO-Verknüpfung (optional auf einen Issuer begrenzt, bestätigungspflichtig
  oder `--force`, auditiert) und `php artisan admin:grant-super-admin
  <E-Mail>` vergibt die Rolle; Konto, Rollen und Sessions bleiben beim Unlink
  erhalten.
- Bestehende Sitzungen überleben den IdP-Ausfall: der IdP wird nur beim Login
  kontaktiert (Discovery/JWKS/Code-Tausch), nie pro Request. Ein
  fehlgeschlagener Login landet auf `/?sso_error=<code>` mit einer festen
  deutschen Meldung; bei nicht erreichbarem IdP (`discovery_failed`,
  `token_exchange_failed`) nennt sie ausdrücklich den nicht erreichbaren
  Identity-Provider.
- Erstanmeldung eines bereits angelegten Accounts (Bootstrap-Admin): Der
  Callback verknüpft einen bestehenden lokalen Account bei verifizierter
  IdP-E-Mail automatisch (§4 Nr. 3). Danach nur noch
  `php artisan admin:grant-super-admin <E-Mail>` ausführen; der IdP selbst
  kann keine Rolle vergeben.

Die Übernahme von Authentik-Gruppen/Claims als Rollen ist abgelehnt (D-78).

## 6. API

| Methode | Pfad | Zweck |
|---|---|---|
| GET | `/api/auth/oidc/redirect` | Start des Logins, setzt die Transaktions-Cookie |
| GET | `/api/auth/oidc/callback` | Code-Tausch, Token-Prüfung, Session-Ausgabe |

Beide liegen im öffentlichen Auth-Block und außerhalb der `auth:api`-Gruppen;
sie sind reine GET-Navigationen und daher nicht Teil der Mutations-CSRF-Grenze
(State/Nonce/PKCE und die Einmal-Transaktion sind die Schutzmaßnahmen).

Der passwordlose Aktivierungs-Magic-Link (`GET /api/auth/magic/validate`,
dann `POST /api/auth/magic/consume`) ist kein OIDC-Endpunkt, sondern der
zweite verbliebene Login-Weg; der konsumierende POST liegt in der
Mutations-CSRF-Grenze und ist in
[Magic Links §4/§5](02-magic-links.md) beschrieben.

## 7. Datenmodell (V109)

`external_identities`: `id` (bigint), `user_id` (UUID-FK `users`, cascade),
`issuer` (string 255), `subject` (string 255), `linked_at` (nullable timestamp),
`created_at`/`updated_at`, UNIQUE `(issuer, subject)`, Index `(user_id)`.

Kein Backfill: kein Bestandsaccount hat eine externe Identität, und eine aus
der E-Mail erfundene wäre genau das verbotene Auto-Linking. `down()` ist leer
(deployte Migrationen werden nicht zurückgerollt); Reversibilität leistet das
Flag.

## 8. Konfiguration

```
OIDC_ENABLED=false
OIDC_ISSUER=https://auth.reisinger.pictures/application/o/portal/
OIDC_CLIENT_ID=
OIDC_CLIENT_SECRET=
OIDC_REDIRECT_URI=https://portal.reisinger.pictures/api/auth/oidc/callback
OIDC_SCOPES="openid profile email"
OIDC_HTTP_TIMEOUT=10
OIDC_TRANSACTION_TTL=600
OIDC_CLOCK_LEEWAY=60
SSO_OIDC_ENABLED=true
```

Secrets stehen ausschließlich in der Environment, nie im Repository. Der
Issuer ist die exakte Authentik-Application-URL inklusive Pfad; der Slug
`portal` ist entschieden (Owner 2026-12-18).

## 9. Admin-Host-Gate

Owner-Entscheidung 2026-12-18: **kein separates Admin-Host-Gate.** Authentik
übernimmt die Anmeldung für Kunden und Admins gleichermaßen; ein
Caddy-`forward_auth`-Gate wäre eine zweite Authentifizierungsschicht davor und
würde zudem anonyme Zugänge gefährden. Kundenrouten (`/galleries/*`,
`/invite/*`, `/org-invite/*`, `/model-*`, `/kontaktbogen/*`, `/contracts/*`)
bleiben ohne Login erreichbar, MCP-Clients nutzen weiter ihr eigenes
opakes Token.

## 10. Lokale Entwicklung

Für einen vollständigen Logintest lokal muss der Callback beim lokalen
Backend landen – ein Vite-Proxy auf die Produktions-API kann das nicht, weil
der OIDC-Callback dort läuft und nach `FRONTEND_URL` zurückleitet.

1. **Lokales Authentik** aus `~/dev/identity` (`compose.yaml`). Beim ersten
   Start `./scripts/bootstrap-env.sh`, danach
   `docker compose up -d`. Für einen bootstrapped Admin samt API-Token
   zusätzlich `AUTHENTIK_BOOTSTRAP_PASSWORD`, `AUTHENTIK_BOOTSTRAP_TOKEN` und
   `AUTHENTIK_BOOTSTRAP_EMAIL` setzen und `AUTHENTIK_WEB__BASE_URL`
   (z. B. `http://localhost:9000`) mitgeben – ohne Base-URL startet der
   Server-Worker nicht. Der Default-Flow hat keine MFA-Stage; eine
   Zwei-Faktor-Abfrage erscheint nur für bereits registrierte Geräte.
2. **Provider/Application** (API `http://localhost:9000/api/v3` mit dem
   Bootstrap-Token): OAuth2/OpenID-Provider mit
   `redirect_uris=[http://localhost:8000/api/auth/oidc/callback]`,
   `grant_types=["authorization_code","refresh_token"]`,
   `sub_mode=hashed_user_id`, den Scope-Mappings `openid`, `profile`,
   `email`; Application-Slug `portal-local`. Lokal darf das E-Mail-Mapping
   `email_verified: True` liefern. In Produktion bleibt es `False`: eine
   unverifizierte Identität wird mit `email_unverified` abgelehnt, und die
   Verknüpfung mit einem bestehenden Konto setzt ohnehin eine bereits
   angemeldete Sitzung voraus (Abschnitt 4), z. B. über einen Magic Link.
   Ein Testnutzer im lokalen Authentik genügt.
3. **Backend lokal** (PostgreSQL, nicht SQLite – V103 ist PostgreSQL-only):
   `OIDC_ENABLED=true`,
   `OIDC_ISSUER=http://localhost:9000/application/o/portal-local/`,
   `OIDC_CLIENT_ID`/`OIDC_CLIENT_SECRET` aus dem Provider,
   `OIDC_REDIRECT_URI=http://localhost:8000/api/auth/oidc/callback`,
   `FRONTEND_URL=http://localhost:4321`. Das Brand-Flag
   `SSO_OIDC_ENABLED` (Default `true`) muss ebenfalls aktiv sein – eine
   DB-Override kann es abschalten; `GET /api/settings/brand-config` muss
   `features.sso_oidc: true` liefern (der Client cached das bis zu 5 Minuten).
4. **Frontend** mit `VITE_API_PROXY=http://localhost:8000` starten.

## 11. Offene Entscheidungen (Issue #479)

Entschieden 2026-12-18: Issuer-Slug `portal`, SSO für Kunden und Staff,
kein Break-Glass-Passwort, kein Admin-Host-Gate, MFA in Authentik und
Logout nur lokal.

Kunden-SSO (Owner, 2026-12-21): Jeder Kunde meldet sich über SSO an;
`features.sso_oidc` ist in Produktion aktiv. Es gibt derzeit nur einen
Account, also keine Altdaten zu migrieren. Der Magic-Link bleibt
ausschließlich der Konto-Aktivierung vorbehalten, nicht dem Login.

Verknüpfungs-Policy (Owner, 2026-12-21): Ein bestehender lokaler Account wird
bei verifizierter IdP-E-Mail automatisch mit der SSO-Identität verknüpft –
der Fall soll in Produktion nicht auftreten, aber Kunden mit vorab angelegtem
Konto dürfen nicht ausgesperrt sein (§4 Nr. 3).

Stand 2026-12-21 (Produktions-Authentik, Admin-UI):

- **Passkey-RP-ID bestätigt.** Die WebAuthn-Stage hat kein RP-ID-Feld; die
  RP-ID folgt dem Request-Origin. Der registrierte Passkey heißt
  `auth.reisinger.pictures`; ein älteres `auth.all-the.rest` aus der Zeit vor
  der Domain-Entscheidung bleibt daneben bestehen.
- **MFA-Policy konfiguriert.** Die Stage `default-authentication-mfa-validation`
  fordert Benutzer ohne Authenticator jetzt auf, einen einzurichten
  (`notConfiguredAction=configure` statt `skip`, Konfigurations-Stages TOTP +
  WebAuthn). Vorhandene Geräte (TOTP, Passkeys, Static Token) validieren
  weiterhin; der einzige menschliche Account hat MFA, und der
  Outpost-Service-Account meldet sich nicht interaktiv an.
- **Ausfall-Übung durchgeführt (Freigabe des Owners):** Das
  Authentik-Frontend wurde für wenige Sekunden gestoppt. Während des Ausfalls
  blieben die Seite erreichbar und laufende Sitzungen gültig (`/api/auth/me`
  200 mit einer bestehenden Session); ein neuer Login landete auf
  `/?sso_error=discovery_failed`. Nach dem Neustart leitete der Login wieder
  zum IdP. `admin:unlink-oidc` wurde zusätzlich gegen eine unbekannte E-Mail
  geprüft (Abbruch ohne Änderung); die Drill-Session wurde danach widerrufen.

## 12. Tests

- `backend/tests/Feature/Auth/OidcAuthTest.php` (Fake-IdP: RSA-Schlüssel +
  `Http::fake`, kein echter Authentik nötig): PKCE/State/Nonce, Happy Path mit
  normalen Session-Cookies, Reuse, kein E-Mail-Auto-Link, explizites Linking,
  Brand-Mismatch, unverifizierte E-Mail, Replay, falsche Nonce/Issuer/Audience,
  Ablauf, falsche Signatur, Feature-Flags, IdP-Fehlertext nicht reflektiert,
  Super-Admin bleibt lokal, SSO-Pflicht für verknüpfte Super-Admins (und nur
  für diese).
- `backend/tests/Feature/Auth/GrantSuperAdminCommandTest.php`: Vergabe,
  Idempotenz, kein Account-Anlegen.
- `frontend/src/ui/__tests__/SidebarLoginForm.test.tsx`: bei effektiv aktivem
  SSO standardmäßig nur der SSO-Button; **kein Passwortformular und kein
  Passwort-vergessen-Link in irgendeinem Zustand** (auch nicht als Rollback), bei
  deaktiviertem SSO nur der Hinweis „Anmeldung derzeit nicht verfügbar", feste
  Fehlertexte für die Fehlercodes des Callbacks.
