<?php

declare(strict_types=1);

namespace App\Services\Ea;

use App\Ea\Domain\E1Statement;
use App\Ea\Domain\IncomeTaxService;
use App\Ea\Domain\VatReturnService;
use App\Ea\Parity\Money;
use App\Ea\Parity\RuleValues;
use App\Ea\Reference\E1aHelpTexts;
use App\Ea\Reference\EaYear;
use App\Ea\Reference\IncomeTaxTariff;
use App\Ea\Reference\KzCatalogue;
use App\Ea\Reference\ReferenceTables;
use App\Ea\Reference\SocialInsurance;
use App\Models\EaAssetYear;
use App\Models\EaEntry;
use App\Models\EaHour;
use App\Models\EaTravelTrip;
use App\Models\EaWarehouseEntry;
use App\Services\SettingResolver;

/**
 * EAR · Werte für die manuelle FinanzOnline-Eingabe (D-91, #62/#63).
 *
 * Der Dienst liefert ausschließlich vorhandene Domänenwerte in der Reihenfolge
 * der gepinnten ODS-Ausfüllhilfe. Es gibt keinen ELSTER/FinanzOnline-Client,
 * keine elektronische Übermittlung und keine neue Steuerregel. Alle Beträge
 * bleiben ganze Cent; `null` bedeutet „leer" und wird nie als 0 ausgewiesen.
 * Die Marke kommt aus den brand-scoped Eloquent-Abfragen, nicht aus Parametern.
 */
final class EaAusfuellhilfeService
{
    private const NOTICE = 'Manuelle Eingabe in FinanzOnline. Keine elektronische Übermittlung.';

    /** @var array<string, array{code: string, text_de: string}> */
    private const DEVIATIONS = [
        'D-79' => ['code' => 'D-79', 'text_de' => '110,22 € statt 101,95 € (ODS-Defekt)'],
        'D-85' => ['code' => 'D-85', 'text_de' => 'Private Belege der Nutzungseinlage ohne Buchung'],
        'D-86' => ['code' => 'D-86', 'text_de' => 'Eine Reise = ein Beleg'],
        'D-89' => ['code' => 'D-89', 'text_de' => 'Gruppe = eine Abrechnung'],
        'D-90' => ['code' => 'D-90', 'text_de' => 'Positionen statt einzelner Belege'],
        'D-88' => ['code' => 'D-88', 'text_de' => 'U23 = Endsteuer des Gesamteinkommens'],
        'D-87' => ['code' => 'D-87', 'text_de' => 'KZ 066 unentschieden, keine Vorsteuer'],
    ];

    public function __construct(
        private readonly EaOverviewService $overview,
        private readonly EaSvBookingReminder $reminder,
        private readonly SettingResolver $settings,
        private readonly RuleValues $rules,
    ) {}

    /**
     * @param  array<string, mixed>  $input  nur Eingabefelder des Formulars, nie persistiert
     * @return array<string, mixed>
     */
    public function build(int $year, array $input = []): array
    {
        EaYear::assert($year);

        $entries = EaEntry::forCurrentBrand()->where('year', $year)->get()->all();
        $warehouse = EaWarehouseEntry::forCurrentBrand()->where('year', $year)->get()->all();
        $trips = EaTravelTrip::forCurrentBrand()->where('year', $year)->get()->all();
        $assetYears = EaAssetYear::forCurrentBrand()->where('year', $year)->with('asset')->get()->all();
        $hours = EaHour::forCurrentBrand()->where('year', $year)->get()->all();

        $journal = $this->journalRows($entries);
        $vat = VatReturnService::forYear($year, $journal);
        $annual = E1Statement::annual([
            'A' => $journal,
            'WEB' => $this->warehouseRows($warehouse),
            'AV' => $this->assetRows($assetYears),
            'FR' => $this->travelRows($trips),
        ], $year);

        $tariff = IncomeTaxTariff::forYear($year);
        $taxService = new IncomeTaxService($tariff);
        $bookedSv = (int) ($annual['expense']['9225'] ?? 0);
        $mode = (string) ($this->settings->get('ea_sv_mode', 'gsvg') ?? 'gsvg');
        $profit = (int) $annual['profit_cents'];
        $allowance = $tariff->basicAllowanceCents($profit);
        $taxable = $profit - $allowance;

        $employmentIncome = $this->inputCents($input, 'employment_income_cents');
        $rentalResult = $this->inputCents($input, 'rental_income_cents');
        $allocation = $taxService->allocate(
            IncomeTaxService::MODE_TOTAL,
            $taxable + $employmentIncome + $rentalResult,
            $employmentIncome,
            $rentalResult,
            $this->inputCents($input, 'prepayment_cents'),
            $this->inputCents($input, 'wage_tax_cents'),
        );

        $svMonthly = $this->overview->svMonthly($year, $profit, $bookedSv);
        $floor = $this->overview->svMonthly($year, 0, 0)[0] ?? [];
        $minimumSv = $this->rowSum($floor);
        $annualSv = 0;

        foreach ($svMonthly as $row) {
            $annualSv += $this->rowSum($row);
        }

        $monthly = $taxService->monthlyResults($year, IncomeTaxService::MODE_TOTAL, [
            'tax_cents' => (int) $allocation['tax_cents'],
            'employment_tax_cents' => (int) $allocation['employment_tax_cents'],
            'business_tax_cents' => (int) $allocation['business_tax_cents'],
            'rental_tax_cents' => (int) $allocation['rental_tax_cents'],
            'sv_cents' => $annualSv,
            'minimum_sv_cents' => $minimumSv,
        ], $this->monthInputs($journal, $hours));

        $order = 0;
        $sections = [];

        $sections[] = [
            'id' => 'E1A',
            'title_de' => 'Einkommensteuererklärung E1A',
            'fields' => $this->e1aFields($order, $year, $annual, $tariff, $profit, $allowance, $taxable, $input),
        ];
        $sections[] = [
            'id' => 'E1B',
            'title_de' => 'E1B Vermietung und Verpachtung',
            'fields' => $this->e1bFields($order, $annual),
        ];
        $sections[] = [
            'id' => 'UST',
            'title_de' => 'Umsatzsteuer',
            'fields' => $this->vatFields($order, $vat),
        ];
        $sections[] = [
            'id' => 'UEBERSICHT',
            'title_de' => 'Übersicht und Einkommensteuer',
            'fields' => $this->overviewFields(
                $order,
                $allocation,
                $monthly,
                $svMonthly,
                $mode,
                $bookedSv,
                $this->reminder->forYear($year, collect($entries)),
                $input,
                $hours,
            ),
        ];
        $sections[] = [
            'id' => 'ABGLEICH',
            'title_de' => 'Jahres- und Monatskontrolle',
            'fields' => $this->reconciliationFields($order, $annual, $assetYears, $journal, $hours),
        ];

        return [
            'year' => $year,
            'units' => ['money' => 'cents', 'time' => 'minutes', 'rate' => 'per-10000'],
            'notice' => self::NOTICE,
            'sections' => $sections,
            'empty_is_null' => true,
        ];
    }

