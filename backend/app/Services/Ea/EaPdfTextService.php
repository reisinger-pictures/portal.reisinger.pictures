<?php

declare(strict_types=1);

namespace App\Services\Ea;

use App\Ea\Reference\EaYear;
use Symfony\Component\Process\Process;
use Throwable;

/**
 * EAR · Inhaltsvergleich der signierten Monats-PDF (Issue #311).
 *
 * Jedes Rendering unterscheidet sich in CreationDate/ModDate; ein Hash- oder
 * Byte-Vergleich gegen einen frischen Download kann deshalb nicht funktionieren.
 * Stattdessen liest dieser Dienst die Textoperatoren der hochgeladenen PDF und
 * die des **jetzt** berechneten Monatsberichts und vergleicht die normalisierte
 * Volltextgleichheit. Damit scheitert eine signierte Fassung, deren Buchungen
 * oder Belege sich seit dem Download geändert haben — jede Zeile, jeder Betrag
 * und jede Belegnummer ist Teil des Textes, ohne eine eigene Werteliste.
 *
 * Der verbindliche Vergleich nutzt ausschließlich `pdftotext -layout`
 * (poppler-utils) für beide PDFs, mit expliziten temporären Dateien, Timeout
 * und Aufräumen im `finally`. Das Binary ist in CI-, E2E- und Produktionsimage
 * vorhanden. Der reine-PHP-Fallback über die WinAnsi-Textoperatoren bleibt
 * nur zur unverbindlichen Texterkennung (z. B. Zeitraum-Vorschau) verfügbar:
 * bei eingebetteter Unicode-Font schreibt bloodpdf CID-Hex-Strings, die der
 * Fallback nicht dekodiert. Ein solcher Teiltext darf niemals einen
 * Monatsabschluss autorisieren.
 *
 * Das ist eine Inhaltsprüfung, keine Ursprungsprüfung: eine extern erzeugte,
 * inhaltlich identische signierte PDF wird akzeptiert. Es wird keine
 * qualifizierte elektronische Signatur behauptet.
 */
final class EaPdfTextService
{
    private const TIMEOUT_SECONDS = 30;

    public function __construct(
        private readonly EaMonthlyReportService $reports,
        private readonly EaPdfService $pdf,
    ) {}

    /**
     * Unverbindliche Texterkennung: primär `pdftotext -layout`, bei
     * fehlendem Binary oder leerem Ergebnis der reine-PHP-Fallback.
     * Nicht für den verbindlichen Inhaltsvergleich verwenden.
     */
    public function extractText(string $pdfBytes): ?string
    {
        if ($pdfBytes === '' || ! str_starts_with($pdfBytes, '%PDF-')) {
            return null;
        }

        return $this->extractWithPdftotext($pdfBytes) ?? $this->extractWithPhp($pdfBytes);
    }

    /**
     * Poppler liest die sichtbaren Textzeilen in Layout-Reihenfolge. Explizite
     * Temp-Dateien, ein Timeout und Aufräumen im `finally` halten den
     * Upload-Pfad begrenzt. Jeder Fehler liefert null; nur der unverbindliche
     * Aufrufer darf auf die PHP-Texterkennung zurückfallen.
     */
    private function extractWithPdftotext(string $pdfBytes): ?string
    {
        $binary = (string) config('ea.pdf_text_binary', 'pdftotext');
        if ($binary === '') {
            return null;
        }

        $directory = sys_get_temp_dir().'/ea-pdftotext-'.bin2hex(random_bytes(8));
        if (! @mkdir($directory, 0700)) {
            return null;
        }

        $input = $directory.'/document.pdf';
        $output = $directory.'/document.txt';

        try {
            if (@file_put_contents($input, $pdfBytes) === false) {
                return null;
            }

            $process = new Process([$binary, '-layout', $input, $output]);
            $process->setTimeout(self::TIMEOUT_SECONDS);
            $process->run();

            if (! $process->isSuccessful()) {
                return null;
            }

            $text = @file_get_contents($output);

            return $text === false || trim($text) === '' ? null : $text;
        } catch (Throwable) {
            return null;
        } finally {
            @unlink($input);
            @unlink($output);
            @rmdir($directory);
        }
    }

