<?php

declare(strict_types=1);

namespace App\Ea\Domain;

use App\Ea\Parity\Money;
use App\Ea\Reference\EaYear;
use App\Ea\Reference\IncomeTaxTariff;
use App\Ea\Reference\YearTables;
use App\Models\EaAssetYear;
use App\Models\EaTravelTrip;
use App\Support\PersistedMoney;
use DateTimeInterface;
use InvalidArgumentException;

/**
 * EAR · Monatsansicht (EUE-116, EUE-117, EUE-118, EUE-124, EUE-129).
 *
 * Orchestriert die reinen Fachdienste zu einer Monatsansicht aus einfachen
 * Arrays: Zeilen E/A/WEB/FR, Summen, Vollständigkeitsprüfungen, SV-Werte aus
 * YearTables, eine Einkommensteuer-Schätzung über IncomeTaxTariff sowie
 * Berichts- und Signatur-Platzhalter. Keine Uhr, kein Float.
 *
 * #132: Reisen (`ea_travel_trips`) werden als FR-Zeilen aufgenommen. Werden
 * keine Zeilen übergeben, liest `travelRows()` sie einmalig brand-scoped aus
 * der Datenbank; die übrigen Aufrufer (Monatsansicht, Monats-PDF,
 * Berichtigungs-PDF) bleiben dadurch unverändert. In reinen Domänentests ohne
 * Laravel-Container entfällt diese Abfrage.
 *
 * #137: Gewinn und ESt-Basis folgen `Monat!J23 = J20 − J17` und ziehen damit
 * A, WEB, AV, FR und die Erwerbsteuer ab. `expense_cents` bleibt die
 * A-Summe (ohne AV-Systembuchungen), `warehouse_cents` die betriebliche
 * WE-Summe; `av_cents` und `vat_acquisition_cents` kommen als eigene
 * Summenfelder hinzu. Die AV-Beträge des Monats werden wie `Monat!J15` aus
 * den AfA-Jahreszeilen abgeleitet: Anschaffung im laufenden Jahr → dessen
 * Monat, Anschaffung in einem Vorjahr → Jänner. Ohne explizite Zeilen liest
 * `assetRows()` die aktuellen Jahreszeilen brand-scoped.
 */
