<?php

namespace App\Http\Controllers;

use App\Http\Requests\GenerateManualInvoiceRequest;
use App\Models\EaEntry;
use App\Models\EaInvoicePreparation;
use App\Models\InvoiceSnapshot;
use App\Models\ManualInvoiceNumberReservation;
use App\Services\Ea\EaInvoiceMarkerService;
use App\Services\Ea\EaNumberSequenceService;
use App\Services\ManualInvoiceService;
use App\Support\BrandRegistry;
use Barryvdh\DomPDF\Facade\Pdf;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\ValidationException;
use InvalidArgumentException;
use RuntimeException;
use Symfony\Component\HtmlSanitizer\HtmlSanitizer;

class InvoiceController extends Controller
{
    public function __construct(
        private ManualInvoiceService $invoiceService,
        private HtmlSanitizer $sanitizer,
        private EaInvoiceMarkerService $invoiceMarkerService,
        private EaNumberSequenceService $numberSequences,
    ) {}

    public function generateManualInvoice(GenerateManualInvoiceRequest $request)
    {
        $user = auth('api')->user();
        $validated = $request->validated();
        $validated['invoice_number'] = $this->normalizeInvoiceNumber(
            $validated['invoice_number'],
            (bool) ($validated['invoice_number_is_suggestion'] ?? false),
        );
        // `required|date` akzeptiert auch 2026-4-14, 14.04.2026 oder
        // Zeitangaben; der Rechnungsmarker verlangt kanonisches Y-m-d.
        $date = Carbon::parse($validated['date'])->toDateString();

        try {
            $processed = $this->invoiceService->processItems($validated['items']);
        } catch (InvalidArgumentException $exception) {
            throw ValidationException::withMessages([
                'items' => $exception->getMessage(),
            ]);
        }
        $mappedItems = $processed['items'];
        $total = $processed['total'];

        $isInvoice = (($validated['type'] ?? 'invoice') === 'invoice');
        if ($isInvoice) {
            // Der Gesamtbetrag ist bereits ganzzahliger Cent-Wert; eine
            // Konvertierung über Float würde die Rechnungssumme verändern.
            // Geprüft wird vor der Reservierung, damit eine ungültige
            // Summe nie eine Nummer verbraucht (RE-10).
            if (! is_int($total)) {
                throw new RuntimeException('Der Rechnungsbetrag ist kein ganzzahliger Cent-Betrag.');
            }
            if ($total === 0) {
                throw ValidationException::withMessages([
                    'items' => 'Der Rechnungsbetrag muss mindestens 0,01 € betragen.',
                ]);
            }
        }

        $customerDetails = $this->invoiceService->prepareCustomerDetails($validated, $this->sanitizer);

        $isOffer = ($validated['type'] ?? 'invoice') === 'offer';
        $docTitle = $isOffer ? 'ANGEBOT' : 'RECHNUNG';
        $filename = $isOffer ? 'Angebot-'.date('Y-m-d') : $validated['invoice_number'];

        $snapshot = new InvoiceSnapshot([
            'invoice_number' => $validated['invoice_number'],
            'customer_details' => array_merge($customerDetails, [
                'service_date' => $validated['service_date'] ?? null,
                'validity' => $validated['validity'] ?? null,
            ]),
            'total_net' => $total,
            'total_gross' => $total,
            'tax_rate' => 0,
        ]);
        $snapshot->created_at = $date;

        $viewName = $isOffer ? 'pdf.manual_offer' : 'pdf.invoice';
        $bankDetails = $this->invoiceService->getBankDetails();

        $pfx = BrandRegistry::prefix();
        $brandConfig = BrandRegistry::configOrDefault();

        // RE-10: eine Rechnung reserviert ihre Nummer in derselben
        // Transaktion, die das PDF rendert. Schlägt das Rendern oder der
        // Marker fehl, rollt die Reservierung (und die Zähleranhebung)
        // mit zurück — es wird weder ein Dokument erzeugt noch eine
        // Nummer verbrannt. Angebote bleiben unverändert zustandslos.
        $actualInvoiceNumber = $validated['invoice_number'];
        $output = DB::transaction(function () use (
            $isOffer, $validated, $date, $total, $viewName, $docTitle,
            $snapshot, $mappedItems, $bankDetails, $pfx, $brandConfig,
            &$actualInvoiceNumber,
        ): string {
            if (! $isOffer) {
                $actualInvoiceNumber = $this->reserveManualInvoiceNumber($validated, $date, $total);
                $snapshot->invoice_number = $actualInvoiceNumber;
            }

            $pdf = Pdf::loadView($viewName, [
                'title' => $docTitle,
                'snapshot' => $snapshot,
                'items' => $mappedItems,
                'bankHolder' => $bankDetails['holder'],
                'bankIban' => $bankDetails['iban'],
                'bankBic' => $bankDetails['bic'],
                'pfx' => $pfx,
                'primaryColor' => $brandConfig->primaryColor,
                'secondaryColor' => $brandConfig->secondaryColor,
            ]);

            $rendered = $pdf->output();

            if ($isOffer) {
                $offerData = $this->invoiceService->prepareOfferData($validated);
                $payloadData = $this->invoiceService->generateOfferPayload($offerData);
                $rendered .= "\n{$payloadData['marker']}\n";
            } else {
                $rendered = $this->invoiceMarkerService->append(
                    $rendered,
                    $this->invoiceMarkerService->issue(
                        BrandRegistry::currentId(),
                        $actualInvoiceNumber,
                        $date,
                        $total,
                    ),
                );
            }

            return $rendered;
        });

        if (! $isOffer) {
            // RE-10: der Dateiname trägt die tatsächlich gedruckte Nummer
            // (bei einer Umnummerierung die neue) — das Frontend liest sie
            // daraus und zeigt dem Nutzer die verwendete Nummer.
            $filename = $actualInvoiceNumber;
        }

        return response()->streamDownload(function () use ($output) {
            echo $output;
        }, $filename.'.pdf', [
            'Content-Type' => 'application/pdf',
        ]);
    }

