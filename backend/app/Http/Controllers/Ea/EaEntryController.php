<?php

namespace App\Http\Controllers\Ea;

use App\Ea\Domain\JournalRules;
use App\Ea\Reference\EaYear;
use App\Ea\Support\EaReceiptNumberGuard;
use App\Ea\Support\Share;
use App\Http\Controllers\Controller;
use App\Models\EaAuditLog;
use App\Models\EaCustomer;
use App\Models\EaEntry;
use App\Models\EaProject;
use App\Models\EaWarehouseEntry;
use App\Models\User;
use App\Rules\NotFutureDate;
use App\Services\Ea\EaKindService;
use App\Services\Ea\EaMonthDirtyService;
use App\Services\SettingResolver;
use App\Support\BrandRegistry;
use Closure;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Validation\Rule;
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
    public function __construct(
        private readonly EaKindService $kinds,
        private readonly SettingResolver $settings,
        private readonly EaMonthDirtyService $dirty = new EaMonthDirtyService,
    ) {}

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
        // D-107: diese Spalten benennen die Einnahmen-/Ausgabenart aus dem
        // Katalog, also `kind_type`. Die Kategorie wird daraus abgeleitet,
        // nie als eigener Freitext aus der CSV übernommen.
        'category' => ['category'],
        'description' => ['beschreibung', 'bezeichnung', 'verwendungszweck', 'kommentar', 'text', 'description'],
        'kind_type' => [
            'leistung', 'art der buchung', 'kind_type', 'buchungstyp',
            'kategorie', 'buchungsart', 'einnahmenart', 'ausgabenart',
        ],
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
                // D-119: der CSV-Import leitet die Kategorie weiterhin aus der
                // Art ab; die Pflicht gilt für die interaktiven Schreibpfade.
                $validated = $this->validateEntry(Request::create('/ea/import-row', 'POST', $candidate), null, true);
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
        // #392-F5: Monate der tatsächlich erstellten Zeilen (das Per-Row-
        // Datum überschreibt Jahr/Monat der Anfrage).
        $createdMonths = [];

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
            $createdMonths[(int) $entry->year.'-'.(int) $entry->month] = ['year' => (int) $entry->year, 'month' => (int) $entry->month];
        }

        // #392-F5: die Route ist im Dirty-Guard ausgenommen; der Import
        // markiert die Monate der erstellten Zeilen selbst (D-136).
        $affectedMonths = array_values($createdMonths);
        foreach ($affectedMonths as $affected) {
            $this->dirty->markDirty(
                $affected['year'],
                $affected['month'],
                'api.management.ea.entries.import',
                'ea_entry',
                null,
                $affectedMonths,
            );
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
        /** @var User $actor */
        $actor = auth('api')->user();
        $entry = EaEntry::forCurrentBrand()->findOrFail($id);
        $entry->deleteBy($actor);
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

        $kindType = $row['kind_type'] ?? $row['category'] ?? $row['description'] ?? 'Buchung';
        $direction = $this->parseCsvDirection($row['direction'] ?? '');
        $category = $row['category'] ?? null;
        if ($category !== null && ! isset($row['kind_type'])) {
            // D-110: die englische Spalte `category` benennt die Art. Ein
            // Legacy-Name wird über den Katalog auf den kanonischen Namen
            // aufgelöst, bevor validateEntry die Kategorie prüft; der rohe
            // Alias wäre sonst ein 422 gegen die abgeleitete Kategorie.
            // D-115: bei einer in beiden Listen geführten Art entscheidet
            // auch hier die CSV-Richtung.
            $category = $this->catalogueKind((string) $kindType, $direction)['type'] ?? $category;
        }

        return [
            'year' => $year,
            'month' => $month,
            'day' => $day,
            'direction' => $direction,
            // D-107: die CSV-Spalte „Kategorie" benennt die Art. Ein
            // mitgelieferter `category`-Wert wird von validateEntry gegen die
            // daraus abgeleitete Kategorie geprüft, nie als Freitext übernommen.
            'kind_type' => $kindType,
            'category' => $category,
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
     * @param  bool  $deriveCategory  CSV-Import (D-119): die Kategorie wird aus
     *                                der Art abgeleitet, statt als Pflichtfeld
     *                                in der Zeile zu stehen.
     * @return array<string, mixed>
     */
    private function validateEntry(Request $request, ?EaEntry $entry, bool $deriveCategory = false): array
    {
        $categoryRule = $deriveCategory
            ? ['nullable', 'string', 'max:190']
            : ['required', 'string', 'max:190'];

        $data = $request->validate([
            'year' => $this->yearRule(true),
            'month' => 'required|integer|min:1|max:12',
            // #404: das Buchungsdatum darf nicht in der Zukunft liegen. Gilt
            // auch für jede CSV-Zeile (dieselbe Validierung, Zeilenfehler).
            // Ein unverändertes Bestandsdatum bleibt im Update korrigierbar.
            'day' => [
                'required', 'integer', 'min:1', 'max:31',
                // #455: nur echte Kalendertage (kein 30. Februar) — auch für
                // jede CSV-Zeile über dieselbe Validierung.
                NotFutureDate::splitCalendarRule(
                    static fn (): array => [$request->input('year'), $request->input('month'), $request->input('day')],
                ),
                NotFutureDate::splitRule(
                    static fn (): array => [$request->input('year'), $request->input('month'), $request->input('day')],
                    $entry !== null && $entry->day !== null
                        ? [(int) $entry->year, (int) $entry->month, (int) $entry->day]
                        : null,
                ),
            ],
            'direction' => 'required|in:income,expense',
            'kind_type' => 'required|string|max:190',
            // D-119: die Kategorie ist Pflicht und ausschließlich der
            // Katalogname der gewählten Art — kein Freitext. Fehlt sie, ist
            // das ein 422; ein abweichender Wert ebenfalls. Gespeichert wird
            // immer der kanonische Name der Katalogzeile.
            'category' => $categoryRule,
            'description' => 'required|string|max:190',
            'e1a_code' => 'nullable|string|max:8',
            'business_share' => 'required|integer|min:0|max:100|multiple_of:5',
            // Korrekturbuchungen sind negativ (z. B. −70,00 € R-2026-005,
            // −5,00 € A1-GUT). 0 bleibt wie bisher zulässig; nur der Betrag
            // ist ganzzahlig in Cent, das Vorzeichen ist Teil der Buchung.
            'amount_cents' => 'required|integer',
            // EUE-042: nur die gepinnten USt-Arten; '' bedeutet „nicht gesetzt“.
            'vat_kind' => [
                'nullable', 'string', 'max:64',
                Rule::in(array_merge([''], JournalRules::validVatTypes())),
            ],
            'payment_method' => 'nullable|string|max:64',
            'ea_project_id' => 'nullable|integer',
            'ea_customer_id' => 'nullable|integer',
            // Portal #81: jede Buchung braucht einen Beleg; ein nur aus
            // Leerzeichen bestehender Wert ist keine Belegnummer.
            // #393-HIGH1: eine gespeicherte Buchung ohne Nummer (vor der
            // Abschlussvorbereitung vergeben) bleibt ohne Nummer bearbeitbar
            // — leer/null ist nur im Update und nur bei gespeicherter
            // `receipt_no = null` zulässig; Anlage und Import bleiben Pflicht.
            'receipt_no' => $entry !== null && trim((string) ($entry->receipt_no ?? '')) === ''
                ? [
                    'nullable',
                    'string',
                    'max:64',
                    EaReceiptNumberGuard::rule($entry->receipt_no),
                ]
                : [
                    'required',
                    'string',
                    'max:64',
                    function (string $attribute, mixed $value, Closure $fail): void {
                        if (trim((string) $value) === '') {
                            $fail('Die Belegnummer darf nicht leer sein.');
                        }
                    },
                    // #211: der Anlagegut-Kreis ist reserviert — auch im CSV-Import.
                    // Beim Update bleibt der gespeicherte Wert (z. B. die ANG-
                    // Nummer einer automatischen Entnahme) unverändert zulässig.
                    EaReceiptNumberGuard::rule($entry?->receipt_no),
                ],
            'note' => 'nullable|string|max:2000',
            'own_receipt_no' => ['nullable', 'string', 'max:64', EaReceiptNumberGuard::rule($entry?->own_receipt_no)],
        ], [
            // D-119: die API antwortet auf Deutsch; die Kategorie ist Pflicht.
            'category.required' => 'Bitte eine Kategorie angeben — den Katalognamen der gewählten Einnahmen- oder Ausgabenart.',
        ]);

        if (array_key_exists('own_receipt_no', $data)) {
            $ownReceiptNo = is_string($data['own_receipt_no']) ? trim($data['own_receipt_no']) : '';
            $data['own_receipt_no'] = $ownReceiptNo === '' ? null : $ownReceiptNo;
        }

        if (! empty($data['ea_project_id'])) {
            EaProject::forCurrentBrand()->findOrFail((int) $data['ea_project_id']);
        }

        if (! empty($data['ea_customer_id'])) {
            EaCustomer::forCurrentBrand()->findOrFail((int) $data['ea_customer_id']);
        }

        // D-107: die Art muss eine definierte, eindeutige Katalogzeile des
        // aktuellen Brands sein. Freitexte aus Altdaten bleiben über CSV/Modell
        // lesbar, aber neue API-Schreibpfade fallen closed. Die Kategorie und
        // — falls nicht ausdrücklich übermittelt — die Kennzahl kommen aus
        // genau dieser Zeile, nicht aus dem Freitext oder dem Fallback 9230.
        // D-114/D-115: „Leistungstausch" steht in beiden Listen. Der
        // Schreibpfad löst die Art in der gesendeten Richtung auf, statt sie
        // als mehrdeutig abzulehnen; eine nur in der Gegenrichtung definierte
        // Art bleibt weiterhin ein direction-Fehler (siehe unten).
        $kind = $this->catalogueKind((string) $data['kind_type'], (string) $data['direction']);

        if ($kind === null) {
            throw ValidationException::withMessages([
                'kind_type' => sprintf(
                    'Die Buchungsart "%s" ist keine definierte Einnahmen- oder Ausgabenart im Katalog.',
                    $data['kind_type'],
                ),
            ]);
        }

        if ($kind['direction'] !== $data['direction']) {
            throw ValidationException::withMessages([
                'direction' => sprintf(
                    'Die Buchungsart "%s" ist eine %s; die Richtung kann nicht "%s" sein.',
                    $kind['type'],
                    $kind['direction'] === 'income' ? 'Einnahmenart' : 'Ausgabenart',
                    $data['direction'],
                ),
            ]);
        }

        if (isset($data['category'])
            && trim((string) $data['category']) !== ''
            && trim((string) $data['category']) !== $kind['type']) {
            throw ValidationException::withMessages([
                'category' => sprintf(
                    'Die Kategorie muss "%s" aus der gewählten Art sein; "%s" ist nicht zulässig.',
                    $kind['type'],
                    (string) $data['category'],
                ),
            ]);
        }

        $data['kind_type'] = $kind['type'];
        $data['category'] = $kind['type'];

        if ((! isset($data['e1a_code']) || $data['e1a_code'] === '')
            && is_string($kind['e1a'])) {
            // E1B-Codes behalten zwingend ihr Präfix: `E1Statement` und
            // `JournalRules::isRental()` lesen die Zugehörigkeit daraus. Ein
            // nacktes 9460 würde sonst als E1A/9040 gebucht.
            if (preg_match('/^E1B\s*(\d{4})/iu', $kind['e1a'], $matches) === 1) {
                $data['e1a_code'] = 'E1B '.$matches[1];
            } elseif (preg_match('/\A\d+/', $kind['e1a'], $matches) === 1) {
                $data['e1a_code'] = mb_substr($matches[0], 0, 8);
            }
        }

        $data['day'] = (int) $data['day'];
        // #393-HIGH1: im Null-Update-Pfad bleibt die Nummer null (fehlender,
        // nuller oder leerer Wert); ein getippter Wert wird getrimmt wie bisher.
        $receiptNo = isset($data['receipt_no']) && is_string($data['receipt_no'])
            ? trim($data['receipt_no'])
            : '';
        $data['receipt_no'] = $receiptNo === '' ? null : $receiptNo;

        return $data;
    }

    /**
     * Eindeutige Katalogzeile der Art im aktuellen Brand. Der Service löst
     * neben den gepflegten Namen auch überlieferte Aliase (z. B.
     * „Laptop 40% privat" → „Laptop") eindeutig auf; mehrdeutige oder
     * unbekannte Namen liefern null und werden vom Aufrufer als 422 abgelehnt.
     * Gespeichert wird der kanonische Name als Namens-Snapshot. Bei einer in
     * beiden Listen geführten Art entscheidet die gesendete Richtung.
     *
     * @return array{direction: string, type: string, e1a: string|null}|null
     */
    private function catalogueKind(string $kindType, string $direction): ?array
    {
        return $this->kinds->resolveKind($kindType, $direction);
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
     * Betriebsbetrag als ganze Cent. `Share::apply()` rechnet über
     * `Money::divideCents()` und erhält das Vorzeichen: ein negativer Betrag
     * (Korrekturbuchung) wird nicht auf 0 geklemmt und nicht doppelt negiert.
     *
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
                'day' => $entry->day,
                'direction' => $entry->direction,
                'amount_cents' => $entry->amount_cents,
                'business_share' => $entry->business_share,
                'business_amount_cents' => $entry->business_amount_cents,
                'receipt_no' => $entry->receipt_no,
                'description' => $entry->description,
            ],
        ]);
    }

    /**
     * D-108/EUE-042/043: der WEB-Check wird aus echten WEB-Zeilen desselben
     * Brands/Jahres/Monats beantwortet; im FSVG-Modus entfällt er. Aufrufer
     * ohne diesen Kontext (z. B. die Monatsauswertung) behalten ihr Verhalten.
     *
     * @return array{web_receipt_numbers: list<string>, sv_mode: string}
     */
    private function journalContext(EaEntry $entry): array
    {
        $webReceiptNumbers = EaWarehouseEntry::forCurrentBrand()
            ->where('year', $entry->year)
            ->where('month', $entry->month)
            ->pluck('receipt_no')
            ->filter(static fn (mixed $number): bool => is_string($number) && trim($number) !== '')
            ->map(static fn (string $number): string => trim($number))
            ->values()
            ->all();

        return [
            'web_receipt_numbers' => $webReceiptNumbers,
            'sv_mode' => (string) ($this->settings->get('ea_sv_mode', 'gsvg') ?? 'gsvg'),
        ];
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
            // #172: the owner's own reference next to the system receipt number.
            'own_receipt_no' => $entry->own_receipt_no,
            'external_id' => $entry->external_id,
            // #88/#384: only an automatically taken-over invoice can be corrected;
            // a manually booked income with the same receipt text is not one.
            // Altbuchungen tragen `invoice:<nummer>`, Buchungen aus einer
            // bezahlten Vorbereitung seit #384 `invoice-preparation:<id>`.
            // #393-LOW: ohne (nicht-leere) Nummer ist die Ursprungsbuchung
            // nicht zuordenbar — dann ist nichts korrigierbar.
            'correctable' => $entry->direction === 'income'
                && is_string($entry->receipt_no) && trim($entry->receipt_no) !== ''
                && is_string($entry->external_id)
                && (str_starts_with($entry->external_id, 'invoice:')
                    || str_starts_with($entry->external_id, 'invoice-preparation:')),
            'note' => $entry->note,
            'checks' => class_exists(JournalRules::class)
                ? JournalRules::checks(
                    array_merge($entry->toArray(), ['kind' => $entry->direction]),
                    $this->journalContext($entry),
                )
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