final class MonthStatement
{
    /**
     * @param  list<array<string, mixed>>  $entries
     * @param  list<array<string, mixed>>  $warehouse
     * @param  list<array<string, mixed>>  $hours
     * @param  array<string, mixed>  $context
     * @param  list<array<string, mixed>>|null  $travel  explizite Reisezeilen; `null` liest sie brand-scoped
     * @param  list<array<string, mixed>>|null  $assets  explizite AfA-Jahreszeilen; `null` liest sie brand-scoped
     * @return array<string, mixed>
     */
    public static function build(
        int $year,
        int $month,
        array $entries,
        array $warehouse = [],
        array $hours = [],
        array $context = [],
        ?array $travel = null,
        ?array $assets = null,
    ): array {
        EaYear::assert($year);

        if ($month < 1 || $month > 12) {
            throw new InvalidArgumentException(sprintf('Ungültiger Monat: %d.', $month));
        }

        $travel = $travel ?? self::travelRows($year, $month);
        $assets = $assets ?? self::assetRows($year);

        $monthEntries = array_values(array_filter(
            $entries,
            static fn (mixed $entry): bool => is_array($entry)
                && self::inMonth($entry, $month),
        ));
        $monthHours = array_values(array_filter(
            $hours,
            static fn (mixed $entry): bool => is_array($entry) && self::inMonth($entry, $month),
        ));
        $monthTravel = array_values(array_filter(
            $travel,
            static fn (mixed $row): bool => is_array($row) && self::inMonth($row, $month),
        ));

        $incomeEntries = array_values(array_filter(
            $monthEntries,
            static fn (array $entry): bool => self::direction($entry) === 'income',
        ));
        $expenseEntries = array_values(array_filter(
            $monthEntries,
            static fn (array $entry): bool => self::direction($entry) === 'expense',
        ));

        $statement = E1Statement::fromEntries($monthEntries, $year);
        $warehouseCheck = WarehouseReconciliation::reconcile($warehouse, $expenseEntries);
        $hoursSummary = HoursLedger::summarize($monthHours);
        $vat = VatReturnService::forMonth($monthEntries);

        $travelLines = self::travelLines(
            $monthTravel,
            self::bookedTravelTripIds($monthEntries),
        );

        // D-117: der WEB-Check einer 9100-Buchung wird aus den echten
        // Wareneingängen desselben Monats beantwortet; `sv_mode` schaltet ihn
        // im FSVG-Modus ab. Beides kommt als Kontext von den Controllern.
        $journalContext = [
            'web_receipt_numbers' => self::warehouseReceiptNumbers($warehouse),
            'sv_mode' => is_string($context['sv_mode'] ?? null) ? $context['sv_mode'] : 'gsvg',
        ];

        $lines = array_merge(
            self::journalLines('E', $incomeEntries, $journalContext),
            self::journalLines('A', $expenseEntries, $journalContext),
            self::warehouseLines($warehouse, $warehouseCheck['web_hints']),
            self::hourLines($hoursSummary['by_project']),
            $travelLines,
        );

        // EUE-034: Vermietung zählt zur E1B, nicht zu den Betriebssummen.
        $incomeCents = self::sumBusiness(self::withoutE1b($incomeEntries));
        // #137: die A-Summe enthält keine AV-Systembuchungen; deren Betrag
        // kommt — wie in Excel — aus den AfA-Jahreszeilen bzw. aus manuellen
        // AV-Buchungen ohne verknüpfte Jahreszeile.
        $journalExpenseCents = self::sumBusiness(self::withoutE1b($expenseEntries));
        $expenseCents = self::sumBusiness(self::withoutE1b(self::withoutAssetDepreciation($expenseEntries)));
        $warehouseCents = self::warehouseBusinessCents($warehouse);
        // #132: nur der betriebliche Anteil der Reisen; private Reisen tragen 0.
        $travelCents = array_sum(array_map(
            static fn (array $line): int => (int) $line['business_amount_cents'],
            $travelLines,
        ));
        $avCents = self::assetDepreciationCents($assets, $year, $month)
            + self::unlinkedAssetDepreciationCents($expenseEntries, $assets);
        $vatAcquisitionCents = self::acquisitionTaxCents($vat['kennzahlen'] ?? []);

        $totals = [
            'income_cents' => $incomeCents,
            'expense_cents' => $expenseCents,
            // #253: der Journalbetrag ist die Grundlage der BA-ART-Prüfung und
            // der KPI-Kachel „Ausgaben"; er enthält die AfA-Buchungen, die in
            // `expense_cents` bewusst fehlen.
            'journal_expense_cents' => $journalExpenseCents,
            'warehouse_cents' => $warehouseCents,
            'travel_cents' => $travelCents,
            'av_cents' => $avCents,
            'vat_acquisition_cents' => $vatAcquisitionCents,
            'vat_cents' => $vat['zahllast_cents'] ?? 0,
            'hours_minutes' => $hoursSummary['total_minutes'],
        ];

        $checks = self::checks($statement, $totals, $warehouseCheck, $hoursSummary, $journalExpenseCents);
        // #137: J23 = J20 − J17; USt-Zahllast bleibt ein eigener Informationswert.
        $profitCents = $incomeCents
            - $expenseCents
            - $warehouseCents
            - $travelCents
            - $avCents
            - $vatAcquisitionCents;
        $tariff = self::tariff($year);
        $allowance = $tariff->basicAllowanceCents($profitCents);

        return [
            'year' => $year,
            'month' => $month,
            'lines' => $lines,
            'totals' => $totals,
            'checks' => $checks,
            'e1_by_code' => E1Statement::byCode($monthEntries, $year),
            // EUE-124: die acht USt-Kennzahlen durchreichen statt nur die
            // Zahllast zu behalten (Monatspanel und PDF brauchen alle Zeilen).
            'vat' => $vat,
            'social_insurance' => [
                'amounts_cents' => YearTables::socialInsuranceAmountsCents($year),
                'rates_per_10000' => YearTables::socialInsuranceRatesPer10000($year),
            ],
            'income_tax' => [
                'profit_cents' => $profitCents,
                'tax_cents' => $tariff->taxCents($profitCents - $allowance),
                'basic_allowance_cents' => $allowance,
            ],
            'report' => [
                'status' => is_string($context['report_status'] ?? null) ? $context['report_status'] : 'open',
                'closed_at' => $context['closed_at'] ?? null,
            ],
            'signature' => self::signature($context),
            'hint' => JournalRules::headerHint(),
        ];
    }