    /**
     * @param  list<array<string, mixed>>  $entries
     * @return list<array<string, mixed>>
     */
    private function journalRows(array $entries): array
    {
        $rows = [];

        foreach ($entries as $entry) {
            $row = $this->toArray($entry);

            if ($row === null) {
                continue;
            }

            $rows[] = [
                'code' => (string) ($row['e1a_code'] ?? ''),
                'kind' => (string) ($row['direction'] ?? ''),
                'business_amount_cents' => (int) ($row['business_amount_cents'] ?? 0),
                // EUE-084/085: ohne Bruttobasis und USt-Art blieben KZ 057
                // und 072/073/008/125 in der USt-Ausfuellhilfe leer.
                'amount_cents' => (int) ($row['amount_cents'] ?? 0),
                'business_share' => (int) ($row['business_share'] ?? 100),
                'vat_kind' => (string) ($row['vat_kind'] ?? ''),
                'month' => (int) ($row['month'] ?? 0),
            ];
        }

        return $rows;
    }

    /**
     * EUE-045/047: der gespeicherte Ausgaben-Art-Name wird über die gepinnte
     * Tabelle auf seine E1A-Kennzahl abgebildet; ohne Zuordnung gilt 9100.
     *
     * @param  list<array<string, mixed>>  $rows
     * @return list<array<string, mixed>>
     */
    private function warehouseRows(array $rows): array
    {
        $codes = [];

        foreach (ReferenceTables::load()->expenseKinds() as $kind) {
            if (preg_match('/\A\d+/', (string) ($kind['e1a'] ?? ''), $matches) === 1) {
                $codes[(string) ($kind['type'] ?? '')] = $matches[0];
            }
        }

        $result = [];

        foreach ($rows as $row) {
            $row = $this->toArray($row);

            if ($row === null) {
                continue;
            }

            $share = (int) ($row['business_share'] ?? 100);
            $result[] = [
                'code' => $codes[(string) ($row['expense_kind'] ?? '')] ?? '9100',
                'kind' => 'expense',
                // EUE-045: `E1Statement` zählt nur `WE…`-Belege; dafür muss
                // die Belegnummer die Aggregation erreichen.
                'receipt_no' => (string) ($row['receipt_no'] ?? ''),
                'business_amount_cents' => Money::applyShare(
                    (int) ($row['amount_cents'] ?? 0),
                    bcdiv((string) $share, '100', 8),
                ),
            ];
        }

        return $result;
    }

