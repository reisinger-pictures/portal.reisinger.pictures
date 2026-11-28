<?php

namespace App\Http\Controllers\Ea;

use App\Ea\Domain\JournalRules;
use App\Ea\Reference\EaYear;
use App\Ea\Support\Share;
use App\Http\Controllers\Controller;
use App\Models\EaAuditLog;
use App\Models\EaCustomer;
use App\Models\EaEntry;
use App\Models\EaProject;
use App\Services\Ea\EaKindService;
use App\Support\BrandRegistry;
use Closure;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Validation\ValidationException;
use InvalidArgumentException;

/**
 * EA Rechnung · Buchungen (Einnahmen und Ausgaben).
 *
 * Geld kommt und geht ausschließlich als ganze Cent; der Betriebsanteil ist
 * eine ganze Prozentzahl in 5-%-Schritten. Der betriebliche Betrag wird hier
 * einmal an der Schreibgrenze berechnet, damit Auswertungen keinen Float
 * bilden. Jeder Schreibzugriff erzeugt einen Audit-Eintrag ohne Dateiinhalte.
 */
class EaEntryController extends Controller
{
    public function __construct(private readonly EaKindService $kinds) {}

    public function index(Request $request): JsonResponse
    {
        $validated = $request->validate([
            'year' => $this->yearRule(false),
            'month' => 'nullable|integer|min:1|max:12',
            'direction' => 'nullable|in:income,expense',
        ]);

        $query = EaEntry::forCurrentBrand()->with(['project', 'customer']);

        if (isset($validated['year'])) {
            $query->where('year', $validated['year']);
        }

        if (isset($validated['month'])) {
            $query->where('month', $validated['month']);
        }

        if (isset($validated['direction'])) {
            $query->where('direction', $validated['direction']);
        }

        $entries = $query->orderByDesc('year')->orderByDesc('month')->orderByDesc('id')->get();

        return response()->json([
            'entries' => $entries->map(fn (EaEntry $entry): array => $this->serialize($entry))->values(),
            'totals' => [
                'income_cents' => (int) $entries->where('direction', 'income')->sum('business_amount_cents'),
                'expense_cents' => (int) $entries->where('direction', 'expense')->sum('business_amount_cents'),
            ],
        ]);
    }

    public function store(Request $request): JsonResponse
    {
        $data = $this->validateEntry($request, null);
        $data['brand'] = BrandRegistry::currentId();
        $data['business_amount_cents'] = $this->businessAmount($data);

        $entry = EaEntry::create($data);
        $this->audit('created', $entry);

        return response()->json(['entry' => $this->serialize($entry->refresh())], 201);
    }

    /**
     * CSV-Import (Portal #31). Jede Zeile läuft durch exakt dieselben Regeln
     * wie `store()`; ungültige Zeilen werden übersprungen und mit Zeilennummer
     * gemeldet. Beträge werden als ganze Cent aus der Euro-Zeichenkette mit
     * BC Math gebildet — es gibt keinen Float-Pfad.
     *
     * Eine bereits gebuchte Zeile wird nicht ein zweites Mal angelegt: die
     * Identität ist `(Brand, Jahr, Monat, Tag, Richtung, Art, Betriebsanteil,
     * Betrag, Belegnummer)`, die Belegnummer wird dafür
     * whitespace-normalisiert. Damit bleiben zwei echte Positionen desselben
     * Belegs (anderer Tag, andere Art, anderer Anteil) zwei Buchungen. Der
     * Abgleich läuft gegen die vorhandenen Buchungen des Brands und gegen die
     * früheren Zeilen derselben Datei.
     *
     * @return array<string, string>
     */
    private const CSV_ALIASES = [
        'year' => ['jahr', 'wirtschaftsjahr', 'buchungsjahr', 'year'],
        'month' => ['monat', 'month'],
        'day' => ['tag', 'day'],
        'date' => ['datum', 'buchungsdatum', 'buchungstag', 'date'],
        'direction' => ['richtung', 'art', 'e/a', 'einnahme/ausgabe', 'typ', 'direction'],
        'category' => ['kategorie', 'buchungsart', 'einnahmenart', 'ausgabenart', 'category'],
        'description' => ['beschreibung', 'bezeichnung', 'verwendungszweck', 'kommentar', 'text', 'description'],
        'kind_type' => ['leistung', 'art der buchung', 'kind_type', 'buchungstyp'],
        'amount' => ['betrag', 'betrag(ea)', 'brutto', 'bruttobetrag', 'betrag in ea', 'amount', 'amount_cents'],
        'business_share' => ['betriebsanteil', 'betriebsanteil(%)', 'betriebsanteil prozent', 'anteil', 'anteil(%)', 'business_share'],
        'e1a_code' => ['e1a', 'e1a kennzahl', 'kennzahl', 'kz', 'e1a_code'],
        'vat_kind' => ['ust art', 'umsatzsteuer art', 'vat_kind'],
        'receipt_no' => ['belegnr', 'belegnr.', 'belegnummer', 'beleg no', 'receipt_no'],
        'payment_method' => ['zahlart', 'zahlungsart', 'payment_method'],
        'note' => ['notiz', 'note'],
    ];

