<?php

namespace App\Http\Controllers\Ea;

use App\Ea\Domain\TravelCalculator;
use App\Ea\Parity\RuleValues;
use App\Ea\Reference\EaYear;
use App\Ea\Reference\ReferenceTables;
use App\Ea\Support\EaReceiptNumberGuard;
use App\Http\Controllers\Controller;
use App\Models\EaAuditLog;
use App\Models\EaDocument;
use App\Models\EaEntry;
use App\Models\EaTravelTrip;
use App\Services\Ea\EaTravelBookingService;
use App\Services\Ea\TravelReceiptNumberGenerator;
use App\Support\BrandRegistry;
use App\Support\PersistedMoney;
use Closure;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\Rule;
use InvalidArgumentException;
use Throwable;

/**
 * EAR · Reisekosten (EUE-062 … EUE-081, D-83a).
 *
 * Sätze, Kontingente und Grenzen kommen aus dem gepinnten Regelkatalog, die
 * Tag-/Nächtigungssätze aus der Ländertabelle. Alle Antworten sind ganze Cent.
 * `calc` bleibt die reine Berechnung; `store` speichert dieselbe serverseitig
 * berechnete Reisezeile, damit die Domain-Einheiten einen Produktpfad haben.
 */
class EaTravelController extends Controller
{
    /** EUE-073: die ODS verwendet genau diese Bezeichnung der Veranlassung. */
    private const PURPOSE_PRIVATE = 'Privat';

    private const PURPOSE_BUSINESS = 'Geschäftlich';

    /** Interne Kurzform derselben Veranlassung an der API-Grenze. */
    private const PURPOSE_PRIVATE_TOKEN = 'private';

    private const PURPOSE_BUSINESS_TOKEN = 'business';

    /** EUE-081: Reisekennzahl im Ausgabenjournal. */
    private const TRAVEL_E1A_CODE = '9160';

    /** EUE-081: Ist-Kosten sind optionale ganze Cent mit fester Obergrenze. */
    private const MAX_ACTUAL_COST_CENTS = 1000000000;

    /**
     * Issue #305: genau die MIME-Typen, die auch der Beleg-Upload akzeptiert.
     * Eine Verknüpfung darf nur auf eine hochgeladene PDF-/Bilddatei zeigen.
     */
    private const DOCUMENT_MIME_TYPES = ['application/pdf', 'image/png', 'image/jpeg'];

    /** EUE-011b: ein nicht definiertes Transportmittel erhält keinen Kilometersatz. */
    private const UNKNOWN_VEHICLE_MESSAGE = 'Transportmittel ist im Katalog nicht definiert';

    /** EUE-073: gespeicherte Veranlassung privat → nicht abziehbar. */
    private static function isPrivatePurpose(?string $purpose): bool
    {
        return $purpose !== null
            && in_array(mb_strtolower(trim($purpose), 'UTF-8'), ['privat', self::PURPOSE_PRIVATE_TOKEN], true);
    }

    public function __construct(
        private readonly EaTravelBookingService $booking,
        private readonly TravelReceiptNumberGenerator $receiptNumbers,
    ) {}

    /**
     * #132: die API nimmt die ODS-Bezeichnung und die interne Kurzform an;
     * gespeichert und ausgeliefert wird immer die ODS-Bezeichnung.
     */
    private static function normalizePurpose(string $purpose): string
    {
        return match (mb_strtolower(trim($purpose), 'UTF-8')) {
            self::PURPOSE_PRIVATE_TOKEN, 'privat' => self::PURPOSE_PRIVATE,
            self::PURPOSE_BUSINESS_TOKEN, 'geschäftlich' => self::PURPOSE_BUSINESS,
            default => $purpose,
        };
    }

    public function calculate(Request $request): JsonResponse
    {
        $invalidTimes = $this->invalidTravelTimes($request);

        if ($invalidTimes !== null) {
            return $invalidTimes;
        }

        $invalidCosts = $this->invalidActualCosts($request);

        if ($invalidCosts !== null) {
            return $invalidCosts;
        }

        $invalidSplit = $this->invalidTravelSplit($request);

        if ($invalidSplit !== null) {
            return $invalidSplit;
        }

        $data = $request->validate($this->travelRules(), $this->validationMessages());
        $gate = $this->countryTableGate((int) $data['year']);

        return $gate ?? response()->json($this->compute($data));
    }

    /** Brand-scoped Liste gespeicherter Reisen (D-83a). */
    public function index(Request $request): JsonResponse
    {
        $data = $request->validate([
            'year' => $this->yearRule(),
            'month' => 'nullable|integer|min:1|max:12',
        ]);

        $query = EaTravelTrip::forCurrentBrand()->with('document');

        if (isset($data['year'])) {
            $query->where('year', (int) $data['year']);
        }

        if (isset($data['month'])) {
            $query->where('month', (int) $data['month']);
        }

        $trips = $query->orderBy('year')->orderBy('month')->orderBy('id')->get();

        return response()->json([
            'trips' => $trips->map(fn (EaTravelTrip $trip): array => $this->serialize($trip))->values(),
            'total_cents' => (int) $trips->sum('total_cents'),
            'business_cents' => (int) $trips->sum('business_cents'),
        ]);
    }

