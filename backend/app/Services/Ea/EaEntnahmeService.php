<?php

declare(strict_types=1);

namespace App\Services\Ea;

use App\Ea\Reference\EaYear;
use App\Ea\Support\EaAssetPositionKey;
use App\Ea\Support\Share;
use App\Models\EaAsset;
use App\Models\EaEntry;
use Carbon\Carbon;
use Illuminate\Database\Eloquent\Builder;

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
 * #384: die Entnahme entsteht ohne Belegnummer (die `ANG-`Nummer des Guts
 * vergibt erst die Abschlussvorbereitung und zieht `receipt_no` dann nach).
 * Die Idempotenz hängt deshalb am stabilen `external_id` aus Anlagegut-ID,
 * Positionsschlüssel und Kaufjahr — Alt-Entnahmen ohne `external_id` werden
 * über ihre vorhandene `receipt_no` (die `ANG-`Nummer des Guts) weiter
 * gefunden und bleiben unverändert. Alle Beträge bleiben ganze Cent.
 */
final class EaEntnahmeService
{
    public const KIND = 'Entnahme';

    public const CODE = '9040';

    /** Stabiler Replay-Schlüssel der Entnahme, ohne Belegnummer gebildet. */
    public const EXTERNAL_PREFIX = 'entnahme:';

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

        $existing = $this->entriesForAsset($asset, $positionKey)->first();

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

        // #384: eine beim Gruppieren soft-gelöschte Entnahme hält ihren
        // stabilen `external_id` im Unique-Index, bleibt für die aktive
        // Suche aber unsichtbar. Beim Wiederherstellen der Einzelabrechnung
        // wird genau diese Zeile zurückgeholt und auf den aktuellen Stand
        // aufgefrischt, statt eine zweite Zeile mit demselben Schlüssel zu
        // erzeugen (Unique-Verletzung). Altzeilen ohne `external_id` sind
        // davon nicht betroffen (mehrere NULL sind erlaubt).
        $externalId = self::externalIdFor((int) $asset->id, $positionKey, (int) $date->format('Y'));
        $trashed = EaEntry::withTrashed()
            ->forCurrentBrand()
            ->where('external_id', $externalId)
            ->whereNotNull('deleted_at')
            ->first();

        if ($trashed instanceof EaEntry) {
            $trashed->restore();
            $trashed->forceFill([
                'year' => (int) $date->format('Y'),
                'month' => (int) $date->format('n'),
                'day' => (int) $date->format('j'),
                'description' => $description,
                'amount_cents' => $cents,
                'business_amount_cents' => $cents,
                'receipt_no' => $asset->invoice_no,
                'note' => sprintf('Automatische Entnahme EUE-055 (%d %% privat)', $privatePercent),
            ])->save();

            return $trashed->fresh();
        }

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
            // #384: vor der Abschlussvorbereitung trägt das Gut noch keine
            // `ANG-`Nummer; die Entnahme entsteht dann ohne `receipt_no`.
            'receipt_no' => $asset->invoice_no,
            'external_id' => self::externalIdFor((int) $asset->id, $positionKey, (int) $date->format('Y')),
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
        $entry = $this->entriesForAsset($asset, EaAssetPositionKey::forAsset($asset))->first();

        return [
            'done' => $entry !== null,
            'entry_id' => $entry === null ? null : (int) $entry->id,
            'amount_cents' => $entry === null ? null : (int) $entry->amount_cents,
        ];
    }

    /**
     * Alle Entnahmen eines Guts: neue Zeilen über ihren stabilen
     * `external_id`, Altzeilen (ohne `external_id`) über die vorhandene
     * Belegnummer des Guts. Der Positionsschlüssel trennt nur die
     * Altzeilen-Schwestern über die Beschreibung, wie bisher.
     *
     * Ohne Positionsschlüssel sucht die Abfrage zusätzlich per Asset-Präfix
     * `entnahme:<assetId>:%` (#384-MEDIUM3): eine mit Positionsschlüssel
     * angelegte Entnahme desselben Guts wird dann gefunden statt eine
     * zweite Zeile zu erzeugen (gleiche Suche wie der ANG-Backfill).
     *
     * @return Builder<EaEntry>
     */
    public static function entriesForAsset(EaAsset $asset, ?string $positionKey): Builder
    {
        $year = (int) Carbon::parse($asset->purchase_date)->format('Y');
        $keys = array_values(array_unique([
            self::externalIdFor((int) $asset->id, $positionKey, $year),
            self::externalIdFor((int) $asset->id, null, $year),
        ]));
        $invoiceNo = $asset->invoice_no;
        $assetId = (int) $asset->id;

        return EaEntry::forCurrentBrand()
            ->where('kind_type', self::KIND)
            ->where(static function (Builder $query) use ($keys, $invoiceNo, $positionKey, $assetId): void {
                $query->whereIn('external_id', $keys);

                if ($positionKey === null) {
                    $query->orWhere('external_id', 'like', self::EXTERNAL_PREFIX.$assetId.':%');
                }

                if (is_string($invoiceNo) && $invoiceNo !== '') {
                    $query->orWhere(static function (Builder $legacy) use ($invoiceNo, $positionKey): void {
                        $legacy->whereNull('external_id')
                            ->where('receipt_no', $invoiceNo);

                        if ($positionKey !== null) {
                            $legacy->where('description', 'like', '% (Position '.$positionKey.')');
                        }
                    });
                }
            });
    }

    /** `entnahme:<assetId>:<positionKey|->:<Kaufjahr>` — stabil ohne Nummer. */
    public static function externalIdFor(int $assetId, ?string $positionKey, int $year): string
    {
        return self::EXTERNAL_PREFIX.$assetId.':'.($positionKey ?? '-').':'.$year;
    }
}