    /**
     * @param  list<array<string, mixed>>  $entries
     * @param  array<string, mixed>  $context  `web_receipt_numbers`, `sv_mode` für {@see JournalRules::checks()}
     * @return list<array<string, mixed>>
     */
    private static function journalLines(string $type, array $entries, array $context = []): array
    {
        $lines = [];

        foreach ($entries as $entry) {
            $checks = JournalRules::checks($entry, $context);
            $lines[] = [
                'type' => $type,
                'day' => $entry['day'] ?? null,
                'description' => $entry['description'] ?? '',
                'amount_cents' => $entry['amount_cents'] ?? 0,
                'business_amount_cents' => self::businessAmountCents($entry),
                'code' => $entry['code'] ?? $entry['kennzahl'] ?? $entry['e1a_code'] ?? null,
                'vat_kind' => $entry['vat_kind'] ?? null,
                'receipt_no' => $entry['receipt_no'] ?? $entry['voucher_no'] ?? null,
                'checks' => $checks,
                // Der API-Vertrag liefert hier Nachrichten/Hinweise als Strings,
                // nicht die Check-Objekte aus `checks` (siehe EaMonthPanel).
                'warnings' => array_values(array_map(
                    static fn (array $check): string => $check['message'],
                    array_filter($checks, static fn (array $check): bool => ! $check['ok']),
                )),
                'hints' => array_values(array_map(
                    static fn (array $check): string => $check['hint'],
                    $checks,
                )),
            ];
        }

        return $lines;
    }

    /**
     * D-117: Belegnummern der WEB-Zeilen; {@see JournalRules::checks()} gleicht
     * damit eine 9100-Buchung gegen den echten Wareneingang ab.
     *
     * @param  list<array<string, mixed>>  $warehouse
     * @return list<string>
     */
    private static function warehouseReceiptNumbers(array $warehouse): array
    {
        $numbers = [];

        foreach ($warehouse as $row) {
            if (! is_array($row)) {
                continue;
            }

            $number = trim((string) ($row['receipt_no'] ?? $row['voucher_no'] ?? ''));

            if ($number !== '') {
                $numbers[$number] = true;
            }
        }

        return array_keys($numbers);
    }

    /**
     * @param  list<array<string, mixed>>  $warehouse
     * @param  list<array<string, mixed>>  $hints
     * @return list<array<string, mixed>>
     */
    private static function warehouseLines(array $warehouse, array $hints): array
    {
        $lines = [];

        foreach ($warehouse as $index => $row) {
            $hint = $hints[$index] ?? JournalRules::check(
                'WEB',
                true,
                'Wareneingang übernommen.',
                'Kein Abgleichhinweis vorhanden.',
            );
            $lines[] = [
                'type' => 'WEB',
                'day' => $row['day'] ?? null,
                'description' => $row['description'] ?? $row['goods_description'] ?? '',
                'amount_cents' => $row['amount_cents'] ?? 0,
                'business_amount_cents' => $row['amount_cents'] ?? 0,
                'vat_kind' => null,
                'receipt_no' => $row['receipt_no'] ?? $row['voucher_no'] ?? null,
                'checks' => [$hint],
                'warnings' => $hint['ok'] ? [] : [$hint['message']],
                'hints' => [$hint['hint']],
            ];
        }

        return $lines;
    }

    /**
     * #132: Reisen des Monats, brand-scoped. Der Aufruf ist der einzige
     * Datenbankzugriff dieser Domäne; er bleibt auf den gewählten Monat
     * begrenzt und entfällt in reinen Domänentests ohne Laravel-Container.
     *
     * @return list<array<string, mixed>>
     */
    private static function travelRows(int $year, int $month): array
    {
        if (! function_exists('app') || ! app()->bound('db')) {
            return [];
        }

        return EaTravelTrip::forCurrentBrand()
            ->where('year', $year)
            ->where('month', $month)
            ->orderBy('id')
            ->get(['id', 'year', 'month', 'receipt_no', 'purpose', 'country', 'note', 'business_cents', 'total_cents'])
            ->toArray();
    }

