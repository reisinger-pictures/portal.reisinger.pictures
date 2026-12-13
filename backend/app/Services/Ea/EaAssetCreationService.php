<?php

declare(strict_types=1);

namespace App\Services\Ea;

use App\Ea\Domain\DepreciationCalculator;
use App\Ea\Parity\RuleValues;
use App\Ea\Reference\DegressiveRules;
use App\Ea\Reference\ReferenceTables;
use App\Ea\Support\Share;
use App\Models\EaAsset;
use App\Models\EaAssetGroup;
use App\Models\EaAssetYear;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;

/**
 * EAR · Gemeinsamer Anlagegut-Anlagepfad (Portal #57, #59).
 *
 * Der selbe Code erzeugt ein Gut über `/assets` und über den Beleg-Split:
 * AfA-Plan, automatische Entnahme und Belege der Nutzungseinlage entstehen genau wie beim
 * manuellen Anlegen. Eine Gruppe bucht weiterhin EINMAL für alle Mitglieder.
 * Alle Beträge sind ganze Cent.
 */
final class EaAssetCreationService
{
    public function __construct(
        private readonly EaNutzungseinlageBelegService $nutzungseinlageBelegService,
        private readonly EaEntnahmeService $entnahmeService,
        private readonly EaAssetGroupService $groupService,
    ) {}

    /**
     * @param  array<string, mixed>  $data  validierte Attribute inkl. `brand` und `scope`
     */
    public function create(array $data, ?EaAssetGroup $group, ?string $positionKey = null): EaAsset
    {
        $calculator = new DepreciationCalculator(new RuleValues);
        $month = (int) Carbon::parse($data['purchase_date'])->format('n');
        // D-128: ohne Angabe bleibt das Gut beweglich wie der Altbestand.
        $data['asset_kind'] ??= EaAsset::KIND_MOVABLE;
        // D-128: Grund und Boden hat keine AfA-Kennzahl; für die übrigen Arten
        // greift wie bisher der Vorschlag aus dem gepinnten Katalog.
        if ($data['asset_kind'] !== EaAsset::KIND_LAND) {
            $data['category'] ??= $this->suggestedCategory((string) $data['name'])['type'];
        }

        if ($data['method'] === DepreciationCalculator::METHOD_DEGRESSIVE) {
            $this->assertDegressiveAllowed($data, $calculator);
        }

        return DB::transaction(function () use ($data, $calculator, $month, $group, $positionKey): EaAsset {
            // #384: das Gut entsteht ohne `ANG-`Nummer — sie vergibt erst die
            // Abschlussvorbereitung des Kaufjahrs. Ein mitgelieferter Wert
            // wird verworfen; Bestandsnummern bleiben unberührt.
            $data['invoice_no'] = null;

            $asset = EaAsset::create($data);
            $this->writePlan($asset, $calculator, $month);

            // Portal #57: eine Gruppe bucht EINMAL für alle Mitglieder.
            if ($group === null) {
                // EUE-055: die Entnahme bei Anschaffung entsteht ohne Benutzeraktion.
                $this->entnahmeService->createForAsset($asset, $positionKey);
            } else {
                $this->groupService->sync($group->refresh());
            }

            return $asset;
        });
    }

