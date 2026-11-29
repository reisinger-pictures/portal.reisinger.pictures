<?php

declare(strict_types=1);

namespace App\Services\Ea;

use Closure;
use Illuminate\Support\Facades\Log;
use Symfony\Component\Process\Process;
use Throwable;

/**
 * EAR · beratende OCR-Hinweise aus Belegbildern und PDF-Belegen (D-82).
 *
 * Die Erkennung läuft lokal über Tesseract mit deutschen Sprachdaten im
 * Deployment-Image. PDFs werden vorher mit poppler (`pdftoppm`) rasterisiert;
 * ImageMagick ist dafür ungeeignet, weil Debian den PDF-Coder per Policy
 * deaktiviert. Das Ergebnis ist ausschließlich ein Vorschlag: es wird nie in
 * Buchungen übernommen und überschreibt keine serverseitigen Werte. Fehlt
 * Tesseract oder poppler in einer Umgebung, liefern `recognise()` /
 * `recognisePdf()` null und der Endpunkt meldet OCR als nicht verfügbar — ein
 * Upload darf daran nicht scheitern.
 */
final class EaReceiptOcrService
{
    private const TIMEOUT_SECONDS = 20;

    /** Lange Kante der Rasterung; die einzige Auflösungssteuerung, sie begrenzt Speicher/CPU. */
    private const PDF_SCALE_TO = 3000;

    /** Obergrenze für die gerasterte PNG-Datei, bevor sie in den Speicher gelesen wird. */
    public const MAX_RASTER_BYTES = 12 * 1024 * 1024;

    /**
     * @param  (Closure(string): string|null)|null  $runner  nur für Tests; ohne Runner wird Tesseract aufgerufen
     * @param  (Closure(string): array{png: string|null, failure: 'raster'|'too_large'|null})|null  $rasteriser  nur für Tests; ohne Rasteriser wird pdftoppm aufgerufen
     */
    public function __construct(
        private readonly ?Closure $runner = null,
        private readonly ?Closure $rasteriser = null,
    ) {}

    /** Rückwärtskompatibler Wrapper: null bei fehlendem Text oder fehlender Umgebung. */
    public function recognise(string $bytes): ?string
    {
        return $this->runTesseract($bytes)['text'];
    }

    /**
     * Bildbeleg mit unterscheidbarer Ursache — dieselbe Typisierung wie beim
     * PDF-Pfad, damit die Analyse „kein Text" von „Werkzeug fehlt" trennt.
     *
     * @return array{text: string|null, failure: 'environment'|'no_text'|null}
     */
    public function inspectImage(string $bytes): array
    {
        return $this->runTesseract($bytes);
    }

    /**
     * Tesseract-Ergebnis mit unterscheidbarer Ursache: fehlende/kaputte
     * Werkzeuge (`environment`) sind kein „kein Text erkannt" (`no_text`).
     *
     * @return array{text: string|null, failure: 'environment'|'no_text'|null}
     */
    private function runTesseract(string $bytes): array
    {
        try {
            if ($this->runner !== null) {
                $text = ($this->runner)($bytes);

                return ['text' => $text, 'failure' => $text === null ? 'no_text' : null];
            }

            $process = new Process(['tesseract', 'stdin', 'stdout', '-l', 'deu']);
            $process->setInput($bytes);
            $process->setTimeout(self::TIMEOUT_SECONDS);
            $process->mustRun();
        } catch (Throwable) {
            return ['text' => null, 'failure' => 'environment'];
        }

        $text = trim($process->getOutput());

        return $text === '' ? ['text' => null, 'failure' => 'no_text'] : ['text' => $text, 'failure' => null];
    }

    /**
     * PDF-Beleg: erste Seite rastern, dann denselben Tesseract-Pfad nutzen.
     *
     * Bewusst nur die erste Seite: `hints()` nimmt den letzten €-Betrag des
     * Textes, eine mehrseitige Sammlung würde also Belegnummer von Seite 1 mit
     * dem Betrag einer späteren Seite paaren. Verschlüsselte oder beschädigte
     * PDFs liefern null; der Endpunkt antwortet dann mit `supported: false`.
     */
    public function recognisePdf(string $bytes): ?string
    {
        return $this->inspectPdf($bytes)['text'];
    }

