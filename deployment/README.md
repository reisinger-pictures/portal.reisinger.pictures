# Deployment — was zu tun ist

> **Stand: 2026-11-23.** Ziel-Soll-Zustand für `reisinger.pictures`.
> Diese Datei ist die **einzige** Anleitung für den Produktions-Deploy.
>
> Architektur: `features/infrastructure/19-ftp-upload-pipeline.md`
> Offene Deploy-Nachweise: #32 (Kamera-Upload), #34 (Mail-Zustellung); FTP-Pipeline: `features/infrastructure/19-ftp-upload-pipeline.md` §7.11 (offene Punkte); `pure-ftpd`-Gegenprobe: Schritt 6.

---

## Kurzfassung

| Schritt | Wer | Aufwand |
|---|---|---|
| 1. Host-`.env` prüfen | Owner, SSH | 2 Minuten |
| 2. **Firewall: 3 Ports öffnen** | Owner, SSH | **2 Minuten** |
| 3. Backup + Restore-Test | Owner, SSH | 10 Minuten |
| 3a. PostgreSQL-Cutover (einmalig, D-64; nur noch Vorwärtskopie, Host-Gate gemessen und geschlossen) | Owner, SSH | `deployment/migrate-to-postgres.sh`, siehe Abschnitt 3a |
| 4. `deployment/deploy.sh` | Owner | 3 Minuten |
| 5. Kamera testen | Fotograf | 20 Minuten |
| 6. `pure-ftpd` abschalten | Owner, SSH | 1 Minute → **schon geschehen (2026-09-27), nur noch Gegenprobe, siehe Schritt 6** |

Der Stack provisioniert seine Laufzeit-Ordner und -Rechte selbst. Das
Host-Stack-Verzeichnis und die geschützte Host-`.env` sind Voraussetzungen;
siehe Abschnitt 1.

---

## 1. Produktionskonfiguration und Secrets

Portainer ist nicht mehr Teil des Deploy-Wegs. Die Compose-Quelle ist
`deployment/docker-compose.yml`; `deployment/deploy.sh` überträgt ausschließlich
diese Datei nach `/opt/stacks/portal-reisinger-pictures/compose.yaml` und führt
dort `docker compose up -d --wait` aus.
`./deployment/deploy.sh --dry-run` zeigt die SSH-/rsync-Befehle an, ohne eine
Verbindung zum Host aufzubauen.

Die echte Produktionsdatei liegt **nur auf dem Host** unter
`/opt/stacks/portal-reisinger-pictures/.env`, gehört `root:root` und hat Modus
`0600`. Sie enthält die bisher verwendeten Produktionswerte, wird von Hand auf
dem Host gepflegt, gehört in das geschützte Backup und wird vom Deploy-Skript
weder erzeugt noch überschrieben. Fehlt sie, bricht `deployment/deploy.sh` vor
dem rsync mit einer klaren Meldung ab. Das Compose-Projektverzeichnis muss exakt
`portal-reisinger-pictures` heißen, damit der Volume-Namespace erhalten bleibt.

`deployment/production-env.keys` ist die versionierte Inventarliste der von
Compose verwendeten Variablennamen (ohne Werte). Reale Werte — darunter
`APP_KEY`, `JWT_SECRET`, `FILE_ENCRYPTION_KEY`, Datenbank-, Mail-, Mollie- und
SFTPGo-Credentials — gehören ausschließlich in die Host-`.env`, niemals in
Git, diese Dokumentation oder einen lokalen Deploy-Aufruf. Compose lädt die
`.env` automatisch aus dem Stack-Verzeichnis; `env_file` wird nicht verwendet.
Siehe auch das [Portainer-Exit-Runbook](../../strato-vps/docs/plans/portainer-exit.md).

**Ein SFTPGo-Admin-Wertepaar, nicht zwei.** SFTPGo liest die Bootstrap-Namen
`SFTPGO_DEFAULT_ADMIN_*`; gepflegt werden `SFTPGO_ADMIN_USERNAME` und
`SFTPGO_ADMIN_PASSWORD`, die Compose auf Backend und SFTPGo mappt. Fehlen sie,
startet SFTPGo nicht und schreibt `no admins found, try to create the default
one` ins Log — sichtbar, nicht still.

`FTP_UPLOAD_PATH` ist optional und bestimmt den Zielordner, den die Kamera
beschreibt. Compose verwendet `/` als Default. Ein Unterordner muss im UI und
in der Kamera identisch eingetragen sein, sonst schreibt die Kamera in einen
Ordner, den der Import nie liest.

### Zahlungen — Mollie ist der einzige Anbieter