    /**
     * Normalise and validate a manually supplied document number.
     *
     * Rejects malformed numbers and numbers that collide with an already
     * persisted invoice snapshot (which shares the global `invoice_number`
     * primary key). The binding uniqueness guarantee for printed manual
     * invoices is {@see reserveManualInvoiceNumber()} (RE-10): the PDF
     * itself stays a transient stream, only its number is recorded.
     */
    private function normalizeInvoiceNumber(string $invoiceNumber, bool $isSuggestion = false): string
    {
        $invoiceNumber = trim($invoiceNumber);

        if ($invoiceNumber === '' || strlen($invoiceNumber) > 64 || ! preg_match('/^[A-Za-z0-9][A-Za-z0-9._\/-]*$/', $invoiceNumber)) {
            throw ValidationException::withMessages([
                'invoice_number' => 'Ungültige Rechnungsnummer. Erlaubt sind Buchstaben, Ziffern, Punkt, Bindestrich, Unterstrich und Schrägstrich (max. 64 Zeichen).',
            ]);
        }

        // Eine serverseitig vorgeschlagene Nummer (`peek`, nie eine
        // manuell getippte) wird bei Kollision nicht hier abgewiesen,
        // sondern in der Reservierung auf die nächste freie Nummer
        // umnummeriert (RE-10, Owner-Klarstellung 2026-12-10).
        if (! $isSuggestion && InvoiceSnapshot::where('invoice_number', $invoiceNumber)->exists()) {
            throw $this->invoiceNumberTaken($invoiceNumber);
        }

        return $invoiceNumber;
    }