    /** Speichert eine serverseitig berechnete Reisezeile (D-83a). */
    public function store(Request $request): JsonResponse
    {
        // #132: eine Reise ist nur dann einem Monatsabschluss zuordenbar, wenn
        // Monat und Veranlassung feststehen. Beide Pflichtfelder antworten mit
        // deutschem Text als `{message, error}`.
        $requiredField = $this->missingStoreField($request);

        if ($requiredField !== null) {
            return $requiredField;
        }

        $invalidTimes = $this->invalidTravelTimes($request);

        if ($invalidTimes !== null) {
            return $invalidTimes;
        }

        $invalidCosts = $this->invalidActualCosts($request);

        if ($invalidCosts !== null) {
            return $invalidCosts;
        }

        $invalidSplit = $this->invalidTravelSplit($request);

        if ($invalidSplit !== null) {
            return $invalidSplit;
        }

        $data = $request->validate(array_merge($this->travelRules(), [
            'month' => 'required|integer|min:1|max:12',
            'purpose' => ['required', 'string', Rule::in([
                self::PURPOSE_BUSINESS,
                self::PURPOSE_PRIVATE,
                self::PURPOSE_BUSINESS_TOKEN,
                self::PURPOSE_PRIVATE_TOKEN,
            ])],
            // #212: ohne übermittelte Nummer vergibt der Server eine stabile
            // Belegnummer im A-Kreis (D-122); ein expliziter Wert bleibt Freitext.
            'receipt_no' => ['nullable', 'string', 'max:64', EaReceiptNumberGuard::rule()],
            // D-126: die Übernachtung darf einen eigenen Beleg haben. Ob das
            // fachlich möglich ist, entscheidet die berechnete Nächtigung.
            'night_receipt_no' => ['nullable', 'string', 'max:64', EaReceiptNumberGuard::rule()],
            'note' => 'nullable|string|max:500',
            // Issue #305: nur eine ausdrücklich übermittelte, bereits
            // vorhandene Belegdatei wird verknüpft. Die Nummer bleibt frei.
            'document_id' => ['nullable', 'integer', 'min:1'],
        ]), array_merge($this->validationMessages(), [
            'month.required' => 'Bitte den Monat der Reise angeben.',
            'month.integer' => 'Der Monat der Reise muss eine Zahl sein.',
            'month.min' => 'Der Monat der Reise muss zwischen 1 und 12 liegen.',
            'month.max' => 'Der Monat der Reise muss zwischen 1 und 12 liegen.',
            'purpose.required' => 'Bitte die Veranlassung der Reise angeben (Geschäftlich oder Privat).',
            'purpose.in' => 'Die Veranlassung der Reise muss Geschäftlich oder Privat sein.',
        ]));

        // Issue #285: der Anteil ist kein Eingabewert mehr. Die interne
        // Kurzform `private` wird wie zuvor zur ODS-Bezeichnung normalisiert;
        // `compute()` setzt alle Geschäftsbeträge bei privater Veranlassung
        // serverseitig auf 0. Das alte EUE-072-Feld bleibt nur als
        // Kompatibilitätsausgabe bestehen (siehe `business_share`).
        $data['purpose'] = self::normalizePurpose((string) $data['purpose']);

        $gate = $this->countryTableGate((int) $data['year']);

        if ($gate !== null) {
            return $gate;
        }

        // #305: die Belegdatei ist eine optionale, ausdrücklich gesetzte
        // Verknüpfung — kein Ersatz für die eigene Belegnummer der Reise und
        // kein Ziel für OCR-Vorschläge.
        [$documentId, $documentError] = $this->resolveDocumentLink(
            $data['document_id'] ?? null,
            (int) $data['year'],
            (int) $data['month'],
        );

        if ($documentError !== null) {
            return $documentError;
        }

        // #212: fehlt die Nummer (oder ist sie leer), vergibt der Server genau
        // einmal eine A-Kreis-Nummer nach D-122. Ein übermittelter Wert bleibt
        // unverändert erhalten.
        $suppliedReceiptNo = trim((string) ($data['receipt_no'] ?? ''));
        $tripReceiptNo = $suppliedReceiptNo !== ''
            ? $suppliedReceiptNo
            : $this->receiptNumbers->generate((int) $data['year']);

        // EUE-077: eine Belegnummer gehört zu genau einer Reise des Brands.
        if (EaTravelTrip::forCurrentBrand()->where('receipt_no', $tripReceiptNo)->exists()) {
            return response()->json([
                'message' => 'Diese Belegnummer ist bereits für eine andere Reise vergeben.',
            ], 422);
        }

        $result = $this->compute($data);

        // EUE-011b: ohne Katalogzuordnung darf keine Reise mit Kilometergeld
        // gespeichert werden. Die Validierung liefert denselben Hinweis; die
        // Prüfung hier hält den Schreibpfad zusätzlich dicht.
        if ($result['message'] !== null) {
            return response()->json([
                'message' => $result['message'],
                'error' => $result['message'],
            ], 422);
        }

        $nightReceiptNo = trim((string) ($data['night_receipt_no'] ?? ''));

        if ($nightReceiptNo !== '') {
            // D-126: eine eigene Übernachtungsbelegnummer ergibt nur Sinn,
            // wenn die Reise überhaupt eine Nächtigung erzeugt, und sie muss
            // von der Reisebelegnummer verschieden sein.
            if ((int) $result['night_cents'] <= 0) {
                $message = 'Für diese Reise entsteht keine Nächtigung; eine eigene Belegnummer für die Übernachtung ist daher nicht zulässig.';

                return response()->json(['message' => $message, 'error' => $message], 422);
            }

            if ($nightReceiptNo === $tripReceiptNo) {
                $message = 'Die Belegnummer der Übernachtung muss sich von der Reisebelegnummer unterscheiden.';

                return response()->json(['message' => $message, 'error' => $message], 422);
            }

            // EUE-077: eine Belegnummer gehört zu genau einer Zeile des Brands.
            if (EaTravelTrip::forCurrentBrand()->where('receipt_no', $nightReceiptNo)->exists()
                || EaEntry::forCurrentBrand()->where('receipt_no', $nightReceiptNo)->exists()) {
                return response()->json([
                    'message' => 'Diese Belegnummer ist bereits vergeben.',
                ], 422);
            }
        }

        /** @var list<string> $storagePaths */
        $storagePaths = [];

        try {
            [$trip, $entries, $documents] = DB::transaction(function () use ($data, $result, $tripReceiptNo, $nightReceiptNo, $documentId, &$storagePaths): array {
                $trip = EaTravelTrip::create([
                    'brand' => BrandRegistry::currentId(),
                    'year' => $result['year'],
                    'month' => isset($data['month']) ? (int) $data['month'] : null,
                    'receipt_no' => $tripReceiptNo,
                    'start_km' => isset($data['start_km']) ? (int) $data['start_km'] : null,
                    'end_km' => isset($data['end_km']) ? (int) $data['end_km'] : null,
                    'purpose' => $data['purpose'] ?? null,
                    'e1a_code' => self::TRAVEL_E1A_CODE,
                    'vehicle' => (string) $data['vehicle'],
                    'kilometres' => $result['kilometres'],
                    'passengers' => (int) ($data['passengers'] ?? 0),
                    'country' => (string) $data['country'],
                    'days' => (int) $data['days'],
                    'nights' => $result['nights'],
                    'business_days' => $result['business_days'],
                    'business_nights' => $result['business_nights'],
                    'day_plan' => $result['day_plan'],
                    'night_plan' => $result['night_plan'],
                    'night_business_cents' => $result['night_business_cents'],
                    'meals' => (int) $data['meals'],
                    'with_receipts' => (bool) $data['with_receipts'],
                    'business_share' => (int) $result['business_share'],
                    'kilometre_cents' => $result['kilometre_cents'],
                    'day_cents' => $result['day_cents'],
                    'night_cents' => $result['night_cents'],
                    'total_cents' => $result['total_cents'],
                    'business_cents' => $result['business_cents'],
                    'actual_drive_cents' => $result['actual_drive_cents'],
                    'actual_night_cents' => $result['actual_night_cents'],
                    'note' => $data['note'] ?? null,
                    'document_id' => $documentId,
                ]);

                $booked = $this->booking->book(
                    $trip,
                    $nightReceiptNo !== '' ? $nightReceiptNo : null,
                    $storagePaths,
                );

                return [$trip, $booked['entries'], $booked['documents']];
            });
        } catch (Throwable $exception) {
            $this->booking->discardFiles($storagePaths);

            throw $exception;
        }

        $this->audit('created', $trip);

        foreach ($entries as $entry) {
            EaAuditLog::create([
                'brand' => BrandRegistry::currentId(),
                'user_id' => auth('api')->id(),
                'action' => 'created',
                'subject_type' => 'ea_entry',
                'subject_id' => $entry->id,
                'payload' => [
                    'year' => $entry->year,
                    'month' => $entry->month,
                    'direction' => $entry->direction,
                    'amount_cents' => $entry->amount_cents,
                    'business_amount_cents' => $entry->business_amount_cents,
                    'receipt_no' => $entry->receipt_no,
                    'travel_trip_id' => $trip->id,
                    'interne_ausgabe' => true,
                ],
            ]);
        }

        foreach ($documents as $document) {
            EaAuditLog::create([
                'brand' => BrandRegistry::currentId(),
                'user_id' => auth('api')->id(),
                'action' => 'interne_ausgabe_created',
                'subject_type' => 'ea_document',
                'subject_id' => $document->id,
                'payload' => [
                    'year' => $document->year,
                    'month' => $document->month,
                    'receipt_no' => $document->receipt_no,
                    'mime_type' => $document->mime_type,
                    'size_bytes' => $document->size_bytes,
                    'sha256' => $document->sha256,
                    'travel_trip_id' => $trip->id,
                ],
            ]);
        }

        return response()->json([
            // #212: die vergebene Nummer steht zusätzlich oben, damit die UI
            // sie auch ohne einen Pflicht-Eingabewert anzeigen kann. Sie bleibt
            // dieselbe wie in trip/entries/documents.
            'receipt_no' => $tripReceiptNo,
            'trip' => $this->serialize($trip),
            'entries' => array_map(fn (EaEntry $entry): array => $this->booking->serializeEntry($entry), $entries),
            'documents' => array_map(fn (EaDocument $document): array => $this->booking->serializeDocument($document), $documents),
        ], 201);
    }