    /**
     * EUE-053/100: die AfA-Kennzahl steht in der Kategorie (`e1a_code` bzw.
     * `asset.category`); E1B-Kategorien behalten ihr Präfix und landen damit
     * in der Vermietung statt als AfA im E1A. Ohne Kategorie bleibt es bei der
     * Methode (9130 linear, 9134 degressiv).
     *
     * @param  list<array<string, mixed>>  $rows
     * @return list<array<string, mixed>>
     */
    private function assetRows(array $rows): array
    {
        $categories = [];

        foreach (ReferenceTables::load()->expenseKinds() as $kind) {
            $categories[(string) ($kind['type'] ?? '')] = (string) ($kind['e1a'] ?? '');
        }

        $e1bCodes = (new KzCatalogue)->e1bCodes();
        $result = [];

        foreach ($rows as $row) {
            $row = $this->toArray($row);

            if ($row === null) {
                continue;
            }

            // D-85: das private Verzeichnis erzeugt nur einen Beleg der Nutzungseinlage,
            // nie eine steuerliche Abschreibung.
            if (($row['scope'] ?? null) === 'nutzungseinlage') {
                continue;
            }

            // Bereits gebuchte Jahresabschlüsse liegen als A-Zeile im Journal;
            // sonst würde dieselbe AfA in 9130/9134 doppelt gezählt.
            if (isset($row['ea_entry_id']) && $row['ea_entry_id'] !== null) {
                continue;
            }

            $result[] = [
                'code' => $this->assetCode($row, $categories, $e1bCodes),
                'kind' => 'expense',
                'business_amount_cents' => (int) ($row['business_use_cents'] ?? 0),
            ];
        }

        return $result;
    }

    /**
     * EUE-023/100: 9135 ist zwischen E1A (AfA) und E1B (Werbungskosten)
     * geteilt; nur das Präfix entscheidet. Alle anderen E1B-Kennzahlen
     * (9500, 9510, 9520, 9521, 9530) sind eindeutig.
     *
     * @param  array<string, mixed>  $row
     * @param  array<string, string>  $categories  Ausgabenart → gepinnte e1a-Angabe
     * @param  list<string>  $e1bCodes
     */
    private function assetCode(array $row, array $categories, array $e1bCodes): string
    {
        $asset = is_array($row['asset'] ?? null) ? $row['asset'] : [];

        foreach ([
            $row['e1a_code'] ?? null,
            $asset['e1a_code'] ?? null,
            $row['category'] ?? null,
            $asset['category'] ?? null,
        ] as $candidate) {
            if (! is_string($candidate) || trim($candidate) === '') {
                continue;
            }

            $literal = $categories[trim($candidate)] ?? trim($candidate);

            if (preg_match('/\AE1B\s*(\d{4})/i', $literal, $matches) === 1) {
                return 'E1B '.$matches[1];
            }

            if (preg_match('/\A(\d{4})/', $literal, $matches) === 1
                && $matches[1] !== '9135'
                && in_array($matches[1], $e1bCodes, true)) {
                return 'E1B '.$matches[1];
            }
        }

        return ($row['method'] ?? null) === 'degressive' ? '9134' : '9130';
    }

    /**
     * @param  list<array<string, mixed>>  $rows
     * @return list<array<string, mixed>>
     */
    private function travelRows(array $rows): array
    {
        $result = [];

        foreach ($rows as $row) {
            $row = $this->toArray($row);

            if ($row === null) {
                continue;
            }

            $code = (string) ($row['e1a_code'] ?? '');

            $result[] = [
                'code' => $code !== '' ? $code : '9160',
                'kind' => 'expense',
                'business_amount_cents' => (int) ($row['business_cents'] ?? 0),
            ];
        }

        return $result;
    }

    /** @return array<int, array{gross_profit_cents: int, hours_minutes: int}> */
    private function monthInputs(array $journal, array $hours): array
    {
        $profits = [];
        $minutes = [];

        foreach ($journal as $row) {
            $month = (int) ($row['month'] ?? 0);

            if ($month < 1 || $month > 12) {
                continue;
            }

            $amount = (int) ($row['business_amount_cents'] ?? 0);
            $profits[$month] = ($profits[$month] ?? 0)
                + (($row['kind'] ?? '') === 'income' ? $amount : -$amount);
        }

        foreach ($hours as $row) {
            $row = $this->toArray($row);

            if ($row === null) {
                continue;
            }

            $month = (int) ($row['month'] ?? 0);

            if ($month >= 1 && $month <= 12) {
                $minutes[$month] = ($minutes[$month] ?? 0) + (int) ($row['minutes'] ?? 0);
            }
        }

        $result = [];

        foreach ($profits as $month => $profit) {
            $result[$month] = [
                'gross_profit_cents' => $profit,
                'hours_minutes' => $minutes[$month] ?? 0,
            ];
        }

        return $result;
    }