    /**
     * #132: Reisen erscheinen wie Wareneingänge als eigene FR-Zeile. Der
     * betriebliche Betrag kommt ausschließlich aus `business_cents`; eine
     * private Reise trägt 0, auch wenn ein Altwert etwas anderes behauptet.
     *
     * D-126: Wurde die Reise bereits über den Pfad der internen Ausgabe gebucht
     * (`external_id = travel:<id>`), trägt die FR-Zeile nur noch den Hinweis.
     * Der Betrag steckt dann in der A-Buchung mit KZ 9160 und darf nicht ein
     * zweites Mal über `travel_cents` den Gewinn mindern.
     *
     * @param  list<array<string, mixed>>  $travel
     * @param  array<int, true>  $bookedTripIds
     * @return list<array<string, mixed>>
     */
    private static function travelLines(array $travel, array $bookedTripIds = []): array
    {
        $lines = [];

        foreach ($travel as $row) {
            if (! is_array($row)) {
                continue;
            }

            $booked = isset($bookedTripIds[(int) ($row['id'] ?? 0)]);

            // EUE-081/EUE-073: die Reise ist quellenpflichtig; ein fehlender
            // Beleg wird von der Vollständigkeitsprüfung blockiert, hier bleibt
            // die Zeile ein reiner Übernahmehinweis.
            $check = JournalRules::check(
                'FR',
                true,
                'Reisekosten übernommen.',
                $booked
                    ? 'Reisekosten sind als Buchung mit KZ 9160 gebucht.'
                    : 'Kein Abgleichhinweis vorhanden.',
            );

            $lines[] = [
                'type' => 'FR',
                'day' => null,
                'description' => self::travelDescription($row),
                'amount_cents' => (int) ($row['total_cents'] ?? $row['amount_cents'] ?? 0),
                'business_amount_cents' => $booked ? 0 : self::travelBusinessCents($row),
                'booked' => $booked,
                'vat_kind' => null,
                'receipt_no' => $row['receipt_no'] ?? $row['voucher_no'] ?? null,
                'checks' => [$check],
                'warnings' => [],
                'hints' => [$check['hint']],
            ];
        }

        return $lines;
    }

    /**
     * D-126: Reise-IDs, deren Buchungen bereits im Monat liegen.
     *
     * @param  list<array<string, mixed>>  $entries
     * @return array<int, true>
     */
    private static function bookedTravelTripIds(array $entries): array
    {
        $ids = [];

        foreach ($entries as $entry) {
            $externalId = trim((string) ($entry['external_id'] ?? ''));

            if (preg_match('/^travel:(\d+)(?::|$)/', $externalId, $matches) === 1) {
                $ids[(int) $matches[1]] = true;
            }
        }

        return $ids;
    }

    /** @param array<string, mixed> $row */
    private static function travelBusinessCents(array $row): int
    {
        $purpose = mb_strtolower(trim((string) ($row['purpose'] ?? '')), 'UTF-8');

        if (in_array($purpose, ['privat', 'private'], true)) {
            return 0;
        }

        return (int) ($row['business_cents'] ?? $row['business_amount_cents'] ?? 0);
    }

    /** @param array<string, mixed> $row */
    private static function travelDescription(array $row): string
    {
        foreach (['note', 'description'] as $key) {
            $value = trim((string) ($row[$key] ?? ''));

            if ($value !== '') {
                return $value;
            }
        }

        $country = trim((string) ($row['country'] ?? ''));

        return $country !== '' ? 'Reise '.$country : 'Reise';
    }

    /**
     * #137: AfA-Jahreszeilen des laufenden Jahres, brand-scoped. Wie bei den
     * Reisen ist das ein bewusster, auf das Jahr begrenzter Datenbankzugriff;
     * ohne Laravel-Container bleibt die Liste leer.
     *
     * @return list<array<string, mixed>>
     */
    private static function assetRows(int $year): array
    {
        if (! function_exists('app') || ! app()->bound('db')) {
            return [];
        }

        return EaAssetYear::forCurrentBrand()
            ->where('year', $year)
            ->with(['asset' => static fn ($query) => $query
                ->select('id', 'brand', 'purchase_date', 'is_nutzungseinlage')
                ->forCurrentBrand()])
            ->orderBy('id')
            ->get(['id', 'ea_asset_id', 'year', 'scope', 'method', 'business_use_cents', 'ea_entry_id'])
            ->toArray();
    }

