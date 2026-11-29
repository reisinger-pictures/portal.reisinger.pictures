#!/usr/bin/env bash
# ==========================================================================
# e2e-lock.sh — Reset-Sperre für den lokalen E2E-Stack
# --------------------------------------------------------------------------
# Warum: `scripts/e2e-up.sh` setzt die E2E-PostgreSQL-DB mit
# `migrate:fresh --seed` zurück. Zwei gleichzeitige Starter — Playwright-
# `webServer`, IDE-Run-Config, ein manueller Aufruf oder ein zweiter Worktree
# auf derselben Maschine — teilen sich dieselbe DB (`portal_test_db` auf
# 5433) und denselben Port (8001). Ohne Sperre setzt der zweite Starter die
# DB mitten im Lauf des ersten zurück; das Ergebnis sind Fehlschläge, die wie
# Produktdefekte aussehen (abgebrochene Sessions, verschwundene Datensätze,
# 401/404 auf Routen, die eben noch grün waren).
#
# Mechanik — bewusst ohne `flock(1)`: der Harness muss auf einer frisch
# eingerichteten Entwicklermaschine laufen, und macOS liefert `flock` nicht
# mit. Stattdessen eine atomare, exklusive Anlage der Sperrdatei über
# `set -C` (O_CREAT|O_EXCL) — dieselbe atomare Zusicherung, ohne
# Zusatzpaket. Die Datei trägt in der ersten Zeile `<PID> <Start-Epoch>
# <Start-ISO>` des Halters, also alles, was eine Diagnose braucht.
#
# Lebensdauer: Halter ist der `e2e-up.sh`-Prozess selbst. Das Skript gibt
# seine eigene PID mit (`--pid $$`) und `exec php artisan serve` behält sie;
# die Sperre steht damit über den ganzen Lauf, nicht nur über den Reset. Die
# PID gehört ab dem `exec` dem `artisan serve`-Parentprozess — der eingebaute
# Server (`php -S`) läuft als sein Kind, nicht unter dieser PID.
#
# Verwaiste Sperren sind der Normalfall, nicht der Sonderfall: jeder regulär
# beendete Lauf hinterlässt eine Datei, deren PID tot ist. Deshalb läuft der
# Reap unter einem eigenen Guard mit Compare-and-Swap (siehe `reap_if_stale`);
# ohne ihn gewinnen zwei Starter gleichzeitig. Der Lebendtest ist eine
# `kill -0`-Probe: sie kann eine wiederverwendete PID nicht von einem echten
# Halter unterscheiden, also entscheidet sie im Zweifel für „belegt" — die
# Startzeit in der Datei dient der Diagnose, und die Meldung nennt den Weg,
# eine falsch positive Sperre zu entfernen.
#
# Warten: `--wait 0` (Default) bricht sofort ab. `--wait N` versucht es bis zu
# N Sekunden lang erneut. `e2e-up.sh` reicht `E2E_LOCK_WAIT_SECONDS` durch.
#
# Aufruf:
#   e2e-lock.sh acquire --pid PID --lock DATEI [--wait SEKUNDEN]
#   e2e-lock.sh release --pid PID --lock DATEI
#
# Exit-Codes: 0 ok, 1 Aufruffehler, 3 Sperre von einem lebenden Halter belegt
# (bzw. `release` fand einen fremden Halter vor).
# ==========================================================================
set -euo pipefail

log()  { printf '[e2e-lock] %s\n' "$*"; }
err()  { printf '[e2e-lock] FEHLER: %s\n' "$*" >&2; }

usage() {
    cat >&2 <<'EOF'
Usage:
  e2e-lock.sh acquire --pid PID --lock DATEI [--wait SEKUNDEN]
  e2e-lock.sh release --pid PID --lock DATEI
EOF
    exit 1
}

# Liest die erste Zeile der Sperrdatei; leer, wenn es keine gibt.
read_lock_line() {
    [ -f "$lock_path" ] || return 0
    head -n 1 "$lock_path" 2>/dev/null || true
}