    /**
     * Text aus den Seitenströmen lesen. `/Length` aus dem vorangehenden
     * Wörterbuch verhindert, dass ein abschließendes newline verloren geht.
     * Bei jedem Fehler oder ohne Textoperatoren gilt die PDF als nicht
     * prüfbar — der Aufrufer lehnt sie ab, statt leere Texte gleichzusetzen.
     */
    private function extractWithPhp(string $pdfBytes): ?string
    {
        try {
            $text = [];
            $total = 0;
            preg_match_all('/stream\r?\n(.*?)\r?\nendstream/s', $pdfBytes, $matches, PREG_OFFSET_CAPTURE);

            foreach ($matches[1] ?? [] as [$stream, $offset]) {
                if ($total >= 16 * 1024 * 1024) {
                    break;
                }

                $dictionary = substr($pdfBytes, max(0, $offset - 200), 200);

                if (preg_match('/\/Length\s+(\d+)/', $dictionary, $length) === 1
                    && strlen($length[1]) <= 9
                    && (int) $length[1] <= strlen($pdfBytes) - $offset) {
                    $stream = substr($pdfBytes, $offset, (int) $length[1]);
                }

                $limit = min(8 * 1024 * 1024, 16 * 1024 * 1024 - $total);
                set_error_handler(static fn (): bool => true, E_WARNING);
                try {
                    $decoded = gzuncompress($stream, $limit);
                } finally {
                    restore_error_handler();
                }

                $content = $decoded !== false ? $decoded : $stream;
                $total += strlen($content);
                $operators = $this->textOperators($content);

                if ($operators !== []) {
                    $text[] = implode(' ', $operators);
                }
            }

            return $text === [] ? null : implode("\n", $text);
        } catch (Throwable) {
            return null;
        }
    }

    /**
     * Die Literalstrings der `TJ`-Arrays und `Tj`-Operatoren in der
     * Streaming-Reihenfolge. PDF-Escapes werden aufgelöst, damit `\(` und
     * `\(AfA\)` nicht anders gelesen werden als der gezeichnete Text.
     *
     * @return list<string>
     */
    private function textOperators(string $content): array
    {
        $pattern = '/\[((?:[^\[\]\\\\]|\\\\.)*)\]\s*TJ|\(((?:[^()\\\\]|\\\\.)*)\)\s*Tj/s';

        if (preg_match_all($pattern, $content, $matches) === false) {
            return [];
        }

        $strings = [];

        foreach ($matches[1] ?? [] as $index => $array) {
            if ($array !== '') {
                preg_match_all('/\(((?:[^()\\\\]|\\\\.)*)\)/s', $array, $literals);

                foreach ($literals[1] ?? [] as $literal) {
                    $strings[] = $this->unescape($literal);
                }
            }

            $single = $matches[2][$index] ?? '';
            if ($single !== '') {
                $strings[] = $this->unescape($single);
            }
        }

        return $strings;
    }

    /** PDF-Literalstring: `\n`, Oktal und escape-Klammern auflösen. */
    private function unescape(string $literal): string
    {
        $result = '';
        $length = strlen($literal);

        for ($index = 0; $index < $length; $index++) {
            $character = $literal[$index];

            if ($character !== '\\' || $index + 1 >= $length) {
                $result .= $character;

                continue;
            }

            $next = $literal[++$index];
            $simple = [
                'n' => "\n", 'r' => "\r", 't' => "\t", 'b' => "\b", 'f' => "\f",
                '(' => '(', ')' => ')', '\\' => '\\',
            ];

            if (isset($simple[$next])) {
                $result .= $simple[$next];

                continue;
            }

            if ($next >= '0' && $next <= '7') {
                $octal = $next;
                for ($digits = 0; $digits < 2 && $index + 1 < $length
                    && $literal[$index + 1] >= '0' && $literal[$index + 1] <= '7'; $digits++) {
                    $octal .= $literal[++$index];
                }
                $result .= chr(octdec($octal) & 0xFF);

                continue;
            }

            if ($next === "\n") {
                continue;
            }

            if ($next === "\r") {
                if ($index + 1 < $length && $literal[$index + 1] === "\n") {
                    $index++;
                }

                continue;
            }

            $result .= $next;
        }

        return $result;
    }

