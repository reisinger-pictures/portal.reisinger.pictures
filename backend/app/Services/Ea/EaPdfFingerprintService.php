<?php

declare(strict_types=1);

namespace App\Services\Ea;

use App\Services\OfferTokenService;
use Illuminate\Support\Str;

/**
 * EAR · Inhaltsbindung für extern zu signierende Berichtigungs-PDFs.
 *
 * Der Marker wird NACH den unveränderten PDF-Bytes angehängt und trägt in einem
 * signierten JWT einen Hash genau dieser Ursprungsbytes. Beim Wiedereingang
 * wird geprüft, dass die hochgeladenen Bytes mit den gespeicherten Bytes
 * übereinstimmen und dass der JWT-Hash die vollständigen Ursprungsbytes
 * bindet. Damit ist belegt, dass die extern signierte Datei auf demselben
 * Inhalt beruht — mehr nicht.
 *
 * WICHTIG: Das ist CONTENT-IDENTITY, keine qualifizierte elektronische
 * Signatur. Es gibt keine QES/CMS-/PAdES-Validierung, keine Vertrauensprüfung
 * und keine Signaturkette; `pdfsig` ist im Deployment-Image nicht installiert
 * und wird bewusst nicht aufgerufen. Ein gültiger Marker besagt ausschließlich,
 * dass der geprüfte Inhalt mit dem aus dem Portal heruntergeladenen Inhalt
 * identisch ist.
 */
final class EaPdfFingerprintService
{
    /** @var list<string> */
    private const KINDS = ['monthly', 'interne_ausgabe', 'assets', 'annual', 'berichtigung'];

    /** Gleiche Technik wie ManualInvoiceService::extractOfferFromPdf(). */
    private const MARKER_PATTERN = '/%EURDOC:([A-Za-z0-9_\.\-]+)%/';

    private const MARKER_PREFIX = "\n%EURDOC:";

    private const MARKER_SUFFIX = "%\n";

    private const TYPE = 'ea_correction';

    public function __construct(private readonly OfferTokenService $tokens) {}

    /**
     * Marker für die Ursprungsbytes erzeugen.
     *
     * Die Gültigkeit übersteigt bewusst die 14-Tage-Voreinstellung des
     * OfferTokenService: der Marker ist ein dauerhafter Inhaltsfingerabdruck,
     * kein kurzlebiger Download-Link.
     */
    public function issueMarker(
        string $brand,
        string $kind,
        int $year,
        ?int $month,
        string $sha256,
    ): string {
        $token = $this->tokens->issue([
            'type' => self::TYPE,
            'brand' => $brand,
            'kind' => $kind,
            'year' => $year,
            'month' => $month,
            'sha256' => $sha256,
            'jti' => (string) Str::uuid(),
        ], now()->addYears(10));

        return self::MARKER_PREFIX.$token.self::MARKER_SUFFIX;
    }

    /** Marker exakt hinter die ursprünglichen PDF-Bytes hängen. */
    public function appendMarker(string $pdfBytes, string $marker): string
    {
        return $pdfBytes.$marker;
    }

    /**
     * Die Bytes vor dem Marker rekonstruieren.
     *
     * Der Marker ist ein Bestandteil der gespeicherten Klartextdatei; alles vor
     * seinem vorangestellten Zeilenumbruch sind die ursprünglichen PDF-Bytes.
     */
    public function preMarkerBytes(string $markedBytes): ?string
    {
        $offset = $this->markerOffset($markedBytes);

        return $offset === null || $offset < 1 ? null : substr($markedBytes, 0, $offset - 1);
    }

    /**
     * JWT aus dem Marker lesen und kryptografisch verifizieren.
     *
     * @return array<string, mixed>|null
     */
    public function extract(string $bytes): ?array
    {
        if (! preg_match(self::MARKER_PATTERN, $bytes, $matches)) {
            return null;
        }

        return $this->tokens->verify($matches[1]);
    }

    /**
     * Inhaltsbindung und fachliche Claims vollständig prüfen.
     *
     * `brand`, `kind`, `year`, `month` und der Hash der Ursprungsbytes müssen
     * übereinstimmen; `type` muss der hier ausgestellte Typ sein.
     */
    public function verify(string $markedBytes, string $brand, int $year, ?int $month): bool
    {
        $payload = $this->extract($markedBytes);
        $originalBytes = $this->preMarkerBytes($markedBytes);

        if ($payload === null || $originalBytes === null) {
            return false;
        }

        if (! $this->claimsMatch($payload, $brand, $year, $month)) {
            return false;
        }

        $sha256 = $payload['sha256'] ?? null;

        return is_string($sha256) && hash_equals(hash('sha256', $originalBytes), $sha256);
    }

    /**
     * Warum die hochgeladenen Bytes nicht mit dem gespeicherten Beleg beginnen.
     *
     * Der Präfix-Vergleich im Controller scheitert bei jeder Markeränderung —
     * auch dann, wenn nur der Marker betroffen ist. Diese Diagnose macht die
     * Fälle auseinanderhaltbar, damit die Oberfläche den passenden
     * Reparaturhinweis zeigt (#277), statt für alles denselben
     * „Inhalt verändert"-Text zu senden.
     *
     * @return 'marker_missing'|'marker_modified'|'marker_foreign'|'content_modified'
     */
    public function diagnose(string $uploadedBytes, string $brand, int $year, ?int $month): string
    {
        if (preg_match(self::MARKER_PATTERN, $uploadedBytes) !== 1) {
            return 'marker_missing';
        }

        $payload = $this->extract($uploadedBytes);
        $originalBytes = $this->preMarkerBytes($uploadedBytes);

        // Ein vorhandener, aber nicht mehr verifizierbarer JWT ist ein
        // veränderter Marker; fehlt der Marker ganz, greift der Fall oben.
        if ($payload === null || $originalBytes === null) {
            return 'marker_modified';
        }

        if (! $this->claimsMatch($payload, $brand, $year, $month)) {
            return 'marker_foreign';
        }

        $sha256 = $payload['sha256'] ?? null;

        if (! is_string($sha256) || ! hash_equals(hash('sha256', $originalBytes), $sha256)) {
            return 'marker_foreign';
        }

        // Marker und Inhalt passen zueinander, aber die Bytes sind nicht die
        // gespeicherte Fassung (z. B. nachträglich angehängt).
        return 'content_modified';
    }

    /**
     * @param  array<string, mixed>  $payload
     */
    private function claimsMatch(array $payload, string $brand, int $year, ?int $month): bool
    {
        $type = $payload['type'] ?? null;
        $markerBrand = $payload['brand'] ?? null;
        $kind = $payload['kind'] ?? null;
        $markerYear = $payload['year'] ?? null;
        $markerMonth = $payload['month'] ?? null;

        return is_string($type) && hash_equals(self::TYPE, $type)
            && is_string($markerBrand) && hash_equals($brand, $markerBrand)
            && is_string($kind) && in_array($kind, self::KINDS, true)
            && $markerYear === $year
            && $markerMonth === $month;
    }

    private function markerOffset(string $bytes): ?int
    {
        if (! preg_match(self::MARKER_PATTERN, $bytes, $matches, PREG_OFFSET_CAPTURE)) {
            return null;
        }

        return (int) $matches[0][1];
    }
}