# Extrahiert die Halter-PID aus einer Zeile `<PID> <epoch> <iso>`.
# Gibt nichts aus, wenn die Zeile nicht mit einer PID beginnt.
pid_of_line() {
    local line="$1" pid=""
    case "$line" in
        [0-9]*" "*) pid="${line%% *}" ;;
    esac
    case "$pid" in
        ''|*[!0-9]*) pid="" ;;
    esac
    printf '%s' "$pid"
}

started_of_line() {
    local line="$1" rest=""
    case "$line" in
        *" "*) rest="${line#* }" ;;
    esac
    # Format ist `<PID> <epoch> <ISO>` — für die Meldung zählt die lesbare Zeit.
    case "$rest" in
        *" "*) rest="${rest#* }" ;;
    esac
    printf '%s' "$rest"
}

is_alive() {
    kill -0 "$1" 2>/dev/null
}

action="${1-}"
[ -n "$action" ] || usage
shift

lock_path=""
holder_pid=""
wait_seconds=0

while [ "$#" -gt 0 ]; do
    case "$1" in
        --lock) [ "$#" -ge 2 ] || usage; lock_path="$2"; shift 2 ;;
        --pid)  [ "$#" -ge 2 ] || usage; holder_pid="$2"; shift 2 ;;
        --wait) [ "$#" -ge 2 ] || usage; wait_seconds="$2"; shift 2 ;;
        *) err "unbekannte Option: $1"; usage ;;
    esac
done

[ -n "$lock_path" ] || { err "fehlendes --lock"; usage; }
[ -n "$holder_pid" ] || { err "fehlendes --pid"; usage; }
case "$holder_pid" in
    *[!0-9]*) err "--pid muss eine Prozessnummer sein: $holder_pid"; exit 1 ;;
esac
case "$wait_seconds" in
    *[!0-9]*) err "--wait muss eine Sekundenzahl sein: $wait_seconds"; exit 1 ;;
esac

# Guard-Verzeichnis für den Stale-Reap. Es liegt neben der Sperrdatei, ist also
# wie diese pro Benutzer geteilt und nicht checkout-lokal.
guard_dir="$lock_path.reap"

# Entfernt eine Sperre, deren Halter nachweislich tot ist — unter einem eigenen
# exklusiven Guard (`mkdir`) und mit Compare-and-Swap auf dem Sperrinhalt.
#
# Warum beides nötig ist (gemessen, 120 Trials): ohne den Guard sehen zwei
# Starter dieselbe tote PID, löschen beide und legen beide neu an — 119 von 120
# Trials endeten mit zwei Gewinnern. Die Anlage allein ist atomar, das
# Beobachten-und-Löschen nicht; der Guard serialisiert genau diesen Abschnitt,
# und der erneute Blick auf den Inhalt verhindert, dass ein Starter eine Sperre
# löscht, die inzwischen einem lebenden Halter gehört.
#
# Rückgabe: 0 = gelöscht; 3 = Inhalt hat sich geändert, nichts gelöscht;
# 1 = ein anderer Reaper arbeitet gerade; 2 = verwaister Guard entfernt.
reap_if_stale() {
    local observed_line="$1"
    local guard_line=""
    local guard_pid=""

    if ! mkdir "$guard_dir" 2>/dev/null; then
        guard_line="$(head -n 1 "$guard_dir/pid" 2>/dev/null || true)"
        guard_pid="$(pid_of_line "$guard_line")"
        if [ -n "$guard_pid" ] && ! is_alive "$guard_pid"; then
            # Ein per SIGKILL beendeter Reaper würde den Guard sonst dauerhaft
            # halten. Fehlt die PID-Datei (Abbruch zwischen mkdir und Schreiben),
            # bleibt der Guard stehen und der Aufruf scheitert fail-closed mit
            # einer Meldung, die den Pfad nennt.
            rm -rf "$guard_dir"
            return 2
        fi
        return 1
    fi

    trap 'rm -rf "$guard_dir"' EXIT
    printf '%s %s\n' "$holder_pid" "$(date +%s)" > "$guard_dir/pid"

    if [ "$(read_lock_line)" = "$observed_line" ]; then
        rm -f "$lock_path"
        rm -rf "$guard_dir"
        trap - EXIT
        return 0
    fi

    rm -rf "$guard_dir"
    trap - EXIT
    return 3
}

