<?php

declare(strict_types=1);

namespace App\Services\Ea;

use Closure;
use Illuminate\Support\Facades\Log;
use Symfony\Component\Process\Process;
use Throwable;

/**
 * EAR · beratende OCR-Analyse aus Belegbildern und PDF-Belegen (D-82, #180).
 *
 * Die Erkennung läuft lokal über Tesseract mit deutschen Sprachdaten im
 * Deployment-Image. PDFs werden zuerst mit poppler (`pdftotext -layout`, nur
 * Seite 1) gelesen — für Text-PDFs der billigere Weg ohne Rasterung und ohne
 * zusätzlichen Speicher. Erst wenn dort kein Text steht, wird gerastert
 * (`pdftoppm`) und Tesseract-deu darauf angewendet; ImageMagick ist dafür
 * ungeeignet, weil Debian den PDF-Coder per Policy deaktiviert.
 *
 * Das Ergebnis ist ausschließlich eine Prüfung: es wird nie in Buchungen
 * übernommen, überschreibt keine serverseitigen Werte und leitet unsere
 * `receipt_no` nicht aus dem Text ab. Fehlt ein Werkzeug in einer Umgebung,
 * liefert `inspectPdf()` / `inspectImage()` einen typisierten Grund — ein
 * Upload darf daran nicht scheitern.
 */
final class EaReceiptOcrService
{
    private const TIMEOUT_SECONDS = 20;

    /** Lange Kante der Rasterung; die einzige Auflösungssteuerung, sie begrenzt Speicher/CPU. */
    private const PDF_SCALE_TO = 3000;

    /** Obergrenze für die gerasterte PNG-Datei, bevor sie in den Speicher gelesen wird. */
    public const MAX_RASTER_BYTES = 12 * 1024 * 1024;

    /** Letzte 120 Zeichen vor einem Betrag sind der Label-Kontext; mehr braucht keine Rolle. */
    private const LABEL_CONTEXT_CHARS = 120;

    /** Obergrenze für dekodierte Pixel vor der GD-Vorverarbeitung (16 MP). */
    private const OCR_PREPROCESS_MAX_PIXELS = 16_000_000;

    /** Obergrenze für das vergrößerte GD-Ergebnis (8 MP), damit Speicher/CPU begrenzt bleiben. */
    private const OCR_PREPROCESS_MAX_OUTPUT_PIXELS = 8_000_000;

    /** Nur Raster mit kürzerer langer Kante werden vor Tesseract vergrößert. */
    private const OCR_PREPROCESS_MAX_EDGE = 2000;

    /** Ganzzahliger Maximalfaktor der Vergrößerung (begrenzt Speicher/CPU). */
    private const OCR_PREPROCESS_MAX_FACTOR = 4;

    private const TOTAL_LABEL = '/\b(Summe|Gesamt(?:betrag|summe)?|Endbetrag|Zahlbetrag|Total|Amount due|Total amount|abgebucht|Abbuchung)\b/iu';

    private const CREDIT_LABEL = '/\b(Gutschrift|Credit Note|Korrektur|Rabatt|Skonto|Nachlass)\b/iu';

    private const TAX_LABEL = '/\b(USt\.?|MwSt\.?|Umsatzsteuer|Mehrwertsteuer|VAT)\b/iu';

    private const NET_LABEL = '/\b(Netto(?:betrag)?)\b/iu';