    public function destroy(int $id): JsonResponse
    {
        $trip = EaTravelTrip::forCurrentBrand()->findOrFail($id);

        // D-126: das Löschen der Reise entfernt die aus ihr erzeugten
        // Buchungen und Interne Ausgaben mit; sonst blieben verwaiste Belege im
        // Monat und die Vollständigkeitsprüfung würde sie weiterzählen.
        DB::transaction(function () use ($trip): void {
            $this->booking->removeForTrip($trip);
            $trip->delete();
        });

        $this->audit('deleted', $trip);

        return response()->json(['success' => true]);
    }

    /**
     * Issue #305: ausdrückliches Setzen, Ersetzen oder Entfernen der
     * Belegdatei einer bereits gespeicherten Reise. `document_id` muss im
     * Body stehen — ein leerer Body darf keine bestehende Verknüpfung
     * stillschweigend löschen. `null` ist das ausdrückliche Entfernen.
     */
    public function updateDocument(Request $request, int $id): JsonResponse
    {
        $trip = EaTravelTrip::forCurrentBrand()->findOrFail($id);
        $data = $request->validate([
            'document_id' => ['present', 'nullable', 'integer', 'min:1'],
        ], [
            'document_id.present' => 'Bitte die Belegzuordnung ausdrücklich setzen oder entfernen.',
            'document_id.integer' => 'Die Belegdatei muss eine gültige ID sein.',
            'document_id.min' => 'Die Belegdatei muss eine gültige ID sein.',
        ]);

        [$documentId, $documentError] = $this->resolveDocumentLink(
            $data['document_id'],
            (int) $trip->year,
            (int) $trip->month,
            (int) $trip->id,
        );

        if ($documentError !== null) {
            return $documentError;
        }

        $trip->update(['document_id' => $documentId]);
        $this->audit('document_link_changed', $trip);

        return response()->json(['trip' => $this->serialize($trip->fresh()->load('document'))]);
    }