    public function writePlan(EaAsset $asset, DepreciationCalculator $calculator, int $month, ?int $switchYear = null): void
    {
        // D-128: Grund und Boden hat keinen AfA-Plan — weder Jahreszeilen noch
        // Belege der Nutzungseinlage. Die Entnahme bei Anschaffung bleibt unverändert.
        if ($asset->asset_kind === EaAsset::KIND_LAND) {
            return;
        }

        // D-93: Privatanlagen sind immer linear — auch bei übermitteltem
        // `method=degressive` und auch als Gruppenmitglied mit effektiv
        // privatem Anteil. Gebuchte Jahre werden nicht umgeschrieben.
        $effectiveShare = $asset->effectiveBusinessShare();
        // D-131/#289: bei genau 50 % entscheidet der gespeicherte Verzeichnis-
        // wert, nicht der Anteil. Nur Nutzungseinlagen laufen bis zum Verbrauch
        // der kumulierten Belege der Nutzungseinlage.
        $istNutzungseinlage = $asset->isNutzungseinlage();

        $purchaseYear = (int) $asset->purchase_date->format('Y');
        // #226: bereits vorhandene Zeilen (gebuchte Jahre, Belege der Nutzungseinlage) sind
        // final. Der offene Plan schließt an die letzte vorhandene Zeile an,
        // statt sie umzuschreiben oder eine zweite Zeile gleiche Jahres zu
        // erzeugen.
        $preserved = $asset->years()->orderBy('year')->get()->keyBy('year');
        $lastPreserved = $preserved->sortBy('year')->last();

        // D-128: Gebäude werden linear mit ihrem festen Jahressatz abgeschrieben;
        // der gespeicherte Satz ist die einzige Rechengrundlage.
        if ($asset->asset_kind === EaAsset::KIND_BUILDING) {
            $plan = $calculator->buildingPlan(
                (int) $asset->cost_cents,
                (int) $asset->building_rate_per_10000,
                $month,
            );
        } elseif ($istNutzungseinlage) {
            $this->assertNutzungseinlagePlanable($asset, $calculator, $month, $effectiveShare);
            // D-130: nur Nutzungseinlagen laufen bis zum Verbrauch der
            // kumulierten Belege der Nutzungseinlage. Der Jahresbetrag bleibt
            // Kosten / Nutzungsdauer; bereits dokumentierte Belege der Nutzungseinlage zählen
            // als Opening, damit vorhandene (gebuchte) Zeilen unverändert
            // bleiben und die Folgezeilen exakt beim Gesamtwert enden.
            $openingNutzungseinlageBeleg = 0;
            foreach ($preserved as $preservedYear) {
                $openingNutzungseinlageBeleg += $preservedYear->nutzungseinlage_beleg_cents !== null
                    ? (int) $preservedYear->nutzungseinlage_beleg_cents
                    : Share::apply((int) $preservedYear->depreciation_cents, $effectiveShare);
            }
            $plan = $calculator->linearPlanUntilConsumed(
                (int) $asset->cost_cents,
                (int) $asset->useful_life_years,
                $month,
                $effectiveShare,
                $lastPreserved === null ? 1 : (int) $lastPreserved->year - $purchaseYear + 2,
                $openingNutzungseinlageBeleg,
            );
        } else {
            $plan = $asset->method === DepreciationCalculator::METHOD_DEGRESSIVE
                ? $calculator->degressivePlan((int) $asset->cost_cents, (int) $asset->useful_life_years, (int) $asset->degressive_rate, $month, $switchYear)
                : $calculator->linearPlan((int) $asset->cost_cents, (int) $asset->useful_life_years, $month);
        }

        // D-89: der Gruppenanteil gilt für alle Berechnungen; der eigene
        // Anteil des Guts bleibt unverändert als Information erhalten.
        $privatePercent = 100 - $effectiveShare;

        foreach ($plan as $row) {
            $year = $purchaseYear + $row['year'] - 1;
            if ($preserved->has($year)) {
                continue;
            }

            $privateCents = Share::apply($row['depreciation_cents'], $privatePercent);
            $fields = [
                'brand' => $asset->brand,
                'ea_asset_id' => $asset->id,
                'year' => $year,
                'scope' => $asset->resolvedScope(),
                'method' => $row['method'],
                'depreciation_cents' => $row['depreciation_cents'],
                'book_value_cents' => $row['book_value_cents'],
                'private_use_percent' => $privatePercent,
                'private_use_cents' => $privateCents,
                'business_use_cents' => $row['depreciation_cents'] - $privateCents,
                'status' => 'planned',
            ];

            // D-130: die gekappte Schlusszeile muss ihren Beleg der Nutzungseinlage und die
            // dazugehörige theoretische AfA mitbringen, sonst rechnet
            // `createForYear()` sie auf die unverkappte Rate zurück.
            if ($istNutzungseinlage) {
                $fields['usage_percent'] = $effectiveShare;
                $fields['theoretical_depreciation_cents'] = $row['depreciation_cents'];
                $fields['nutzungseinlage_beleg_cents'] = $row['nutzungseinlage_beleg_cents']
                    ?? Share::apply((int) $row['depreciation_cents'], $effectiveShare);
            }

            $yearRow = EaAssetYear::create($fields);

            // D-85/EUE-055: im privaten Verzeichnis entsteht der Beleg der Nutzungseinlage
            // automatisch mit dem Plan — ohne Benutzeraktion und ohne Buchung.
            if ($asset->isNutzungseinlage() && $asset->ea_asset_group_id === null) {
                $this->nutzungseinlageBelegService->createForYear($asset, $yearRow);
            }
        }
    }

