<?php

declare(strict_types=1);

namespace App\Services\Ea;

use App\Ea\Support\Share;
use App\Models\EaAsset;
use App\Models\EaAssetYear;
use App\Support\BrandRegistry;

/**
 * EAR · automatischer Eigenbeleg im privaten Anlagenverzeichnis (D-85, EUE-055).
 *
 * Der Eigenbeleg dokumentiert die fiktive AfA des Jahres nur für den
 * betrieblichen Nutzungsanteil (`100 - private_use_percent`). Es entsteht
 * keine Journalbuchung, kein Aufwand und keine Gewinnminderung. Der Eigentümer
 * hat die Formel am 2026-11-24 ausdrücklich bestätigt: sein Beispiel
 * „5 Jahre, 30 % beruflich" ergibt 20 % × 30 % = 6 % des Anschaffungswerts.
 *
 * Der Service wird beim Anlegen des AfA-Plans und beim Jahreswechsel
 * aufgerufen, also ohne Benutzeraktion. Er ist über `eigenbeleg_created_at`
 * idempotent; ein bereits erstellter Eigenbeleg wird nie überschrieben.
 * Alle Beträge bleiben ganze Cent.
 *
 * Die Nummer kommt seit #267 aus dem gemeinsamen Kreis `eb` (eine Serie je
 * Brand und Jahr, `EB-<Jahr>-<NNN>`). Bestehende Nummern werden übernommen,
 * ohne einen neuen Zählerstand zu verbrauchen.
 */
final class EaAssetEigenbelegService
{
    public function __construct(
        private readonly EaNumberSequenceService $sequences = new EaNumberSequenceService,
    ) {}

    /**
     * @return array{eigenbeleg: array<string, mixed>, already_created: bool}
     */
    public function createForYear(EaAsset $asset, EaAssetYear $year): array
    {
        if ($year->eigenbeleg_created_at !== null) {
            return ['eigenbeleg' => $this->serialize($year), 'already_created' => true];
        }

        // D-130: die geplante Schlusszeile trägt bereits die gekappte AfA und
        // ihren Eigenbeleg. Gespeicherte Werte sind final; nur fehlende Werte
        // werden aus dem Jahresbetrag und dem Anteil neu berechnet.
        $theoreticalCents = $year->theoretical_depreciation_cents !== null
            ? (int) $year->theoretical_depreciation_cents
            : (int) $year->depreciation_cents;
        $usagePercent = $year->usage_percent !== null
            ? (int) $year->usage_percent
            : 100 - (int) $year->private_use_percent;
        $eigenbelegCents = $year->eigenbeleg_cents !== null
            ? (int) $year->eigenbeleg_cents
            : Share::apply($theoreticalCents, $usagePercent);

        // Bestandsnummer behalten: kein zweiter Zähler und keine Umschreibung
        // eines alten Formats (`EB-<assetId>-<Jahr>`).
        $eigenbelegNo = $year->eigenbeleg_no;
        if ($eigenbelegNo === null || $eigenbelegNo === '') {
            $brand = BrandRegistry::normalizeId($asset->brand) ?? BrandRegistry::currentId();
            $number = $this->sequences->next($brand, 'eb', (int) $year->year);
            $eigenbelegNo = sprintf('EB-%d-%s', (int) $year->year, EaNumberSequenceService::format($number));
        }

        $year->forceFill([
            'eigenbeleg_no' => $eigenbelegNo,
            'theoretical_depreciation_cents' => $theoreticalCents,
            'usage_percent' => $usagePercent,
            'eigenbeleg_cents' => $eigenbelegCents,
            'eigenbeleg_created_at' => now(),
        ])->save();

        return ['eigenbeleg' => $this->serialize($year->refresh()), 'already_created' => false];
    }

    /**
     * @return array<string, mixed>
     */
    public function serialize(EaAssetYear $year): array
    {
        return [
            'year' => (int) $year->year,
            'eigenbeleg_no' => $year->eigenbeleg_no,
            'theoretical_depreciation_cents' => $year->theoretical_depreciation_cents === null
                ? null : (int) $year->theoretical_depreciation_cents,
            'usage_percent' => $year->usage_percent === null ? null : (int) $year->usage_percent,
            'eigenbeleg_cents' => $year->eigenbeleg_cents === null ? null : (int) $year->eigenbeleg_cents,
            'eigenbeleg_created_at' => $year->eigenbeleg_created_at?->toIso8601String(),
        ];
    }
}