    /**
     * #132: `month` und `purpose` sind beim Speichern Pflicht. Die Prüfung
     * läuft vor der generischen Validierung, damit die Antwort wie bei den
     * übrigen fachlichen Ablehnungen `{message, error}` trägt.
     */
    private function missingStoreField(Request $request): ?JsonResponse
    {
        $required = [
            'month' => 'Bitte den Monat der Reise angeben.',
            'purpose' => 'Bitte die Veranlassung der Reise angeben (Geschäftlich oder Privat).',
        ];

        foreach ($required as $field => $message) {
            if (! $request->filled($field)) {
                return response()->json([
                    'message' => $message,
                    'error' => $message,
                ], 422);
            }
        }

        return null;
    }

    /**
     * EUE-072: ohne Reisezeit ist der BT/PT-Anteil nicht bestimmbar. Die
     * Antwort trägt denselben deutschen `{message, error}` wie die übrigen
     * fachlichen Ablehnungen der Reise-API.
     */
    private function invalidTravelTimes(Request $request): ?JsonResponse
    {
        $hasBusiness = $request->filled('business_time_minutes');
        $hasPrivate = $request->filled('private_time_minutes');

        if (! $hasBusiness && ! $hasPrivate) {
            return null;
        }

        $total = (int) $request->input('business_time_minutes', 0) + (int) $request->input('private_time_minutes', 0);

        if ($total > 0) {
            return null;
        }

        $message = 'Die Reisezeiten müssen betriebliche oder private Minuten enthalten.';

        return response()->json(['message' => $message, 'error' => $message], 422);
    }

