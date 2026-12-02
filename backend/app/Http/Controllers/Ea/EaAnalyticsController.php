<?php

declare(strict_types=1);

namespace App\Http\Controllers\Ea;

use App\Ea\Domain\ProjectAnalytics;
use App\Ea\Reference\EaYear;
use App\Ea\Reference\ReferenceTables;
use App\Http\Controllers\Controller;
use App\Models\EaAssetYear;
use App\Models\EaEntry;
use App\Models\EaHour;
use App\Models\EaTravelTrip;
use App\Models\EaWarehouseEntry;
use App\Services\Ea\EaKindService;
use App\Services\Ea\EaOverviewService;
use App\Services\SettingResolver;
use App\Support\BrandRegistry;
use Closure;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\Gate;
use Illuminate\Validation\ValidationException;
use InvalidArgumentException;
use JsonException;

/**
 * EAR · Auswertungen (Portal #27).
 *
 * Alle Summen sind ganze Cent und entstehen aus dem betrieblichen Betrag, der
 * bereits an der Schreibgrenze berechnet wurde. Es gibt keine Float-Summe und
 * keine Nachrechnung im Client. Der Zahlartenabgleich (#139/#141/#190) rechnet
 * bewusst mit dem Bruttobetrag, weil er den Geldfluss und nicht den
 * betrieblichen Anteil abbildet.
 */
class EaAnalyticsController extends Controller
{
    /** #139: brand-scoped Startsaldi je Zahlart (JSON-Map Zahlart → Cent|null). */
    private const OPENING_BALANCES_KEY = 'ea_payment_opening_balances';

    /**
     * #141 / #190: optionale SOLL-Werte je Zahlart und Monat, getrennt nach
     * Seite (E/A). JSON-Map Zahlart → {income: Monat→Cent, expense: Monat→Cent};
     * die Werte sind monatlich und unkumulativ wie ZA!E9 und ZA!E12.
     */
    private const SOLL_KEY = 'ea_payment_soll';

    /** #141: optionale Korrekturen je Zahlart und Monat (JSON-Map). */
    private const CORRECTIONS_KEY = 'ea_payment_corrections';

    /** EUE-122: Restzeile für Einträge ohne oder mit unbekannter Zahlart. */
    private const UNASSIGNED_METHOD = 'Ohne Zahlart';

    public function __construct(
        private readonly EaOverviewService $overview,
        private readonly SettingResolver $settings,
        private readonly EaKindService $kinds,
    ) {}

    /**
     * #139 / EUE-005: brand-scoped Startsaldo je Zahlart speichern.
     *
     * Der Settings-Key ist eine JSON-Map; `null` löscht den Wert wirksam und
     * wird in der Auswertung wie Excels N() als 0 gelesen. Die Route liegt im
     * Management-Bereich und ist zusätzlich super_admin-geschützt (Gate).
     */
    public function updatePaymentOpeningBalances(Request $request): JsonResponse
    {
        Gate::authorize('manage-catalog');

        $data = $request->validate([
            'balances' => 'required|array',
            'balances.*' => 'nullable|integer',
        ]);

        $known = array_column(ReferenceTables::load()->paymentMethods(), 'kind');
        $balances = [];

        foreach ($data['balances'] as $method => $value) {
            $method = trim((string) $method);

            if (! in_array($method, $known, true)) {
                throw ValidationException::withMessages([
                    'balances.'.$method => 'Unbekannte Zahlart.',
                ]);
            }

            $balances[$method] = $value === null ? null : (int) $value;
        }

        $this->settings->set(
            self::OPENING_BALANCES_KEY,
            json_encode((object) $balances, JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE),
        );

        return response()->json(['success' => true, 'balances' => $balances]);
    }