    /**
     * Wie `recognisePdf()`, aber mit unterscheidbarer Fehlerursache:
     * `raster` (verschlüsselt, beschädigt, poppler fehlt), `too_large`
     * (gültiges, aber zu großes Raster), `environment` (Tesseract fehlt/kaputt)
     * oder `no_text` (gelesene Seite ohne erkennbaren Text).
     *
     * @return array{text: string|null, failure: 'raster'|'too_large'|'environment'|'no_text'|null}
     */
    public function inspectPdf(string $bytes): array
    {
        $raster = $this->rasteriser !== null
            ? ($this->rasteriser)($bytes)
            : $this->rasteriseFirstPage($bytes);

        if ($raster['png'] === null || $raster['png'] === '') {
            return ['text' => null, 'failure' => $raster['failure'] ?? 'raster'];
        }

        $tesseract = $this->runTesseract($raster['png']);

        return ['text' => $tesseract['text'], 'failure' => $tesseract['failure']];
    }

    /**
     * Gepinnte pdftoppm-Argumente: nur Seite 1, ohne Passwort-Prompt (stdin
     * trägt die PDF-Bytes), PNG-Ausgabe. `-scale-to` ist die einzige
     * Auflösungssteuerung; `-r` wäre daneben irreführend.
     *
     * @return list<string>
     */
    public static function rasterCommand(string $prefix): array
    {
        return [
            'pdftoppm',
            '-f', '1',
            '-l', '1',
            '-scale-to', (string) self::PDF_SCALE_TO,
            '-png',
            '-singlefile',
            '-',
            $prefix,
        ];
    }

    /** `-singlefile` schreibt genau eine Datei: `<prefix>.png`. */
    public static function rasterOutputPath(string $prefix): string
    {
        return $prefix.'.png';
    }

    /**
     * Rasterdatei prüfen und erst dann lesen, wenn sie die Obergrenze einhält.
     *
     * @return array{png: string|null, failure: 'raster'|'too_large'|null}
     */
    public static function rasterFileResult(string $pngPath): array
    {
        if (! is_file($pngPath)) {
            return ['png' => null, 'failure' => 'raster'];
        }

        clearstatcache(true, $pngPath);
        $size = filesize($pngPath);

        if ($size === false || $size === 0) {
            return ['png' => null, 'failure' => 'raster'];
        }

        if ($size > self::MAX_RASTER_BYTES) {
            return ['png' => null, 'failure' => 'too_large'];
        }

        $png = file_get_contents($pngPath);

        return $png === false || $png === ''
            ? ['png' => null, 'failure' => 'raster']
            : ['png' => $png, 'failure' => null];
    }

    /**
     * Erste PDF-Seite rastern; `raster` bei fehlendem poppler, Passwort oder
     * Defekt, `too_large` bei einem Raster über MAX_RASTER_BYTES.
     *
     * @return array{png: string|null, failure: 'raster'|'too_large'|null}
     */
    private function rasteriseFirstPage(string $bytes): array
    {
        $prefix = tempnam(sys_get_temp_dir(), 'ea-ocr-');

        if ($prefix === false) {
            return ['png' => null, 'failure' => 'raster'];
        }

        // tempnam legt eine Platzhalterdatei an; pdftoppm braucht nur den
        // eindeutigen Präfix. Die PDF-Bytes gehen über stdin, damit keine
        // Klartextdatei in /tmp liegt.
        self::removeTempFile($prefix);

        $pngPath = self::rasterOutputPath($prefix);

        try {
            $process = new Process(self::rasterCommand($prefix));
            $process->setInput($bytes);
            $process->setTimeout(self::TIMEOUT_SECONDS);
            $process->mustRun();

            return self::rasterFileResult($pngPath);
        } catch (Throwable) {
            return ['png' => null, 'failure' => 'raster'];
        } finally {
            self::removeTempFile($pngPath);
        }
    }

