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
# die Sperre steht damit über den ganzen Lauf, nicht nur über den Reset. Ein
# mit SIGKILL beendeter Lauf hinterlässt keine wirksame Sperre, sondern eine
# Datei mit toter PID — der nächste Aufruf erkennt das (Probe per `kill -0`)
# und übernimmt die Sperre. Eine Sperrdatei mit lesbarem, lebendem Halter
# lässt den nächsten Start abbrechen (Exit 3), statt die DB zu zerstören.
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

case "$action" in
    acquire)
        parent="$(dirname "$lock_path")"
        mkdir -p "$parent" || { err "Verzeichnis nicht anlegbar: $parent"; exit 1; }

        lock_line=""
        holder_of_lock=""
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

            if [ -n "$holder_of_lock" ] && ! is_alive "$holder_of_lock"; then
                log "Verwaiste Sperre übernommen (PID $holder_of_lock läuft nicht mehr): $lock_path"
                rm -f "$lock_path"
                continue
            fi

            if [ -n "$holder_of_lock" ] && [ "$holder_of_lock" = "$holder_pid" ]; then
                log "Sperre hält bereits dieser Prozess (PID $holder_pid): $lock_path"
                exit 0
            fi

            if [ "$(date +%s)" -ge "$deadline" ]; then
                if [ -n "$holder_of_lock" ]; then
                    err "die E2E-Sperre ist belegt: $lock_path"
                    err "Halter: PID $holder_of_lock, gestartet $(started_of_line "$lock_line") — dieser Prozess lebt noch."
                else
                    err "die E2E-Sperre ist belegt, ihr Inhalt ist aber nicht lesbar: $lock_path"
                    err "Das passiert nach einem Absturz zwischen Anlegen und Schreiben. Inhalt prüfen, dann entfernen: rm -f '$lock_path'"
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
