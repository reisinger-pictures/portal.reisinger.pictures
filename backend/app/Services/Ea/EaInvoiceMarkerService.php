<?php

declare(strict_types=1);

namespace App\Services\Ea;

use App\Services\OfferTokenService;
use App\Support\PersistedMoney;
use Carbon\CarbonImmutable;
use Illuminate\Support\Str;
use InvalidArgumentException;

/**
 * EAR · Inhaltsbindung für manuell erzeugte Rechnungs-PDFs.
 *
 * Der Marker wird NACH den unveränderten PDF-Bytes angehängt und trägt in einem
 * signierten JWT die fachlichen Daten der Rechnung. Er nutzt unverändert den
 * OfferTokenService; dessen `decode()` verlangt `sub === 'offer'`, daher wird
 * der JWT über `issue()` ausgestellt und trägt zusätzlich ein eigenes
 * `doc_type`. Ein Angebots-JWT (%OFFER_JWT:) ist deshalb kein Rechnungsmarker.
 *
 * Die Gültigkeit übersteigt bewusst die 14-Tage-Voreinstellung des
 * OfferTokenService: Buchungsbelege müssen länger als ein Angebot lesbar
 * bleiben. Die Prüfung ist CONTENT-IDENTITY, keine qualifizierte Signatur.
 */
final class EaInvoiceMarkerService
{
    /** @var string Regex für den am PDF-Ende angehängten Marker. */
    public const MARKER_PATTERN = '/%EAINVOICE:([A-Za-z0-9_\.\-]+)%/';

    private const DOC_TYPE = 'manual_invoice';

    private const MARKER_PREFIX = "\n%EAINVOICE:";

    private const MARKER_SUFFIX = "%\n";

    private const VALIDITY_YEARS = 10;

    private const MAX_STRING_LENGTH = 64;

    public function __construct(private readonly OfferTokenService $tokens) {}

    /**
     * Signierten Marker für eine Rechnung erzeugen.
     *
     * Geliefert wird der Marker samt umschließender Zeilenumbrüche, wie er
     * unverändert an die PDF-Bytes gehängt wird.
     */
    public function issue(
        string $brand,
        string $invoiceNumber,
        string $date,
        int $amountCents,
    ): string {
        $token = $this->tokens->issue([
            'doc_type' => self::DOC_TYPE,
            'brand' => $brand,
            'invoice_number' => $invoiceNumber,
            'date' => $date,
            'amount_cents' => $amountCents,
            'jti' => (string) Str::uuid(),
        ], now()->addYears(self::VALIDITY_YEARS));

        return self::MARKER_PREFIX.$token.self::MARKER_SUFFIX;
    }

    /** Marker exakt hinter die ursprünglichen PDF-Bytes hängen. */
    public function append(string $pdfBytes, string $marker): string
    {
        return $pdfBytes.$marker;
    }

    /**
     * Marker lesen, kryptografisch verifizieren und alle Claims strict prüfen.
     *
     * Alle Vorkommen werden geprüft, von hinten nach vorn: der angehängte
     * Marker steht am Ende und darf nicht durch einen kopierten Marker im
     * frei gestalteten PDF-Text verdeckt werden.
     *
     * @return array{doc_type: string, brand: string, invoice_number: string, date: string, amount_cents: int, jti: string}|null
     */
    public function extract(string $bytes): ?array
    {
        if (preg_match_all(self::MARKER_PATTERN, $bytes, $matches) === false || $matches[1] === []) {
            return null;
        }

        foreach (array_reverse($matches[1]) as $token) {
            $payload = $this->validatedClaims($this->tokens->verify($token));
            if ($payload !== null) {
                return $payload;
            }
        }

        return null;
    }

    /** Wie {@see extract()}, zusätzlich an die gegebene Brand gebunden. */
    public function extractForBrand(string $bytes, string $brand): ?array
    {
        $payload = $this->extract($bytes);

        if ($payload === null || ! hash_equals($brand, $payload['brand'])) {
            return null;
        }

        return $payload;
    }