    /**
     * EUE-081: Ist-Kosten sind optional, aber nie gebrochen oder negativ. Die
     * Ablehnung trägt denselben deutschen `{message, error}` wie die anderen
     * fachlichen Fehler der Reise-API.
     */
    private function invalidActualCosts(Request $request): ?JsonResponse
    {
        $drive = $this->invalidWholeCents($request->input('actual_drive_cents'), 'Tatsächliche Fahrtkosten');

        if ($drive !== null) {
            return $drive;
        }

        $night = $request->input('actual_night_cents');

        if (is_array($night)) {
            // Issue #285: aufgeschlüsselte Ist-Kosten je Nacht. Jeder Eintrag
            // ist eine ganze Cent-Zahl; `null` bedeutet Pauschale in dieser
            // Nacht. Es dürfen höchstens so viele Einträge wie Nächte kommen.
            foreach ($night as $value) {
                $invalid = $this->invalidWholeCents($value, 'Tatsächliche Nächtigungskosten je Nacht');

                if ($invalid !== null) {
                    return $invalid;
                }
            }

            $nights = $request->input('nights');

            if (! is_numeric($nights)) {
                // Ohne Nachtfeld gilt `days` als Nächte (Bestandsvertrag); die
                // Einträge-Grenze muss denselben Fallback prüfen, sonst wird
                // ein überschüssiger Eintrag still verworfen.
                $days = $request->input('days');
                $nights = is_numeric($days) ? (int) $days : null;
            }

            if ($nights !== null && count($night) > (int) $nights) {
                $message = sprintf(
                    'Es dürfen höchstens %d Ist-Kosten je Nacht angegeben werden.',
                    (int) $nights,
                );

                return response()->json(['message' => $message, 'error' => $message], 422);
            }

            return null;
        }

        return $this->invalidWholeCents($night, 'Tatsächliche Nächtigungskosten');
    }

    private function invalidWholeCents(mixed $value, string $label): ?JsonResponse
    {
        if ($value === null || $value === '') {
            return null;
        }

        $wholeCents = is_int($value) || (is_string($value) && preg_match('/^\d+$/', $value) === 1);

        if (! $wholeCents || (int) $value < 0 || (int) $value > self::MAX_ACTUAL_COST_CENTS) {
            $message = sprintf(
                '%s müssen zwischen %s und %s liegen.',
                $label,
                PersistedMoney::formatEuroCents(0),
                PersistedMoney::formatEuroCents(self::MAX_ACTUAL_COST_CENTS),
            );

            return response()->json(['message' => $message, 'error' => $message], 422);
        }

        return null;
    }

    /**
     * Issue #285: die Aufteilung wird vor der generischen Validierung geprüft,
     * damit die fachlichen Grenzen deutsch begründet zurückgewiesen werden.
     */
    private function invalidTravelSplit(Request $request): ?JsonResponse
    {
        $days = $request->input('days');

        if (! is_numeric($days)) {
            return null;
        }

        $days = (int) $days;
        $nightsInput = $request->input('nights');
        $nights = is_numeric($nightsInput) ? (int) $nightsInput : $days;

        if ($nights < 0 || $nights > $days) {
            $message = 'Die Anzahl der Nächte muss zwischen 0 und den Reisetagen liegen.';

            return response()->json(['message' => $message, 'error' => $message], 422);
        }

        $businessDays = $request->input('business_days');

        if (is_numeric($businessDays) && (int) $businessDays > $days) {
            $message = 'Geschäftliche Tage dürfen die Reisetage nicht überschreiten.';

            return response()->json(['message' => $message, 'error' => $message], 422);
        }

        $businessNights = $request->input('business_nights');

        if (is_numeric($businessNights) && (int) $businessNights > $nights) {
            $message = 'Geschäftliche Nächte dürfen die Nächte nicht überschreiten.';

            return response()->json(['message' => $message, 'error' => $message], 422);
        }

        return null;
    }

    /**
     * EUE-011b: deutscher Hinweis statt des generischen Laravel-Textes, wenn
     * das Transportmittel nicht im Katalog definiert ist.
     *
     * @return array<string, string>
     */
    private function validationMessages(): array
    {
        return ['vehicle.in' => self::UNKNOWN_VEHICLE_MESSAGE];
    }