    /**
     * #137 / Monat!J15: AfA des Monats. Eine Anschaffung im laufenden Jahr
     * zählt in ihrem Anschaffungsmonat, eine Anschaffung in einem Vorjahr im
     * Jänner. Die Jahreszeile selbst trägt bereits den betrieblichen Anteil.
     *
     * @param  list<array<string, mixed>>  $rows
     */
    private static function assetDepreciationCents(array $rows, int $year, int $month): int
    {
        $sum = 0;

        foreach ($rows as $row) {
            if (! is_array($row) || self::isPrivateAssetYear($row)) {
                continue;
            }

            // Nur die AfA des betrachteten Jahres; ältere Jahreszeilen sind
            // eine andere Periode und dürfen den Monat nicht verändern.
            if ((int) ($row['year'] ?? $year) !== $year) {
                continue;
            }

            $purchase = self::purchaseDate($row);

            if ($purchase === null) {
                // Ohne Anschaffungsdatum bleibt die Buchungskonvention:
                // Jahresabschluss im Dezember.
                if ($month !== 12) {
                    continue;
                }
            } elseif ($purchase[0] < $year) {
                if ($month !== 1) {
                    continue;
                }
            } elseif ($purchase[0] === $year) {
                if ($purchase[1] !== $month) {
                    continue;
                }
            } else {
                continue;
            }

            $sum += (int) ($row['business_use_cents'] ?? 0);
        }

        return $sum;
    }

    /**
     * #137: manuelle AV-Buchungen ohne verknüpfte Jahreszeile bleiben in ihrem
     * Buchungsmonat erhalten. Verknüpfte Systembuchungen sind bereits über die
     * Jahreszeile erfasst und würden sonst doppelt zählen.
     *
     * @param  list<array<string, mixed>>  $entries
     * @param  list<array<string, mixed>>  $assets
     */
    private static function unlinkedAssetDepreciationCents(array $entries, array $assets): int
    {
        $linked = [];

        foreach ($assets as $row) {
            $entryId = is_array($row) ? ($row['ea_entry_id'] ?? null) : null;

            if (is_int($entryId)) {
                $linked[$entryId] = true;
            }
        }

        $sum = 0;

        foreach ($entries as $entry) {
            if (! self::isAssetDepreciationEntry($entry)) {
                continue;
            }

            $entryId = $entry['id'] ?? null;

            if (is_int($entryId) && isset($linked[$entryId])) {
                continue;
            }

            $sum += self::businessAmountCents($entry);
        }

        return $sum;
    }

    /** @param array<string, mixed> $row */
    private static function isPrivateAssetYear(array $row): bool
    {
        $scope = $row['scope'] ?? null;

        if ($scope === 'nutzungseinlage') {
            return true;
        }

        if ($scope !== null) {
            return false;
        }

        $asset = $row['asset'] ?? null;

        return is_array($asset) && ($asset['is_nutzungseinlage'] ?? false) === true;
    }

    /**
     * @param  array<string, mixed>  $row
     * @return array{0: int, 1: int}|null
     */
    private static function purchaseDate(array $row): ?array
    {
        $asset = $row['asset'] ?? null;
        $date = is_array($asset) ? ($asset['purchase_date'] ?? null) : null;

        if ($date instanceof DateTimeInterface) {
            return [(int) $date->format('Y'), (int) $date->format('n')];
        }

        if (! is_string($date) || preg_match('/^(\d{4})-(\d{2})/', $date, $matches) !== 1) {
            return null;
        }

        $year = (int) $matches[1];
        $month = (int) $matches[2];

        return $month >= 1 && $month <= 12 ? [$year, $month] : null;
    }

    /** @param array<string, mixed> $entry */
    private static function isAssetDepreciationEntry(array $entry): bool
    {
        $code = self::entryCode($entry);

        return in_array(substr($code, 0, 4), ['9130', '9134', '9135'], true);
    }

    /**
     * @param  list<array<string, mixed>>  $entries
     * @return list<array<string, mixed>>
     */
    private static function withoutAssetDepreciation(array $entries): array
    {
        return array_values(array_filter(
            $entries,
            static fn (array $entry): bool => ! self::isAssetDepreciationEntry($entry),
        ));
    }