    private static function removeTempFile(string $path): void
    {
        if (! is_file($path)) {
            return;
        }

        if (! @unlink($path)) {
            Log::warning('EA-OCR: temporäre Rasterdatei konnte nicht entfernt werden.', ['path' => $path]);
        }
    }

    /**
     * Gepinnte Muster für Belegnummer, Datum und Betrag. Alle Werte sind
     * Vorschläge; die Buchung bleibt Sache des Benutzers.
     *
     * @return array{receipt_no: string|null, date: string|null, amount_cents: int|null}
     */
    public function hints(string $text): array
    {
        $receiptNo = null;

        if (preg_match('/(?:Beleg|Rechnung|Rg)[-\s]?(?:Nr\.?|Nummer)\s*[:#]?\s*([A-Z0-9][A-Z0-9\-\/]{2,31})/iu', $text, $match) === 1) {
            $receiptNo = strtoupper(trim($match[1]));
        }

        $date = null;

        if (preg_match('/\b(\d{1,2})\.(\d{1,2})\.(\d{4})\b/', $text, $match) === 1
            && checkdate((int) $match[2], (int) $match[1], (int) $match[3])) {
            $date = sprintf('%04d-%02d-%02d', (int) $match[3], (int) $match[2], (int) $match[1]);
        }

        $amountCents = null;

        if (preg_match_all('/(\d{1,3}(?:[.\s]\d{3})*|\d+)[,.](\d{2})\s*€/u', $text, $matches, PREG_SET_ORDER) > 0) {
            $last = end($matches);
            $euros = (int) str_replace(['.', ' '], '', $last[1]);
            $amountCents = $euros * 100 + (int) $last[2];
        }

        return [
            'receipt_no' => $receiptNo,
            'date' => $date,
            'amount_cents' => $amountCents,
        ];
    }

    /**
     * Betragskandidaten in ganzen Cent mit Text-Offsets (Portal #180).
     *
     * Erkannt werden deutsche (`1.234,56`, `1234,56`, `1 234,56`) und
     * US-Formatierungen (`1,234.56`), Vorzeichen vor (`-12,34`) und nach
     * (`12,34-`) der Zahl sowie Klammernegative (`(12,34)`). Es werden
     * ausschließlich ganze Cent berechnet — kein Float und kein Runden; die
     * Offsets sind Byte-Offsets im übergebenen Text.
     *
     * Absichtlich ohne Rollen und ohne Vergleich mit einem Entwurf: das ist
     * die Betragsprüfung, die `analysis()` interpretiert.
     *
     * @return list<array{start: int, end: int, cents: int}>
     */
    public function scanAmounts(string $text): array
    {
        // Datumsangaben (`15.05.2026`) tragen Punkt und zwei Ziffern und sähen
        // sonst wie `15.05` aus. Sie werden durch Leerzeichen gleicher Länge
        // ersetzt, damit alle übrigen Offsets unverändert bleiben.
        $text = (string) preg_replace_callback(
            '/\b\d{1,2}\.\d{1,2}\.\d{2,4}\b/u',
            static fn (array $match): string => str_repeat(' ', strlen($match[0])),
            $text,
        );

        $number = '\d{1,3}(?:\.\d{3})+,\d{2}'
            .'|\d{1,3}(?:,\d{3})+\.\d{2}'
            .'|\d{1,3}(?: \d{3})+,\d{2}'
            .'|\d{1,3}(?: \d{3})+\.\d{2}'
            .'|\d+,\d{2}'
            .'|\d+\.\d{2}';

        $pattern = '/(?<![\d.,])(?:'
            .'\(\s*(?:'.$number.')\s*\)'
            .'|-\s*(?:'.$number.')'
            .'|(?:'.$number.')\s*-'
            .'|(?:'.$number.')'
            .')(?![\d])/u';

        if (preg_match_all($pattern, $text, $matches, PREG_OFFSET_CAPTURE) === 0) {
            return [];
        }

        $amounts = [];

        foreach ($matches[0] as [$token, $offset]) {
            $cents = $this->centsFromToken($token);

            if ($cents === null) {
                continue;
            }

            $amounts[] = [
                'start' => (int) $offset,
                'end' => (int) $offset + strlen($token),
                'cents' => $cents,
            ];
        }

        return $amounts;
    }