    public function index(Request $request): JsonResponse
    {
        $data = $request->validate([
            'year' => $this->yearRule(),
        ]);

        $year = (int) ($data['year'] ?? EaYear::currentOrLast());

        $entries = EaEntry::forCurrentBrand()
            ->forYear($year)
            ->with(['customer', 'project'])
            ->get();

        return response()->json([
            'year' => $year,
            'by_customer' => $this->breakdown($entries, 'customer'),
            'by_project' => $this->breakdown($entries, 'project'),
            'by_month' => $this->byMonth($entries),
        ]);
    }

    /**
     * EUE-119: Einnahmen-Art × Monat inkl. Summen und ✓✓-Abgleich gegen die
     * gebuchten Betriebseinnahmen.
     */
    public function byIncomeType(Request $request): JsonResponse
    {
        $year = $this->resolveYear($request);
        $entries = EaEntry::forCurrentBrand()->forYear($year)->get();

        return response()->json([
            'year' => $year,
            'kind' => 'income',
            ...$this->typeMatrix($year, $entries, 'income'),
        ]);
    }

    /**
     * EUE-120: Ausgaben-Art × Monat mit A/AV/WEB/FR-Herkunft und ✓✓-Abgleich.
     */
    public function byExpenseType(Request $request): JsonResponse
    {
        $year = $this->resolveYear($request);
        $entries = EaEntry::forCurrentBrand()->forYear($year)->get();
        // EUE-120: Reisen/Kilometergeld come from their own journal and get a
        // dedicated BA-ART row (E153), not only a `sources.FR` column.
        $trips = EaTravelTrip::forCurrentBrand()->where('year', $year)->get();

        return response()->json([
            'year' => $year,
            'kind' => 'expense',
            ...$this->typeMatrix($year, $entries, 'expense', true, $trips),
        ]);
    }

    /**
     * EUE-121: Projekt × Monat mit Einnahmen, Ausgaben (inkl. 9225-Bereinigung)
     * und Arbeitsstunden. Die Vorjahres-AfA steht bewusst nur als Gesamtzahl
     * oben: Anlagegüter haben im Portal keine Projektzuordnung (D-85).
     */
    public function byProject(Request $request): JsonResponse
    {
        $year = $this->resolveYear($request);

        $entries = EaEntry::forCurrentBrand()->forYear($year)->with('project')->get();
        $hours = EaHour::forCurrentBrand()->where('year', $year)->get();
        $priorYearAfaCents = (int) EaAssetYear::forCurrentBrand()
            ->where('year', '<', $year)
            ->where('status', 'booked')
            ->sum('business_use_cents');

        $entryRows = [];

        foreach ($entries as $entry) {
            $entryRows[] = [
                'month' => (int) $entry->month,
                'direction' => (string) $entry->direction,
                'project' => $entry->project?->name,
                'business_amount_cents' => (int) $entry->business_amount_cents,
                'e1a_code' => $entry->e1a_code,
            ];
        }

        $hourRows = [];

        foreach ($hours as $hour) {
            $hourRows[] = [
                'month' => (int) $hour->month,
                'minutes' => (int) $hour->minutes,
                'project' => $hour->project,
            ];
        }

        return response()->json(ProjectAnalytics::build(
            $year,
            $entryRows,
            $hourRows,
            $priorYearAfaCents,
            $this->overview->excludeBookedSvFromExpenses(),
        ));
    }

