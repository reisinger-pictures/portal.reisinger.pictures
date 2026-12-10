<?php

declare(strict_types=1);

namespace App\Services\Ea;

use App\Ea\Support\Share;
use App\Models\EaAsset;
use App\Models\EaAssetYear;
use App\Support\BrandRegistry;
use Illuminate\Support\Facades\DB;

/**
 * EAR · automatischer Beleg der Nutzungseinlage im privaten Anlagenverzeichnis (D-85, EUE-055).
 *
 * Der Beleg der Nutzungseinlage dokumentiert die fiktive AfA des Jahres nur für den
 * betrieblichen Nutzungsanteil (`100 - private_use_percent`). Er bleibt auch
 * nach D-133 bestehen; die steuerliche Wirkung ist eine gesonderte
 * AfA-Ausgabe-Buchung über `EaNutzungseinlageBookingService`. Dieser Service
 * selbst schreibt keine `EaEntry`. Der Eigentümer hat die Formel am
 * 2026-11-24 ausdrücklich bestätigt: sein Beispiel „5 Jahre, 30 % beruflich"
 * ergibt 20 % × 30 % = 6 % des Anschaffungswerts.
 *
 * Der Service wird beim Anlegen des AfA-Plans und beim Jahreswechsel
 * aufgerufen, also ohne Benutzeraktion. Er ist über `nutzungseinlage_beleg_created_at`
 * idempotent; `createForYear()` überschreibt einen bereits erstellten Beleg nie.
 * #377: bei einer Anteilsänderung aktualisiert der Buchungsservice einen
 * noch offenen Dezember in-place (gleiche Nummer) bzw. stellt nach Abschluss
 * einen Änderungsbeleg aus. Alle Beträge bleiben ganze Cent.
 *
 * #384: der Service schreibt Betrag und Erstellungszeitpunkt, aber keine
 * Nummer. Nummern vergibt ausschließlich die Abschlussvorbereitung über
 * {@see self::allocateForYear()} aus dem Kreis `ne` (eine Serie je Brand und
 * Jahr, `NE-<Jahr>-<NNN>`, D-131). Bestehende Nummern — auch die alten
 * `EB-…`-Formen — werden byte-identisch übernommen, ohne einen neuen
 * Zählerstand zu verbrauchen.
 *
 * #383: bei genau 0 % effektivem Betriebsanteil entsteht kein Beleg und es
 * wird keine Nummer aus dem Kreis `ne` verbraucht. Vorhandene Altzeilen
 * bleiben unangetastet; ihre Bereinigung ist eine bewusste Produktionsaktion.
 */
final class EaNutzungseinlageBelegService
{
    public function __construct(
        private readonly EaNumberSequenceService $sequences = new EaNumberSequenceService,
    ) {}

    /**
     * @return array{nutzungseinlage_beleg: array<string, mixed>, already_created: bool}
     */
    public function createForYear(EaAsset $asset, EaAssetYear $year): array
    {
        if ($year->nutzungseinlage_beleg_created_at !== null) {
            return ['nutzungseinlage_beleg' => $this->serialize($year), 'already_created' => true];
        }

        // #383: genau 0 % betrieblich ist rein privat. Dort gibt es keinen
        // Eigenbeleg, keine Belegnummer und keinen Erstellungszeitpunkt — der
        // Aufrufer behandelt den Rückgabewert wie „nichts zu tun". Der Anteil
        // aus dem Stamm (bei Gruppen der Gruppenanteil) ist maßgeblich, nicht
        // eine Schwelle und nicht der gerundete Cent-Betrag der Jahreszeile.
        if ($asset->effectiveBusinessShare() === 0) {
            return ['nutzungseinlage_beleg' => $this->serialize($year), 'already_created' => true];
        }

        // D-130: die geplante Schlusszeile trägt bereits die gekappte AfA und
        // ihren Beleg der Nutzungseinlage. Gespeicherte Werte sind final; nur fehlende Werte
        // werden aus dem Jahresbetrag und dem Anteil neu berechnet.
        $theoreticalCents = $year->theoretical_depreciation_cents !== null
            ? (int) $year->theoretical_depreciation_cents
            : (int) $year->depreciation_cents;
        $usagePercent = $year->usage_percent !== null
            ? (int) $year->usage_percent
            : 100 - (int) $year->private_use_percent;
        $nutzungseinlageBelegCents = $year->nutzungseinlage_beleg_cents !== null
            ? (int) $year->nutzungseinlage_beleg_cents
            : Share::apply($theoreticalCents, $usagePercent);

        // #384: eine vorhandene Nummer bleibt stehen; eine fehlende wird erst
        // in der Abschlussvorbereitung vergeben. Hier entsteht nur der Beleg.
        $nutzungseinlageBelegNo = $year->nutzungseinlage_beleg_no;

        $year->forceFill([
            'nutzungseinlage_beleg_no' => $nutzungseinlageBelegNo,
            'theoretical_depreciation_cents' => $theoreticalCents,
            'usage_percent' => $usagePercent,
            'nutzungseinlage_beleg_cents' => $nutzungseinlageBelegCents,
            'nutzungseinlage_beleg_created_at' => now(),
        ])->save();

        return ['nutzungseinlage_beleg' => $this->serialize($year->refresh()), 'already_created' => false];
    }