    /**
     * D-89: nach einer Änderung der Abrechnungseinheit (Gruppe wechseln,
     * Mitglied aufteilen, Gruppenanteil ändern) übernehmen die noch offenen
     * Planzeilen den effektiven Anteil. Gebuchte Jahre sind final und werden
     * nie umgeschrieben — eine solche Änderung ist ohnehin nur für Gruppen
     * ohne gebuchtes Jahr zulässig.
     *
     * @return int Anzahl der aktualisierten Planzeilen
     */
    public function recalculateUnbookedPlanShares(EaAsset $asset): int
    {
        $privatePercent = 100 - $asset->effectiveBusinessShare();
        $updated = 0;

        $unbooked = $asset->years()
            ->whereNull('ea_entry_id')
            ->where('status', '!=', 'booked')
            ->get();

        foreach ($unbooked as $year) {
            $depreciationCents = (int) $year->depreciation_cents;
            $privateCents = Share::apply($depreciationCents, $privatePercent);

            $year->forceFill([
                'private_use_percent' => $privatePercent,
                'private_use_cents' => $privateCents,
                'business_use_cents' => $depreciationCents - $privateCents,
            ])->save();

            $updated++;
        }

        return $updated;
    }

    /**
     * D-93: ein Gruppenmitglied kann degressiv angelegt und später durch eine
     * Senkung des Gruppenanteils privat werden. Sein offener Plan wird dann
     * automatisch linear — ohne neuen Übergangs-Endpunkt. Gebuchte Jahre und
     * Zeilen mit `ea_entry_id` bleiben final; Nummer des Belegs der Nutzungseinlage und
     * Erstellungszeitpunkt bleiben stabil.
     *
     * #226: als Nutzungseinlage folgt der Plan dem Kostenverbrauch. Die
     * vorhandenen offenen Zeilen werden auf diesen Plan umgestellt; die
     * zusätzlichen Zeilen jenseits der Nutzungsdauer schreibt `writePlan()`
     * an (überspringt vorhandene Jahre, Belege der Nutzungseinlage bleiben unangetastet).
     * #464: der rein degressive Endlauf kann jetzt deutlich länger sein als
     * der lineare Verbrauchsplan; seine ungebuchten, unbelegten Endzeilen
     * dürfen die Umstellung nicht als degressive Altzeilen überleben.
     *
     * @return int Anzahl der auf lineare AfA umgestellten Planzeilen
     */
    public function convertUnbookedPlanToLinear(EaAsset $asset): int
    {
        $effectiveShare = $asset->effectiveBusinessShare();
        // D-131/#289: bei genau 50 % entscheidet der gespeicherte Verzeichnis-
        // wert, nicht der Anteil. Nur Nutzungseinlagen laufen bis zum Verbrauch
        // der kumulierten Belege der Nutzungseinlage.
        $istNutzungseinlage = $asset->isNutzungseinlage();

        if (! $istNutzungseinlage || $asset->method !== DepreciationCalculator::METHOD_DEGRESSIVE) {
            return 0;
        }

        $calculator = new DepreciationCalculator(new RuleValues);
        $cost = (int) $asset->cost_cents;
        $life = (int) $asset->useful_life_years;
        $month = (int) $asset->purchase_date->format('n');
        $this->assertNutzungseinlagePlanable($asset, $calculator, $month, $effectiveShare);
        // Der Guard oben lässt nur Nutzungseinlagen durch; der feste Plan gilt
        // hier nie, weil D-93 sie nicht degressiv führt. Der Plan wird ab Jahr 1
        // neu aufgebaut, daher gibt es keinen Opening-Beleg der Nutzungseinlage.
        $plan = $calculator->linearPlanUntilConsumed($cost, $life, $month, $effectiveShare);

        $purchaseYear = (int) $asset->purchase_date->format('Y');
        $planByYear = [];
        foreach ($plan as $row) {
            $planByYear[$purchaseYear + $row['year'] - 1] = $row;
        }

        $privatePercent = 100 - $effectiveShare;
        $updated = 0;

        $unbooked = $asset->years()
            ->whereNull('ea_entry_id')
            ->where('status', '!=', 'booked')
            ->get();

        foreach ($unbooked as $year) {
            $row = $planByYear[(int) $year->year] ?? null;
            if ($row === null) {
                // Stale longer degressive tail (#464): remove only the
                // unbooked and unissued row; issued beleg rows stay final.
                if ($year->nutzungseinlage_beleg_no === null
                    && $year->nutzungseinlage_beleg_created_at === null) {
                    $year->delete();
                }

                continue;
            }

            $privateCents = Share::apply($row['depreciation_cents'], $privatePercent);
            $fields = [
                'method' => DepreciationCalculator::METHOD_LINEAR,
                'depreciation_cents' => $row['depreciation_cents'],
                'book_value_cents' => $row['book_value_cents'],
                'private_use_percent' => $privatePercent,
                'private_use_cents' => $privateCents,
                'business_use_cents' => $row['depreciation_cents'] - $privateCents,
            ];

            // Nur vorhandene Belege der Nutzungseinlage aktualisieren; Nummer und Timestamp
            // bleiben unverändert, der Betrag folgt dem linearen Plan.
            if ($year->nutzungseinlage_beleg_no !== null || $year->nutzungseinlage_beleg_created_at !== null) {
                $usagePercent = $year->usage_percent === null
                    ? $effectiveShare
                    : (int) $year->usage_percent;
                $fields['usage_percent'] = $usagePercent;
                $fields['theoretical_depreciation_cents'] = $row['depreciation_cents'];
                // D-130: die gekappte Schlusszeile liefert den Beleg der Nutzungseinlage aus
                // dem Plan; neu berechnen würde die Kappung wieder aufheben.
                $fields['nutzungseinlage_beleg_cents'] = $row['nutzungseinlage_beleg_cents']
                    ?? Share::apply($row['depreciation_cents'], $usagePercent);
            }

            $year->forceFill($fields)->save();
            $updated++;
        }

        // #226: der Kostenverbrauch-Plan reicht ggf. über die Nutzungsdauer
        // hinaus. Die fehlenden Folgejahre entstehen über denselben
        // Schreibpfad wie beim Anlegen — vorhandene Zeilen (inklusive
        // Belege der Nutzungseinlage und Buchungen) werden dabei übersprungen.
        $this->writePlan($asset->refresh(), $calculator, $month);

        // Die Anzeige folgt dem Plan: ein privates Gut ist nie degressiv.
        $asset->forceFill(['method' => DepreciationCalculator::METHOD_LINEAR])->save();

        return $updated;
    }