    /**
     * EUE-122 / #139 / #141 / #190: Zahlungsart × Monat — Startsaldo ±
     * Brutto-Zuflüsse/-Abflüsse (+ optionale Korrektur) = Endsaldo. Der
     * Abgleich nutzt zwei monatliche SOLL-Werte (E/A, ZA!E9/E12) statt eines
     * kumulativen Werts gegen den Endsaldo; die Saldo-Logik bleibt unverändert.
     * Alle Werte sind ganze Cent.
     */
    public function paymentReconciliation(Request $request): JsonResponse
    {
        $year = $this->resolveYear($request);
        $entries = EaEntry::forCurrentBrand()->forYear($year)->get()->all();
        $warehouse = EaWarehouseEntry::forCurrentBrand()->where('year', $year)->get()->all();

        $openingMap = $this->settingMap(self::OPENING_BALANCES_KEY);
        $sollMap = $this->settingMap(self::SOLL_KEY);
        $correctionMap = $this->settingMap(self::CORRECTIONS_KEY);
        $methods = ReferenceTables::load()->paymentMethods();
        $known = array_column($methods, 'kind');

        $rows = [];

        foreach ($methods as $method) {
            $kind = (string) $method['kind'];
            // Ein leerer gespeicherter Wert bleibt null (Excel N() → 0).
            $stored = $openingMap[$kind] ?? $method['opening_balance_cents'] ?? null;
            $opening = $this->centsOrNull($stored);
            $balance = $opening ?? 0;
            $months = [];
            $statuses = [];
            $incomeSollTotal = 0;
            $expenseSollTotal = 0;
            $incomeDeltaTotal = 0;
            $expenseDeltaTotal = 0;
            $correctionTotal = 0;

            for ($month = 1; $month <= 12; $month++) {
                $in = 0;
                $out = 0;

                foreach ($entries as $entry) {
                    if ((int) $entry->month !== $month || trim((string) $entry->payment_method) !== $kind) {
                        continue;
                    }

                    // EUE-122: e_brutto/a_brutto, nicht der betriebliche Anteil.
                    if ($entry->direction === 'income') {
                        $in += (int) $entry->amount_cents;
                    } elseif ($entry->direction === 'expense') {
                        $out += (int) $entry->amount_cents;
                    }
                }

                $correction = $this->monthlyCents($correctionMap, $kind, $month);
                $incomeSoll = $this->monthlySoll($sollMap, $kind, $month, 'income');
                $expenseSoll = $this->monthlySoll($sollMap, $kind, $month, 'expense');
                $balance += $in - $out + $correction;

                // #190: getrennte monatliche Abweichungen gegen die unkumulativen
                // SOLL-Werte — nicht gegen den kumulativen Endsaldo.
                $incomeDelta = $incomeSoll === null ? null : $in - $incomeSoll;
                $expenseDelta = $expenseSoll === null ? null : $out - $expenseSoll;
                $status = $this->sollStatus($incomeSoll, $expenseSoll, $incomeDelta, $expenseDelta);

                if ($status !== '') {
                    $statuses[] = $status;
                }

                $incomeSollTotal += $incomeSoll ?? 0;
                $expenseSollTotal += $expenseSoll ?? 0;
                $incomeDeltaTotal += $incomeDelta ?? 0;
                $expenseDeltaTotal += $expenseDelta ?? 0;
                $correctionTotal += $correction;
                $months[] = [
                    'month' => $month,
                    'in_cents' => $in,
                    'out_cents' => $out,
                    'correction_cents' => $correction,
                    'soll_income_cents' => $incomeSoll,
                    'soll_expense_cents' => $expenseSoll,
                    'income_delta_cents' => $incomeDelta,
                    'expense_delta_cents' => $expenseDelta,
                    'balance_cents' => $balance,
                    'closing_cents' => $balance,
                    'status' => $status,
                ];
            }

            $rows[] = [
                'method' => $kind,
                'opening_balance_cents' => $opening,
                'closing_balance_cents' => $balance,
                'correction_cents' => $correctionTotal,
                'soll_income_cents' => $incomeSollTotal,
                'soll_expense_cents' => $expenseSollTotal,
                'income_delta_cents' => $incomeDeltaTotal,
                'expense_delta_cents' => $expenseDeltaTotal,
                'status' => $this->rollupStatus($statuses),
                'months' => $months,
            ];
        }

        // EUE-122: „OHNE ZAHLART" nimmt alle Buchungen ohne oder mit fremder
        // Zahlart auf. WEB zählt nur bei WE*-Belegnummern; die übrigen WEB-
        // Zeilen dokumentieren lediglich eine A-Buchung und würden doppeln.
        $unassigned = [];
        $hasUnassigned = false;

        for ($month = 1; $month <= 12; $month++) {
            $in = 0;
            $out = 0;

            foreach ($entries as $entry) {
                if ((int) $entry->month !== $month) {
                    continue;
                }

                $method = trim((string) $entry->payment_method);

                if ($method !== '' && in_array($method, $known, true)) {
                    continue;
                }

                $hasUnassigned = true;

                if ($entry->direction === 'income') {
                    $in += (int) $entry->amount_cents;
                } elseif ($entry->direction === 'expense') {
                    $out += (int) $entry->amount_cents;
                }
            }

            foreach ($warehouse as $row) {
                if ((int) $row->month !== $month) {
                    continue;
                }

                $receipt = strtoupper(trim((string) $row->receipt_no));

                if (! str_starts_with($receipt, 'WE')) {
                    continue;
                }

                $hasUnassigned = true;
                $out += (int) $row->amount_cents;
            }

            $unassigned[] = [
                'month' => $month,
                'in_cents' => $in,
                'out_cents' => $out,
                'correction_cents' => 0,
                'soll_income_cents' => null,
                'soll_expense_cents' => null,
                'income_delta_cents' => null,
                'expense_delta_cents' => null,
                'balance_cents' => $in - $out,
                'closing_cents' => $in - $out,
                'status' => '',
            ];
        }

        if ($hasUnassigned) {
            $closing = 0;

            foreach ($unassigned as $row) {
                $closing += $row['in_cents'] - $row['out_cents'];
            }

            $rows[] = [
                'method' => self::UNASSIGNED_METHOD,
                'opening_balance_cents' => null,
                'closing_balance_cents' => $closing,
                'correction_cents' => 0,
                'soll_income_cents' => null,
                'soll_expense_cents' => null,
                'income_delta_cents' => null,
                'expense_delta_cents' => null,
                'status' => '',
                'months' => $unassigned,
            ];
        }

        return response()->json([
            'year' => $year,
            'methods' => $rows,
        ]);
    }