    public function import(Request $request): JsonResponse
    {
        $data = $request->validate([
            'file' => 'required|file|mimes:csv,txt|max:2048',
            'year' => $this->yearRule(false),
            'month' => 'nullable|integer|min:1|max:12',
        ]);

        $defaultYear = isset($data['year']) ? (int) $data['year'] : EaYear::currentOrLast();
        $defaultMonth = isset($data['month']) ? (int) $data['month'] : null;
        $file = $request->file('file');
        $path = $file->getRealPath() ?: $file->getPathname();
        $contents = file_get_contents($path);
        if (! is_string($contents)) {
            abort(422, 'Die CSV-Datei konnte nicht gelesen werden.');
        }

        $parsed = $this->parseCsv($contents);
        $errors = [];
        $candidates = [];

        foreach ($parsed['rows'] as $row) {
            $values = $this->csvRow($parsed['headers'], $row['cells']);
            $candidate = $this->csvEntryData($values, $defaultYear, $defaultMonth);

            try {
                $validated = $this->validateEntry(Request::create('/ea/import-row', 'POST', $candidate), null);
            } catch (ValidationException $e) {
                $messages = [];
                foreach ($e->errors() as $fieldErrors) {
                    foreach ($fieldErrors as $message) {
                        $messages[] = $message;
                    }
                }

                $errors[] = ['line' => $row['line'], 'message' => implode('; ', $messages)];

                continue;
            }

            $candidates[] = ['line' => $row['line'], 'data' => $validated];
        }

        $identities = $this->existingImportIdentities(array_map(
            static fn (array $candidate): array => [
                'year' => (int) $candidate['data']['year'],
                'month' => (int) $candidate['data']['month'],
            ],
            $candidates,
        ));

        $created = 0;
        $duplicates = 0;
        $duplicateRows = [];

        foreach ($candidates as $candidate) {
            $data = $candidate['data'];
            $identity = $this->importIdentity(
                $data['receipt_no'],
                (int) $data['year'],
                (int) $data['month'],
                (int) $data['day'],
                (string) $data['direction'],
                (string) $data['kind_type'],
                (int) $data['business_share'],
                (int) $data['amount_cents'],
            );

            // Eine gleiche Zeile wird übersprungen, nie ein zweites Mal
            // gebucht: sie zählt als übersprungen und wird zusätzlich als
            // Duplikat gemeldet. Ungültige Zeilen bleiben Zeilenfehler.
            if ($identity !== null && isset($identities[$identity])) {
                $duplicates++;
                $duplicateRows[] = [
                    'line' => $candidate['line'],
                    'receipt_no' => $data['receipt_no'],
                    'message' => sprintf(
                        'Beleg %s ist für %04d-%02d (Tag %d) bereits mit derselben Art, Richtung, Anteil und Höhe gebucht.',
                        $data['receipt_no'],
                        (int) $data['year'],
                        (int) $data['month'],
                        (int) $data['day'],
                    ),
                ];

                continue;
            }

            if ($identity !== null) {
                $identities[$identity] = true;
            }

            $data['brand'] = BrandRegistry::currentId();
            $data['business_amount_cents'] = $this->businessAmount($data);
            $entry = EaEntry::create($data);
            $this->audit('created', $entry);
            $created++;
        }

        return response()->json([
            'created' => $created,
            'skipped' => count($errors) + $duplicates,
            'duplicates' => $duplicates,
            'errors' => $errors,
            'duplicate_rows' => $duplicateRows,
        ]);
    }

