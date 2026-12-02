<?php

declare(strict_types=1);

namespace App\Services\Ea;

use App\Ea\Reference\EaYear;
use App\Ea\Support\EaAssetPositionKey;
use App\Ea\Support\Share;
use App\Models\EaAsset;
use App\Models\EaEntry;
use Carbon\Carbon;

/**
 * EAR · automatische Entnahme-Buchung bei Anschaffung (EUE-055, 2026-11-24).
 *
 * Hat ein Anlagegut einen Privatanteil, verlangt die gepinnte Regel eine
 * Buchung „Entnahme" im Einnahmenjournal unter **derselben Belegnummer** wie
 * das Anlagegut. Der Betrag ist `Kosten × Privatanteil` in ganzen Cent
 * (`ROUND(S3*(1-bet),2)`, S3 = Brutto-Kosten). Es ist eine einmalige Buchung
 * bei Anschaffung — die laufende Privatnutzung wird nicht erneut gebucht.
 *
 * Kennzahl 9040 („Betriebseinnahmen / Private Entnahme"): 9060 beschreibt
 * laut gepinnter Ausfüllhilfe den Erlös eines **abgegangenen** Anlageguts und
 * ist hier nicht einschlägig.
 *
 * Der Service läuft beim Anlegen des Anlageguts ohne Benutzeraktion. Er ist
 * über Belegnummer + Art idempotent; eine bereits vorhandene Entnahme wird
 * nie verdoppelt. Alle Beträge bleiben ganze Cent.
 */
final class EaEntnahmeService
{
    public const KIND = 'Entnahme';

    public const CODE = '9040';

    /**
     * Portal #59/D-90: beim Beleg-Split teilen sich mehrere Anlagegüter
     * dieselbe Belegnummer (`invoice_no`). Ein optionaler Positionsschlüssel
     * hält die Entnahme je Position idempotent, ohne die Belegnummer zu
     * verändern oder eine zweite Regelquelle zu schaffen. Ohne Schlüssel
     * bleibt das bestehende Verhalten (eine Entnahme je Belegnummer) exakt
     * erhalten.
     */
    public function createForAsset(EaAsset $asset, ?string $positionKey = null): ?EaEntry
    {
        // #82/#83: das private Verzeichnis bucht keine Entnahme. Dort
        // dokumentiert ausschließlich der Beleg der Nutzungseinlage die Anschaffung (D-85);
        // ein 0-%-Anteil bedeutet denselben Fall. Gemischte Güter (50–95 %)
        // behalten das EUE-055-Verhalten unverändert.
        if ($asset->isNutzungseinlage() || (int) $asset->business_share === 0) {
            return null;
        }

        $privatePercent = 100 - (int) $asset->business_share;

        if ($privatePercent <= 0) {
            return null;
        }

        $description = 'Entnahme bei Anschaffung: '.$asset->name;
        if ($positionKey !== null) {
            $description .= ' (Position '.$positionKey.')';
        }

        $query = EaEntry::forCurrentBrand()
            ->where('receipt_no', $asset->invoice_no)
            ->where('kind_type', self::KIND);

        if ($positionKey !== null) {
            $query->where('description', $description);
        }

        $existing = $query->first();

        if ($existing !== null) {
            return $existing;
        }

        // Regeljahre sind keine Buchungsjahre: seit #85 ist das Kaufdatum frei,
        // eine Anschaffung vor {@see EaYear::BOOKING_FROM} ist aber keine neue
        // Einnahme im Journal eines Buchungsjahres. Kein Schreibpfad akzeptiert
        // dort eine Buchung, deshalb entsteht hier auch keine automatische
        // Entnahme — der AfA-Plan folgt dem Kaufdatum unverändert.
        $date = Carbon::parse($asset->purchase_date);
        if (! EaYear::accepts((int) $date->format('Y'))) {
            return null;
        }

        $cents = Share::apply((int) $asset->cost_cents, $privatePercent);

        return EaEntry::create([
            'brand' => $asset->brand,
            'year' => (int) $date->format('Y'),
            'month' => (int) $date->format('n'),
            'day' => (int) $date->format('j'),
            'direction' => 'income',
            'kind_type' => self::KIND,
            'category' => self::KIND,
            'description' => $description,
            'e1a_code' => self::CODE,
            'business_share' => 100,
            'amount_cents' => $cents,
            'business_amount_cents' => $cents,
            'receipt_no' => $asset->invoice_no,
            'note' => sprintf('Automatische Entnahme EUE-055 (%d %% privat)', $privatePercent),
        ]);
    }

    /**
     * Portal #59/D-90: der Status muss dieselbe Position meinen wie Anlage und
     * Löschung. Split-Geschwister teilen die Belegnummer; ohne den
     * Positionsschlüssel würde eine gelöschte Entnahme als vorhanden gemeldet.
     * Ohne Pivot bleibt die Suche exakt beim klassischen Verhalten.
     *
     * @return array{done: bool, entry_id: int|null, amount_cents: int|null}
     */
    public function status(EaAsset $asset): array
    {
        $query = EaEntry::forCurrentBrand()
            ->where('receipt_no', $asset->invoice_no)
            ->where('kind_type', self::KIND);

        $positionKey = EaAssetPositionKey::forAsset($asset);
        if ($positionKey !== null) {
            $query->where('description', 'like', '% (Position '.$positionKey.')');
        }

        $entry = $query->first();

        return [
            'done' => $entry !== null,
            'entry_id' => $entry === null ? null : (int) $entry->id,
            'amount_cents' => $entry === null ? null : (int) $entry->amount_cents,
        ];
    }
}