    /**
     * EUE-119/120/128/129 + #143: Art × Monat. Arten mit einem
     * Stammdaten-Betriebsanteil von 0 werden aus der Anzeige ausgeblendet; die
     * Summen bleiben unverändert, weil sie aus allen Buchungen gebildet werden.
     * Der ✓✓-Abgleich nutzt eine unabhängige Journal-SUMIFS statt derselben
     * Collection, aus der auch die Matrix gebildet wurde.
     *
     * @param  Collection<int, EaEntry>  $entries
     * @param  Collection<int, EaTravelTrip>|null  $trips
     * @return array<string, mixed>
     */
    private function typeMatrix(
        int $year,
        Collection $entries,
        string $direction,
        bool $withSources = false,
        ?Collection $trips = null,
    ): array {
        $groups = [];
        $hidden = $this->zeroShareTypes($direction);

        foreach ($entries as $entry) {
            if ($entry->direction !== $direction) {
                continue;
            }

            $name = trim((string) $entry->kind_type);

            if ($name === '') {
                $name = 'Ohne Art';
            }

            $groups[$name] ??= [
                'type' => $name,
                'months' => array_fill(1, 12, 0),
                'total_cents' => 0,
            ];

            if ($withSources) {
                $groups[$name]['sources'] = $groups[$name]['sources'] ?? ['A' => 0, 'AV' => 0, 'WEB' => 0, 'FR' => 0];
                $groups[$name]['sources'][$this->expenseSource((string) $entry->e1a_code)] += (int) $entry->business_amount_cents;
            }

            $amount = (int) $entry->business_amount_cents;
            $groups[$name]['months'][(int) $entry->month] += $amount;
            $groups[$name]['total_cents'] += $amount;
        }

        // Die Summen bleiben unverändert: ausgeblendete Arten sind in der
        // Anzeige weg, in Q153/E154 aber weiterhin enthalten (Excel blendet
        // nur die Zeile aus, nicht den Wert).
        $allRows = array_values($groups);
        $types = array_values(array_filter(
            $allRows,
            fn (array $row): bool => ! isset($hidden[$this->normalizeType((string) $row['type'])]),
        ));

        usort($types, static fn (array $a, array $b): int => $b['total_cents'] <=> $a['total_cents']
            ?: strcmp($a['type'], $b['type']));

        $travelRow = null;

        if ($withSources && $trips !== null) {
            $bookedTripIds = $this->bookedTravelTripIds($entries);
            $travelMonths = array_fill(1, 12, 0);

            foreach ($trips as $trip) {
                // D-126 / #189: eine über den Pfad der internen Ausgabe gebuchte Reise
                // steckt bereits als KZ-9160-Zeile im Journal (siehe
                // MonthStatement::travelLines) und darf nicht zusätzlich als
                // FR-Zeile gezählt werden.
                if (isset($bookedTripIds[(int) $trip->id])) {
                    continue;
                }

                $travelMonths[(int) $trip->month] += (int) $trip->business_cents;
            }

            $travelTotal = array_sum($travelMonths);

            if ($travelTotal !== 0) {
                $travelRow = [
                    'type' => 'Reisen (FR)',
                    'months' => $travelMonths,
                    'total_cents' => $travelTotal,
                    'sources' => ['A' => 0, 'AV' => 0, 'WEB' => 0, 'FR' => $travelTotal],
                    'source' => 'FR',
                ];
                $types[] = $travelRow;
            }
        }

        $monthTotals = array_fill(1, 12, 0);
        $total = 0;

        foreach ($allRows as $row) {
            foreach ($row['months'] as $month => $amount) {
                $monthTotals[$month] += $amount;
            }

            $total += $row['total_cents'];
        }

        if ($travelRow !== null) {
            foreach ($travelRow['months'] as $month => $amount) {
                $monthTotals[$month] += $amount;
            }

            $total += $travelRow['total_cents'];
        }

        // Unabhängige SUMIFS direkt auf dem Journal — nicht `$entries->sum()`.
        $booked = (int) EaEntry::forCurrentBrand()
            ->forYear($year)
            ->where('direction', $direction)
            ->sum('business_amount_cents');

        $bookedByMonth = EaEntry::forCurrentBrand()
            ->forYear($year)
            ->where('direction', $direction)
            ->selectRaw('month, SUM(business_amount_cents) AS sum_cents')
            ->groupBy('month')
            ->get()
            ->keyBy(static fn ($row): int => (int) $row->month);

        $monthChecks = [];
        $allMatch = $total === $booked;

        for ($month = 1; $month <= 12; $month++) {
            $monthBooked = (int) ($bookedByMonth->get($month)?->sum_cents ?? 0);
            $delta = $monthTotals[$month] - $monthBooked;
            $match = $delta === 0;
            $allMatch = $allMatch && $match;

            $monthChecks[] = [
                'month' => $month,
                'total_cents' => $monthTotals[$month],
                'booked_cents' => $monthBooked,
                'delta_cents' => $delta,
                'match' => $match,
                'status' => $match ? '✓✓' : 'Fehler (Δ '.$this->euros($delta).' €)',
            ];
        }

        $delta = $total - $booked;

        return [
            'types' => $types,
            'month_totals' => $monthTotals,
            'total_cents' => $total,
            'booked_cents' => $booked,
            'delta_cents' => $delta,
            'match' => $allMatch,
            'status' => $allMatch ? '✓✓' : 'Fehler (Δ '.$this->euros($delta).' €)',
            'month_checks' => $monthChecks,
        ];
    }