    /**
     * @param  array<string, mixed>  $annual
     * @param  array<string, mixed>  $input
     * @return list<array<string, mixed>>
     */
    private function e1aFields(
        int &$order,
        int $year,
        array $annual,
        IncomeTaxTariff $tariff,
        int $profit,
        int $allowance,
        int $taxable,
        array $input,
    ): array {
        $fields = [];
        $fields[] = $this->text($order, 'E1A', 'C6', null, 'Branchenkennzahl',
            $this->branchenkennzahl($year), 'settings.branchenkennzahl');
        $cells = ['9040' => 'E11', '9050' => 'E12', '9060' => 'E13', '9090' => 'E14'];

        foreach ($cells as $code => $cell) {
            $fields[] = $this->money(
                $order,
                'E1A',
                $cell,
                (string) $code,
                $this->label((string) $code),
                (int) ($annual['income'][$code] ?? 0),
                'e1.income.'.$code,
            );
        }

        $expenseCodes = [];

        foreach (E1aHelpTexts::all() as $help) {
            $code = $help['kz'];

            if (in_array($code, ['9040', '9050', '9060', '9090', '9216', '9215', '9217'], true)) {
                continue;
            }

            if (! in_array($code, $expenseCodes, true)) {
                $expenseCodes[] = $code;
            }
        }

        foreach ($expenseCodes as $index => $code) {
            $deviations = match ($code) {
                '9160' => ['D-86'],
                '9130', '9134', '9135' => ['D-89', 'D-90'],
                '9210' => ['D-85'],
                default => [],
            };
            $fields[] = $this->money(
                $order,
                'E1A',
                'E'.(17 + $index),
                $code,
                $this->label((string) $code),
                (int) ($annual['expense'][$code] ?? 0),
                'e1.expense.'.$code,
                $deviations,
            );
        }

        $basic = $tariff->basicAllowance();

        $fields[] = $this->money($order, 'E1A', 'J6', null, 'Höchstgrenze Grundfreibetrag',
            (int) $basic['limit_cents'], 'reference.income_tax.basic_allowance.limit_cents');
        $fields[] = $this->rate($order, 'E1A', 'J7', null, 'Satz Grundfreibetrag',
            (int) $basic['rate_per_10000'], 'reference.income_tax.basic_allowance.rate_per_10000');
        $fields[] = $this->money($order, 'E1A', 'K4', null, 'Jahresgewinn', $profit, 'e1.profit_cents');
        $fields[] = $this->money($order, 'E1A', 'K5', null, 'Grundfreibetrag', $allowance,
            'reference.income_tax.basic_allowance_cents');
        $fields[] = $this->money($order, 'E1A', 'K9', '330', 'Steuerpflichtiger Gewinn', $taxable,
            'reference.income_tax.taxable_cents');

        $arbeitszimmer = (int) ($annual['expense']['9275'] ?? 0);
        $inputArbeitszimmer = $this->inputCents($input, 'arbeitszimmer_cents');
        $suppressed = $arbeitszimmer > 0 || $inputArbeitszimmer > 0;
        $e39 = $this->inputCents($input, 'e39_cents');
        $e40 = $this->inputCents($input, 'e40_cents');
        $small = $this->rules->parameterFor('EUE-101', 'Kleine Pauschale bis', $year, 'cents');
        $large = $this->rules->parameterFor('EUE-101', 'Große Pauschale bis', $year, 'cents');
        $minimum = $this->rules->parameterFor('EUE-101', 'Eingabe Minimum', $year, 'cents');
        $maximum = $this->rules->parameterFor('EUE-102', 'Eingabe Maximum', $year, 'cents');

        $fields[] = $this->money($order, 'E1A', 'E39', '9216', 'Ergonomisches Mobiliar',
            $suppressed ? 0 : $e39, $this->inputSource('e39_cents'), ['D-85']);
        $fields[] = $this->money($order, 'E1A', 'E40', '9215/9217', 'Arbeitsplatzpauschale',
            $suppressed ? 0 : $e40, $this->inputSource('e40_cents'), ['D-85']);

        $e39Code = ! $suppressed && $e39 > 0 && $e39 <= $maximum ? '9216' : null;
        $e40Code = null;
        $e40Warning = null;

        if (! $suppressed && $e40 > 0) {
            // EUE-101: 9215 erst ab 25 €, 9217 über 300 bis 1.200 €; alles
            // andere ist ein falscher Betrag (E1A!D40).
            $e40Code = $e40 >= $minimum && $e40 <= $small
                ? '9215'
                : ($e40 > $small && $e40 <= $large ? '9217' : null);
            $e40Warning = $e40Code === null ? 'Falscher Betrag' : null;
        }

        $fields[] = $this->text($order, 'E1A', 'C39', $e39Code, 'Kennzahl Ergonomisches Mobiliar',
            $e39Code, $this->inputSource('e39_cents'));
        $fields[] = $this->text($order, 'E1A', 'C40', $e40Code, 'Kennzahl Arbeitsplatzpauschale',
            $e40Code, $this->inputSource('e40_cents'));
        $fields[] = $this->text($order, 'E1A', 'D40', null, 'Hinweis Arbeitsplatzpauschale',
            $e40Warning, $this->inputSource('e40_cents'));

        return $fields;
    }

    /**
     * EUE-004: die ÖNACE-Branchenkennzahl steht in den Stammdaten (11–990)
     * und wird in `E1A!C6` ausgewiesen; ein leerer oder ungültiger Wert bleibt
     * `null`.
     */
    private function branchenkennzahl(int $year): ?string
    {
        $raw = $this->settings->get('branchenkennzahl', '');
        $value = is_scalar($raw) ? trim((string) $raw) : '';

        if (preg_match('/\A(\d+)(?:\.0+)?\z/', $value, $matches) !== 1) {
            return null;
        }

        $code = (int) $matches[1];
        $minimum = $this->rules->parameterFor('EUE-004', 'Branchenkennzahl Minimum', $year, 'count');
        $maximum = $this->rules->parameterFor('EUE-004', 'Branchenkennzahl Maximum', $year, 'count');

        return $code >= $minimum && $code <= $maximum ? (string) $code : null;
    }