    public function update(Request $request, int $id): JsonResponse
    {
        $entry = EaEntry::forCurrentBrand()->findOrFail($id);
        $data = $this->validateEntry($request, $entry);
        $data['business_amount_cents'] = $this->businessAmount($data);

        $entry->fill($data)->save();
        $this->audit('updated', $entry);

        return response()->json(['entry' => $this->serialize($entry->refresh())]);
    }

    public function destroy(int $id): JsonResponse
    {
        $entry = EaEntry::forCurrentBrand()->findOrFail($id);
        $entry->delete();
        $this->audit('deleted', $entry);

        return response()->json(['success' => true]);
    }

    /**
     * Kleiner, abhängigkeitsfreier Parser: Semikolon oder Komma, deutsche
     * Kopfzeile, BOM, CRLF und Leerzeilen. Die Kopfzeile bestimmt das
     * Trennzeichen; die erste nicht-leere Zeile ist immer der Header.
     *
     * @return array{headers: list<string>, rows: list<array{line: int, cells: list<string>}>}
     */
    private function parseCsv(string $contents): array
    {
        $contents = preg_replace('/^\xEF\xBB\xBF/', '', $contents) ?? $contents;
        $lines = preg_split('/\r\n|\n|\r/', $contents) ?: [];

        $headers = [];
        $delimiter = ';';
        $rows = [];

        foreach ($lines as $index => $line) {
            if (trim($line) === '') {
                continue;
            }

            if ($headers === []) {
                $delimiter = substr_count($line, ';') >= substr_count($line, ',') ? ';' : ',';
                $headers = array_values(array_map(
                    static fn (mixed $cell): string => self::normalizeHeader((string) $cell),
                    str_getcsv($line, $delimiter),
                ));

                continue;
            }

            $cells = array_values(array_map(
                static fn (mixed $cell): string => trim((string) $cell),
                str_getcsv($line, $delimiter),
            ));
            $rows[] = ['line' => $index + 1, 'cells' => $cells];
        }

        return ['headers' => $headers, 'rows' => $rows];
    }

    private static function normalizeHeader(string $header): string
    {
        return str_replace([' ', "\u{00A0}", '_', '-'], '', mb_strtolower(trim($header)));
    }

    /**
     * @param  list<string>  $headers
     * @param  list<string>  $cells
     * @return array<string, string>
     */
    private function csvRow(array $headers, array $cells): array
    {
        $row = [];

        foreach ($headers as $index => $header) {
            if ($header === '' || ! array_key_exists($index, $cells)) {
                continue;
            }

            foreach (self::CSV_ALIASES as $field => $aliases) {
                foreach ($aliases as $alias) {
                    if ($header === self::normalizeHeader($alias)) {
                        $row[$field] = $cells[$index];

                        continue 3;
                    }
                }
            }
        }

        return $row;
    }

    /**
     * @param  array<string, string>  $row
     * @return array<string, mixed>
     */
    private function csvEntryData(array $row, int $defaultYear, ?int $defaultMonth): array
    {
        $year = $defaultYear;
        $month = $defaultMonth;
        $day = null;
        $parsedDate = $this->parseCsvDate($row['date'] ?? '');

        if ($parsedDate !== null) {
            [$dateYear, $dateMonth, $dateDay] = $parsedDate;
            $year = $dateYear ?? $year;
            $month = $dateMonth ?? $month;
            $day = $dateDay ?? $day;
        }

        if (isset($row['year']) && $row['year'] !== '') {
            $year = (int) $row['year'];
        }

        if (isset($row['month']) && $row['month'] !== '') {
            $month = $this->parseCsvMonth($row['month']);
        }

        if ($day === null && isset($row['day']) && $row['day'] !== '') {
            $day = (int) $row['day'];
        }

        return [
            'year' => $year,
            'month' => $month,
            'day' => $day,
            'direction' => $this->parseCsvDirection($row['direction'] ?? ''),
            'kind_type' => $row['kind_type'] ?? $row['category'] ?? $row['description'] ?? 'Buchung',
            'category' => $row['category'] ?? null,
            'description' => $row['description'] ?? null,
            'e1a_code' => $row['e1a_code'] ?? null,
            'business_share' => isset($row['business_share']) && $row['business_share'] !== ''
                ? $this->parseCsvShare($row['business_share'])
                : 100,
            'amount_cents' => $this->parseCsvCents($row['amount'] ?? ''),
            'vat_kind' => $row['vat_kind'] ?? null,
            'payment_method' => $row['payment_method'] ?? null,
            'receipt_no' => $row['receipt_no'] ?? null,
            'note' => $row['note'] ?? null,
        ];
    }