    /**
     * @return array<string, mixed>
     */
    private function travelRules(): array
    {
        $tables = ReferenceTables::load();
        $travel = $tables->travel();

        return [
            'year' => $this->yearRule(true),
            'month' => 'nullable|integer|min:1|max:12',
            'vehicle' => ['required', 'string', Rule::in(array_column($tables->vehicleTypes(), 'name'))],
            // EUE-067: entweder die Distanz oder Start-/Endstand, nie beides.
            'kilometres' => ['nullable', 'integer', 'min:0', 'max:1000000', 'required_without:start_km', 'prohibits:start_km,end_km'],
            'start_km' => ['nullable', 'integer', 'min:0', 'prohibits:kilometres', 'required_with:end_km'],
            'end_km' => ['nullable', 'integer', 'min:0', 'prohibits:kilometres', 'required_with:start_km', 'gt:start_km'],
            'passengers' => 'nullable|integer|min:0|max:6',
            'country' => ['required', 'string', Rule::in($travel->countries())],
            'purpose' => ['nullable', 'string', Rule::in([self::PURPOSE_BUSINESS, self::PURPOSE_PRIVATE])],
            'receipt_no' => 'nullable|string|max:64',
            'days' => 'required|integer|min:1|max:366',
            'nights' => ['nullable', 'integer', 'min:0', 'max:366'],
            'business_days' => ['nullable', 'integer', 'min:0', 'max:366'],
            'business_nights' => ['nullable', 'integer', 'min:0', 'max:366'],
            'meals' => 'required|integer|min:0|max:2',
            'with_receipts' => 'required|boolean',
            // Issue #285 / EUE-072 (superseded): der Prozentanteil ist kein
            // Eingabewert mehr. Das Feld bleibt nur für alte Clients
            // akzeptiert, wird aber bei der Berechnung nie verwendet.
            'business_share' => ['nullable', 'integer', 'min:0', 'max:100'],
            // Die Minuten bleiben beschreibende Angaben; aus BT/PT wird kein
            // Anteil und damit kein Betrag mehr abgeleitet.
            'business_time_minutes' => ['nullable', 'integer', 'min:0', 'max:1000000', 'required_with:private_time_minutes'],
            'private_time_minutes' => ['nullable', 'integer', 'min:0', 'max:1000000', 'required_with:business_time_minutes'],
            // EUE-071/080: Fahrtzeit, Verkettung und Belegstunden entscheiden
            // über die Hin-/Rückfahrt; `outbound_return` markiert sie direkt.
            'travel_minutes' => ['nullable', 'integer', 'min:0', 'max:1000000'],
            'ledger_minutes' => ['nullable', 'integer', 'min:0', 'max:1000000'],
            'chained_leg' => ['nullable', 'boolean'],
            'outbound_return' => ['nullable', 'boolean'],
            // EUE-081 / Issue #285: optionale Ist-Kosten, ausschließlich ganze
            // Cent. `actual_night_cents` ist entweder ein Sammelbetrag oder
            // eine Liste mit einem Betrag je Nacht; die Prüfung übernimmt
            // `invalidActualCosts()` mit deutschem Text.
            'actual_drive_cents' => ['nullable', 'integer', 'min:0', 'max:'.self::MAX_ACTUAL_COST_CENTS],
            'actual_night_cents' => ['nullable'],
        ];
    }

    /**
     * Issue #305: Resolver für die optionale Belegdatei. Die Prüfung läuft vor
     * jedem Schreiben: nur ein vorhandener Beleg desselben Brands, Jahres und
     * Monats mit erlaubtem MIME-Typ darf verknüpft werden. Ein bereits an eine
     * andere Reise gebundener Beleg wird nie stillschweigend umgehängt.
     *
     * @return array{0: int|null, 1: JsonResponse|null}
     */
    private function resolveDocumentLink(
        mixed $documentId,
        int $year,
        ?int $month,
        ?int $tripId = null,
    ): array {
        if ($documentId === null) {
            return [null, null];
        }

        $document = EaDocument::forCurrentBrand()->find((int) $documentId);

        if ($document === null) {
            return $this->documentLinkError('Die Belegdatei wurde nicht gefunden.');
        }

        if ($month === null || (int) $document->year !== $year || (int) $document->month !== $month) {
            return $this->documentLinkError('Die Belegdatei muss aus demselben Jahr und Monat wie die Reise stammen.');
        }

        if (! in_array($document->mime_type, self::DOCUMENT_MIME_TYPES, true)) {
            return $this->documentLinkError('Für die Verknüpfung sind nur PDF-, PNG- und JPEG-Belege zulässig.');
        }

        $taken = EaTravelTrip::forCurrentBrand()
            ->where('document_id', (int) $document->id)
            ->when($tripId !== null, static fn ($query) => $query->where('id', '!=', $tripId))
            ->exists();

        if ($taken) {
            return $this->documentLinkError('Diese Belegdatei ist bereits einer anderen Reise zugeordnet.');
        }

        return [(int) $document->id, null];
    }

    /**
     * @return array{0: null, 1: JsonResponse}
     */
    private function documentLinkError(string $message): array
    {
        return [null, response()->json(['message' => $message, 'error' => $message], 422)];
    }

    /**
     * Buchungsjahr: ab 2026, nach oben offen (Fallback auf das letzte
     * Regeljahr). 2024 und 2025 sind reine Regeljahre und kein Buchungsjahr.
     *
     * @return array<int, mixed>
     */
    private function yearRule(bool $required = false): array
    {
        return [$required ? 'required' : 'nullable', 'integer', function (string $attribute, mixed $value, Closure $fail): void {
            try {
                EaYear::assertBookable((int) $value);
            } catch (InvalidArgumentException $exception) {
                $fail($exception->getMessage());
            }
        }];
    }

    /**
     * EUE-013: nur die Ländertabelle des gepinnten Wirtschaftsjahres liegt im
     * Referenzartefakt vor. Ein späteres Buchungsjahr liest sie über den
     * Fallback (`EaYear::effective()`); 2024/2025 sind kein Buchungsjahr und
     * scheitern bereits an der Jahresregel.
     */
    private function countryTableGate(int $year): ?JsonResponse
    {
        if (EaYear::effective($year) === ReferenceTables::BUSINESS_YEAR) {
            return null;
        }

        return response()->json([
            'message' => sprintf(
                'Für das Reisejahr %d ist keine Ländertabelle gepinnt; verfügbar ist %d.',
                $year,
                ReferenceTables::BUSINESS_YEAR,
            ),
        ], 422);
    }

