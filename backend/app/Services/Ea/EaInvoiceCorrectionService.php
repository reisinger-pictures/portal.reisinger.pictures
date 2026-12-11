<?php

declare(strict_types=1);

namespace App\Services\Ea;

use App\Ea\Reference\EaYear;
use App\Ea\Reference\ReferenceTables;
use App\Ea\Support\Share;
use App\Models\EaAuditLog;
use App\Models\EaEntry;
use App\Support\BrandRegistry;
use Illuminate\Database\Eloquent\ModelNotFoundException;
use Illuminate\Support\Facades\DB;
use InvalidArgumentException;

/**
 * EAR · Rechnungskorrektur als Erlösminderung (Portal #71).
 *
 * Eine extern bereits ausgeführte Teilrückzahlung wird als negative Einnahme
 * dokumentiert — nicht als Betriebsausgabe und ohne Zahlungsauslösung. Die
 * Buchung bleibt an der übernommenen Rechnung über `receipt_no` und die stabile
 * externe ID erkennbar. Ein Replay desselben Vorgangs ist ein No-op: der
 * Unique-Index `(brand, external_id)` verhindert eine zweite Zeile.
 */
class EaInvoiceCorrectionService
{
    private const KIND_TYPE = 'Dienstleistung';

    private const CATEGORY = 'Rechnungskorrektur';

    private const BUSINESS_SHARE = 100;

    private const DESCRIPTION_PREFIX = 'Rechnungskorrektur: ';

    public function __construct(
        private readonly EaMonthDirtyService $dirty = new EaMonthDirtyService,
    ) {}