Es gibt **kein Stripe-Konto und kein Stripe-Credential** mehr. Die Host-`.env`
führt weder einen Publishable Key noch ein Secret oder ein Webhook-Secret, und
weder der Deploy-Ablauf noch das Frontend-Bundle kennt einen Stripe-Wert: der
Provider-Key (`MOLLIE_KEY`) ist serverseitig und wird nicht ins Bundle
gebacken. Neue Online-Zahlungen laufen ausschließlich über Mollies gehostete
Checkout-Seite
([D-63](../features/infrastructure/30-mollie-payments.md#d-63-mollie-collects-the-payment-the-portal-issues-the-invoice-and-offers-only-non-bnpl-methods));
es gibt keinen Parallelbetrieb und keinen Rückfall auf einen anderen Anbieter.

> **Retired (Historie, kein Soll-Zustand):** Bis 2026-11-11 lagen hier drei
> Stripe-Werte (`STRIPE_KEY`, `STRIPE_SECRET`, `STRIPE_WEBHOOK_SECRET`) für die
> damalige Kartenzahlung sowie ein Build-Schritt, der den Publishable Key ins
> Frontend-Bundle schrieb. Mit #58 und D-63 entfielen Key, Webhook-Endpunkt,
> Bundle-Schritt und die zugehörigen Verhaltens-Schalter. Belege und
> Herleitung: [`features/security/env-hardening.md`](../features/security/env-hardening.md).

**Ist-Stand (kein Historieneintrag):** Am 2026-11-17 read-only in der
Produktions-DB gemessen: `orders=0`, `users=1`, `mollie_payment_attempts=0` und
alle vier Stripe-Spalten ohne belegte Werte (`stripe_customer_id`,
`stripe_payment_intent_id`, zweimal `stripe_fee_cents`). Es gab also keine
Stripe-Zahlung und keine historischen Stripe-Kennungen. Deshalb hat die in
[AD-2](../features/tech/07-architectural-decisions.md) verzeichnete Migration
die leeren Spalten samt Indizes entfernt; sie wird mit dem nächsten Deploy
wirksam und ist danach per `migrate:status` zu prüfen. Ob
der Mollie-Text in der Datenschutzerklärung genügt, bleibt
[juristischer Manual-Check #2](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/2).
Befehl und Zahlen:
[`features/infrastructure/30-mollie-payments.md`](../features/infrastructure/30-mollie-payments.md).

Die beiden verhaltensrelevanten Checkout-Schalter sind anbieternneutral und
haben einen Default, blockieren den Start also nicht:

| Variable | Default | Bedeutung |
|---|---|---|
| `CHECKOUT_ENABLED` | `true` | Kill-Switch für die Zahlungsanlage; `false` stoppt neue Versuche am Einstieg |
| `CHECKOUT_NEW_ACCOUNT_HOURS` | `24` | Mindestalter eines Portalkontos in Stunden für eine sofortige Online-Zahlung |

### Mollie (Live) — Anbieter für neue Online-Zahlungen

Der Backend-Container liest die Mollie-Werte aus der Host-`.env`
(Contract: `features/infrastructure/30-mollie-payments.md`):

| Variable | Form | Bedeutung |
|---|---|---|
| `MOLLIE_KEY` | `live_…` / `test_…` | serverseitiger API-Key; sein Präfix wählt den Modus |
| `MOLLIE_PAYMENT_METHODS` | z. B. `paybybank,eps,creditcard` | Portal-Allowlist in Anzeigereihenfolge; der erste Eintrag ist der Default |
| `MOLLIE_PAYMENT_METHOD` | z. B. `creditcard` | **deprecated**, nur Fallback wenn `MOLLIE_PAYMENT_METHODS` leer ist |
| `MOLLIE_WEBHOOK_URL` | `https://…/api/webhooks/mollie` | **Pflicht** in jeder Umgebung, muss HTTPS-förmig sein; die Erreichbarkeit prüft Mollie beim Anlegen |
| `MOLLIE_IDEMPOTENCY_WINDOW_MINUTES` | `60` | Fenster, in dem ein hängengebliebenes Create wiederholt werden darf |

Eine leere Liste, ein ungültiger oder ein BNPL-Eintrag (`klarna`, `in3`,
`billie`, `riverty`, `voucher`, `giftcard`) deaktiviert die **gesamte** Liste
und damit die Zahlungsanlage; der Eintrag wird nie stillschweigend entfernt.
Fehlt `MOLLIE_KEY`, ist die Liste leer oder fehlt eine HTTPS-förmige
`MOLLIE_WEBHOOK_URL`, antwortet der Checkout mit **503** und legt weder
Bestellung noch Zahlung an — fail closed, kein Fallback auf einen anderen
Anbieter. Vor der Live-Freigabe sind
Kontofreischaltung, Methode und Gebühren zu entscheiden (Issue #54) und ein
Testmodus-Durchlauf nachzuweisen (Issue #55).

Das Webhook-Ziel muss über HTTPS erreichbar sein; Mollie sendet nur die
Payment-ID, den Status holt das Backend authentifiziert nach. Keine
IP-Allowlist, kein Embedding — der Kunde wird auf die gehostete Seite
weitergeleitet. Deshalb braucht die CSP keine neuen `script`/`frame`/`connect`
Quellen.

Ist `MOLLIE_WEBHOOK_URL` leer, fehlt sie oder ist sie kein HTTPS-Ziel, legt
der Checkout **gar keine Zahlung** an und verbraucht auch keine
Rechnungsnummer: der Wert wird nur auf Vorhandensein und Schema geprüft, ein
fehlender oder reiner HTTP-Wert wird deshalb schon vorher mit **503**
abgewiesen (Log-Grund `webhook_url_missing` bzw. `webhook_url_invalid`). Es
gibt keinen `APP_URL`-Fallback.

Ob die URL tatsächlich erreichbar ist, kann der Checkout nicht prüfen — das
beweist erst Mollie beim Anlegen der Zahlung. Eine formal gültige, aber
veraltete `https://<alter-tunnel>/…`-URL passiert die Vorprüfung; Mollie
antwortet dann mit **422**, es wird ein Versuch angelegt und der Kunde erhält
trotzdem eine **503**. Eine unerreichbare oder veraltete URL ist damit kein
stiller Erfolg, aber auch keine Vorab-Garantie: sie zeigt sich als
Provider-Fehler im Log (`reason: rejected`) und muss am Host korrigiert werden.

Die Regel gilt auch lokal: für Testläufe mit echter Zahlungsanlage ist ein
öffentlicher HTTPS-Tunnel nötig, sonst überspringen sich die drei
Provider-E2E-Specs namentlich.

### FTP-Upload-Events (D-36) — interner Listener und Provisionierung

Der automatische FTP-Import wird von einem SFTPGo-**Filesystem-Event** ausgelöst.
SFTPGo erreicht den HTTP-Endpunkt über den Caddy-Seitendienst `ftp-events` im
Docker-Netzwerk; dieser leitet ausschließlich den Upload-Event-Pfad an den
FastCGI-only-Backend weiter. Alle anderen Pfade antworten mit 404.

Die Caddyfile dieses Seitendienstes liegt **nicht** neben der Compose-Datei:
`sync.sh` lädt `deployment/Caddyfile.ftp-events` als dritten Schritt nach
`/home/webadmin/portal/caddy/Caddyfile.ftp-events` (`--mkpath` legt das
Verzeichnis auf einem frischen Host an), und der Compose-Mount liest **genau
diesen absoluten Pfad**. Ein relatives `./Caddyfile.ftp-events` wäre hier falsch:
das Compose-Projekt liegt unter
`/opt/stacks/portal-reisinger-pictures`; ein relatives Bind-Ziel würde gegen
dieses Verzeichnis aufgelöst. Fehlt dort die Datei, legt Docker Compose ein
**Verzeichnis** an — Caddy startet dann mit einem Verzeichnis als Konfiguration
und läuft in eine Restart-Schleife. Deshalb gilt die Reihenfolge **erst syncen,
dann den Dienst neu laden**: ein Start vor dem ersten Sync würde den Dienst
ohne Caddyfile starten.

Nach einer Änderung der Caddyfile den Dienst über dasselbe Compose-Projekt neu
laden:

```bash
ssh root@reisinger.pictures 'docker compose -f /opt/stacks/portal-reisinger-pictures/compose.yaml restart ftp-events'
```

- Required host-`.env` key: `FTP_EVENT_SECRET`
- Optional host-`.env` key: `FTP_EVENT_URL`

`FTP_EVENT_SECRET` gehört in die Host-`.env`, nie ins Repo (Klasse C1–C4).
`FTP_EVENT_URL` darf leer bleiben; `config/ftp.php` verwendet dann den internen
Listener. Das Secret verlässt damit nicht das Docker-Netz. Sobald SFTPGo auf den
internen Listener umgestellt und ein echter Upload bestätigt ist, wird die
öffentliche Route `/api/internal/*` nicht mehr benötigt.

**Verbindliche Reihenfolge für den Wechsel:**

0. **Vor dem Recreate prüfen, ob `FTP_EVENT_URL` in der Host-`.env`
   explizit gesetzt ist.** Die Production-Policy verlangt inzwischen exakt
   `http://ftp-events:8080/api/internal/ftp/upload-event`; sie läuft beim Start
   des Backend-Containers vor dem Supervisor (`ops:validate-production` im
   `command:` des `backend`-Service). Ein dort noch gesetzter alter öffentlicher
   Wert lässt den Backend-Container nach dem Recreate nicht starten
   (fail-closed, beabsichtigt). Deshalb zuerst prüfen und die Variable leeren
   (dann greift der interne Default) oder auf den internen Wert setzen:

   ```bash
   grep '^FTP_EVENT_URL=' /opt/stacks/portal-reisinger-pictures/.env
   ```

   Ein leerer Wert ist der dokumentierte Default und besteht die Policy.
   `FTP_EVENT_SECRET` muss dagegen gesetzt sein, sonst verweigert der Start
   (siehe unten); prüfe nur dessen Länge, ohne den Wert auszugeben:
   `docker exec portal_backend printenv FTP_EVENT_SECRET | wc -c` — **0** heißt
   nicht gesetzt.

1. `./deployment/deploy.sh` aus dem Repo ausführen. Das überträgt nur die
   versionierte Compose-Datei; die Host-`.env` bleibt unverändert. Compose
   startet damit den Dienst `ftp-events` und übernimmt den internen Default.
2. Einen echten Upload ausführen und nachweisen, dass das Event den Import
   auslöst. Voraussetzung ist eine **Zielgalerie** am Konto
   (`current_ftp_gallery_id`); ohne sie antwortet der Endpunkt bewusst mit `200
   no_target_gallery`, und es wird nichts importiert (D-36-Grenze).
3. Der öffentliche Pfad `/api/internal/*` ist seit 2026-10-25 im Host-Caddy auf
   **404** gesetzt (Konfiguration außerhalb dieses Repositories, `~/dev/caddyfile`);
   der interne Listener ist damit der einzige Weg. Der Nachweis aus Schritt 2
   steht noch aus, deshalb gilt die Kette bis dahin als nicht scharf.

Die Provisionierung der SFTPGo-Aktion und -Regel läuft idempotent bei jedem
Backend-Start im `command:`-Block vor dem Supervisor und schreibt dieselbe Aktion
und Regel erneut; ein manueller Deploy-Schritt ist nicht nötig. Sie arbeitet
fail-closed: fehlt `FTP_EVENT_SECRET`, verweigert der Start mit
`FATAL: FTP_EVENT_SECRET ist nicht gesetzt`, daher muss das Secret **vor dem
Recreate** in der Host-`.env` stehen. Beim Kaltstart kann SFTPGo noch
nicht erreichbar sein; dann beendet sich das Backend, und Docker startet es
erneut, bis die Provisionierung gelingt. Das ist das beabsichtigte fail-closed
Verhalten, kein Hängen.

Der Event-Endpunkt selbst weist ohne Secret jedes Event mit **401** ab
(fail-closed); der Start verweigert in diesem Fall aber schon vorher (Guard).
Gegenprobe nach dem Start: Beide Provisionierungszeilen müssen im Start-Log
erscheinen:

```bash
docker logs portal_backend 2>&1 | grep -E 'Event-Aktion|Event-Regel'
```

> **Historischer Produktionsstatus (Stand der Belege):** Die letzte vollständige
> Live-Verifikation war am 2026-10-22, damals noch mit Portainer: Secret gesetzt,
> Backend-Container neu erzeugt, Aktion und Regel gegen die Admin-API
> zurückgelesen, und der Endpunkt antwortete ohne Secret mit **401**. Am
> 2026-10-25 verschob eine manuelle Provisionierung die gespeicherte Aktion auf
> `http://ftp-events:8080/api/internal/ftp/upload-event`; die URL wurde aus dem
> SFTPGo-Datenprovider zurückgelesen. Der beim Stack-Update erstellte
> Backend-Container hatte jedoch ein leeres `FTP_EVENT_SECRET`, weil der Wert in
> der Stack-Umgebung verloren gegangen war. Deshalb wird die Event-Kette **heute
> nicht als scharf bestätigt**; genau deshalb verweigert der neue Start-Guard
> ohne Secret den Start.

### Einmalige Host-Voraussetzung: Fotospeicher

Der Backend läuft als `1002:82` (D-1 in
`features/infrastructure/19-ftp-upload-pipeline.md`), der Fotospeicher gehörte
`33:33` mit `755`. Ohne diesen Schritt verweigert der
fail-closed Guard den Start mit
`PHOTO_STORAGE_PATH ist fuer UID 1002 nicht schreibbar`:

```bash
chown -R 1002:82 /home/webadmin/portal/images
find /home/webadmin/portal/images -type d -exec chmod 2775 {} +
```

**Nicht** `/home/webadmin/websites` anfassen: das gehört `1002:webgroup` und
wird absichtlich nicht umgeschrieben (`19-ftp-upload-pipeline.md` 7.9).

### Gegenprobe vor jedem Deploy

```bash
# Der stack-weite Zähler ist kein Maßstab: der Backend-Healthcheck nutzt drei
# `$$(cat …)` in einer gefalteten Zeile, und Compose gibt `$$` unverändert aus.
# Maßgeblich ist dieser Quelltext-Block (keine Expansion: kein `$$`, `$(`, `${`
# und kein blankes `$VAR`); das Gate darunter prüft genau ihn.
docker compose -f docker-compose.yml config --format json | grep -c '\$\$('   # 1
bash tests/infrastructure/compose-entrypoint-contract.sh                       # muss PASS sein
```

---

## 2. Firewall — die einzige Handarbeit

Drei Regeln öffnen, eine bleibt **geschlossen**.

**Auf diesem Host ist `ufw` nicht installiert** — die Firewall ist **firewalld**
(`inet firewalld`, Zone `public` auf `eth0`). Die früheren `ufw allow`-Zeilen
dieser Datei sind daher falsch und werden hiermit ersetzt:

```bash
# dauerhaft (--permanent) und dann erst aktivieren, sonst wirkt es erst beim
# nächsten Reload und der Port ist bis dahin weiter zu
firewall-cmd --permanent --zone=public --add-port=2222/tcp
firewall-cmd --permanent --zone=public --add-port=989/tcp
firewall-cmd --permanent --zone=public --add-port=50000-50100/tcp
firewall-cmd --reload

# Gegenprobe — 2222 und 989 müssen auftauchen, 8080 darf nicht
firewall-cmd --zone=public --list-ports

# 8080/tcp BLEIBT ZU. Nicht öffnen.
```

**Stand 2026-09-26:** in der Zone `public` stand bislang nur
`2222/tcp 10000-10600/tcp`. **989 und die passive Range fehlten**, FTPS war also
von außen noch nicht erreichbar. 2222 war bereits offen.

> **Überholt — Stand 2026-09-27:** Der obige Zustand ist **nicht mehr der Stand**.
> Gemessen wurde am 2026-09-27: `989/tcp 2222/tcp 10000-10600/tcp
> 50000-50100/tcp` (`~/dev/strato-vps/ANALYSIS.md:969-971`). `989` und die
> passive Range stehen inzwischen **drin**; `10000-10600/tcp` ist eine Altlast
> ohne Dienst. Die drei `firewall-cmd`-Zeilen oben sind deshalb **kein**
> Pflichtschritt mehr, sondern die Anleitung für den Fall, dass die Range fehlt.
> **Vorher prüfen**, dann nur die fehlende Regel ergänzen:
>
> ```bash
> firewall-cmd --zone=public --list-ports
> ```

| Port | Warum | Wenn fehlt |
|---|---|---|
| **2222** | SFTP (SSH) | Kamera erreicht den Server nicht |
| **989** | FTPS, Control-Port | Kamera erreicht den Server nicht |
| **50000–50100** | passiver FTPS-Datenkanal | **Handshake ok, Upload bricht danach lautlos ab** |
| ~~8080~~ | Admin-API | **Nicht öffnen** — das ist die Kontoverwaltung im Internet |

Die passive Range ist der unangenehme Fall: TLS baut vollständig auf, der
Upload stirbt danach ohne sichtbare Fehlermeldung. Wenn ein FTPS-Upload ohne
Fehler abbricht, ist das die erste Verdachtsstelle.

**8080 bleibt zu**, weil der Backend die Admin-API intern über
`http://sftpgo:8080` erreicht. Öffentlich wäre sie eine Kontoverwaltungs-
Oberfläche im Internet — darüber werden Konten angelegt und Passwörter gesetzt.

### Warum das nicht automatisiert ist

Ein Container kann die Host-Firewall nur mit `host`-Netzwerk plus `NET_ADMIN`
ändern. Das ist ein privileged Container, der bei Fehlkonfiguration bestehende
Regeln überschreibt statt nur zu ergänzen. Drei einmalige Zeilen stehen in
keinem Verhältnis zu diesem Risiko.

### Prüfen (von einem **anderen** Rechner)

```bash
nc -zv reisinger.pictures 2222    # muss succeed
nc -zv reisinger.pictures 989     # must succeed
nc -zv reisinger.pictures 8080    # MUSS fehlschlagen
```

Lokal im Container ist der Test wertlos — dort ist der Port immer offen.

---

## 3. Backup vor dem Cutover

Das geschützte Produktionsbackup muss außerdem
`/opt/stacks/portal-reisinger-pictures/` einschließlich der echten `.env`
enthalten. Die `.env` bleibt `root:root` mit Modus `0600`; Backup-Artefakte
und Restore-Ziel müssen denselben Zugriffsschutz erhalten.

```bash
# 1. Backup des gesamten ftp-Baums
tar czf /root/ftp-backup-$(date +%Y%m%d-%H%M%S).tar.gz -C /home/webadmin/websites ftp

# 2. RESTORE TESTEN — nicht nur prüfen, dass ein Backup existiert
mkdir -p /tmp/ftp-restore-test && tar xzf <das-backup> -C /tmp/ftp-restore-test
ls /tmp/ftp-restore-test/ftp/          # muss die Fotografenordner zeigen
rm -rf /tmp/ftp-restore-test
```

**Warum der Restore-Test:** die Fotos auf `/home/webadmin/websites/ftp` sind der
**einzige** Ort, an dem die Originale liegen. `pure-ftpd` ist abgeschaltet, es
gibt keinen zweiten Stack, der den Fehler rückgängig macht. Ein Backup, dessen
Restore nie geprüft wurde, ist eine Vermutung.

---

## 3a. Einmaliger PostgreSQL-Cutover (D-64)

Der Wechsel von MariaDB auf PostgreSQL ist ein **eigener, einmaliger Vorgang**,
kein Nebeneffekt eines Deploys. Er läuft auf dem Host, macht sein Backup selbst
und schaltet erst nach grüner Verifikation um:

Der Stack im Repo enthält nur noch `db_pg`; die Host-`.env` wählt
`DB_CONNECTION=pgsql`, `DB_HOST=db_pg` und `DB_PORT=5432`. Das Skript behält
ausschließlich die einmalige MariaDB-Quellkopie für den Fall, dass der Cutover
auf dem Host noch nicht ausgeführt wurde: Es läuft gegen den dortigen
Alt-Stack mit `db`-Dienst und ist nicht Teil des deployten Zielstapels. Vor
dem Kopieren prüft es, dass `migrate:status` keine offenen Migrationen meldet;
andernfalls bricht es ab, damit Quell- und Zieltabellen dieselbe
Migrationsfrontier haben.

Vor dem Stoppen des Backends prüft das Skript, dass auf dem MariaDB-Daten-, dem
Backup- und dem PostgreSQL-Zieldateisystem jeweils mindestens das Dreifache der
aktuellen MariaDB-Datenverzeichnisgröße frei ist. Für ein noch nicht angelegtes
Named Volume wird das Dateisystem des Docker-Verzeichnisses `volumes` geprüft
(oder das Docker-Root-Dateisystem, falls dieser Unterordner noch nicht existiert).
Externe oder speziell konfigurierte Zielvolumes werden abgelehnt, statt
irrtümlich das falsche Dateisystem zu prüfen.

**Vor dem echten Cutover muss außerdem ein laufender PostgreSQL-Backup- und
Restore-Pfad eingerichtet und getestet sein.** Compose konfiguriert weder WAL-
Archivierung noch Retention. Das Backup des Cutover-Skripts ist ausschließlich
ein MariaDB-Quellbackup vor dem Kopieren; es schützt keine PostgreSQL-Schreib-
vorgänge nach dem Umschalten. Den laufenden Dump liefert `strato-vps`
(`proposed/backup.sh`, Task 1, Engine-Marker `db/portal/engine`); der Restore
liegt in `strato-vps/proposed/restore.sh`, Stufe 4. Vertrag und die verbleibende
Betriebsgrenze (ein Restore-Drill gegen echtes PostgreSQL) stehen in
[`features/infrastructure/30-postgres-cutover.md`](../features/infrastructure/30-postgres-cutover.md).

```bash
# Skript auf den Host kopieren und dort ausführen. Nicht per `bash -s` streamen:
# ein Einmalcontainer, der stdin liest, würde das restliche Skript verschlucken.
# Das Skript selbst startet seine Container inzwischen mit stdin aus /dev/null,
# die Kopie bleibt aber der robuste Weg.
scp deployment/migrate-to-postgres.sh root@reisinger.pictures:/tmp/migrate-to-postgres.sh
ssh root@reisinger.pictures 'chmod 700 /tmp/migrate-to-postgres.sh && bash /tmp/migrate-to-postgres.sh </dev/null --dry-run'

# Echt: Backup -> PostgreSQL starten -> migrieren -> kopieren -> verifizieren -> umschalten
ssh root@reisinger.pictures 'bash /tmp/migrate-to-postgres.sh </dev/null'
```

Ein abgebrochener Lauf hinterlässt `/var/lib/portal-postgres-cutover/in-progress`
und blockiert den nächsten Start. Der Marker ist ein Fundstück für den Operator;
das Skript hat keinen Rollback-Pfad mehr und schreibt beim Scheitern des
Umschaltens nichts zurück. Die Phasen (BACKUP / PG / MIGRATE / COPY / VERIFY /
SWITCH) brechen benannt ab; das Skript schaltet nie teilweise um. Der Cutover
hält vor der Vorprüfung einen exklusiven Host-Lock
(`/var/lib/portal-postgres-cutover/cutover.lock`, `flock`); ein zweiter Lauf
bricht benannt ab, solange der Lock gehalten wird, und der Lock wird beim
Prozessende freigegeben.

> **MANUAL GATE GESCHLOSSEN — am 2026-11-23 auf dem Produktionshost gemessen.** Vor dem Entfernen des
> alten MariaDB-Containers und des `db_data`-Volumes **auf dem Produktionshost**
> wurden der root-only-Marker
> `/var/lib/portal-postgres-cutover/switch-attempted` (`switch=attempted`,
> `started_at=20261122T065234Z`) und die zugehörige, weiterhin vorhandene
> `.env`-Sicherung mit den MariaDB-Koordinaten ausgewertet. Die aktive Host-`.env`
> steht auf `pgsql`/`db_pg`/`5432`, der Engine-Marker im Backup auf `pgsql`, und
> der PostgreSQL-Restore-Drill ist belegt (2026-11-22, 63 Tabellen, Zeilenzahlen
> 5/15/1/33/19477/60). Nach `./deployment/deploy.sh` (Recreate, kein Restart)
> war das Backend healthy und `/api/ping` antwortete `{"message":"API OK"}`;
> erst danach wurden `portal_db` und `portal-reisinger-pictures_db_data`
> entfernt und ihr Fehlen geprüft. Der nächtliche Dump läuft seither nur noch
> mit `pg_dump` (`strato-vps/proposed/backup.sh`, Marker für Altdumps bleibt).

Der Vertrag, die Invarianten des Verifiers (einschließlich des exakten
Vergleichs aller `settings`-Zeilen nach `key`, `brand` und `value`) und was
ausdrücklich **nicht** abgedeckt ist, stehen in
[`features/infrastructure/30-postgres-cutover.md`](../features/infrastructure/30-postgres-cutover.md).

---

## 4. Deploy

### Frontend: Image aus CI (kein Build, kein Sync)

Das Frontend wird seit #501 als Container `portal_frontend` ausgeliefert
(`frontend/Dockerfile`, nginx-unprivileged, Port 8080). Image und Tags
veröffentlicht `.github/workflows/frontend-image.yml` auf `main`:
`portal-frontend:latest` und `portal-frontend:<git-sha>`. Auf dem Host wird
nichts gebaut und nichts per rsync übertragen.

1. Merge auf `main`; im Actions-Lauf prüfen, dass der Image-Push erfolgreich war.
2. `./deployment/deploy.sh` — überträgt das Compose-Deck (inkl. `frontend`) und
   zieht `:latest` (`pull_policy: always`).
3. Nur beim ersten Umstieg (oder einer Routing-Änderung): in der externen
   `caddyfile`-Repo (`~/dev/caddyfile`, nicht Teil dieses Checkouts) `/api*`
   und `/up` zum Backend sowie alles andere als
   `reverse_proxy portal_frontend:8080` konfigurieren, validieren und reloaden.
   Danach die Header-Ownership prüfen: der Edge darf kein `Cache-Control`
   setzen (Caddy-`header` überschreibt Upstream-Werte) und muss CSP,
   X-Frame-Options, HSTS und Referrer-Policy weiter liefern:

   ```bash
   curl -sI https://portal.reisinger.pictures/ \
     | grep -iE '^(cache-control|content-security-policy|x-frame-options|strict-transport-security|referrer-policy):'
   ```

Ein neues Frontend-Image braucht **keinen** Container-Neustart: statische
Inhalte werden mit dem `up -d` aus `deploy.sh` ausgetauscht. Watchtower darf
`:latest` ebenfalls aktualisieren (Owner-Entscheidung #501).

**Rollback Frontend:** `portal-frontend:<git-sha>` in
`deployment/docker-compose.yml` pinnen und `./deployment/deploy.sh` erneut
ausführen; danach den Pin bewusst auf `:latest` zurücknehmen oder lassen.
Einen `:<git-sha>`-Tag gibt es nur für erfolgreich veröffentlichte Läufe:
`:latest` zeigt immer auf den letzten abgeschlossenen Publish, der aktuell
ausgelieferte Stand hat also einen Tag. Wurde ein älterer Lauf durch einen
neueren Push abgebrochen (`concurrency`), vor dem Rollback den alten
Actions-Lauf erneut ausführen.

Die `:<git-sha>`-Tags sammeln sich in GHCR; es gibt keine automatische
Retention – alte Tags bei Bedarf manuell aufräumen.

Der Secret-Grep bleibt Qualitäts-/CI-Gate: der Image-Workflow prüft `dist/` auf
`MOLLIE_KEY`/Live-Credentials und bricht den Push bei einem Treffer ab.

### Backend-Sync und der Container-Neustart (Pflicht)

`sync.sh` kopiert Code, nichts mehr. **Nach jedem Sync mit PHP-Änderungen
muss `portal_backend` neu gestartet werden.** Bei jedem Backend-Deploy ist vor
dem Restart `composer_init` auszuführen — auch ohne `composer.lock`-Änderung;
die verbindliche Reihenfolge steht in [`AGENTS.md`](AGENTS.md).

```bash
./sync.sh
ssh root@reisinger.pictures 'cd /opt/stacks/portal-reisinger-pictures && docker compose -f compose.yaml run --rm composer_init'
ssh root@reisinger.pictures 'docker compose -f /opt/stacks/portal-reisinger-pictures/compose.yaml restart backend'
```

Grund: PHP kompiliert Klassen und hält das Ergebnis im Prozess. Ein rsync
aktualisiert die Dateien, der laufende Prozess behält aber die alten Klassen
im Speicher — das Backend führt dann teils den neuen, teils den alten Code
aus, und das sieht aus wie ein inkonsistenter Zustand, nicht wie ein
Caching-Problem. Steht als STRICT-Regel in `AGENTS.md` §12.

Migrationen laufen nicht mit — die gehören bewusst und getrennt dazu.

**Bei einer Änderung an `composer.lock` zuerst `vendor/` auf dem Host
aktualisieren**, sonst startet das Backend mit veralteten Klassen. `sync.sh`
überträgt kein `vendor/`; der `composer_init`-Dienst installiert es beim
`docker compose up` in den gemounteten Website-Baum. Beim EÜR-Rollout am
2026-11-23 (Issue #17) entfernten die Auth-Commits das JWT-Package und fügten
Sanctum hinzu — der Non-Compose-Weg war:

```bash
./sync.sh
ssh root@reisinger.pictures 'cd /opt/stacks/portal-reisinger-pictures && \
  docker compose -f compose.yaml run --rm composer_init && \
  docker compose -f compose.yaml restart backend'
```

Der Restart führt den Entrypoint aus; dort laufen `migrate --force`,
`app:seed-if-fresh` (nur bei leerer `users`-Tabelle) und `admin:update`.
Danach Health und eine Route der geänderten Funktion prüfen (`/api/ping`,
`route:list --path=api/management/ea`). Die gemessenen Gates und der
Restore-Test für Belege stehen in
[`features/security/ea-document-backup-and-delivery.md`](../features/security/ea-document-backup-and-delivery.md).

#### Rechte-Modell: UID 1002 und geschlossene Dateirechte (OPS-3)

D-1 in `features/infrastructure/19-ftp-upload-pipeline.md` (Issue #31): erst die
Identität angleichen, dann die Dateirechte schließen. Der `backend`-Container
läuft seitdem als `1002:82` — der **Eigentümer** des Website-Baums, nicht mehr
`1000:82`. `sync.sh` schreibt deshalb `1002:82`, Dateien `0644`, Verzeichnisse
`0755`; `2775` mit setgid bleibt ausschließlich auf den zwei Bäumen, die
Laravel zur Laufzeit beschreibt (`storage/`, `bootstrap/cache/` — dieselbe
Konvention wie `App\Support\FtpInboxDirectory::MODE`). Vorher stand dort
`F666`/`D2777`; das Welt-Schreibrecht war die Notlösung für den uid-Konflikt.

**Reihenfolge (einmalig vor dem ersten Recreate, dann nur noch 1–5):**

```bash
# 0. Einmalig, idempotent: Eigentum der Laufzeit-Bäume und des Fotospeichers.
#    sync.sh fasst die Laufzeit-Bäume nicht an (Excludes in
#    rsync-backend-exclude.txt), der Verzeichnis-Schritt setzt dort nur
#    Verzeichnisse und Eigentum — Dateien bleiben, wie der alte 1000er-Prozess
#    sie hinterlassen hat (0600, uid 1000). Ohne diesen Schritt kann die neue
#    UID sie weder lesen (Altersnachweise, Fotos in storage/app/private) noch
#    überschreiben (bootstrap/cache/config.php) — `php artisan optimize` im
#    Start bricht dann mit `exit 1` ab, und der Container startet nicht.
API=/home/webadmin/websites/api-portal.reisinger.pictures
find "$API/storage" "$API/bootstrap/cache" -exec chown -h 1002:82 {} +
find "$API/storage" "$API/bootstrap/cache" -type f -perm -0002 -exec chmod o-w {} +
#    Der Fotospeicher liegt außerhalb des Syncs. 1002:82 + 2775 hält BEIDE
#    Identitäten schreibfähig (1002 als Eigentümer, 1000 über Gruppe 82) —
#    deshalb braucht ein Rollback kein zweites chown.
chown -R 1002:82 /home/webadmin/portal/images
find /home/webadmin/portal/images -type d -exec chmod 2775 {} +
#    Zwei Pfade erreicht weder der Sync noch der Laufzeit-Schritt und sie
#    tragen trotzdem ausführbaren bzw. geladenen Code: `vendor/` wird
#    serverseitig von composer_init erzeugt (rsync schließt es aus), und die
#    `.env*`-Dateien sind aus demselben Grund ausgeschlossen. Beide standen
#    aus früheren Läufen auf 2777/0666. `go-w` statt eines Modus: die
#    Gruppe 82 bleibt schreibfähig, nur `other` verliert es.
chmod -R go-w "$API/vendor"
find "$API" -maxdepth 1 -name '.env.*' -perm -0002 -exec chmod o-w {} +
#    UND: die Default-ACL der Laufzeit-Bäume. Sie lautet `default:other::rwx`
#    und überschreibt `umask 0022` — jede danach geschriebene Datei ist wieder
#    0666, ohne dass ein Modus das verhindern könnte (gemessen 2026-10-25:
#    `bootstrap/cache/config.php` war nach dem Recreate erneut welt-schreibbar).
#    `chmod` allein hält also nicht; die ACL muss mit. Verzeichnisse behalten
#    `o::r-x` (Durchqueren für die Auslieferung), Dateien bekommen `o::r--`.
find "$API/storage" "$API/bootstrap/cache" -type d -exec setfacl -m o::r-x,d:o::r-x {} +
find "$API/storage" "$API/bootstrap/cache" -type f -exec setfacl -m o::r-- {} +
```

1. `./sync.sh` — setzt Eigentum und Modi aller übertragenen Dateien, dazu
   `2775` auf `storage/` und `bootstrap/cache/`.
2. `./deployment/deploy.sh` — überträgt ausschließlich die Compose-Datei und
   führt auf dem Host `docker compose ... up -d --wait` aus. Die Host-`.env`
   wird automatisch aus dem Stack-Verzeichnis gelesen und bleibt unangetastet.
   Ein Code-Sync allein ändert keine Compose-Laufzeitkonfiguration.
3. Für einen reinen PHP-Code-Sync ohne Compose-Änderung `backend` restarten;
   bei Änderungen an `command`, `entrypoint`, `environment`, `volumes` oder
   `user` ist ein Recreate erforderlich:

   ```bash
   ssh root@reisinger.pictures 'docker compose -f /opt/stacks/portal-reisinger-pictures/compose.yaml up -d --no-deps --force-recreate backend'
   ```

   Das Compose-Verzeichnis bestimmt den Projektnamen und den Volume-Namespace;
   es darf nicht umbenannt werden. `docker compose` liest dort die Host-`.env`.
   `docker restart` behält alte Laufzeitkonfiguration; `AGENTS.md` §12 verlangt
   deshalb einen Recreate bei den genannten Compose-Änderungen.
4. Health: `curl -sS -o /dev/null -w '%{http_code}\n' https://portal.reisinger.pictures/up`
5. Schreibnachweis — Identität, beide beschreibbaren Bäume und ein echter
   Request:

   ```bash
   docker exec portal_backend sh -c 'id -u; id -g'        # muss 1002 und 82 sein
   docker exec portal_backend sh -c '
     f=storage/framework/views/.ops3-probe; c=bootstrap/cache/.ops3-probe
     printf ok > "$f" && printf ok > "$c" && rm -f "$f" "$c" && echo "write ok"'
   curl -sS -o /dev/null -w '%{http_code}\n' https://portal.reisinger.pictures/up
   ```

   Ein Log-Schreibrecht beweist hier nichts: `LOG_CHANNEL=stderr` schreibt nach
   stderr, nicht nach `storage/logs`. Die Proben oben treffen die Bäume, die
   die Anwendung wirklich beschreibt (kompilierte Views, Config-Cache; der
   Start schreibt letzteren ohnehin mit `php artisan optimize`).

**Rollback — ein `git revert`:**

```bash
git revert <commit-dieses-changes>   # stellt user: "1000:82" UND F666/D2777 wieder her
./sync.sh                            # mit dem alten Skript: alte Modi, alte Ownership
# Compose-Datei aus dem Revert übertragen und Stack aktualisieren:
./deployment/deploy.sh
```

Beide Hälften des Befunds liegen in diesem einen Commit (Identität in der
Compose-Datei, Modi in `sync.sh`), und die alten Modi sind genau das, was das
alte Skript schreibt — der Revert kann also keinen halben Zustand erzeugen, in
dem 1000 gegen `0644` läuft und nicht mehr schreiben kann. Der Schritt 0 muss
**nicht** zurückgenommen werden: `2775` mit Gruppe `82` bleibt für einen
`1000:82`-Prozess schreibfähig, und die Dateien gehören dem Baum-Eigentümer
`1002` — genau wie vor dem Deploy.

**Was ein Sync korrigiert und was nicht:** alles, was `sync.sh` überträgt, wird
beim nächsten Sync auch ohne Inhaltsänderung korrigiert — rsync vergleicht die
Rechte und meldet `.f...p.g...` (`p` = permissions changed), die Datei selbst
bleibt unangetastet. Es bleibt also **keine** übertragene Datei „bis zur
nächsten Änderung“ auf `0666` stehen. **Nicht** korrigiert werden Dateien in den
ausgeschlossenen Laufzeit-Bäumen (`storage/**`, `bootstrap/cache/**`): der
Verzeichnis-Schritt setzt dort nur Verzeichnisse (2775) und Eigentum. Ob Schritt
0 gelaufen ist, prüft deshalb genau eine Zeile — sie muss **leer** sein:

```bash
find /home/webadmin/websites/api-portal.reisinger.pictures/storage \
     /home/webadmin/websites/api-portal.reisinger.pictures/bootstrap/cache \
     -type f \( ! -user 1002 -o -perm -0002 \)
```

Ein Treffer heißt: Datei aus der alten 1000er-Zeit (falscher Eigentümer) oder
Welt-Schreibrecht übrig — dann Schritt 0 nachziehen. Beides ist idempotent.

Gates für diese Änderung: `tests/infrastructure/sync-permissions-contract.sh`
(keine `F666`/`D2777`, ein Baumeigentümer, 2775 nur auf den zwei Bäumen),
`tests/infrastructure/rsync-sync-regression.sh` (misst die Rechte, die ein
echter Lauf erzeugt) und
`backend/tests/Feature/InfrastructureSupplyChainPolicyTest.php` (Backend-UID ==
Baumeigentümer aus `sync.sh`).

```bash
./deployment/deploy.sh
```

Der `backend`-Entrypoint erledigt beim Start **automatisch**, ohne Zutun.
Vollständig, in Ausführungsreihenfolge (`deployment/docker-compose.yml:300-330`) —
die Liste vorher enthielt nur 3 Einträge und ließ unter anderem den Seed weg:

```bash
# reproduziert die vollständige Schrittliste
awk 'NR>=321 && NR<=328' deployment/docker-compose.yml \
  | grep -oE 'php artisan [a-z:-]+|/usr/local/bin/[a-z-]+' | sort -u
```

0. **Fail-closed-Vorprüfung** — 17 `exit 1`-Guards (`docker-compose.yml:302-319`),
   davon 12 über `printenv`: UID **1002** und GID **82** (der Baumeigentümer,
   D-1), `APP_ENV=production`, `APP_KEY`, `JWT_SECRET`, `FILE_ENCRYPTION_KEY`,
   `ADMIN_EMAIL`, `PHOTO_STORAGE_PATH` (gesetzt, absolut,
   existierendes beschreibares Verzeichnis), `AI_SESSION_HEADER`/`AI_SESSION_PREFIX`
   (Zeichensatz), Beschreibbarkeit von `/var/www/html` und `/var/www/ftp` sowie das
   Vorhandensein von `validate-production-env` und `portal-backend-supervisor` im
   Image. Fehlt **ein** Wert, startet der Container gar nicht.
1. `validate-production-env` — bricht ab, wenn ein Pflichtwert fehlt (u. a. `OIDC_ENABLED=true` samt Issuer, Client-ID/-Secret und Redirect-URI: SSO ist der einzige Web-Login)
2. `php artisan cache:clear` — leert den Anwendungs-Cache
3. `php artisan optimize` — baut Config-/Route-/Event-Caches
4. `php artisan ops:validate-production` — Betriebs-Vorprüfung
5. `php artisan migrate --force` — **unbedingt**, jede offene Migration.
   Stand 2026-09-28: 45 Migrationen, zuletzt `V045` (Geld-Felder in Cent)
   (`ls backend/database/migrations/*.php | wc -l`)
6. `php artisan app:seed-if-fresh` — **nur auf einer noch nie geseedeten
   Datenbank**, siehe unten
7. `php artisan admin:update` — **unbedingt**: legt den Bootstrap-Admin aus
   `ADMIN_EMAIL` an bzw. synchronisiert seine Rollen; ein Passwort setzt er nicht
8. `php artisan ftp:provision-folders --fix-permissions` — legt `ftp/<slug>` für
   jeden Fotografen an und setzt das **setgid-Bit**. Ohne setgid landet ein
   Upload in der Gruppe des SFTPGo-Prozesses statt in `webgroup`, und der Import
   kann die Datei nicht lesen.
9. `php artisan scout:sync-index-settings` — Index-Einstellungen mit Meilisearch
   synchronisieren
10. `php artisan queue:restart` — wartende Queue-Worker beenden, damit sie den
    neuen Code laden

Danach `exec /usr/local/bin/portal-backend-supervisor` — das ist kein weiterer
Seiteneffekt, sondern die Übergabe des Prozesses an den Supervisor. Jeder der
Schritte 1-10 bricht den Start bei Fehler ab (`|| exit 1`); Schritt 6 ist eine
`&&`-Kette mit 5 und 7.

#### Der Seed ist bedingt (Abschnitt 13 in `features/infrastructure/01-deployment.md`)

Bis 2026-09-28 stand hier `php artisan db:seed --force` — **unbedingt bei jedem
Start**. Der `DatabaseSeeder` ist für die 28 von ihm deklarierten `settings`-Keys
(`price_*`, `mult_*`, `term_*`, `calc_*`, `base_price`, `setup_fee`,
`privacy_fee`, `extra_image_fee`, `bank_*`, `company_*`) autoritativ und
überschreibt sie per `upsert`; ihre Bedeutung steht in
`features/infrastructure/28-settings-key-meaning.md`. Da `AGENTS.md` §12 nach
**jedem** Sync mit
PHP-Änderungen `docker restart portal_backend` vorschreibt, überschrieb jeder
vorgeschriebene Neustart diese 28 Produktions-Keys — ohne dass ein Mensch den
Seed ausgelöst hätte, und damit auch außerhalb der Reichweite der Warnung
„vor `db:seed` in Produktion prüfen" in `backend/AGENTS.md`. Bei einem echten
Deploy am 2026-09-28 entdeckt.

`php artisan app:seed-if-fresh` behält die Automatik für die Erstinstallation
und lässt die laufende Produktion unangetastet: geseedet wird nur, wenn die
`users`-Tabelle leer ist (ohne Seed gibt es keinen Admin, also ist der Login tot
— `backend/AGENTS.md`, Database Setup Policy). Eine leere `settings`-Tabelle ist
kein brauchbares Signal, weil Migrationen dort bereits Zeilen anlegen (V004
`base_price`/`term_*`, V005 die Bank-Keys). Ein Neustart auf einer geseedeten
Datenbank ist damit ein No-op.

Ein Seed wird bewusst nur noch manuell ausgelöst, mit der Vorprüfung aus
`backend/AGENTS.md`:

```bash
docker compose exec backend php artisan db:seed --force
```

Falls ein Seed nach dem Anlegen des Admins abgebrochen ist, überspringt
`app:seed-if-fresh` die Datenbank beim nächsten Start (die `users`-Tabelle ist
dann nicht mehr leer). Abhilfe ist dasselbe manuelle Kommando — der Seeder ist
idempotent.

### Nachkontrollieren

```bash
docker compose logs backend | grep seed-if-fresh     # "Fresh database seeded." oder "already seeded"
docker compose logs backend | grep ftp:provision   # Ordner-Anlage
docker compose logs sftpgo | grep -iE "error|fatal"
docker compose exec sftpgo sh -c 'id'             # muss uid=1002 sein (Baumeigentuemer, D-1)
docker compose exec backend sh -c 'id'            # muss uid=1002, gid=82 sein
```

### Health

```bash
curl -sS -o /dev/null -w '%{http_code}\n' https://portal.reisinger.pictures/up
```

---

## 5. Kamera testen

→ **Anleitung: [`kamera-einrichtung.md`](kamera-einrichtung.md)** — Canon EOS R1 /
R6 Mark II, Menüpfade aus dem Herstellerhandbuch, alle einzutragenden Werte, und die
drei stillen Fehlerquellen (Dateiname `ROOT.PEM`, `Verzeichnisstruktur: Standard`,
Konto-Zustand `pending`).

Kurzfassung: der Test ist der einzige offene Cutover-Schritt (#32). Zuerst SFTP
probieren — ein Port, kein Zertifikat, keine passive Range. Nur wenn die Kamera SFTP
nicht spricht, FTPS mit dem importierten Stammzertifikat.

## 6. `pure-ftpd` abschalten — **bereits erledigt (2026-09-27), nur noch prüfen**

Die Reihenfolgeregel „erst abschalten, wenn ein echter Kamera-Upload
vollständig durchgelaufen ist" gilt unverändert — sie ist nur inzwischen durch
die Tatsachen überholt.

Bis hierher stand an dieser Stelle `docker compose down pureftp`. **Diesen
Befehl gibt es nicht, und er hat nie funktioniert.** `pure-ftpd` war nie ein
Service dieses Compose-Projekts. Die vollständige Service-Liste:

```bash
$ docker compose -f deployment/docker-compose.yml config --services 2>/dev/null
db
search
sftpgo
composer_init
backend
```

Der aktuelle Compose-Zielstand enthält nur `db_pg`; `db` (MariaDB) und
`db_data` sind aus dem Repo-Stack entfernt; der alte Container und sein Volume
wurden am 2026-11-23 auch auf dem Host entfernt (Beleg in Abschnitt 3a). Die
Liste oben ist die Messung vom 2026-09-27 und bleibt als
solche stehen — ein erneutes `config --services` zeigt den aktuellen Stand.
Die Topologieänderung braucht ein Recreate, keinen Restart.

Kein `pureftp`. Ein `docker compose down` aus dem Portal-Verzeichnis hätte den
alten Stack nicht einmal *berührt*.

**Wo der alte Stack tatsächlich lief:** als **eigener Portainer-Stack auf
demselben Host** — Stack-ID `15`, Compose-Projektname `ftp`, Image
`reisi007/pureftp-2-users:latest` (Registry `ghcr.io`), veröffentlicht
`0.0.0.0:21` und `0.0.0.0:30000-30500`. Belege aus dem Host-Inventar
(`~/dev/strato-vps`): `ANALYSIS.md:33` → „`| 15 | ftp | `ftp` | pureftp, **501
Ports** 30000-30500 offen |`", `ANALYSIS.md:76` → „`ftp`-Container:
`0.0.0.0:30000-30500->30000-30500` (Passiv-Modus) + `0.0.0.0:21`
(Klartext-FTP)“, `ANALYSIS.md:823` → „`| Compose |
/data/compose/15/docker-compose.yml (2026-09-26 wiederhergestellt) |`".

**Erledigt ist er außerhalb dieses Repos.** Am 2026-09-27 verifiziert
abgeschaltet: „nichts auf Port 21, kein `pure-ftpd`-Container, `portal_sftpgo`
hängt am Projekt `portal-reisinger-pictures`"
(`~/dev/strato-vps/BACKUP.md:321`). Dazu
`~/dev/strato-vps/dockge-stacks/MIGRATION.md:254-259` → „**Kein `ftp/`-Stack
mehr (2026-09-27).** Der pure-ftpd-Stack ist abgeschaltet … Das Image
`reisi007/pureftp-2-users` wurde am 2026-09-27 archiviert, eine
Migration wäre daran gescheitert. Das Verzeichnis `dockge-stacks/ftp/` und der
Eintrag `15 ftp` in `dockge-project-map.txt` sind entfernt." — es gibt also
weder ein Stop-Kommando für einen Stack, den man nicht mehr starten kann, noch
einen Compose-Pfad, in dem man eines suchen könnte.

> **Ein Zitat gekürzt, und zwar sichtbar:** an beiden Stellen ist der
> Registry-Host `ghcr.io` vom Image-Namen getrennt (`reisi007/pureftp-2-users`).
> Das ändert den Wortlaut der zitierten `MIGRATION.md` minimal — es bleibt
> dabei, aber aus einem anderen Grund als ursprünglich: es ist eine **Konvention
> dieses Repos**, keine Wirkung des Wächters. Der Wächter
> `InfrastructureSupplyChainPolicyTest::test_container_image_references_use_the_owning_organization_namespace`
> scannt seit dem 2026-10-18 nur noch die **ausgelieferten Artefakte**
> (`containerArtifactFiles()`: die Compose-Dateien, `deployment/Dockerfile*` und
> `.github/workflows/*.yml`). **Prosa ist bewusst kein Gate** — ein reiner
> Doku-Push betritt die Pipeline gar nicht erst (D-23), ein Prosa-Scan könnte
> dort also nichts erzwingen; diese Datei gehört nicht zur gescannten Menge und
> dürfte die Referenz wörtlich führen, ohne dass etwas rot würde. Sie führt sie
> trotzdem getrennt: **dieses Repo soll keine auflösbare Referenz auf ein fremdes
> Image tragen** — in Artefakten erzwungen, in Prosa als Konvention. Der Stack
> ist seit dem 2026-09-27 gelöscht und sein Image archiviert; eine Pull-Referenz
> darauf hat keinen operationellen Wert. **Kein Stack, kein Deployment und kein
> Workflow in diesem Repo konsumiert ein Image außerhalb der eigenen Namespace** —
> das ist der eigentliche Befund, und den trifft der Wächter weiterhin.
> *Wer diese Trennlinie braucht, schreibt den Registry-Host und den Namespace
> getrennt — genau so, wie es oben steht.*

Was dieser Schritt damit verlangt, ist die **Gegenprobe**, nicht das Stoppen:

```bash
# Muss die leere Liste zurückgeben (grep-Exit 1 = nichts gefunden).
# Ein Treffer heißt: der alte Stack läuft doch noch.
docker ps -a --format '{{.Image}}  {{.Names}}' | grep -i 'reisi007/pureftp'
```

Bewusst **ohne** Treffer-Muster `ftp` — das trifft auch `portal_sftpgo`, weil
`s**ftp**go` die Buchstaben `ftp` enthält.

Trifft die Regel doch, ist das eine **Abweichung vom dokumentierten Zustand** und
gehört geklärt, nicht stillschweigend beseitigt. Zuerst ermitteln, wo der Stack
läuft:

```bash
docker inspect <container> \
  --format '{{index .Config.Labels "com.docker.compose.project.working_dir"}}'
```

Erst mit diesem Pfad ist ein Stop-Befehl bildbar. Diese Datei nennt hier
bewusst **kein** `docker compose down`: der Pfad `15` ist entfernt, ein darauf
gesetztes `docker compose -p ftp down` würde an der fehlenden Compose-Datei
scheitern und dabei so tun, als sei der Schritt getan.

Rollback-Fenster: Solange der erste echte Import nicht durch ist, **beide**
Zugänge parallel lassen. Der alte Zugang ist der Fallback, falls SFTPGo sich im
Betrieb doch anders verhält als im Test.

> **⚠️ Dieses Fenster ist am 2026-09-27 geschlossen worden, und zwar vor der
> Kamera-Bestätigung.** Der alte Stack ist abgeschaltet, sein Image archiviert
> (Beleg oben). Schritt 3 des verbindlichen Runbooks — „Kamera bestätigt den
> neuen Zugang — mit der echten Kamera und einem echten Upload"
> (`features/infrastructure/19-ftp-upload-pipeline.md:853`) — steht weiterhin
> offen und ist als #32 geführt: erstes Kamera-Foto über FTPS/SFTP hochladen und
> prüfen, dass `FtpController::process()` es der Galerie zuordnet — echter
> Kamera-Test, heute ausdrücklich offengelassen. Die
> Reihenfolge aus 7.12 wurde also nicht eingehalten,
> und zwar außerhalb dieses Repos.
>
> Praktische Folge: Wer heute noch von einem Parallelbetrieb liest, liest einen
> Plan. Ein Fallback auf den alten Zugang gibt es **nicht** mehr. Wenn SFTPGo im
> echten Betrieb nicht trägt, ist der einzige Weg ein manueller: `ftp`-Stack
> samt Image aus einem Backup zurückholen — nicht der hier gestrichene Schritt.

---

## Fehlersuche

| Symptom | Ursache | Lösung |
|---|---|---|
| Upload bricht ohne Fehler ab | passive Range zu | `firewall-cmd --zone=public --list-ports` — muss `50000-50100/tcp` enthalten |
| `Connection refused` auf 2222/989 | Port-Mapping oder Firewall | beide prüfen |
| Kamera verlangt Passwort neu | Provisionierung nicht gelaufen | Portal-Status prüfen (Provisionierungsspalten auf `users`, `features/infrastructure/19-ftp-upload-pipeline.md` §7.4) |
| `no such table: schema_version` | `sftpgo_data`-Volume nicht persistiert | Volume prüfen, sonst verliert jeder Neustart alle Konten |
| `401` auf `/api/v2/token` | Admin-User fehlt | `SFTPGO_DATA_PROVIDER__CREATE_DEFAULT_ADMIN=true` prüfen |
| Datei liegt da, Import sieht sie nicht | setgid fehlt | `ftp:provision-folders --fix-permissions` |
| `FTP_STORAGE_PATH` relativer Fehler | Config-Fehler | muss absolut sein, z.B. `/home/webadmin/websites/ftp` |

#### Korrektur 2026-09-28 — die Zeile „Upload bricht ohne Fehler ab“

Hier stand `ufw status` prüfen. Das ist derselbe Fehler, den §2 derselben Datei
oben bereits korrigiert hat: **auf diesem Host ist `ufw` nicht installiert**
(§2 → „Auf diesem Host ist `ufw` nicht installiert — die Firewall ist
**firewalld**“). Wer §2 glaubte und in diese Tabelle kam, hat einen Befehl
getippt, den es auf der Maschine nicht gibt — und damit den einen Verdacht
verloren, der zu diesem Symptom passt.

**Was stattdessen zu prüfen ist: die passive Datenrange, nicht der Dienststatus.**
Der Fehlerfall ist der stille: TLS und der Control-Port funktionieren, der
Datenkanal kommt nicht zustande. Die Range muss *erlaubt* sein, nicht ein
Dienst *laufen*:

```bash
# Muss 50000-50100/tcp ausgeben.
firewall-cmd --zone=public --list-ports
```

Zur Verifikation beider Seiten dieser Aussage:

- **Die Range-Syntax ist die aus §2.** Dort steht dieselbe Form zum Öffnen:
  `firewall-cmd --permanent --zone=public --add-port=50000-50100/tcp`
  (`deployment/README.md:98`, also zwei Absätze weiter oben in derselben Datei).
- **Die Ausgabeform des Prüfbefehls ist gemessen.** Der Hostzustand vom
  2026-09-27 wurde mit genau diesem Kommando erfasst
  (`~/dev/strato-vps/ANALYSIS.md:969-971`):

  ```text
  firewalld public zone (verifiziert 2026-09-27):
    services: cockpit dhcpv6-client ftp http https ssh
    ports:    989/tcp  2222/tcp  10000-10600/tcp  50000-50100/tcp
  ```

  Die Range steht dort in genau der Schreibweise, in der sie auch fehlen würde.

Fehlt `50000-50100/tcp` in der Liste, ist es die Firewall, und die Abhilfe steht
in §2. Steht sie **drin** und der Upload stirbt trotzdem, ist die Firewall nicht
die Ursache — dann ist der Kanal nicht veröffentlicht, und die nächste Stelle
ist das Mapping:

```bash
docker port portal_sftpgo    # muss 2222, 989 UND 50000-50100 zeigen
```

Beleg für dieses Kommando: `~/dev/strato-vps/ANALYSIS.md:978` → „`docker port
portal_sftpgo` zeigt nur 989, 2222 und 50000–50100“.

### Messfalle bei Cipher-Tests

Ein nicht erreichbarer Dienst liefert `SSL handshake has read 0 bytes` und eine
**leere** Cipher-Liste. Das ist **kein** Befund über die verfügbaren Ciphers.
Vor dem Auslesen prüfen, ob der Handshake überhaupt abgeschlossen wurde.

Bekannt: Go `crypto/tls` bietet `AES128-SHA` **nicht** an. Falls eine Kamera
das braucht, muss es über `FTPD_CIPHER_SUITES` explizit aktiviert werden.

---

## Nicht tun

- **`chown -R` auf `/home/webadmin/websites`.** Ein FTP-Stack-Start hat damit
  einmal die Ownership von **38.969 Dateien** umgeschrieben
  (2026-09-26, 1002:webgroup → UID 1000).
- **`adduser -h DIR` auf bestehende Pfade.** BusyBox chownt das Home selbst,
  auch ohne `-R`.
- **`pure-ftpd` abschalten, bevor die Kamera bestätigt hat.**
- **8080/tcp öffnen.**
- **`-f` beim `docker compose down`.** Das entfernt auch die Volumes.