    /**
     * @return array{0: ?int, 1: ?int, 2: ?int}|null Jahr, Monat, Tag
     */
    private function parseCsvDate(string $raw): ?array
    {
        $value = trim($raw);
        if ($value === '') {
            return null;
        }

        if (preg_match('/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/', $value, $matches) === 1) {
            return [(int) $matches[3], (int) $matches[2], (int) $matches[1]];
        }

        if (preg_match('/^(\d{4})-(\d{1,2})-(\d{1,2})$/', $value, $matches) === 1) {
            return [(int) $matches[1], (int) $matches[2], (int) $matches[3]];
        }

        if (preg_match('/^(\d{1,2})[.\/-](\d{1,2})[.\/-](\d{2})$/', $value, $matches) === 1) {
            return [2000 + (int) $matches[3], (int) $matches[2], (int) $matches[1]];
        }

        if (preg_match('/^\d{1,2}$/', $value) === 1) {
            return [null, null, (int) $value];
        }

        return null;
    }

    private function parseCsvMonth(string $raw): ?int
    {
        $value = mb_strtolower(trim($raw));
        if ($value === '') {
            return null;
        }

        if (ctype_digit($value)) {
            return (int) $value;
        }

        foreach (JournalRules::MONTHS as $index => $name) {
            if (mb_strtolower($name) === $value) {
                return $index + 1;
            }
        }

        return null;
    }

    private function parseCsvDirection(string $raw): string
    {
        return match (mb_strtolower(trim($raw))) {
            'e', 'ein', 'einnahme', 'einnahmen', 'income', 'in', '+' => 'income',
            'a', 'aus', 'ausgabe', 'ausgaben', 'expense', 'out', '-' => 'expense',
            default => '',
        };
    }

    /** Prozentzahl 0–100 aus `60 %` / `60`; null ist ein Zeilenfehler. */
    private function parseCsvShare(string $raw): ?int
    {
        $value = str_replace(['%', ' ', "\u{00A0}"], '', trim($raw));

        return preg_match('/^\d{1,3}$/', $value) === 1 ? (int) $value : null;
    }

    /** Euro-Betrag (deutsche oder internationale Schreibweise) in ganze Cent. */
    private function parseCsvCents(string $raw): ?int
    {
        $value = trim($raw);
        if ($value === '') {
            return null;
        }

        $negative = str_starts_with($value, '-') || str_starts_with($value, '(');
        $value = str_replace(['€', 'EUR', ' ', "\u{00A0}", "\u{202F}", "'"], '', $value);
        $value = trim($value, '-+()');
        if ($value === '') {
            return null;
        }

        if (str_contains($value, ',') && str_contains($value, '.')) {
            $value = strrpos($value, ',') > strrpos($value, '.')
                ? str_replace(['.', ','], ['', '.'], $value)
                : str_replace(',', '', $value);
        } elseif (str_contains($value, ',')) {
            $value = str_replace(',', '.', $value);
        }

        if (preg_match('/^\d+(?:\.\d{1,2})?$/', $value) !== 1) {
            return null;
        }

        [$euros, $fraction] = array_pad(explode('.', $value, 2), 2, '');
        $cents = (int) bcadd(bcmul($euros, '100', 0), str_pad($fraction, 2, '0'), 0);

        return $negative ? -$cents : $cents;
    }