    /**
     * #384: Abschlussvorbereitung einer einzelnen Nutzungseinlage. Nur eine
     * fällige, noch unnummerierte Jahreszeile erhält eine Nummer; der 0-%-Guard
     * aus #383 bleibt auch hier wirksam. Ein zweiter Aufruf verbraucht keinen
     * Zähler und gibt null zurück.
     */
    public function allocateForYear(EaAsset $asset, EaAssetYear $year): ?string
    {
        if (! $asset->isNutzungseinlage() || $asset->ea_asset_group_id !== null
            || $asset->effectiveBusinessShare() <= 0) {
            return null;
        }

        return DB::transaction(function () use ($asset, $year): ?string {
            $locked = EaAssetYear::forCurrentBrand()
                ->whereKey($year->getKey())
                ->lockForUpdate()
                ->firstOrFail();

            if ($locked->nutzungseinlage_beleg_no !== null && $locked->nutzungseinlage_beleg_no !== '') {
                return null;
            }

            $usagePercent = $locked->usage_percent !== null
                ? (int) $locked->usage_percent
                : 100 - (int) $locked->private_use_percent;
            if ($usagePercent <= 0) {
                return null;
            }

            $brand = BrandRegistry::normalizeId($asset->brand) ?? BrandRegistry::currentId();
            $number = $this->sequences->next($brand, 'ne', (int) $locked->year);
            $belegNo = sprintf('NE-%d-%s', (int) $locked->year, EaNumberSequenceService::format($number));

            $locked->forceFill(['nutzungseinlage_beleg_no' => $belegNo])->save();

            return $belegNo;
        });
    }

    /**
     * @return array<string, mixed>
     */
    public function serialize(EaAssetYear $year): array
    {
        return [
            'year' => (int) $year->year,
            'nutzungseinlage_beleg_no' => $year->nutzungseinlage_beleg_no,
            'theoretical_depreciation_cents' => $year->theoretical_depreciation_cents === null
                ? null : (int) $year->theoretical_depreciation_cents,
            'usage_percent' => $year->usage_percent === null ? null : (int) $year->usage_percent,
            'nutzungseinlage_beleg_cents' => $year->nutzungseinlage_beleg_cents === null ? null : (int) $year->nutzungseinlage_beleg_cents,
            'nutzungseinlage_beleg_created_at' => $year->nutzungseinlage_beleg_created_at?->toIso8601String(),
        ];
    }

    /**
     * #377: Bequemer Einstieg für Aufrufer, die den Beleg-Service bereits
     * kennen. Die Buchung liegt bewusst beim Buchungsservice als einzigem
     * Schreiber von `EaEntry`; dieser Delegat löst ihn erst beim Aufruf auf
     * und hält damit die Konstruktion zyklusfrei.
     *
     * @return array{mode: string, beleg: array<string, mixed>, amendment_no: ?string, entry_delta_cents: int}
     */
    public function syncAfterShareChange(EaAsset $asset, int $year): array
    {
        return app(EaNutzungseinlageBookingService::class)->syncAfterShareChange($asset, $year);
    }
}