    /**
     * @param  array<string, mixed>  $annual
     * @return list<array<string, mixed>>
     */
    private function e1bFields(int &$order, array $annual): array
    {
        $e1b = is_array($annual['e1b'] ?? null) ? $annual['e1b'] : [];

        // EUE-100: E10:E15 sind die sechs Werbungskosten-Zeilen; E15 ist die
        // Restzeile mit der Kennzahl 9530. Sie enthält den codierten
        // 9530-Anteil und alle nicht zugeordneten E1B-Ausgaben, damit
        // E18 = E7 - Summe(E10:E15) gilt. Die Bezeichnungen folgen den
        // Belegzellen des Artefakts (E7 Mieteinnahmen, E10 Gebäude-AfA,
        // E15 Sonstige Kosten, E18 Vermietungsergebnis); C18 trägt die
        // Kennzahl 9414.0 des Ergebnisses.
        $rest = (int) ($e1b['E15'] ?? 0) + (int) ($e1b['9530'] ?? 0);

        $fields = [];

        $fields[] = $this->text($order, 'E1B', 'C18', '9414', 'Kennzahl Vermietungsergebnis',
            '9414.0', 'e1b.9414');

        $rows = [
            ['E7', '9460', 'Mieteinnahmen', (int) ($e1b['9460'] ?? 0), 'e1b.9460'],
            // E10/E11 kommen aus A+AV (Journal und Anlagenverzeichnis); das
            // Artefakt nennt nur AV, das Ergebnis bleibt für die gepinnten
            // Buchungen identisch. Die Quelle wird hier ausgewiesen.
            ['E10', '9500', 'Gebäude-AfA', (int) ($e1b['9500'] ?? 0), 'e1b.A+AV.9500'],
            ['E11', '9135', 'Beschleunigte Gebäude-AfA', (int) ($e1b['9135'] ?? 0), 'e1b.A+AV.9135'],
            ['E12', '9510', 'Werbungskosten 9510', (int) ($e1b['9510'] ?? 0), 'e1b.9510'],
            ['E13', '9520', 'Werbungskosten 9520', (int) ($e1b['9520'] ?? 0), 'e1b.9520'],
            ['E14', '9521', 'Werbungskosten 9521', (int) ($e1b['9521'] ?? 0), 'e1b.9521'],
            ['E15', '9530', 'Sonstige Kosten', $rest, 'e1b.E15'],
            ['E18', '9414', 'Vermietungsergebnis', (int) ($e1b['E18'] ?? 0), 'e1b.E18'],
        ];

        foreach ($rows as [$cell, $kz, $label, $cents, $source]) {
            $fields[] = $this->money($order, 'E1B', $cell, $kz, $label, $cents, $source);
        }

        return $fields;
    }

    /**
     * @param  array<string, mixed>  $vat
     * @return list<array<string, mixed>>
     */
    private function vatFields(int &$order, array $vat): array
    {
        $fields = [];

        // UST!D5:D14: die acht Kennzahlen stehen nicht auf aufeinanderfolgenden
        // Zeilen (D8/D9 sind leer). Die Quartalsspalten H/M/S/X nutzen
        // dieselbe Zeilenzuordnung.
        $cells = [
            '000' => 'E5', '016' => 'E6', '057' => 'E7',
            '070' => 'E10', '072' => 'E11', '073' => 'E12',
            '008' => 'E13', '125' => 'E14',
        ];

        foreach ($cells as $code => $cell) {
            $code = (string) $code; // '125' wird von PHP als int-Key geführt.
            $fields[] = $this->money($order, 'UST', $cell, $code, $this->vatLabel($code),
                (int) ($vat['year_totals'][$code] ?? 0), 'vat.year_totals.'.$code);
        }

        // UST!E20 ist die Zahllast (EUE-086), nicht E18.
        $fields[] = $this->money($order, 'UST', 'E20', null, 'Zahllast',
            (int) ($vat['year_totals']['zahllast'] ?? 0), 'vat.year_totals.zahllast');

        $quarters = [1 => 'H', 2 => 'M', 3 => 'S', 4 => 'X'];

        foreach ($quarters as $quarter => $column) {
            foreach ($cells as $code => $cell) {
                $code = (string) $code;
                $fields[] = $this->money(
                    $order,
                    'UST',
                    $column.substr($cell, 1),
                    $code,
                    sprintf('Q%d %s', $quarter, $this->vatLabel($code)),
                    (int) ($vat['quarters'][$quarter][$code] ?? 0),
                    'vat.quarters.'.$quarter.'.'.$code,
                );
            }
        }

        // EUE-088: die Kopfzeilen stehen im Artefakt als UPPER(…) – die
        // ausgewiesene Textzeile ist daher grossgeschrieben.
        $fields[] = $this->text($order, 'UST', 'C2', null, '1. Umsatzsteuervoranmeldung',
            '1. UMSATZSTEUERVORANMELDUNG', 'vat.blocks.voranmeldung', ['D-87']);
        $fields[] = $this->text($order, 'UST', 'AB2', null, '2. Umsatzsteuererklärung',
            '2. UMSATZSTEUERERKLÄRUNG', 'vat.blocks.erklaerung');

        return $fields;
    }

