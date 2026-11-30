<?php

namespace App\Http\Controllers\Ea;

use App\Ea\Domain\VatCalculator;
use App\Ea\Domain\VatReturnService;
use App\Ea\Reference\EaYear;
use App\Http\Controllers\Controller;
use App\Models\EaEntry;
use App\Services\Ea\EaVatDeclarationService;
use Closure;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use InvalidArgumentException;

/**
 * EAR · Umsatzsteuer (EUE-082 … EUE-088) — Monatsauswertung.
 *
 * Der Endpunkt rechnet ausschließlich mit den übergebenen ganzen Cent und
 * liefert die acht Kennzahlen plus Zahllast. Leere Eingaben bleiben leer.
 * Ergänzend kommen die Quartalsgruppen aus EUE-087 und die beiden
 * Erklärungsblöcke aus EUE-088 hinzu: Block 1 zeigt den übergebenen Monat,
 * Block 2 die Jahressummen aus den gebuchten Zeilen des Jahres. Alle
 * bisherigen Antwortschlüssel bleiben unverändert.
 */
class EaVatController extends Controller
{
    public function calculate(
        Request $request,
        VatCalculator $calculator,
        EaVatDeclarationService $declarationService,
    ): JsonResponse {
        $data = $request->validate([
            'year' => ['required', 'integer', function (string $attribute, mixed $value, Closure $fail): void {
                try {
                    EaYear::assertBookable((int) $value);
                } catch (InvalidArgumentException $exception) {
                    $fail($exception->getMessage());
                }
            }],
            'month' => 'required|integer|min:1|max:12',
            'small_business_income_cents' => 'nullable|integer|min:0',
            'reverse_charge_cents' => 'nullable|integer|min:0',
            'ig_bases_cents' => 'nullable|array',
            'ig_bases_cents.20' => 'nullable|integer|min:0',
            'ig_bases_cents.10' => 'nullable|integer|min:0',
            'ig_bases_cents.13' => 'nullable|integer|min:0',
            'ig_bases_cents.49' => 'nullable|integer|min:0',
        ]);

        $bases = [];

        foreach ([20, 10, 13, 49] as $rate) {
            $value = $data['ig_bases_cents'][(string) $rate] ?? null;
            $bases[$rate] = $value === null ? null : (int) $value;
        }

        $result = $calculator->forMonth([
            'small_business_income_cents' => isset($data['small_business_income_cents'])
                ? (int) $data['small_business_income_cents']
                : null,
            'reverse_charge_cents' => isset($data['reverse_charge_cents'])
                ? (int) $data['reverse_charge_cents']
                : null,
            'ig_bases_cents' => $bases,
        ]);

        $year = (int) $data['year'];
        $month = (int) $data['month'];
        $groups = VatReturnService::groupMonth($month, $result);
        // EUE-088: der zweite Block sind die Jahressummen (UST!AD5:AD14),
        // nicht der in `groupMonth` gespiegelte Monat. Die Aggregation bleibt
        // bei `forYear`, damit die Cent-Rundung pro Monat vor der Summation
        // erfolgt und nicht aus der Jahresbasis neu gerechnet wird.
        $yearTotals = VatReturnService::forYear($year, $this->journalRows($year))['year_totals'];

        return response()->json([
            'year' => $year,
            'month' => $month,
            'kz' => $result,
            'zahllast_cents' => $result['zahllast'],
            'quarters' => $groups['quarters'],
            'year_totals' => $yearTotals,
            'erklaerung' => $this->declarations($declarationService, $year, $result, $yearTotals),
        ]);
    }

    /**
     * Gebuchte Zeilen des Jahres in die Eingaben des USt-Rechenkerns.
     * `direction` wird zu `kind`, damit `VatReturnService` Einnahmen von
     * Ausgaben trennt; Bruttobasis und USt-Art bleiben erhalten.
     *
     * @return list<array<string, mixed>>
     */
    private function journalRows(int $year): array
    {
        return EaEntry::forCurrentBrand()->forYear($year)->get()
            ->map(static fn (EaEntry $entry): array => [
                'month' => (int) $entry->month,
                'code' => (string) ($entry->e1a_code ?? ''),
                'kind' => (string) ($entry->direction ?? ''),
                'amount_cents' => (int) ($entry->amount_cents ?? 0),
                'business_amount_cents' => (int) ($entry->business_amount_cents ?? 0),
                'business_share' => (int) ($entry->business_share ?? 100),
                'vat_kind' => (string) ($entry->vat_kind ?? ''),
            ])
            ->all();
    }

    /**
     * EUE-088: beide Blöcke haben dieselbe Kennzahlenstruktur, aber
     * unterschiedliche Werte — die Voranmeldung den Monat, die Erklärung
     * die Jahressummen.
     *
     * @param  array<string, int|null>  $result
     * @param  array<string, int|null>  $yearTotals
     * @return array<string, array<string, mixed>>
     */
    private function declarations(
        EaVatDeclarationService $service,
        int $year,
        array $result,
        array $yearTotals,
    ): array {
        $blocks = $service->blocks($year);

        $blocks['voranmeldung']['kz'] = $result;
        $blocks['voranmeldung']['zahllast_cents'] = $result['zahllast'] ?? null;
        $blocks['erklaerung']['kz'] = $yearTotals;
        $blocks['erklaerung']['zahllast_cents'] = $yearTotals['zahllast'] ?? null;

        return $blocks;
    }
}