    /**
     * Vergleich der erkannten Beträge mit dem Entwurf (Portal #183).
     *
     * Ohne Erwartungswert bleibt der Ausgang `unclear`; ein gefundener Betrag
     * gilt nur dann als bestätigt, wenn er dem Entwurf in Cent entspricht und
     * das gefundene Datum — sofern beide Seiten eines haben — dazu passt.
     * Es wird nichts übernommen: der Entwurf bleibt unverändert.
     *
     * @return array{
     *     status: string,
     *     reason: string|null,
     *     date: string|null,
     *     external_receipt_no: string|null,
     *     amount_cents: int|null,
     *     candidates: list<array{start: int, end: int, cents: int, role: string, matches_draft: bool}>
     * }
     */
    public function analysis(string $text, ?int $expectedAmountCents, ?string $expectedDate): array
    {
        $hints = $this->hints($text);
        $candidates = [];
        $amount = null;

        foreach ($this->scanAmounts($text) as $candidate) {
            $matchesDraft = $expectedAmountCents !== null && $candidate['cents'] === $expectedAmountCents;
            $candidates[] = [
                'start' => $candidate['start'],
                'end' => $candidate['end'],
                'cents' => $candidate['cents'],
                'role' => 'position',
                'matches_draft' => $matchesDraft,
            ];
            $amount = $candidate['cents'];
        }

        $date = $hints['date'];
        $dateMismatch = $expectedDate !== null && $date !== null && $date !== $expectedDate;

        [$status, $reason] = match (true) {
            $expectedAmountCents === null => ['unclear', 'Kein Entwurf zum Vergleich hinterlegt.'],
            $amount === null => ['unclear', 'Kein Betrag im Beleg erkannt.'],
            $amount === $expectedAmountCents && ! $dateMismatch => ['ok', null],
            default => ['deviation', null],
        };

        return [
            'status' => $status,
            'reason' => $reason,
            'date' => $date,
            'external_receipt_no' => $hints['receipt_no'],
            'amount_cents' => $amount,
            'candidates' => $candidates,
        ];
    }

    /**
     * `1.234,56` / `1234,56` / `1 234,56` / `1,234.56` → ganze Cent.
     * Vorzeichen stehen vor oder hinter der Zahl oder als Klammernegative.
     * Ohne Dezimalteil gibt es keinen Kandidaten — Beträge werden nie geraten.
     */
    private function centsFromToken(string $token): ?int
    {
        $trimmed = trim($token);
        $negative = str_starts_with($trimmed, '-')
            || str_ends_with($trimmed, '-')
            || (str_starts_with($trimmed, '(') && str_ends_with($trimmed, ')'));

        $digits = preg_replace('/[^\d.,]/', '', $trimmed);

        if (! is_string($digits) || $digits === '') {
            return null;
        }

        $comma = strrpos($digits, ',');
        $dot = strrpos($digits, '.');
        $decimalPosition = max($comma === false ? -1 : $comma, $dot === false ? -1 : $dot);

        if ($decimalPosition < 0) {
            return null;
        }

        $decimals = substr($digits, $decimalPosition + 1);

        if (preg_match('/^\d{2}$/', $decimals) !== 1) {
            return null;
        }

        $euros = str_replace([',', '.'], '', substr($digits, 0, $decimalPosition));

        if ($euros === '' || preg_match('/^\d+$/', $euros) !== 1) {
            return null;
        }

        $cents = (int) $euros * 100 + (int) $decimals;

        return $negative ? -$cents : $cents;
    }
}