    /**
     * D-126 / #189: Reise-IDs, deren Buchungen bereits im Journal liegen.
     * Spiegelt MonthStatement::bookedTravelTripIds für die Ausgabenmatrix.
     *
     * @param  Collection<int, EaEntry>  $entries
     * @return array<int, true>
     */
    private function bookedTravelTripIds(Collection $entries): array
    {
        $ids = [];

        foreach ($entries as $entry) {
            $externalId = trim((string) $entry->external_id);

            if (preg_match('/^travel:(\d+)(?::|$)/', $externalId, $matches) === 1) {
                $ids[(int) $matches[1]] = true;
            }
        }

        return $ids;
    }

    /**
     * @return array<string, true> normalisierte Art-Namen mit Anteil 0
     */
    private function zeroShareTypes(string $direction): array
    {
        $hidden = [];

        foreach ($this->kinds->lists()[$direction] ?? [] as $row) {
            if (($row['share_percent'] ?? null) === 0) {
                $hidden[$this->normalizeType((string) ($row['type'] ?? ''))] = true;
            }
        }

        return $hidden;
    }

    private function normalizeType(string $type): string
    {
        return mb_strtolower(trim($type));
    }

    /**
     * @return array<string, mixed>
     */
    private function settingMap(string $key): array
    {
        $raw = $this->settings->getForBrand($key, BrandRegistry::currentId());

        if (! is_string($raw) || trim($raw) === '') {
            return [];
        }

        try {
            $decoded = json_decode($raw, true, 512, JSON_THROW_ON_ERROR);
        } catch (JsonException) {
            return [];
        }

        return is_array($decoded) ? $decoded : [];
    }