    /** @param array<string, int> $byProject */
    private static function hourLines(array $byProject): array
    {
        $lines = [];

        foreach ($byProject as $project => $minutes) {
            $check = HoursLedger::threeHourCheck($minutes);
            $lines[] = [
                'type' => 'FR',
                'day' => null,
                'description' => $project === '' ? 'Stundenbuch' : 'Stunden: '.$project,
                'amount_cents' => 0,
                'business_amount_cents' => 0,
                'hours_minutes' => $minutes,
                'vat_kind' => null,
                'receipt_no' => null,
                'checks' => [$check],
                'warnings' => $check['ok'] ? [] : [$check['message']],
                'hints' => [$check['hint']],
            ];
        }

        return $lines;
    }

    /**
     * @param  array<string, mixed>  $statement
     * @param  array<string, int>  $totals
     * @param  array<string, mixed>  $warehouseCheck
     * @param  array<string, mixed>  $hoursSummary
     * @return list<array{code: string, ok: bool, message: string, hint: string}>
     */
    private static function checks(
        array $statement,
        array $totals,
        array $warehouseCheck,
        array $hoursSummary,
        int $journalExpenseCents,
    ): array {
        $e1aIncome = $statement['income_cents'][E1Statement::GROUP_E1A];
        $e1aExpense = $statement['expense_cents'][E1Statement::GROUP_E1A];
        $e1bTotal = $statement['totals_cents'][E1Statement::GROUP_E1B];

        return [
            self::reconciliationCheck(
                'BE-ART',
                'Betriebseinnahmen gegen E1A',
                $e1aIncome,
                $totals['income_cents'],
            ),
            self::reconciliationCheck(
                'BA-ART',
                'Betriebsausgaben gegen E1A',
                $e1aExpense,
                $journalExpenseCents,
            ),
            self::reconciliationCheck(
                'ZA',
                'Zwischenergebnis gegen E1A-Ergebnis',
                $e1aIncome - $e1aExpense,
                $totals['income_cents'] - $journalExpenseCents,
            ),
            JournalRules::check(
                'E1A-E1B',
                ($statement['complete'][E1Statement::GROUP_E1A] || $totals['income_cents'] + $journalExpenseCents === 0)
                    && ($statement['complete'][E1Statement::GROUP_E1B] || $e1bTotal === 0)
                    && $warehouseCheck['all_ok'],
                sprintf(
                    'E1A/E1B aufgeteilt: E1B %s, Wareneingang %s, Stunden %d Minuten.',
                    PersistedMoney::formatEuroCents($e1bTotal),
                    PersistedMoney::formatEuroCents($totals['warehouse_cents']),
                    $totals['hours_minutes'],
                ),
                'Bitte E1B-Kennzahlen und Wareneingänge prüfen, damit die Summen vollständig sind.',
            ),
        ];
    }

    /** @return array{code: string, ok: bool, message: string, hint: string} */
    private static function reconciliationCheck(string $code, string $label, int $expected, int $actual): array
    {
        $delta = $actual - $expected;

        return JournalRules::check(
            $code,
            $delta === 0,
            $delta === 0
                ? sprintf('%s stimmt überein (%s).', $label, PersistedMoney::formatEuroCents($actual))
                : sprintf(
                    '%s weicht um %s ab ( erwartet %s, tatsächlich %s ).',
                    $label,
                    PersistedMoney::formatEuroCents(abs($delta)),
                    PersistedMoney::formatEuroCents($expected),
                    PersistedMoney::formatEuroCents($actual),
                ),
            $delta === 0
                ? 'Keine Korrektur nötig.'
                : 'Bitte die betroffenen Buchungen und Kennzahlen prüfen und die Differenz ausgleichen.',
        );
    }

    private static function tariff(int $year): IncomeTaxTariff
    {
        EaYear::assert($year);

        $stages = array_map(
            static fn (array $stage): array => [
                'grenze' => bcdiv((string) $stage['grenze'], '100', 2),
                'satz' => bcdiv((string) $stage['satz'], '10000', 8),
            ],
            YearTables::tariffStages($year),
        );
        $basic = YearTables::basicAllowance($year);

        return new IncomeTaxTariff(
            $stages,
            [
                'grenze' => bcdiv((string) $basic['grenze'], '100', 2),
                'satz' => bcdiv((string) $basic['satz'], '10000', 8),
            ],
            $year,
        );
    }

