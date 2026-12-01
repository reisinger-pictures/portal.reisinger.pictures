<?php

declare(strict_types=1);

namespace App\Services\Ea;

use App\Models\EaDocument;
use App\Models\EaEntry;
use App\Models\EaTravelTrip;
use RuntimeException;

/**
 * EAR · serverseitige Belegnummer für gespeicherte Reisen (Issue #212).
 *
 * D-122 nummeriert Ausgaben im Rechnungskreis A als `A-<YYYY>-<Nummer>`. Die
 * Owner-Ausnahme für 2026 betrifft nur den nicht verbindlichen Vorschlag im
 * Dialog; die hier vergebene Nummer ist eine persistierte Identität und folgt
 * dem A-Kreis auch für 2026.
 *
 * Vergeben wird die erste Nummer des Kreises/Jahres, die im aktuellen Brand
 * weder von einer Reise, einer Buchung noch einem Beleg getragen wird. Ein
 * belegter Kandidat wird übersprungen; eine einmal vergebene Nummer wird nie
 * für dieselbe Reise gewechselt oder an bestehenden Zeilen umgeschrieben.
 */
final class TravelReceiptNumberGenerator
{
    private const CIRCLE = 'A';

    /** Harte Obergrenze statt einer Endlossuche bei ungewöhnlichen Altdaten. */
    private const MAX_CANDIDATES = 100000;

    public function generate(int $year): string
    {
        for ($number = 1; $number <= self::MAX_CANDIDATES; $number++) {
            $candidate = sprintf('%s-%d-%03d', self::CIRCLE, $year, $number);

            if (! $this->isTaken($candidate)) {
                return $candidate;
            }
        }

        throw new RuntimeException(sprintf('Keine freie Reise-Belegnummer für %d gefunden.', $year));
    }

    private function isTaken(string $candidate): bool
    {
        return EaTravelTrip::forCurrentBrand()->where('receipt_no', $candidate)->exists()
            || EaEntry::forCurrentBrand()->where('receipt_no', $candidate)->exists()
            || EaDocument::forCurrentBrand()->where('receipt_no', $candidate)->exists();
    }
}