    /**
     * Issue #285: bereits gespeicherte Geschäftsnächte desselben Brands,
     * Jahres und Monats. Bestandsreisen ohne eigene Nachtfelder zählen mit
     * `days` (Fallback, kein Backfill). `month = null` gehört zu keinem
     * Monatsbudget. Die Reihenfolge ist über die id deterministisch.
     *
     * @param  array<string, mixed>  $data
     */
    private function bookedNights(array $data): int
    {
        $month = isset($data['month']) ? (int) $data['month'] : null;

        if ($month === null) {
            return 0;
        }

        $query = EaTravelTrip::forCurrentBrand()
            ->where('year', (int) $data['year'])
            ->where('month', $month);

        // calc und store liefern denselben Wert, auch wenn die Reise bereits
        // gespeichert ist: die eigene Reise zählt nie in ihr eigenes Budget.
        $receiptNo = trim((string) ($data['receipt_no'] ?? ''));

        if ($receiptNo !== '') {
            $query->where('receipt_no', '!=', $receiptNo);
        }

        return $query
            ->orderBy('id')
            ->get(['business_nights', 'days'])
            ->sum(fn (EaTravelTrip $trip): int => max(0, (int) ($trip->business_nights ?? $trip->days)));
    }

    /**
     * EUE-071/080: eine explizite Markierung genügt; andernfalls entscheidet
     * die Zeitgrenze mit Mindestentfernung über die Hin-/Rückfahrt.
     *
     * @param  array<string, mixed>  $data
     */
    private function isOutboundReturn(array $data, TravelCalculator $calculator, int $kilometres): bool
    {
        if (($data['outbound_return'] ?? false) === true) {
            return true;
        }

        if (! isset($data['travel_minutes'])) {
            return false;
        }

        return $calculator->isTravelLeg(
            (int) $data['travel_minutes'],
            $kilometres,
            ($data['chained_leg'] ?? false) === true,
            (int) ($data['ledger_minutes'] ?? 0),
        );
    }

    /**
     * Issue #285: server-authoritative Aufteilung in Tage und Nächte. `calc`
     * und `store` rufen genau diese Methode, damit beide denselben gekappten
     * Wert liefern.
     *
     * @param  array<string, mixed>  $data
     * @return array<string, mixed>
     */
    private function compute(array $data): array
    {
        $calculator = new TravelCalculator(new RuleValues, ReferenceTables::load()->travel());

        $passengers = (int) ($data['passengers'] ?? 0);
        $kilometres = isset($data['start_km'], $data['end_km'])
            ? (int) $data['end_km'] - (int) $data['start_km']
            : (int) $data['kilometres'];
        $purpose = isset($data['purpose']) ? (string) $data['purpose'] : null;
        $isPrivate = self::isPrivatePurpose($purpose);
        $days = (int) $data['days'];
        // Bestandsreisen ohne Nachtfeld zählen mit `days` (Default laut
        // features/ea/06-api-contracts.md, Issue #285); das neue Formular
        // schickt immer eine eigene Zahl.
        $nights = isset($data['nights']) ? (int) $data['nights'] : $days;
        $businessDays = $isPrivate ? 0 : (isset($data['business_days']) ? (int) $data['business_days'] : $days);
        $businessNights = $isPrivate ? 0 : (isset($data['business_nights']) ? (int) $data['business_nights'] : $nights);
        $meals = (int) $data['meals'];
        $withReceipts = (bool) $data['with_receipts'];
        $outboundReturn = $this->isOutboundReturn($data, $calculator, $kilometres);
        $actualDrive = isset($data['actual_drive_cents']) ? (int) $data['actual_drive_cents'] : null;
        $nightCosts = $data['actual_night_cents'] ?? null;
        $actualNight = is_array($nightCosts) ? null : ($nightCosts === null ? null : (int) $nightCosts);
        $perNight = is_array($nightCosts)
            ? array_values(array_map(
                static fn (mixed $value): ?int => $value === null || $value === '' ? null : (int) $value,
                $nightCosts,
            ))
            : [];
        $year = (int) $data['year'];
        $month = isset($data['month']) ? (int) $data['month'] : null;
        $vehicle = (string) $data['vehicle'];
        $catalogueNames = array_column(ReferenceTables::load()->vehicleTypes(), 'name');
        $vehicleMessage = in_array($vehicle, $catalogueNames, true)
            ? null
            : self::UNKNOWN_VEHICLE_MESSAGE;

        $booked = $this->bookedNights($data);
        $split = $calculator->travelSplitCents(
            (string) $data['country'],
            $days,
            $nights,
            $businessDays,
            $businessNights,
            $meals,
            $withReceipts,
            $year,
            $booked,
            $outboundReturn,
            $perNight,
            $actualNight,
        );

        $flatDrive = $calculator->kilometreAllowanceCents($vehicle, $kilometres, $passengers, $year, $month);
        $drive = $actualDrive ?? $flatDrive;
        $total = $drive + $split['day_cents'] + $split['night_cents'];

        // EUE-073: eine private Reise bleibt in der Liste sichtbar, ihrer
        // betriebliche Anteil ist aber 0. Sonst zählt die Fahrt voll und Tag
        // sowie Nacht genau in den als geschäftlich markierten Einheiten.
        $businessCents = $isPrivate
            ? 0
            : $drive + $split['business_day_cents'] + $split['business_night_cents'];
        $share = $calculator->businessShareFromCents($businessCents, $total);

        $status = [];

        if ($split['day_capped_days'] > 0) {
            $status[] = '5/15-TAGE-REGEL erreicht';
        }

        if ($split['night_capped_nights'] > 0) {
            $status[] = sprintf(
                'In diesem Monat sind bereits %d betriebliche Nächte verbucht; für diese Reise bleiben %d Nächte.',
                $booked,
                $split['remaining_nights'],
            );
        }

        if ($outboundReturn) {
            $status[] = 'Hin-/Rückfahrt: kein Tagesgeld';
        }

        return [
            'year' => $year,
            'kilometres' => $kilometres,
            'kilometre_cents' => $drive,
            'day_cents' => $split['day_cents'],
            'night_cents' => $split['night_cents'],
            'total_cents' => $total,
            'days' => $days,
            'nights' => $nights,
            'business_days' => $businessDays,
            'business_nights' => $businessNights,
            'day_plan' => $split['day_plan'],
            'night_plan' => $split['night_plan'],
            'business_day_cents' => $split['business_day_cents'],
            'night_business_cents' => $split['business_night_cents'],
            'actual_drive_cents' => $actualDrive,
            'actual_night_cents' => $actualNight,
            // Kompatibilitätsfeld: aus den betrieblichen Cent abgeleitet,
            // niemals mehr Eingabe oder Berechnungsgrundlage.
            'business_share' => $share,
            'outbound_return' => $outboundReturn,
            'business_cents' => $businessCents,
            'deductible' => ! $isPrivate,
            'status' => $status === [] ? null : implode('; ', $status),
            'message' => $vehicleMessage,
        ];
    }