    /** @param array<string, mixed> $context */
    private static function signature(array $context): array
    {
        $provider = is_string($context['signature_provider'] ?? null) ? $context['signature_provider'] : null;
        $status = is_string($context['signature_status'] ?? null) ? $context['signature_status'] : 'none';

        return [
            'status' => $status,
            'provider' => $provider,
            'is_test' => $provider !== null && str_contains(strtolower($provider), 'test'),
        ];
    }

    /** @param array<string, mixed> $entry */
    private static function inMonth(array $entry, int $month): bool
    {
        $resolved = VatReturnService::monthOf($entry);

        return $resolved === null || $resolved === $month;
    }

    /** @param list<array<string, mixed>> $entries */
    private static function withoutE1b(array $entries): array
    {
        return array_values(array_filter(
            $entries,
            static function (array $entry): bool {
                foreach (['code', 'kennzahl', 'e1a_code'] as $key) {
                    $value = $entry[$key] ?? null;

                    if (is_string($value) && trim($value) !== '') {
                        return ! JournalRules::isRental($value)
                            && ! str_starts_with(strtoupper(trim($value)), 'E1B');
                    }
                }

                return true;
            },
        ));
    }

    /** @param array<string, mixed> $entry */
    private static function direction(array $entry): string
    {
        $raw = strtolower(trim((string) ($entry['kind'] ?? $entry['type'] ?? '')));

        return in_array($raw, ['income', 'e', 'einnahme', 'einnahmen'], true) ? 'income' : 'expense';
    }

    /**
     * #137 / Monat!J14: nur `WE…`-Belege bilden im Wareneingang einen
     * betrieblichen Betrag (EUE-045); die übrigen WEB-Zeilen sind reine
     * Dokumentation einer A-Buchung und dürfen den Gewinn nicht doppelt
     * mindern. Der Anteil kommt aus `business_share`.
     *
     * @param  list<array<string, mixed>>  $rows
     */
    private static function warehouseBusinessCents(array $rows): int
    {
        $sum = 0;

        foreach ($rows as $row) {
            if (! is_array($row)) {
                continue;
            }

            $receipt = $row['receipt_no'] ?? $row['voucher_no'] ?? '';

            if (! is_string($receipt) || ! str_starts_with(strtoupper(trim($receipt)), 'WE')) {
                continue;
            }

            $sum += self::businessAmountCents($row);
        }

        return $sum;
    }

    /**
     * #137: Erwerbsteuer des Monats aus den IG-Bemessungsgrundlagen
     * (`a_ust_erwerb` in der A-Zeile, KZ 072/073/008/125). Die Zahllast bleibt
     * ein eigener Wert; hier zählt nur der Erwerbsteueranteil.
     *
     * @param  array<string, int|null>  $kennzahlen
     */
    private static function acquisitionTaxCents(array $kennzahlen): int
    {
        $tax = 0;

        foreach (VatReturnService::IG_RATES as $code => $rate) {
            $base = $kennzahlen[$code] ?? null;

            if (is_int($base) && $base >= 0) {
                $tax += intdiv($base * $rate['num'], $rate['den']);
            }
        }

        return $tax;
    }

    /** @param array<string, mixed> $entry */
    private static function entryCode(array $entry): string
    {
        foreach (['code', 'kennzahl', 'e1a_code'] as $key) {
            $value = $entry[$key] ?? null;

            if (is_string($value) && trim($value) !== '') {
                return trim($value);
            }
        }

        return '';
    }

    /** @param list<array<string, mixed>> $entries */
    private static function sumBusiness(array $entries): int
    {
        $sum = 0;

        foreach ($entries as $entry) {
            $sum += self::businessAmountCents($entry);
        }

        return $sum;
    }

    /** @param array<string, mixed> $entry */
    private static function businessAmountCents(array $entry): int
    {
        $business = $entry['business_amount_cents'] ?? null;

        if (is_int($business)) {
            return $business;
        }

        $amount = $entry['amount_cents'] ?? null;

        if (! is_int($amount)) {
            return 0;
        }

        $share = is_int($entry['business_share'] ?? null) ? (int) $entry['business_share'] : 100;

        return Money::applyShare($amount, bcdiv((string) $share, '100', 8));
    }
}