    /**
     * Layout-Leerzeichen, Seitenumbrüche und Einrückungen sind
     * Darstellungsdetails. Alle Whitespace-Läufe werden zu einem Leerzeichen;
     * die Reihenfolge der Wörter bleibt erhalten. Ohne `u`-Modifier, weil
     * WinAnsi-Core-Fonts das Euro-Zeichen als einzelnes Byte (0x80) schreiben.
     */
    public function normalize(?string $text): string
    {
        if ($text === null) {
            return '';
        }

        $words = preg_split('/\s+/', $text);

        return $words === false ? '' : trim(implode(' ', $words));
    }

    /**
     * Volltextgleichheit mit dem gerade berechneten Monatsbericht. Ein
     * unlesbares PDF oder ein Extraktor ohne Text ist immer ein Fehlschlag —
     * nie eine stillschweigend akzeptierte leere Übereinstimmung.
     */
    public function matchesCurrentReport(string $uploadedBytes, int $year, int $month): bool
    {
        $uploaded = $this->extractForComparison($uploadedBytes);
        if ($uploaded === null) {
            return false;
        }

        $current = $this->extractForComparison($this->pdf->monthly($this->reports->statement($year, $month)));

        return $current !== null && hash_equals($current, $uploaded);
    }

    /**
     * No partial extraction or empty equality can bind a signed monthly PDF.
     * Reject explicit undecodable glyphs; never substitute WinAnsi-only text.
     */
    private function extractForComparison(string $pdfBytes): ?string
    {
        if (! str_starts_with($pdfBytes, '%PDF-')) {
            return null;
        }

        $text = $this->extractWithPdftotext($pdfBytes);

        if ($text === null || preg_match('/[\\x00\\x{FFFD}]/u', $text) !== 0) {
            return null;
        }

        $normalized = $this->normalize($text);

        return $normalized === '' ? null : $normalized;
    }

    /**
     * Zeitraum einer Monatsbericht-PDF aus ihrem eigenen Text (#398).
     *
     * Die gerenderte Fassung trägt genau eine Kopfzeile
     * `Zeitraum: <Monat>/<Jahr>` (EaPdfService::monthly()); alle
     * `Zeitraum:`-Treffer müssen denselben, buchbaren Zeitraum nennen.
     * Kein, mehrere verschiedene oder ungültige Zeiträume ergeben `null` —
     * der Aufrufer fällt dann auf die Vorschau zurück und rät nie.
     *
     * @return array{year: int, month: int}|null
     */
    public function monthlyReportPeriod(string $uploadedBytes): ?array
    {
        $text = $this->normalize($this->extractText($uploadedBytes));

        if ($text === '' || ! str_contains($text, 'Monatsbericht')) {
            return null;
        }

        if (preg_match_all('/Zeitraum:\s*(\d{1,2})\/(\d{4})\b/', $text, $matches) === false) {
            return null;
        }

        $periods = [];

        foreach ($matches[1] as $index => $month) {
            $year = (int) $matches[2][$index];
            $month = (int) $month;

            if ($month < 1 || $month > 12 || ! EaYear::accepts($year)) {
                return null;
            }

            $periods[$year.'-'.$month] = ['year' => $year, 'month' => $month];
        }

        return count($periods) === 1 ? array_values($periods)[0] : null;
    }
}