    /**
     * RE-10: die gedruckte Nummer beim Erzeugen verbindlich reservieren.
     *
     * Muss innerhalb der Transaktion laufen, die das PDF rendert, und
     * liefert die tatsächlich gedruckte Nummer zurück:
     * - Eine `R-`-Nummer hebt zuerst (unter Zeilensperre) den Kreis `r`
     *   an; die Abschlussvorbereitung (`next()` desselben Kreises) und
     *   jede zweite Erzeugung serialisieren an derselben Sperre, und die
     *   nächste Vorschau (`peek()`) kann die gedruckte Nummer nicht mehr
     *   liefern. Die Vorschau selbst reserviert weiterhin nichts.
     * - Ein identischer Retry (gleiche Marke, Nummer und kanonisierte
     *   Anfrage inklusive Betrag) findet seine Reservierung per
     *   Payload-Hash wieder und verbraucht keine zweite Nummer.
     * - Ist die Nummer inzwischen vergeben (zweite Sitzung mit derselben
     *   Vorschau) und war sie nur der serverseitige Vorschlag
     *   (`invoice_number_is_suggestion`), wird die nächste freie Nummer
     *   reserviert und gedruckt — die Erzeugung scheitert nie an einer
     *   Vorschau-Kollision; das Frontend zeigt die verwendete Nummer.
     * - War die Nummer dagegen manuell getippt und ist bereits vergeben
     *   (eigene Reservierung, `ea_invoice_preparations` inkl. gelöschter
     *   Zeilen, gebuchte `ea_entries.receipt_no` inkl. gelöschter
     *   Buchungen oder ein Snapshot), greift die deutsche 422 — eine
     *   stillschweigende Umnummerierung einer vom Nutzer gewählten
     *   Identität wäre falsch.
     *
     * @param  array<string, mixed>  $validated
     */
    private function reserveManualInvoiceNumber(array $validated, string $date, int $total): string
    {
        $brand = BrandRegistry::currentId();
        $invoiceNumber = $validated['invoice_number'];
        $isSuggestion = (bool) ($validated['invoice_number_is_suggestion'] ?? false);
        $payloadHash = $this->manualInvoicePayloadHash($validated, $date, $total, $invoiceNumber);

        $this->numberSequences->reserveManualInvoiceNumber($brand, $invoiceNumber);

        $existing = ManualInvoiceNumberReservation::where('brand', $brand)
            ->where('invoice_number', $invoiceNumber)
            ->lockForUpdate()
            ->first();

        if ($existing !== null && hash_equals((string) $existing->payload_hash, $payloadHash)) {
            return $invoiceNumber;
        }

        $taken = $existing !== null || $this->invoiceNumberUsedElsewhere($brand, $invoiceNumber);

        if (! $taken) {
            $inserted = $this->insertReservation($brand, $invoiceNumber, $payloadHash, $date, $total);

            if ($inserted) {
                return $invoiceNumber;
            }

            // Der Unique-Index hat gewonnen (freie Nummer ohne Zählersperre):
            // die jetzt sichtbare Zeile entscheidet per Payload-Hash.
            $winner = ManualInvoiceNumberReservation::where('brand', $brand)
                ->where('invoice_number', $invoiceNumber)
                ->lockForUpdate()
                ->first();

            if ($winner !== null && hash_equals((string) $winner->payload_hash, $payloadHash)) {
                return $invoiceNumber;
            }
        }

        if (! $isSuggestion) {
            throw $this->invoiceNumberTaken($invoiceNumber);
        }

        return $this->allocateNextFreeManualNumber($brand, $invoiceNumber, $validated, $date, $total);
    }