    public function correct(
        string $invoiceNumber,
        int $refundCents,
        int $year,
        int $month,
        int $day,
        string $reason,
    ): EaEntry {
        // #73: Die Summengrenze ist eine Read-then-Write-Prüfung. Ermittlung
        // des bereits erstatteten Betrags und Insert liegen deshalb in einer
        // Transaktion, und die Ursprungszeile wird gesperrt: Korrekturen
        // derselben Rechnung laufen nacheinander, und die Summe wird unter der
        // Sperre neu gelesen. Der Unique-Index `(brand, external_id)` schützt
        // nur ein exaktes Replay, nicht zwei verschiedene Teilrückzahlungen.
        return DB::transaction(function () use ($invoiceNumber, $refundCents, $year, $month, $day, $reason): EaEntry {
            $original = EaEntry::forCurrentBrand()
                ->where('external_id', 'invoice:'.$invoiceNumber)
                ->lockForUpdate()
                ->first();

            // #384: eine bezahlte Vorbereitung bucht mit stabiler
            // `invoice-preparation:<id>`; ihre Identität in der Anfrage ist
            // die in der Abschlussvorbereitung vergebene `receipt_no`
            // (`R-…`). Nur diese Buchungen dürfen über die Nummer gefunden
            // werden — keine beliebige Zeile mit gleichem Belegtext.
            if (! $original instanceof EaEntry) {
                $original = EaEntry::forCurrentBrand()
                    ->where('receipt_no', $invoiceNumber)
                    ->where('external_id', 'like', 'invoice-preparation:%')
                    ->lockForUpdate()
                    ->first();
            }

            if (! $original instanceof EaEntry) {
                throw new ModelNotFoundException;
            }

            if ($original->direction !== 'income' || (int) $original->amount_cents <= 0) {
                throw new InvalidArgumentException('Die übernommene Rechnung kann nicht korrigiert werden.');
            }

            // Ein Replay ist unabhängig vom Monatsabschluss und von bereits
            // gebuchten weiteren Korrekturen ein No-op: gleiche externe ID,
            // gleiche Buchung, kein zweiter Audit-Eintrag.
            $externalId = sprintf(
                'invoice-correction:%s:%d:%d-%d-%d',
                $invoiceNumber,
                $refundCents,
                $year,
                $month,
                $day,
            );

            $existing = EaEntry::forCurrentBrand()->where('external_id', $externalId)->first();
            if ($existing instanceof EaEntry) {
                return $existing;
            }

            // Die Korrektur erzeugt eine Buchung; 2024/2025 sind reine Regeljahre.
            EaYear::assertBookable($year);

            // #455: Defense-in-depth unter der Controller-Validierung — auch
            // ein direkter Service-Aufruf darf keinen 30. Februar erzeugen.
            if (! checkdate($month, $day, $year)) {
                throw new InvalidArgumentException('Ungültiges Buchungsdatum der Rechnungskorrektur.');
            }

            if ($refundCents < 1) {
                throw new InvalidArgumentException('Der Rückzahlungsbetrag muss mindestens 0,01 € betragen.');
            }

            if ($refundCents > (int) $original->amount_cents) {
                throw new InvalidArgumentException('Die Rückzahlung darf den Rechnungsbetrag nicht überschreiten.');
            }

            // Mehrere Teilrückzahlungen dürfen zusammen den Rechnungsbetrag
            // nicht überschreiten. Gelesen wird unter der Sperre auf der
            // Ursprungszeile; die externe ID wird in PHP geprüft statt per LIKE
            // interpoliert, Cent-Werte bleiben ganzzahlig.
            $alreadyRefundedCents = 0;
            $prefix = 'invoice-correction:'.$invoiceNumber.':';
            EaEntry::forCurrentBrand()
                ->where('category', self::CATEGORY)
                ->where('receipt_no', $invoiceNumber)
                ->get()
                ->each(function (EaEntry $correction) use ($prefix, &$alreadyRefundedCents): void {
                    if (str_starts_with((string) $correction->external_id, $prefix)) {
                        $alreadyRefundedCents += -(int) $correction->amount_cents;
                    }
                });

            if ($refundCents + $alreadyRefundedCents > (int) $original->amount_cents) {
                throw new InvalidArgumentException('Die Summe der Rückzahlungen darf den Rechnungsbetrag nicht überschreiten.');
            }

            $reason = trim($reason);
            if ($reason === '') {
                throw new InvalidArgumentException('Bitte einen Grund für die Rechnungskorrektur angeben.');
            }

            // D-136: eine nachträgliche Korrektur ist erlaubt; der betroffene
            // Monat wird danach automatisch dirty (siehe unten). Der Replay
            // Early-Return oben bleibt ohne jeden Schreibzugriff.

            $entry = EaEntry::create([
                'brand' => BrandRegistry::currentId(),
                'year' => $year,
                'month' => $month,
                'day' => $day,
                'direction' => 'income',
                'kind_type' => self::KIND_TYPE,
                'category' => self::CATEGORY,
                'e1a_code' => ReferenceTables::INCOME_FALLBACK_E1A,
                'business_share' => self::BUSINESS_SHARE,
                'amount_cents' => -$refundCents,
                'business_amount_cents' => Share::apply(-$refundCents, self::BUSINESS_SHARE),
                'receipt_no' => $invoiceNumber,
                'description' => mb_substr(self::DESCRIPTION_PREFIX.$reason, 0, 190),
                'note' => null,
                'external_id' => $externalId,
            ]);

            EaAuditLog::create([
                'brand' => BrandRegistry::currentId(),
                'user_id' => auth('api')->id(),
                'action' => 'invoice_correction_created',
                'subject_type' => 'ea_entry',
                'subject_id' => $entry->id,
                'payload' => [
                    'invoice_number' => $invoiceNumber,
                    'refund_cents' => $refundCents,
                    'retained_cents' => (int) $original->amount_cents - $alreadyRefundedCents - $refundCents,
                    'year' => $year,
                    'month' => $month,
                    'business_share' => self::BUSINESS_SHARE,
                ],
            ]);

            $this->dirty->markDirty(
                $year,
                $month,
                'invoice_correction_created',
                'ea_entry',
                (int) $entry->id,
                [['year' => $year, 'month' => $month]],
            );

            return $entry;
        });
    }
}
