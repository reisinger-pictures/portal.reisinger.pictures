<?php

namespace App\Http\Controllers\Ea;

use App\Ea\Reference\EaYear;
use App\Http\Controllers\Controller;
use App\Models\EaAsset;
use App\Models\EaAssetGroupYear;
use App\Models\EaAssetYear;
use App\Models\EaDocument;
use App\Models\EaEntry;
use App\Models\EaSignature;
use App\Services\Ea\EaOverviewService;
use App\Services\Ea\EaSvBookingReminder;
use Closure;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use InvalidArgumentException;

/**
 * EAR · Übersicht — Summen aus Buchungen und Anlagen.
 *
 * Alle Beträge sind ganze Cent; es gibt keine Float-Summe. Die Übersicht
 * liest ausschließlich brand-scoped Tabellen. Die ergänzenden Blöcke kommen
 * aus dem reinen Overview-Dienst; alle bisherigen Antwortschlüssel bleiben
 * unverändert.
 */
class EaSummaryController extends Controller
{
    public function __construct(
        private readonly EaOverviewService $overview,
        private readonly EaSvBookingReminder $svReminder,
    ) {}

    public function show(Request $request): JsonResponse
    {
        $data = $request->validate([
            'year' => ['nullable', 'integer', function (string $attribute, mixed $value, Closure $fail): void {
                try {
                    EaYear::assertBookable((int) $value);
                } catch (InvalidArgumentException $exception) {
                    $fail($exception->getMessage());
                }
            }],
        ]);

        $year = (int) ($data['year'] ?? EaYear::currentOrLast());

        $entries = EaEntry::forCurrentBrand()->forYear($year)->get();
        $assetYears = EaAssetYear::forCurrentBrand()->where('year', $year)->get();
        $afa = (int) $assetYears->sum('business_use_cents');

        // #372: die automatische Nutzungseinlage bucht am 31.12. mit der
        // Nummer ihres Belegs. Die Nummern kommen aus den Jahreszeilen der
        // Einzelgüter und der privaten Gruppen — alte Formate bleiben gültig.
        $nutzungseinlageBelegNos = $assetYears
            ->pluck('nutzungseinlage_beleg_no')
            ->merge(EaAssetGroupYear::forCurrentBrand()
                ->where('year', $year)
                ->pluck('nutzungseinlage_beleg_no'))
            ->filter(static fn (mixed $no): bool => $no !== null && $no !== '')
            ->map(static fn (mixed $no): string => (string) $no)
            ->unique()
            ->values()
            ->all();

        // EUE-107/EUE-115: dieselbe Gewinnregel wie die Anteils-Vorschau
        // (EaOverviewService::profitTotals) — keine zweite Formel.
        $totals = $this->overview->profitTotals($entries, $afa);
        $income = $totals['income_cents'];
        $expense = $totals['expense_cents'];
        $bookedSv = $totals['booked_sv_cents'];

        $svMonthly = $this->overview->svMonthly($year, $income - $expense, $bookedSv);
        $withRelations = EaEntry::forCurrentBrand()->forYear($year)->with(['customer', 'project'])->get();
        $signatures = EaSignature::forCurrentBrand()->where('year', $year)->get(['status'])->all();

        return response()->json([
            'year' => $year,
            'entry_count' => $entries->count(),
            'asset_count' => EaAsset::forCurrentBrand()->count(),
            'income_cents' => $income,
            'expense_cents' => $expense,
            'booked_sv_cents' => $bookedSv,
            // Portal #58: nicht blockierende Erinnerung an die reale 9225-Buchung.
            // #179: der Entwurf nutzt die jahresabhängige SV-Berechnung, nicht 3885 ct.
            'sv_reminder' => $this->svReminder->forYear($year, $entries, $svMonthly),
            'afa_cents' => $afa,
            'profit_cents' => $totals['profit_cents'],
            'sv_monthly' => $svMonthly,
            'kv_rate_hidden' => $this->overview->kvRateHidden(),
            'insurance_blocks' => $this->overview->insuranceBlocks($svMonthly),
            'afa_card' => $this->overview->afaCard($assetYears->all()),
            // #372: gesonderte Summe der 31.12.-Nutzungseinlagen — keine AfA
            // und keine zweite Gewinnminderung; alle obigen Werte bleiben gleich.
            'nutzungseinlage_cents' => $this->overview->nutzungseinlageBookingCents(
                $entries,
                $nutzungseinlageBelegNos,
                $year,
            ),
            'by_customer' => $this->overview->byCustomer($withRelations),
            'open_documents' => EaDocument::forCurrentBrand()
                ->where('year', $year)
                ->where('status', 'uploaded')
                ->count(),
            'signature_status' => $this->overview->signatureStatus($signatures),
        ]);
    }
}