    /**
     * Kategorievorschlag aus dem gepinnten Referenzkatalog — nie hartcodiert.
     *
     * @return array{type: string, e1a: string|null, share_percent: int|null}
     */
    public function suggestedCategory(string $name): array
    {
        $categories = array_values(array_filter(
            ReferenceTables::load()->expenseKinds(),
            static fn (array $kind): bool => str_contains((string) ($kind['e1a'] ?? ''), '9130'),
        ));

        if ($categories === []) {
            return ['type' => 'Anlagegüter', 'e1a' => '9130', 'share_percent' => null];
        }

        $keywords = ['laptop' => 'Laptop', 'drucker' => 'Drucker', 'website' => 'Firmenwebsite', 'geringwertig' => 'Geringwertig'];
        $normalized = mb_strtolower($name);

        foreach ($keywords as $needle => $type) {
            if (str_contains($normalized, $needle)) {
                foreach ($categories as $category) {
                    if (str_contains(mb_strtolower((string) $category['type']), mb_strtolower($type))) {
                        return $category;
                    }
                }
            }
        }

        foreach ($categories as $category) {
            if (str_contains(mb_strtolower((string) $category['type']), 'andere anlagegüter')) {
                return $category;
            }
        }

        return $categories[0];
    }

    /**
     * Fail closed: rundet der volle Jahres-Beleg der Nutzungseinlage auf
     * 0 ct, liefert `linearPlanUntilConsumed()` keinen Plan — ein solches
     * Gut darf gar nicht erst (oder nicht mehr) als planlos gespeichert
     * werden. Alle Aufrufer schreiben den Plan in einer Transaktion, die
     * 422-Antwort rollt Anlegen und Korrigieren vollständig zurück.
     */
    private function assertNutzungseinlagePlanable(
        EaAsset $asset,
        DepreciationCalculator $calculator,
        int $month,
        int $effectiveShare,
    ): void {
        if ($effectiveShare <= 0 || (int) $asset->useful_life_years <= 0 || (int) $asset->cost_cents <= 0) {
            return;
        }

        $fullAnnual = $calculator->linearAnnualCents((int) $asset->cost_cents, (int) $asset->useful_life_years, $month, false);
        if (Share::apply($fullAnnual, $effectiveShare) <= 0) {
            abort(422, 'Für diese Nutzungseinlage ergibt sich kein jährlicher Beleg der Nutzungseinlage. Bitte Anschaffungskosten, Nutzungsdauer oder Betriebsanteil anpassen.');
        }
    }