    /**
     * @return array<string, mixed>
     */
    private function validateEntry(Request $request, ?EaEntry $entry): array
    {
        $data = $request->validate([
            'year' => $this->yearRule(true),
            'month' => 'required|integer|min:1|max:12',
            'day' => 'required|integer|min:1|max:31',
            'direction' => 'required|in:income,expense',
            'kind_type' => 'required|string|max:190',
            'category' => 'nullable|string|max:190',
            'description' => 'nullable|string|max:190',
            'e1a_code' => 'nullable|string|max:8',
            'business_share' => 'required|integer|min:0|max:100|multiple_of:5',
            'amount_cents' => 'required|integer|min:0',
            'vat_kind' => 'nullable|string|max:64',
            'payment_method' => 'nullable|string|max:64',
            'ea_project_id' => 'nullable|integer',
            'ea_customer_id' => 'nullable|integer',
            // Portal #81: jede Buchung braucht einen Beleg; ein nur aus
            // Leerzeichen bestehender Wert ist keine Belegnummer.
            'receipt_no' => [
                'required',
                'string',
                'max:64',
                function (string $attribute, mixed $value, Closure $fail): void {
                    if (trim((string) $value) === '') {
                        $fail('Die Belegnummer darf nicht leer sein.');
                    }
                },
            ],
            'note' => 'nullable|string|max:2000',
        ]);

        if (! empty($data['ea_project_id'])) {
            EaProject::forCurrentBrand()->findOrFail((int) $data['ea_project_id']);
        }

        if (! empty($data['ea_customer_id'])) {
            EaCustomer::forCurrentBrand()->findOrFail((int) $data['ea_customer_id']);
        }

        // Portal #81, Entscheidungspunkt 3: die Richtung ist aus der verwalteten
        // Buchungsart ableitbar und wird serverseitig fail-closed geprüft. Nur
        // kuratierte Arten (genau eine der beiden Listen) tragen diese Aussage;
        // unbekannte Freitext-Arten aus CSV-Import und Altdaten bleiben
        // zulässig, weil sie keiner Liste zugeordnet werden können.
        $expectedDirection = $this->kinds->directionFor((string) $data['kind_type']);

        if ($expectedDirection !== null && $expectedDirection !== $data['direction']) {
            throw ValidationException::withMessages([
                'direction' => sprintf(
                    'Die Buchungsart "%s" ist eine %s; die Richtung kann nicht "%s" sein.',
                    $data['kind_type'],
                    $expectedDirection === 'income' ? 'Einnahmenart' : 'Ausgabenart',
                    $data['direction'],
                ),
            ]);
        }

        $data['day'] = (int) $data['day'];
        $data['receipt_no'] = trim((string) $data['receipt_no']);

        return $data;
    }

    /**
     * Identität einer Buchung für den CSV-Abgleich: Brand (durch den
     * brand-scoped Query), Jahr, Monat, Tag, Richtung, Art, Betriebsanteil,
     * Betrag und Belegnummer. Bewusst nicht enthalten sind nullable
     * Zusatzfelder (E1A-Kennzahl, USt-Art, Zahlart, Projekt/Kunde, Notizen):
     * sie sind für importierte Zeilen nicht immer gesetzt und dürfen eine
     * echte zweite Position nicht verdrängen. Die Belegnummer wird
     * whitespace-normalisiert, damit `R-1 ` und `R-1` derselbe Beleg sind.
     */
    private function importIdentity(
        ?string $receiptNo,
        int $year,
        int $month,
        ?int $day,
        string $direction,
        string $kindType,
        int $businessShare,
        int $amountCents,
    ): ?string {
        $receipt = self::normalizeReceiptNo($receiptNo);

        if ($receipt === '') {
            return null;
        }

        return implode("\x1f", [
            $year,
            $month,
            $day ?? '',
            $direction,
            $kindType,
            $businessShare,
            $amountCents,
            $receipt,
        ]);
    }

    private static function normalizeReceiptNo(?string $receiptNo): string
    {
        return trim((string) preg_replace('/\s+/u', ' ', (string) $receiptNo));
    }