    /**
     * @param  array<string, mixed>  $allocation
     * @param  array<string, mixed>  $monthly
     * @param  list<array<string, mixed>>  $svMonthly
     * @param  array<string, mixed>  $reminder
     * @param  array<string, mixed>  $input
     * @return list<array<string, mixed>>
     */
    private function overviewFields(
        int &$order,
        array $allocation,
        array $monthly,
        array $svMonthly,
        string $mode,
        int $bookedSv,
        array $reminder,
        array $input,
        array $hours,
    ): array {
        $fields = [];
        $map = [
            ['U14', null, 'Gesamteinkommen', 'total_income_cents', 'est.total_income_cents'],
            ['U23', null, 'Einkommensteuer', 'tax_cents', 'est.tax_cents'],
            ['U24', null, 'Betriebliche Einkommensteuer', 'business_tax_cents', 'est.business_tax_cents'],
            ['U25', null, 'Einkommensteuer Vermietung', 'rental_tax_cents', 'est.rental_tax_cents'],
            ['U26', null, 'Einkommensteuer-Vorauszahlung', 'prepayment_cents', $this->inputSource('prepayment_cents')],
            ['U27', null, 'Einkommensteuer Bruttolohn', 'employment_tax_cents', 'est.employment_tax_cents'],
            ['U29', null, 'Est zu zahlen', 'due_cents', 'est.due_cents'],
        ];

        foreach ($map as [$cell, $kz, $label, $key, $source]) {
            $fields[] = $this->money($order, 'Ü', $cell, $kz, $label,
                (int) ($allocation[$key] ?? 0), $source,
                $key === 'tax_cents' ? ['D-88'] : []);
        }

        $fields[] = $this->money($order, 'Ü', 'U13', null, 'Prognose Vermietung',
            $this->inputCents($input, 'rental_forecast_cents'), $this->inputSource('rental_forecast_cents'));

        $annual = is_array($monthly['annual'] ?? null) ? $monthly['annual'] : [];
        $first = is_array($monthly['months'][0] ?? null) ? $monthly['months'][0] : [];

        $fields[] = $this->money($order, 'Ü', 'J12', null, 'Anteilige EST und SV',
            (int) ($first['est_sv_cents'] ?? 0), 'est.monthly.1.est_sv_cents');
        $fields[] = $this->money($order, 'Ü', 'K12', null, 'Reingewinn',
            (int) ($first['net_profit_cents'] ?? 0), 'est.monthly.1.net_profit_cents');
        // Ü!N5 = K5/M5: Jahressumme Reingewinn geteilt durch Jahressumme
        // Stunden (EUE-126) — nicht der Jännerwert der Monatszeile N12.
        // K5 = SUM(K7:K10), also die Summe der Monats-K12; M5 =
        // SUM(M7:M10) zählt dagegen ALLE gebuchten Stunden, auch in Monaten
        // ohne Buchung (M12 = SUMIFS(h_stunden; h_monate; C12)). Die Minuten
        // kommen deshalb direkt aus dem Stundenbuch, nicht aus den
        // Monatszeilen (die nur Monate mit Buchung/Prognose enthalten).
        $netTotal = 0;
        $minuteTotal = 0;

        foreach ($monthly['months'] as $row) {
            if (! is_array($row)) {
                continue;
            }

            $netTotal += (int) ($row['net_profit_cents'] ?? 0);
        }

        foreach ($hours as $row) {
            $row = $this->toArray($row);

            if ($row !== null) {
                $minuteTotal += (int) ($row['minutes'] ?? 0);
            }
        }

        $perHour = $minuteTotal > 0
            ? Money::roundCents(bcdiv(bcmul((string) $netTotal, '60'), (string) $minuteTotal, 8))
            : 0;
        $fields[] = $this->money($order, 'Ü', 'N5', null, 'Reingewinn je Stunde',
            $perHour, 'est.annual.net_per_hour_cents');
        $fields[] = $this->money($order, 'Ü', 'I12', null, 'Mindest-SV-Beitrag monatlich',
            (int) ($annual['minimum_sv_cents'] ?? 0), 'est.annual.minimum_sv_cents', ['D-79']);
        $fields[] = $this->money($order, 'Ü', 'I14', null, 'Verlustbasis',
            (int) ($annual['loss_basis_cents'] ?? 0), 'est.annual.loss_basis_cents');
        $fields[] = $this->money($order, 'Ü', 'I16', null, 'Bemessungsgrundlage monatlich',
            (int) ($first['basis_cents'] ?? 0), 'est.monthly.1.basis_cents');

        $firstSv = is_array($svMonthly[0] ?? null) ? $svMonthly[0] : [];

        foreach ([
            ['kv_cents', 'KV', 'Krankenversicherung monatlich'],
            ['pv_cents', 'PV', 'Pensionsversicherung monatlich'],
            ['svs_cents', 'SVS', 'Selbständigenvorsorge monatlich'],
            ['uv_cents', 'UV', 'Unfallversicherung monatlich'],
        ] as [$key, $short, $label]) {
            $fields[] = $this->money($order, 'Ü', $short, null, $label,
                (int) ($firstSv[$key] ?? 0), 'sv.monthly.'.$key,
                $key === 'pv_cents' && $mode === 'fsvg' ? ['D-79'] : []);
        }

        $fields[] = $this->text($order, 'Ü', 'Y5', null, 'SV-Modus',
            $this->svModeLabel($mode), 'settings.ea_sv_mode');
        $fields[] = $this->money($order, 'Ü', 'AA8', '9225', 'Gebuchte Pflichtversicherungen',
            $bookedSv, 'e1.expense.9225', ['D-79']);
        $fields[] = $this->count($order, 'Ü', null, null, 'Offene SV-Quartale',
            count(is_array($reminder['open_quarters'] ?? null) ? $reminder['open_quarters'] : []),
            'sv.reminder.open_quarters');
        $fields[] = $this->text($order, 'Ü', null, null, 'SV-Erinnerung',
            $reminder['message'] ?? null, 'sv.reminder.message');

        return $fields;
    }