    /**
     * Warum ein Marker für die gegebene Brand nicht übernommen werden kann.
     *
     * Diese Diagnose wird erst nach einer fehlgeschlagenen Annahmeprüfung
     * gerufen. Ist der Marker vollständig gültig, bleibt als einzige
     * verbleibende (vom Aufrufer bereits festgestellte) Ursache
     * `payload_invalid` — die vier Werte sind bewusst abgeschlossen.
     *
     * @return 'marker_missing'|'marker_modified'|'marker_foreign'|'payload_invalid'
     */
    public function diagnose(string $bytes, string $brand): string
    {
        if (preg_match(self::MARKER_PATTERN, $bytes, $matches) !== 1) {
            return 'marker_missing';
        }

        $offer = $this->tokens->verify($matches[1]);

        // Vorhandener, aber nicht mehr verifizierbarer JWT: veränderter oder
        // abgelaufener Marker.
        if ($offer === null) {
            return 'marker_modified';
        }

        // Ein gültiger JWT mit fremdem doc_type (z. B. ein Angebot) oder
        // fremder Brand gehört nicht zu dieser Rechnung.
        if (! $this->isInvoiceDocType($offer) || ! $this->hasBrand($offer, $brand)) {
            return 'marker_foreign';
        }

        return 'payload_invalid';
    }

    /**
     * @param  array<string, mixed>|null  $offer
     * @return array{doc_type: string, brand: string, invoice_number: string, date: string, amount_cents: int, jti: string}|null
     */
    private function validatedClaims(?array $offer): ?array
    {
        if ($offer === null || ! $this->isInvoiceDocType($offer)) {
            return null;
        }

        $brand = $offer['brand'] ?? null;
        $invoiceNumber = $offer['invoice_number'] ?? null;
        $date = $offer['date'] ?? null;
        $amountCents = $offer['amount_cents'] ?? null;
        $jti = $offer['jti'] ?? null;

        if (! is_string($brand) || ! $this->isBoundedString($brand)) {
            return null;
        }
        if (! is_string($invoiceNumber)
            || preg_match('/\A[A-Za-z0-9][A-Za-z0-9._\/-]{0,63}\z/D', $invoiceNumber) !== 1) {
            return null;
        }
        if (! $this->isCanonicalDate($date)) {
            return null;
        }
        if (! is_int($amountCents) || $amountCents < 1 || ! $this->fitsCents($amountCents)) {
            return null;
        }
        if (! is_string($jti) || $jti === '' || strlen($jti) > self::MAX_STRING_LENGTH) {
            return null;
        }

        return [
            'doc_type' => self::DOC_TYPE,
            'brand' => $brand,
            'invoice_number' => $invoiceNumber,
            'date' => $date,
            'amount_cents' => $amountCents,
            'jti' => $jti,
        ];
    }

    /** @param  array<string, mixed>  $offer */
    private function isInvoiceDocType(array $offer): bool
    {
        $docType = $offer['doc_type'] ?? null;

        return is_string($docType) && hash_equals(self::DOC_TYPE, $docType);
    }

    /** @param  array<string, mixed>  $offer */
    private function hasBrand(array $offer, string $brand): bool
    {
        $markerBrand = $offer['brand'] ?? null;

        return is_string($markerBrand) && $this->isBoundedString($markerBrand)
            && hash_equals($brand, $markerBrand);
    }

    private function isBoundedString(string $value): bool
    {
        $value = trim($value);

        return $value !== '' && strlen($value) <= self::MAX_STRING_LENGTH;
    }

    private function isCanonicalDate(mixed $date): bool
    {
        if (! is_string($date) || preg_match('/\A[0-9]{4}-[0-9]{2}-[0-9]{2}\z/D', $date) !== 1) {
            return false;
        }

        $parsed = CarbonImmutable::createFromFormat('!Y-m-d', $date);

        return $parsed !== false && $parsed->format('Y-m-d') === $date;
    }

    private function fitsCents(int $amountCents): bool
    {
        try {
            PersistedMoney::assertFitsCents($amountCents, 'amount_cents');
        } catch (InvalidArgumentException) {
            return false;
        }

        return true;
    }
}