    /** Ganze Cent aus einem Setting-Wert; null bleibt null (Excel N()). */
    private function centsOrNull(mixed $value): ?int
    {
        if ($value === null || $value === '' || $value === false) {
            return null;
        }

        if (is_int($value)) {
            return $value;
        }

        if (is_string($value) && preg_match('/^-?\d+$/', trim($value)) === 1) {
            return (int) trim($value);
        }

        return null;
    }

    private function centsOrZero(mixed $value): int
    {
        return $this->centsOrNull($value) ?? 0;
    }

    /** @param  array<string, mixed>  $map */
    private function monthlyCents(array $map, string $method, int $month): int
    {
        $row = $map[$method] ?? null;

        if (! is_array($row)) {
            return 0;
        }

        return $this->centsOrNull($row[(string) $month] ?? $row[$month] ?? null) ?? 0;
    }

    /**
     * #190: monatliches SOLL einer Seite (ZA!E9/E12). Fehlt Zahlart, Seite
     * oder Monat, gibt es kein SOLL — also auch keinen Status und kein Delta.
     *
     * @param  array<string, mixed>  $map
     */
    private function monthlySoll(array $map, string $method, int $month, string $side): ?int
    {
        $row = $map[$method] ?? null;

        if (! is_array($row)) {
            return null;
        }

        $sideMap = $row[$side] ?? null;

        if (! is_array($sideMap)) {
            return null;
        }

        return $this->centsOrNull($sideMap[(string) $month] ?? $sideMap[$month] ?? null);
    }

    /**
     * #190: ✓✓ nur bei SOLL auf beiden Seiten und ausgeglichenen monatlichen
     * Abweichungen. Ein Korrekturbetrag senkt den Status nicht; er wirkt nur
     * auf den Saldo. Fehler nennen die betroffene Seite getrennt.
     */
    private function sollStatus(
        ?int $incomeSoll,
        ?int $expenseSoll,
        ?int $incomeDelta,
        ?int $expenseDelta,
    ): string {
        $errors = [];

        if ($incomeDelta !== null && $incomeDelta !== 0) {
            $errors[] = 'E-Fehler Δ '.$this->euros($incomeDelta).' €';
        }

        if ($expenseDelta !== null && $expenseDelta !== 0) {
            $errors[] = 'A-Fehler Δ '.$this->euros($expenseDelta).' €';
        }

        if ($errors !== []) {
            return implode(' · ', $errors);
        }

        if ($incomeSoll !== null && $expenseSoll !== null) {
            return '✓✓';
        }

        return $incomeSoll !== null || $expenseSoll !== null ? '✓' : '';
    }