    /**
     * @param  (Closure(string): string|null)|null  $runner  nur für Tests; ohne Runner wird Tesseract aufgerufen
     * @param  (Closure(string): array{png: string|null, failure: 'raster'|'too_large'|null})|null  $rasteriser  nur für Tests; ohne Rasteriser wird pdftoppm aufgerufen
     * @param  (Closure(string): string|null)|null  $textExtractor  nur für Tests; ohne Extraktor wird pdftotext aufgerufen
     */
    public function __construct(
        private readonly ?Closure $runner = null,
        private readonly ?Closure $rasteriser = null,
        private readonly ?Closure $textExtractor = null,
    ) {}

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
            // Nur der echte CLI-Pfad wird vorverarbeitet; injizierte Test-Runner
            // erhalten weiterhin die unveränderten Bytes.
            $process->setInput(self::prepareRasterForOcr($bytes));
            $process->setTimeout(self::TIMEOUT_SECONDS);
            $process->mustRun();
        } catch (Throwable) {
            return ['text' => null, 'failure' => 'environment'];
        }

        $text = trim($process->getOutput());

        return $text === '' ? ['text' => null, 'failure' => 'no_text'] : ['text' => $text, 'failure' => null];
    }

    /**
     * Begrenzte GD-Vorverarbeitung kleiner Raster für Tesseract: Graustufen +
     * ganzzahlige Vergrößerung mit IMG_BILINEAR_FIXED (IMG_BICUBIC_FIXED
     * liefert bei kleinen Bildern false). Der Faktor ist der größte Wert in
     * `1..min(4, ceil(2000 / lange Kante))`, für den das Ergebnis höchstens
     * 8 Mio. Pixel hat; bei Faktor 1 (z. B. 1999×1001) bleibt das Original
     * unangetastet und wird nicht einmal in Graustufen umgewandelt. Große
     * Raster, zu viele Pixel und GD-Fehler liefern ebenfalls die Originalbytes;
     * imagedestroy ist unter PHP 8.5 veraltet und wird nicht aufgerufen.
     */
    public static function prepareRasterForOcr(string $bytes): string
    {
        if (! function_exists('getimagesizefromstring')
            || ! function_exists('imagecreatefromstring')
            || ! function_exists('imagefilter')
            || ! function_exists('imagescale')
            || ! function_exists('imagepng')) {
            return $bytes;
        }

        $dimensions = self::rasterDimensions($bytes);
        if ($dimensions === null) {
            return $bytes;
        }

        [$width, $height] = $dimensions;
        $longest = max($width, $height);

        if ($width <= 0
            || $height <= 0
            || ($width * $height) > self::OCR_PREPROCESS_MAX_PIXELS
            || $longest >= self::OCR_PREPROCESS_MAX_EDGE) {
            return $bytes;
        }

        $sourcePixels = $width * $height;
        $factor = min(self::OCR_PREPROCESS_MAX_FACTOR, (int) ceil(self::OCR_PREPROCESS_MAX_EDGE / $longest));
        while ($factor > 1 && ($sourcePixels * $factor * $factor) > self::OCR_PREPROCESS_MAX_OUTPUT_PIXELS) {
            $factor--;
        }

        if ($factor <= 1) {
            return $bytes;
        }

        set_error_handler(static fn (): bool => true);
        try {
            $image = imagecreatefromstring($bytes);
        } finally {
            restore_error_handler();
        }
        if (! $image instanceof \GdImage) {
            return $bytes;
        }

        $buffered = false;
        try {
            if (! @imagefilter($image, IMG_FILTER_GRAYSCALE)) {
                return $bytes;
            }

            $scaled = @imagescale($image, $width * $factor, $height * $factor, IMG_BILINEAR_FIXED);
            if (! $scaled instanceof \GdImage) {
                return $bytes;
            }

            ob_start();
            $buffered = true;
            if (@imagepng($scaled) !== true) {
                return $bytes;
            }

            $png = ob_get_clean();
            $buffered = false;

            return $png === false || $png === '' ? $bytes : $png;
        } catch (Throwable) {
            return $bytes;
        } finally {
            if ($buffered) {
                ob_end_clean();
            }
        }
    }

    /** @return array{0: int, 1: int}|null */
    private static function rasterDimensions(string $bytes): ?array
    {
        set_error_handler(static fn (): bool => true);
        try {
            $size = getimagesizefromstring($bytes);
        } finally {
            restore_error_handler();
        }

        return is_array($size) && isset($size[0], $size[1])
            ? [(int) $size[0], (int) $size[1]]
            : null;
    }

    /**
     * PDF-Beleg: zuerst der billigere Text-Pfad (`pdftotext -layout`), erst bei
     * leerem Text rastern und Tesseract-deu anwenden.
     *
     * Bewusst nur die erste Seite: eine mehrseitige Sammlung würde Belegnummer
     * von Seite 1 mit dem Betrag einer späteren Seite paaren. Verschlüsselte
     * oder beschädigte PDFs liefern einen typisierten Grund; der Endpunkt
     * antwortet dann mit `unsupported`.
     *
     * @return array{text: string|null, failure: 'raster'|'too_large'|'environment'|'no_text'|null}
     */
    public function inspectPdf(string $bytes): array
    {
        $layoutText = $this->textExtractor !== null
            ? ($this->textExtractor)($bytes)
            : $this->extractLayoutText($bytes);

        // A text layer that only contains whitespace — notably a bare form
        // feed (`\f`) from an image-only PDF — is no text. Default `trim()`
        // does not strip `\f`, so checking it alone would wrongly accept the
        // form feed and skip the raster + Tesseract path (#361).
        $hasTextLayer = $layoutText !== null
            && preg_replace('/\s+/u', '', $layoutText) !== '';

        if ($hasTextLayer) {
            return ['text' => trim($layoutText, " \t\n\r\0\x0B\f"), 'failure' => null];
        }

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
     * Gepinnte pdftotext-Argumente: nur Seite 1, Layout erhalten (Spalten
     * bleiben Zeilen), PDF über stdin, Text nach stdout. Kein Python, kein
     * Markdown-Umweg — Zahlen und ihre Beschriftung bleiben in einer Zeile.
     *
     * @return list<string>
     */
    public static function layoutTextCommand(): array
    {
        return [
            'pdftotext',
            '-layout',
            '-f', '1',
            '-l', '1',
            '-',
            '-',
        ];
    }

    /** Erste Seite als Text; null bei fehlendem poppler, Passwort oder Defekt. */
    private function extractLayoutText(string $bytes): ?string
    {
        try {
            $process = new Process(self::layoutTextCommand());
            $process->setInput($bytes);
            $process->setTimeout(self::TIMEOUT_SECONDS);
            $process->mustRun();
        } catch (Throwable) {
            return null;
        }

        $text = trim($process->getOutput());

        return $text === '' ? null : $text;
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
     * Externe Belegnummer aus dem Text (Portal #180).
     *
     * Ausdrücklich **nicht** unsere `receipt_no`: die vom Portal vergebene
     * Nummer ist die einzige Zuordnungsnummer und wird nie aus OCR-Text
     * abgeleitet. Hier wird nur die gedruckte Referenz als Hinweis gelesen;
     * fehlt sie, ist das kein Fehler.
     */
    public function externalReceiptNo(string $text): ?string
    {
        $pattern = '/(?:Beleg|Rechnung|Rg\.?|Invoice|INV|Gutschrift|Credit Note|Korrektur)'
            .'[-\s]*(?:Nr\.?|Nummer|No\.?|Number|#)?\s*[:#]?\s*'
            .'([A-Z0-9][A-Z0-9\-\/]{2,31})/iu';

        if (preg_match($pattern, $text, $match) !== 1) {
            return null;
        }

        return strtoupper(trim($match[1]));
    }

    /**
     * #391: Lieferanten-Vorschlag aus dem Belegtext — ausschließlich ein
     * editierbarer Hinweis für den Anlage-Dialog, nie eine Buchungsquelle.
     *
     * Konservativ in zwei Stufen: zuerst eine ausdrücklich beschriftete Zeile
     * (`Lieferant: …`, `Verkäufer: …`, `Absender: …`, `Firma: …`, `Supplier: …`),
     * sonst eine Zeile mit Rechtsform (GmbH, AG, KG, …) unter den ersten
     * sechs nicht-leeren Zeilen. Adress- und Datumszeilen sowie reine
     * Beleg-Labels („Rechnung …") sind ausgeschlossen; findet sich nichts
     * Eindeutiges, bleibt der Vorschlag `null` und das Feld wird manuell
     * ausgefüllt.
     */
    public function supplier(string $text): ?string
    {
        $lines = array_values(array_filter(
            array_map('trim', preg_split('/\R/u', $text) ?: []),
            static fn (string $line): bool => $line !== '',
        ));

        foreach ($lines as $line) {
            if (preg_match('/^(?:Lieferant|Verkäufer|Absender|Firma|Supplier|Vendor|Company)\s*[:\-–—]\s*(.+)$/iu', $line, $match) === 1) {
                $candidate = $this->supplierCandidate($match[1]);
                if ($candidate !== null) {
                    return $candidate;
                }
            }
        }

        foreach (array_slice($lines, 0, 6) as $line) {
            if (preg_match('/\b\d{1,2}\.\d{1,2}\.\d{4}\b/', $line) === 1) {
                continue;
            }

            if (preg_match('/^(?:Rechnung|Invoice|Beleg|Gutschrift|Auftrag|Lieferschein|Datum|Date|Ansprechpartner)\b/iu', $line) === 1) {
                continue;
            }

            if (preg_match('/\b(GmbH|KGaA|KG|OHG|AG|UG|e\.K\.|Ltd\.|Limited|Inc\.|Corp\.|S\.A\.|B\.V\.|N\.V\.)\.?/u', $line, $match, PREG_OFFSET_CAPTURE) === 1) {
                $candidate = $this->supplierCandidate(substr($line, 0, $match[0][1] + strlen($match[0][0])));

                if ($candidate !== null) {
                    return $candidate;
                }
            }
        }

        return null;
    }

    /** Normalisiert einen Lieferanten-Kandidaten; Adress-/Datumsreste werden verworfen. */
    private function supplierCandidate(string $raw): ?string
    {
        $candidate = trim($raw);

        // „Muster GmbH · Musterstraße 1 · 12345 Musterstadt" → Firmenname.
        $parts = preg_split('/\s*[·|•]\s*/u', $candidate) ?: [];
        if (count($parts) > 1) {
            $candidate = trim($parts[0]);
        }

        $candidate = rtrim($candidate, " \t,-–—:;");

        if (mb_strlen($candidate) < 2 || mb_strlen($candidate) > 80) {
            return null;
        }

        if (preg_match('/\p{L}/u', $candidate) !== 1 || preg_match('/^\d/u', $candidate) === 1) {
            return null;
        }

        if (preg_match('/\b\d{1,2}\.\d{1,2}\.\d{4}\b/', $candidate) === 1) {
            return null;
        }

        return $candidate;
    }

    /** Erstes deutsches Datum `TT.MM.JJJJ` im Text; `null` bei fehlendem/ungültigem Datum. */
    public function documentDate(string $text): ?string
    {
        if (preg_match('/\b(\d{1,2})\.(\d{1,2})\.(\d{4})\b/', $text, $match) !== 1
            || ! checkdate((int) $match[2], (int) $match[1], (int) $match[3])) {
            return null;
        }

        return sprintf('%04d-%02d-%02d', (int) $match[3], (int) $match[2], (int) $match[1]);
    }

    /**
     * Betragskandidaten in ganzen Cent mit Text-Offsets und Rollen (#180).
     *
     * Erkannt werden deutsche (`1.234,56`, `1234,56`, `1 234,56`) und
     * US-Formatierungen (`1,234.56`), Vorzeichen vor (`-12,34`) und nach
     * (`12,34-`) der Zahl sowie Klammernegative (`(12,34)`). Es werden
     * ausschließlich ganze Cent berechnet — kein Float und kein Runden; die
     * Offsets sind UTF-8-Byte-Offsets im übergebenen Text.
     *
     * Rollen kommen aus dem Label derselben Zeile (bzw. der vorigen, wenn die
     * Zeile nur die Zahl trägt): `total`, `tax`, `net` oder `position`.
     * „Gutschrift"/„Credit Note"/„Korrektur" macht einen positiven Betrag
     * negativ, ein Vorzeichen hat Vorrang. Jede Rolle ist ein Hinweis; die
     * Entscheidung über eine Buchung bleibt beim Benutzer.
     *
     * @return list<array{start: int, end: int, cents: int, role: string}>
     */
    public function scanAmounts(string $text): array
    {
        // Datumsangaben (`15.05.2026`) tragen Punkt und zwei Ziffern und sähen
        // sonst wie `15.05` aus. Sie werden durch Leerzeichen gleicher Länge
        // ersetzt, damit alle übrigen Offsets unverändert bleiben.
        $scanText = (string) preg_replace_callback(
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

        if (preg_match_all($pattern, $scanText, $matches, PREG_OFFSET_CAPTURE) === 0) {
            return [];
        }

        $amounts = [];

        foreach ($matches[0] as [$token, $offset]) {
            $cents = $this->centsFromToken($token);

            if ($cents === null) {
                continue;
            }

            $start = (int) $offset;
            $end = $start + strlen($token);
            $context = $this->labelContext($scanText, $start);

            if ($cents > 0 && preg_match(self::CREDIT_LABEL, $context) === 1) {
                $cents = -$cents;
            }

            $amounts[] = [
                'start' => $start,
                'end' => $end,
                'cents' => $cents,
                'role' => $this->roleFor($context, $cents),
            ];
        }

        return $amounts;
    }

    /**
     * Vergleich der erkannten Beträge mit dem Entwurf (Portal #180/#183).
     *
     * Reihenfolge: genau ein gelabelter Gesamtbetrag wird direkt verglichen.
     * Ohne Gesamtbetrag und mit genau zwei Positionen werden `a+b`, `a-b`,
     * `b-a` und `|a|-|b|` geprüft; bestätigt ist der Beleg nur, wenn genau ein
     * Ergebnis zum Entwurf passt. Alles andere ist `unclear` — dann bleiben die
     * Kandidaten sichtbar und es wird nichts übernommen. Ein beidseitig
     * vorhandenes, abweichendes Datum macht aus `ok` eine `deviation`.
     *
     * @return array{
     *     status: string,
     *     reason: string|null,
     *     date: string|null,
     *     external_receipt_no: string|null,
     *     supplier: string|null,
     *     amount_cents: int|null,
     *     candidates: list<array{start: int, end: int, cents: int, role: string, matches_draft: bool}>
     * }
     */
    public function analysis(string $text, ?int $expectedAmountCents, ?string $expectedDate): array
    {
        $scanned = $this->scanAmounts($text);
        $date = $this->documentDate($text);
        $candidates = array_map(
            static fn (array $candidate): array => [...$candidate, 'matches_draft' => false],
            $scanned,
        );

        $totalIndexes = [];
        $positionIndexes = [];

        foreach ($scanned as $index => $candidate) {
            if ($candidate['role'] === 'total') {
                $totalIndexes[] = $index;
            }

            if ($candidate['role'] === 'position') {
                $positionIndexes[] = $index;
            }
        }

        $matched = [];
        $amount = $scanned === [] ? null : $scanned[array_key_last($scanned)]['cents'];

        if ($expectedAmountCents === null) {
            [$status, $reason] = ['unclear', 'Kein Entwurf zum Vergleich hinterlegt.'];
        } elseif (count($totalIndexes) === 1) {
            $amount = $scanned[$totalIndexes[0]]['cents'];
            [$status, $reason] = $this->compareWithDraft($amount, $expectedAmountCents, $date, $expectedDate);

            if ($status === 'ok') {
                $matched = [$totalIndexes[0]];
            }
        } elseif (count($totalIndexes) > 1) {
            [$status, $reason] = ['unclear', 'Mehrere Gesamtbeträge im Beleg erkannt — bitte manuell prüfen.'];
        } elseif (count($positionIndexes) === 2) {
            [$status, $reason, $amount, $matched] = $this->compareTwoPositions(
                $scanned[$positionIndexes[0]]['cents'],
                $scanned[$positionIndexes[1]]['cents'],
                [$positionIndexes[0], $positionIndexes[1]],
                $expectedAmountCents,
                $date,
                $expectedDate,
            );
        } elseif (count($positionIndexes) === 1) {
            $amount = $scanned[$positionIndexes[0]]['cents'];
            [$status, $reason] = $this->compareWithDraft($amount, $expectedAmountCents, $date, $expectedDate);

            if ($status === 'ok') {
                $matched = [$positionIndexes[0]];
            }
        } elseif ($scanned === []) {
            [$status, $reason] = ['unclear', 'Kein Betrag im Beleg erkannt.'];
        } else {
            [$status, $reason] = ['unclear', 'Kein Gesamtbetrag im Beleg erkannt — bitte manuell prüfen.'];
        }

        foreach ($matched as $index) {
            $candidates[$index]['matches_draft'] = true;
        }

        return [
            'status' => $status,
            'reason' => $reason,
            'date' => $date,
            'external_receipt_no' => $this->externalReceiptNo($text),
            'supplier' => $this->supplier($text),
            'amount_cents' => $amount,
            'candidates' => $candidates,
        ];
    }

    /**
     * @return array{0: string, 1: string|null}
     */
    private function compareWithDraft(int $amount, int $expected, ?string $date, ?string $expectedDate): array
    {
        if ($amount !== $expected) {
            return ['deviation', null];
        }

        if ($date !== null && $expectedDate !== null && $date !== $expectedDate) {
            return ['deviation', 'Das erkannte Datum weicht vom Entwurf ab.'];
        }

        return ['ok', null];
    }

    /**
     * Zwei Positionen ohne Gesamtbetrag: nur ein **eindeutiges** Rechenergebnis
     * bestätigt den Beleg. Mehrere passende Ergebnisse sind `unclear`, keines
     * ist eine `deviation` mit der naheliegendsten Summe.
     *
     * @param  list<int>  $indexes
     * @return array{0: string, 1: string|null, 2: int, 3: list<int>}
     */
    private function compareTwoPositions(
        int $a,
        int $b,
        array $indexes,
        int $expected,
        ?string $date,
        ?string $expectedDate,
    ): array {
        $variants = [
            'a+b' => $a + $b,
            'a-b' => $a - $b,
            'b-a' => $b - $a,
            '|a|-|b|' => abs($a) - abs($b),
        ];

        $matching = [];

        foreach ($variants as $value) {
            if ($value === $expected) {
                $matching[$value] = $value;
            }
        }

        if (count($matching) === 1) {
            $matchedValue = (int) array_key_first($matching);
            [$status, $reason] = $this->compareWithDraft($matchedValue, $expected, $date, $expectedDate);

            return [$status, $reason, $matchedValue, $status === 'ok' ? $indexes : []];
        }

        if (count($matching) > 1) {
            return ['unclear', 'Mehrere Rechenwege passen zum Entwurf — bitte manuell prüfen.', $a + $b, []];
        }

        return ['deviation', null, $a + $b, []];
    }

    /**
     * Label-Kontext eines Betrags: der Text derselben Zeile vor der Zahl; trägt
     * die Zeile nur die Zahl (typisch für `pdftotext -layout`), die vorherige
     * nicht-leere Zeile. Mehr als 120 Zeichen Kontext helfen keiner Rolle.
     */
    private function labelContext(string $text, int $start): string
    {
        $lineStart = strrpos(substr($text, 0, $start), "\n");
        $lineStart = $lineStart === false ? 0 : $lineStart + 1;
        $prefix = substr($text, $lineStart, $start - $lineStart);

        if (preg_match('/[A-Za-zÄÖÜäöüß]/u', $prefix) !== 1) {
            $lines = preg_split('/\R/', substr($text, 0, $lineStart)) ?: [];
            $prefix = '';

            for ($index = count($lines) - 1; $index >= 0; $index--) {
                if (trim($lines[$index]) !== '') {
                    $prefix = $lines[$index];
                    break;
                }
            }
        }

        return substr(trim($prefix), -self::LABEL_CONTEXT_CHARS);
    }

    /** Rolle aus dem Label; ein negatives Vorzeichen ist immer eine Position. */
    private function roleFor(string $context, int $cents): string
    {
        if ($cents < 0 || preg_match(self::CREDIT_LABEL, $context) === 1) {
            return 'position';
        }

        if (preg_match(self::TAX_LABEL, $context) === 1) {
            return 'tax';
        }

        if (preg_match(self::NET_LABEL, $context) === 1) {
            return 'net';
        }

        if (preg_match(self::TOTAL_LABEL, $context) === 1) {
            return 'total';
        }

        return 'position';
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