    /**
     * Vorhandene Identitäten der Buchungen im Brand für die Monate der Datei.
     * Der Vergleich läuft in PHP statt in SQL, damit die Normalisierung der
     * Belegnummer für vorhandene Zeilen und Dateizeilen identisch ist.
     *
     * @param  list<array{year: int, month: int}>  $periods
     * @return array<string, true>
     */
    private function existingImportIdentities(array $periods): array
    {
        if ($periods === []) {
            return [];
        }

        $wanted = [];
        foreach ($periods as $period) {
            $wanted[$period['year'].'-'.$period['month']] = true;
        }

        $entries = EaEntry::forCurrentBrand()
            ->whereIn('year', array_values(array_unique(array_column($periods, 'year'))))
            ->whereIn('month', array_values(array_unique(array_column($periods, 'month'))))
            ->get(['receipt_no', 'year', 'month', 'day', 'direction', 'kind_type', 'business_share', 'amount_cents']);

        $identities = [];
        foreach ($entries as $entry) {
            $year = (int) $entry->year;
            $month = (int) $entry->month;

            if (! isset($wanted[$year.'-'.$month])) {
                continue;
            }

            $identity = $this->importIdentity(
                $entry->receipt_no,
                $year,
                $month,
                $entry->day === null ? null : (int) $entry->day,
                (string) $entry->direction,
                (string) $entry->kind_type,
                (int) $entry->business_share,
                (int) $entry->amount_cents,
            );

            if ($identity !== null) {
                $identities[$identity] = true;
            }
        }

        return $identities;
    }

    /**
     * @param  array<string, mixed>  $data
     */
    private function businessAmount(array $data): int
    {
        $amount = (int) $data['amount_cents'];
        $share = (int) $data['business_share'];

        return Share::apply($amount, $share);
    }

    private function audit(string $action, EaEntry $entry): void
    {
        EaAuditLog::create([
            'brand' => BrandRegistry::currentId(),
            'user_id' => auth('api')->id(),
            'action' => $action,
            'subject_type' => 'ea_entry',
            'subject_id' => $entry->id,
            'payload' => [
                'year' => $entry->year,
                'month' => $entry->month,
                'direction' => $entry->direction,
                'amount_cents' => $entry->amount_cents,
                'business_share' => $entry->business_share,
                'business_amount_cents' => $entry->business_amount_cents,
            ],
        ]);
    }

    /**
     * @return array<string, mixed>
     */
    private function serialize(EaEntry $entry): array
    {
        return [
            'id' => (int) $entry->id,
            'year' => (int) $entry->year,
            'month' => (int) $entry->month,
            'day' => $entry->day === null ? null : (int) $entry->day,
            'direction' => $entry->direction,
            'kind_type' => $entry->kind_type,
            'category' => $entry->category,
            'description' => $entry->description,
            'e1a_code' => $entry->e1a_code,
            'business_share' => (int) $entry->business_share,
            'amount_cents' => (int) $entry->amount_cents,
            'business_amount_cents' => (int) $entry->business_amount_cents,
            'vat_kind' => $entry->vat_kind,
            'payment_method' => $entry->payment_method,
            'project' => $entry->project?->name,
            'customer' => $entry->customer?->name,
            'receipt_no' => $entry->receipt_no,
            'external_id' => $entry->external_id,
            // #88: only an automatically taken-over invoice can be corrected;
            // a manually booked income with the same receipt text is not one.
            'correctable' => $entry->direction === 'income'
                && is_string($entry->external_id)
                && str_starts_with($entry->external_id, 'invoice:'),
            'note' => $entry->note,
            'checks' => class_exists(JournalRules::class)
                ? JournalRules::checks(array_merge($entry->toArray(), ['kind' => $entry->direction]))
                : [],
        ];
    }

    /**
     * @return array<int, mixed>
     */
    private function yearRule(bool $required): array
    {
        return [
            $required ? 'required' : 'nullable',
            'integer',
            function (string $attribute, mixed $value, Closure $fail): void {
                try {
                    EaYear::assertBookable((int) $value);
                } catch (InvalidArgumentException $exception) {
                    $fail($exception->getMessage());
                }
            },
        ];
    }
}