    /**
     * @param  array<string, mixed>  $annual
     * @param  list<array<string, mixed>>  $assetYears
     * @param  list<array<string, mixed>>  $journal
     * @param  list<array<string, mixed>>  $hours
     * @return list<array<string, mixed>>
     */
    private function reconciliationFields(
        int &$order,
        array $annual,
        array $assetYears,
        array $journal,
        array $hours,
    ): array {
        $fields = [];
        $journalTotal = 0;

        foreach ($journal as $row) {
            $journalTotal += (int) ($row['business_amount_cents'] ?? 0);
        }

        // EUE-129: die E1A/E1B-Zeilen werden aus vier Quellen aggregiert; der
        // Abgleich muss dieselben vier Quellen heranziehen. Die reine
        // Journal-Summe ließe AV/WEB/FR als falsches Δ stehen.
        $sourceTotal = 0;

        foreach (['A', 'AV', 'WEB', 'FR'] as $key) {
            $source = is_array($annual['sources'][$key] ?? null) ? $annual['sources'][$key] : [];
            $sourceTotal += (int) ($source['income_cents'] ?? 0)
                + (int) ($source['expense_cents'] ?? 0)
                + (int) ($source['e1b_income_cents'] ?? 0)
                + (int) ($source['e1b_expense_cents'] ?? 0);
        }

        $minutes = 0;

        foreach ($hours as $row) {
            $row = $this->toArray($row);

            if ($row !== null) {
                $minutes += (int) ($row['minutes'] ?? 0);
            }
        }

        $priorAfa = (int) EaAssetYear::forCurrentBrand()
            ->where('year', ((int) $annual['year']) - 1)
            ->sum('business_use_cents');
        $residual = 0;

        foreach ($assetYears as $row) {
            $row = $this->toArray($row);

            if ($row !== null) {
                $residual += (int) ($row['book_value_cents'] ?? 0);
            }
        }

        $lines = 0;

        foreach (['income' => $annual['income'], 'expense' => $annual['expense']] as $group) {
            foreach ($group as $amount) {
                $lines += (int) $amount;
            }
        }

        $e1b = 0;

        foreach ($annual['e1b'] as $key => $amount) {
            if ($key !== 'E18') {
                $e1b += (int) $amount;
            }
        }

        $fields[] = $this->money($order, 'ABGLEICH', null, null, 'Betriebseinnahmen',
            (int) $annual['income_cents'], 'e1.income_cents');
        $fields[] = $this->money($order, 'ABGLEICH', null, null, 'Betriebsausgaben',
            (int) $annual['expense_cents'], 'e1.expense_cents');
        $fields[] = $this->money($order, 'ABGLEICH', null, '9040/9230', 'Summe E1A-Zeilen',
            $lines, 'e1.lines_cents');
        $fields[] = $this->money($order, 'ABGLEICH', null, null, 'Summe E1B', $e1b, 'e1b.total_cents');
        $fields[] = $this->money($order, 'ABGLEICH', null, null, 'Journal-Summe ohne Quellen',
            $journalTotal, 'journal.business_amount_cents');
        // EUE-129: bei konsistenten Daten ist die Abweichung 0; ein leerer
        // Wert ist hier ein gemessenes „OK", kein fehlender Wert.
        $delta = $lines + $e1b - $sourceTotal;
        $fields[] = $this->field(
            $order,
            'ABGLEICH',
            '',
            null,
            'Abweichung E1A plus E1B zum Journal',
            $delta === 0 ? null : $delta,
            $delta === 0 ? 'Keine Abweichung' : null,
            'EUR',
            'e1.reconciliation_delta_cents',
            [],
        );
        $fields[] = $this->money($order, 'ABGLEICH', null, null, 'Vorjahres-AfA',
            $priorAfa, 'assets.prior_year.business_use_cents', ['D-89', 'D-90']);
        $fields[] = $this->money($order, 'ABGLEICH', null, null, 'Restbuchwert',
            $residual, 'assets.book_value_cents', ['D-85', 'D-89']);
        $fields[] = $this->minutes($order, 'ABGLEICH', null, null, 'Gebuchte Stunden',
            $minutes, 'hours.minutes');

        return $fields;
    }

    /** @return array{code: string, text_de: string} */
    private function deviation(string $code): array
    {
        return self::DEVIATIONS[$code] ?? ['code' => $code, 'text_de' => $code];
    }

    /** @param list<string> $codes */
    private function deviations(array $codes): array
    {
        return array_map(fn (string $code): array => $this->deviation($code), $codes);
    }