    /** @param  list<string>  $statuses */
    private function rollupStatus(array $statuses): string
    {
        if ($statuses === []) {
            return '';
        }

        foreach ($statuses as $status) {
            if (str_contains($status, 'Fehler')) {
                return $status;
            }
        }

        return count(array_filter($statuses, static fn (string $s): bool => $s === '✓✓')) === count($statuses)
            ? '✓✓'
            : '✓';
    }

    /** Cent → deutsche Euro-Anzeige ohne Float-Arithmetik. */
    private function euros(int $cents): string
    {
        $sign = $cents < 0 ? '-' : '';
        $absolute = abs($cents);

        return $sign.intdiv($absolute, 100).','.str_pad((string) ($absolute % 100), 2, '0', STR_PAD_LEFT);
    }

    /** A = sonstige Ausgaben, AV = AfA, WEB = Wareneingang, FR = Fahrt/Reise. */
    private function expenseSource(string $code): string
    {
        return match (true) {
            in_array($code, ['9130', '9134', '9135'], true) => 'AV',
            str_starts_with($code, '9100') => 'WEB',
            str_starts_with($code, '9160') => 'FR',
            default => 'A',
        };
    }

    private function resolveYear(Request $request): int
    {
        $data = $request->validate(['year' => $this->yearRule()]);

        return (int) ($data['year'] ?? EaYear::currentOrLast());
    }

    /**
     * @param  Collection<int, EaEntry>  $entries
     * @return list<array{name: string, revenue_cents: int, cost_cents: int, margin_cents: int}>
     */
    private function breakdown($entries, string $relation): array
    {
        $groups = [];

        foreach ($entries as $entry) {
            $name = $entry->{$relation}?->name ?: ($relation === 'customer' ? 'Ohne Kunde' : 'Ohne Projekt');
            $amount = (int) $entry->business_amount_cents;

            $groups[$name] ??= ['name' => $name, 'revenue_cents' => 0, 'cost_cents' => 0];

            if ($entry->direction === 'income') {
                $groups[$name]['revenue_cents'] += $amount;
            } else {
                $groups[$name]['cost_cents'] += $amount;
            }
        }

        $rows = array_values($groups);

        foreach ($rows as &$row) {
            $row['margin_cents'] = $row['revenue_cents'] - $row['cost_cents'];
        }
        unset($row);

        usort($rows, static fn (array $a, array $b): int => $b['revenue_cents'] <=> $a['revenue_cents'] ?: strcmp($a['name'], $b['name']));

        return $rows;
    }

    /**
     * @param  Collection<int, EaEntry>  $entries
     * @return list<array{month: int, income_cents: int, expense_cents: int, profit_cents: int}>
     */
    private function byMonth($entries): array
    {
        $rows = [];

        for ($month = 1; $month <= 12; $month++) {
            $ofMonth = $entries->where('month', $month);
            $income = (int) $ofMonth->where('direction', 'income')->sum('business_amount_cents');
            $expense = (int) $ofMonth->where('direction', 'expense')->sum('business_amount_cents');

            $rows[] = [
                'month' => $month,
                'income_cents' => $income,
                'expense_cents' => $expense,
                'profit_cents' => $income - $expense,
            ];
        }

        return $rows;
    }

    /**
     * @return array<int, mixed>
     */
    private function yearRule(): array
    {
        return ['nullable', 'integer', function (string $attribute, mixed $value, Closure $fail): void {
            try {
                EaYear::assertBookable((int) $value);
            } catch (InvalidArgumentException $exception) {
                $fail($exception->getMessage());
            }
        }];
    }
}