    /**
     * @return array<string, mixed>
     */
    private function serialize(EaTravelTrip $trip): array
    {
        return [
            'id' => (int) $trip->id,
            'year' => (int) $trip->year,
            'month' => $trip->month === null ? null : (int) $trip->month,
            'receipt_no' => $trip->receipt_no,
            'vehicle' => (string) $trip->vehicle,
            'kilometres' => (int) $trip->kilometres,
            'start_km' => $trip->start_km === null ? null : (int) $trip->start_km,
            'end_km' => $trip->end_km === null ? null : (int) $trip->end_km,
            'passengers' => (int) $trip->passengers,
            'country' => (string) $trip->country,
            'purpose' => $trip->purpose,
            'e1a_code' => $trip->e1a_code,
            'deductible' => ! self::isPrivatePurpose($trip->purpose),
            'days' => (int) $trip->days,
            'nights' => $trip->nights === null ? null : (int) $trip->nights,
            'business_days' => $trip->business_days === null ? null : (int) $trip->business_days,
            'business_nights' => $trip->business_nights === null ? null : (int) $trip->business_nights,
            'day_plan' => $trip->day_plan,
            'night_plan' => $trip->night_plan,
            'night_business_cents' => $trip->night_business_cents === null
                ? null
                : (int) $trip->night_business_cents,
            'meals' => (int) $trip->meals,
            'with_receipts' => (bool) $trip->with_receipts,
            'business_share' => (int) $trip->business_share,
            'kilometre_cents' => (int) $trip->kilometre_cents,
            'day_cents' => (int) $trip->day_cents,
            'night_cents' => (int) $trip->night_cents,
            'total_cents' => (int) $trip->total_cents,
            'business_cents' => (int) $trip->business_cents,
            'actual_drive_cents' => $trip->actual_drive_cents === null ? null : (int) $trip->actual_drive_cents,
            'actual_night_cents' => $trip->actual_night_cents === null ? null : (int) $trip->actual_night_cents,
            'note' => $trip->note,
            // Issue #305: die optionale Belegdatei ist eine eigene Spalte,
            // keine Umlutung der Reise-Belegnummer.
            'document_id' => $trip->document_id === null ? null : (int) $trip->document_id,
            'document_name' => $trip->document?->original_name,
        ];
    }

    private function audit(string $action, EaTravelTrip $trip): void
    {
        EaAuditLog::create([
            'brand' => BrandRegistry::currentId(),
            'user_id' => auth('api')->id(),
            'action' => $action,
            'subject_type' => 'ea_travel_trip',
            'subject_id' => $trip->id,
            'payload' => [
                'year' => (int) $trip->year,
                'month' => $trip->month === null ? null : (int) $trip->month,
                'total_cents' => (int) $trip->total_cents,
                'business_cents' => (int) $trip->business_cents,
            ],
        ]);
    }
}