case "$action" in
    acquire)
        parent="$(dirname "$lock_path")"
        mkdir -p "$parent" || { err "Verzeichnis nicht anlegbar: $parent"; exit 1; }

        lock_line=""
        holder_of_lock=""
        reap_result=0
        holder_dead=0
        deadline=$(( $(date +%s) + wait_seconds ))

        while :; do
            # Atomar: O_CREAT|O_EXCL über `set -C`. Inhalt und Anlage sind ein
            # Schritt, damit kein Fenster bleibt, in dem eine leere Sperre
            # einem anderen Starter als frei erscheint.
            if ( set -C; printf '%s %s %s\n' \
                    "$holder_pid" "$(date +%s)" "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" \
                    > "$lock_path" ) 2>/dev/null; then
                log "Sperre erhalten: $lock_path (Halter PID $holder_pid)"
                exit 0
            fi

            lock_line="$(read_lock_line)"
            holder_of_lock="$(pid_of_line "$lock_line")"
            holder_dead=0

            if [ -n "$holder_of_lock" ] && [ "$holder_of_lock" = "$holder_pid" ]; then
                log "Sperre hält bereits dieser Prozess (PID $holder_pid): $lock_path"
                exit 0
            fi

            if [ -n "$holder_of_lock" ] && ! is_alive "$holder_of_lock"; then
                holder_dead=1
                reap_result=0
                reap_if_stale "$lock_line" || reap_result=$?
                case "$reap_result" in
                    0)
                        log "Verwaiste Sperre übernommen (PID $holder_of_lock läuft nicht mehr): $lock_path"
                        continue
                        ;;
                    3)
                        # Inhalt hat sich unter dem Guard geändert: die Schleife
                        # entscheidet neu (frischer Halter oder nächster Versuch).
                        continue
                        ;;
                    *)
                        # Ein anderer Starter reapt gerade oder ein verwaister
                        # Guard wurde entfernt: normal weiter (Deadline/Sleep).
                        ;;
                esac
            fi

            if [ "$(date +%s)" -ge "$deadline" ]; then
                if [ -n "$holder_of_lock" ] && [ "$holder_dead" = "0" ]; then
                    err "die E2E-Sperre ist belegt: $lock_path"
                    err "Halter: PID $holder_of_lock, gestartet $(started_of_line "$lock_line") — dieser Prozess lebt noch."
                    err "Gehört die PID inzwischen einem fremden Prozess (PID-Reuse), Datei entfernen: rm -f '$lock_path'"
                elif [ -n "$holder_of_lock" ]; then
                    err "die E2E-Sperre gehört PID $holder_of_lock, die nicht mehr läuft, ließ sich aber nicht übernehmen: $lock_path"
                    err "Ursache ist der Reap-Guard '$guard_dir'. Inhalt prüfen, dann entfernen: rm -rf '$guard_dir' '$lock_path'"
                else
                    err "die E2E-Sperre ist belegt, ihr Inhalt ist aber nicht lesbar: $lock_path"
                    err "Das passiert nach einem Absturz zwischen Anlegen und Schreiben. Inhalt prüfen, dann entfernen: rm -f '$lock_path' (ggf. auch rm -rf '$guard_dir')"
                fi
                err "Ein zweiter Start würde die E2E-DB mitten im Lauf des ersten zurücksetzen."
                err "Stattdessen warten: E2E_LOCK_WAIT_SECONDS=<Sekunden> bash scripts/e2e-up.sh"
                exit 3
            fi

            sleep 1
        done
        ;;
    release)
        if [ ! -f "$lock_path" ]; then
            log "Keine Sperre vorhanden: $lock_path"
            exit 0
        fi

        lock_line="$(read_lock_line)"
        holder_of_lock="$(pid_of_line "$lock_line")"

        if [ -n "$holder_of_lock" ] && [ "$holder_of_lock" != "$holder_pid" ] && is_alive "$holder_of_lock"; then
            err "die Sperre gehört PID $holder_of_lock, nicht PID $holder_pid — nicht freigegeben: $lock_path"
            exit 3
        fi

        rm -f "$lock_path"
        log "Sperre freigegeben: $lock_path"
        ;;
    *)
        err "unbekannte Aktion: $action"
        usage
        ;;
esac