    /**
     * Nächste freie `R-`-Nummer reservieren (Vorschau-Kollision, RE-10).
     *
     * Jeder Kandidat kommt aus `next()` desselben Kreises und wird gegen
     * Reservierungen, Vorbereitungen, Buchungen und Snapshots geprüft;
     * belegte Kandidaten werden übersprungen (sie sind andernorts schon
     * vergeben, keine verbrannte Vorschau-Nummer).
     *
     * @param  array<string, mixed>  $validated
     */
    private function allocateNextFreeManualNumber(string $brand, string $requested, array $validated, string $date, int $total): string
    {
        $parsed = EaNumberSequenceService::parseManualInvoiceNumber($requested);

        if ($parsed === null) {
            throw $this->invoiceNumberTaken($requested);
        }

        for ($attempt = 0; $attempt < 1000; $attempt++) {
            $value = $this->numberSequences->next($brand, 'r', $parsed['year']);
            $candidate = 'R-'.$parsed['year'].'-'.EaNumberSequenceService::format($value);
            $payloadHash = $this->manualInvoicePayloadHash($validated, $date, $total, $candidate);

            $alreadyReserved = ManualInvoiceNumberReservation::where('brand', $brand)
                ->where('invoice_number', $candidate)
                ->lockForUpdate()
                ->first();

            if ($alreadyReserved !== null) {
                if (hash_equals((string) $alreadyReserved->payload_hash, $payloadHash)) {
                    return $candidate;
                }

                continue;
            }

            if ($this->invoiceNumberUsedElsewhere($brand, $candidate)) {
                continue;
            }

            if ($this->insertReservation($brand, $candidate, $payloadHash, $date, $total)) {
                return $candidate;
            }
        }

        throw $this->invoiceNumberTaken($requested);
    }

    /** Nummer in Vorbereitung, Buchung oder Snapshot derselben Marke belegt? */
    private function invoiceNumberUsedElsewhere(string $brand, string $invoiceNumber): bool
    {
        if (InvoiceSnapshot::where('invoice_number', $invoiceNumber)->exists()) {
            return true;
        }

        if (EaInvoicePreparation::withTrashed()
            ->where('brand', $brand)
            ->where('invoice_number', $invoiceNumber)
            ->exists()) {
            return true;
        }

        return EaEntry::withTrashed()
            ->where('brand', $brand)
            ->where('receipt_no', $invoiceNumber)
            ->exists();
    }

    private function insertReservation(string $brand, string $invoiceNumber, string $payloadHash, string $date, int $total): bool
    {
        $now = now();

        return ManualInvoiceNumberReservation::insertOrIgnore([[
            'brand' => $brand,
            'invoice_number' => $invoiceNumber,
            'payload_hash' => $payloadHash,
            'amount_cents' => $total,
            'invoice_date' => $date,
            'created_at' => $now,
            'updated_at' => $now,
        ]]) === 1;
    }

    private function invoiceNumberTaken(string $invoiceNumber): ValidationException
    {
        return ValidationException::withMessages([
            'invoice_number' => 'Die Rechnungsnummer '.$invoiceNumber.' ist bereits vergeben. Bitte eine andere Nummer verwenden.',
        ]);
    }

    /**
     * SHA-256 über die kanonisierte Anfrage (assoziative Schlüssel sortiert,
     * Listenreihenfolge bleibt, Rechnungsdatum kanonisch, Betrag in Cent).
     *
     * @param  array<string, mixed>  $validated
     */
    private function manualInvoicePayloadHash(array $validated, string $date, int $total, string $invoiceNumber): string
    {
        $payload = $validated;
        // Das Vorschau-Flag ist Transportmetadatum, kein Dokumentinhalt:
        // ein Retry mit der tatsächlich gedruckten Nummer muss denselben
        // Hash ergeben wie die Ersterzeugung mit der Vorschau-Nummer.
        unset($payload['invoice_number_is_suggestion']);
        $payload['invoice_number'] = $invoiceNumber;
        $payload['date'] = $date;
        $payload['amount_cents'] = $total;

        return hash('sha256', (string) json_encode(
            $this->canonicalizePayload($payload),
            JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES,
        ));
    }

    /**
     * @param  array<mixed>  $payload
     * @return array<mixed>
     */
    private function canonicalizePayload(array $payload): array
    {
        if (! array_is_list($payload)) {
            ksort($payload);
        }

        foreach ($payload as $key => $value) {
            if (is_array($value)) {
                $payload[$key] = $this->canonicalizePayload($value);
            }
        }

        return $payload;
    }
}