    /** @return array<string, mixed> */
    private function money(
        int &$order,
        string $sheet,
        ?string $cell,
        ?string $kz,
        string $label,
        int $cents,
        string $source,
        array $codes = [],
    ): array {
        return $this->field($order, $sheet, $cell ?? '', $kz, $label,
            $cents !== 0 ? $cents : null, null, 'EUR', $source, $codes);
    }

    /** @return array<string, mixed> */
    private function count(
        int &$order,
        string $sheet,
        ?string $cell,
        ?string $kz,
        string $label,
        int $value,
        string $source,
    ): array {
        return $this->field($order, $sheet, $cell ?? '', $kz, $label, null, $value, 'COUNT', $source, []);
    }

    /** @return array<string, mixed> */
    private function minutes(
        int &$order,
        string $sheet,
        ?string $cell,
        ?string $kz,
        string $label,
        int $value,
        string $source,
    ): array {
        return $this->field($order, $sheet, $cell ?? '', $kz, $label, null, $value, 'MINUTES', $source, []);
    }

    /** @return array<string, mixed> */
    private function rate(
        int &$order,
        string $sheet,
        string $cell,
        ?string $kz,
        string $label,
        int $rate,
        string $source,
    ): array {
        return $this->field($order, $sheet, $cell, $kz, $label, null, $rate, 'PER_10000', $source, []);
    }

    /** @return array<string, mixed> */
    private function text(
        int &$order,
        string $sheet,
        ?string $cell,
        ?string $kz,
        string $label,
        ?string $value,
        string $source,
        array $codes = [],
    ): array {
        return $this->field($order, $sheet, $cell ?? '', $kz, $label, null, $value, 'TEXT', $source, $codes);
    }

    /** @return array<string, mixed> */
    private function field(
        int &$order,
        string $sheet,
        string $cell,
        ?string $kz,
        string $label,
        ?int $valueCents,
        int|string|null $valueText,
        string $unit,
        string $source,
        array $codes,
    ): array {
        $order++;

        return [
            'order' => $order,
            'sheet' => $sheet,
            'cell' => $cell,
            'kz' => $kz,
            'label_de' => $label,
            'value_cents' => $valueCents,
            'value_text' => $valueText,
            'unit' => $unit,
            'source' => $source,
            'deviations' => $this->deviations($codes),
        ];
    }

    private function label(string $code): string
    {
        $help = E1aHelpTexts::forCode($code);

        return $help === null ? $code : $help['bezeichnung'];
    }

    /**
     * EUE-107: Y5 ist die ODS-Auswahlliste ("Gewerbetreibende (GSVG), Neue
     * Selbständige (GSVG), Freiberufliche (FSVG), Nur Unfallversicherung"),
     * nicht der interne Rohcode der Einstellung.
     */
    private function svModeLabel(string $mode): string
    {
        return match ($mode) {
            'gsvg' => 'Gewerbetreibende (GSVG)',
            'ns_gsvg' => 'Neue Selbständige (GSVG)',
            'fsvg' => 'Freiberufliche (FSVG)',
            SocialInsurance::MODE_UV_ONLY => 'Nur Unfallversicherung',
            // Der Portal-Modus ist im ODS kein Y5-Wert: Jungunternehmer ist
            // das separate Ja/Nein-Feld AA5 neben einem GSVG-Modus. Y5 bleibt
            // deshalb die GSVG-Auswahl (PV-Mindestbeitrag wie GSVG).
            SocialInsurance::MODE_JUNGUNTERNEHMER => 'Gewerbetreibende (GSVG)',
            default => $mode,
        };
    }

    private function vatLabel(string $code): string
    {
        return match ($code) {
            '000' => 'Gesamtbetrag',
            '016' => 'Kleinunternehmer-Umsatz',
            '057' => 'Reverse Charge',
            '070' => 'Innergemeinschaftliche Erwerbe',
            '072' => 'IG Erwerb 20 %',
            '073' => 'IG Erwerb 10 %',
            '008' => 'IG Erwerb 13 %',
            '125' => 'IG Erwerb 4,9 %',
            default => $code,
        };
    }

    /** @param array<string, mixed> $input */
    private function inputCents(array $input, string $key): int
    {
        $value = $input[$key] ?? null;

        return is_int($value) || (is_string($value) && ctype_digit($value))
            ? max(0, (int) $value)
            : 0;
    }

    private function inputSource(string $key): string
    {
        return 'Eingabefeld, noch nicht gespeichert (request.'.$key.')';
    }

    /** @return array<string, mixed>|null Eloquent-Zeilen und Arrays gleich behandeln */
    private function toArray(mixed $row): ?array
    {
        if (is_array($row)) {
            return $row;
        }

        if (is_object($row) && method_exists($row, 'toArray')) {
            $converted = $row->toArray();

            return is_array($converted) ? $converted : null;
        }

        return null;
    }

    /** @param array<string, mixed> $row */
    private function rowSum(array $row): int
    {
        $sum = 0;

        foreach (['kv_cents', 'pv_cents', 'svs_cents', 'uv_cents'] as $key) {
            $sum += (int) ($row[$key] ?? 0);
        }

        return $sum;
    }
}