    /**
     * DEG-006/007/008: derselbe Prüfpfad für Anlegen und Korrigieren — der
     * Update-Endpunkt (#84) ruft ihn mit den validierten Attributen auf.
     *
     * @param  array<string, mixed>  $data
     */
    public function assertDegressiveAllowed(array $data, DepreciationCalculator $calculator): void
    {
        if (empty($data['degressive_rate']) || ! $calculator->isDegressiveRateValid((int) $data['degressive_rate'])) {
            abort(422, 'Für die degressive AfA ist ein Satz zwischen 1 % und 30 % erforderlich.');
        }

        if (! $calculator->isBusinessShareValid((int) $data['business_share'])) {
            abort(422, 'Der Betriebsanteil muss zwischen 50 % und 100 % in 5-%-Schritten liegen.');
        }

        // D-93/D-130/D-131: genau 50 % ist degressiv ausdrücklich unzulässig —
        // auch wenn das Gut im betrieblichen Verzeichnis liegt. Die Grenze gilt
        // hier für den Anteil, nicht für die Planart des Verzeichnisses.
        if ((int) $data['business_share'] <= 50) {
            abort(422, 'Degressive AfA ist für eine Nutzungseinlage mit einem Betriebsanteil bis 50 % nicht zulässig.');
        }

        // DEG-006/007/008: die Ausschlüsse kommen aus den gepinnten Regeln;
        // die zulässigen immateriellen Ausnahmen aus dem DEG-Artefakt.
        if ($this->flag($data, 'is_used')) {
            abort(422, 'Degressive AfA ist für gebrauchte Wirtschaftsgüter nicht zulässig.');
        }

        if ($this->flag($data, 'is_immaterial')
            && ! (new DegressiveRules)->isAllowedImmaterialException($data['immaterial_exception'] ?? null)) {
            abort(422, 'Degressive AfA ist für immaterielle Wirtschaftsgüter nur mit einer dokumentierten Ausnahme zulässig.');
        }

        if ($this->flag($data, 'special_depreciation') && ! $this->flag($data, 'is_electric_vehicle')) {
            abort(422, 'Degressive AfA ist bei gesetzlicher Sonder-AfA nicht zulässig.');
        }
    }

    /**
     * HTML-Formulare liefern "1"/"0", JSON liefert echte Booleans.
     *
     * @param  array<string, mixed>  $data
     */
    private function flag(array $data, string $key): bool
    {
        return filter_var($data[$key] ?? false, FILTER_VALIDATE_BOOLEAN);
    }
}
