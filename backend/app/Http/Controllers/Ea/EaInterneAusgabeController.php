<?php

declare(strict_types=1);

namespace App\Http\Controllers\Ea;

use App\Ea\Domain\JournalRules;
use App\Ea\Reference\EaYear;
use App\Ea\Support\Share;
use App\Http\Controllers\Controller;
use App\Models\EaAuditLog;
use App\Models\EaDocument;
use App\Models\EaEntry;
use App\Services\Ea\EaNumberSequenceService;
use App\Services\Ea\EaPdfService;
use App\Support\BoundFileEncryption;
use App\Support\BrandRegistry;
use Closure;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;
use InvalidArgumentException;
use Throwable;

/**
 * EA Rechnung · Interne Ausgabe (Portal #31).
 *
 * Eine interne Ausgabe ist immer eine Ausgabe. Wie in `EaEntryController` bleibt
 * Geld ganzzahlig in Cent, der Betriebsanteil ein 5-%-Schritt und der
 * betriebliche Betrag wird einmal an der Schreibgrenze berechnet. Ohne
 * zugeordnete Kennzahl gilt der Journal-Fallback 9230; bei 0 % Betriebsanteil
 * vergibt die Journalregel bewusst keine Kennzahl.
 *
 * Interne Ausgaben der Reise tragen die Reise-Kennzahl 9160 statt 9230: die Art
 * der internen Ausgabe wird explizit abgebildet (kein Raten aus dem Freitext),
 * alle anderen Arten behalten den bisherigen Fallback 9230.
 *
 * Portal #91: die interne Ausgabe ist zugleich der Belegnachweis der
 * Buchung. Sie wird als verschlüsseltes `EaDocument` gespeichert und die
 * Buchung trägt eine daraus abgeleitete, deterministische Belegnummer. Ohne
 * diese Persistenz wäre der Monat trotz erzeugter interner Ausgabe unsignierbar.
 *
 * D-131: vergebene `EB-…`-Nummern und die abgelegten PDF-Namen/-Pfade bleiben
 * historisch unverändert (Bestandsschutz); neue Nummern kommen aus dem Kreis
 * `ia`. Die alten Dateinamen sind Teil der Vollständigkeits-, Sperr- und
 * Fingerabdruck-Verträge und werden deshalb nicht umbenannt.
 */
class EaInterneAusgabeController extends Controller
{
    /** D-107: fester Systemname, nie leer und kein Freitext aus dem Request. */
    private const CATEGORY = 'Interne Ausgabe';

    /**
     * Arten, deren Interne Ausgabe die Reise-Kennzahl 9160 trägt.
     *
     * Die Namen sind die gepinnten Vorgaben aus `EaKindService` (Ausgaben);
     * der Vergleich normalisiert nur Groß-/Kleinschreibung und Leerraum.
     * Jede andere Art behält den Journal-Fallback 9230.
     *
     * @var list<string>
     */
    private const TRAVEL_INTERNE_AUSGABE_KINDS = ['reisen/diäten', 'nächtigung'];

    public function __construct(
        private readonly BoundFileEncryption $encryption,
        private readonly EaPdfService $pdf,
        private readonly EaNumberSequenceService $sequences,
    ) {}

    public function store(Request $request): JsonResponse
    {
        $data = $request->validate([
            'year' => $this->yearRule(),
            'month' => 'required|integer|min:1|max:12',
            'day' => 'required|integer|min:1|max:31',
            'description' => 'required|string|max:190',
            'amount_cents' => 'required|integer|min:1',
            'business_share' => 'nullable|integer|min:0|max:100|multiple_of:5',
            'kind_type' => 'nullable|string|max:190',
            'category' => 'nullable|string|max:190',
            'e1a_code' => 'nullable|string|max:8',
            'vat_kind' => 'nullable|string|max:64',
            'payment_method' => 'nullable|string|max:64',
            'note' => 'nullable|string|max:2000',
            // #172: the owner's own receipt number. The system number
            // (`EB-<Jahr>-<NNN>`) stays the entry's `receipt_no`.
            'own_receipt_no' => 'nullable|string|max:64',
        ]);

        $share = isset($data['business_share']) ? (int) $data['business_share'] : 100;
        $kind = $data['kind_type'] ?? 'Interne Ausgabe';
        $mapped = isset($data['e1a_code']) && $data['e1a_code'] !== '' ? $data['e1a_code'] : null;
        $code = $this->expenseCode($kind, $share, $mapped);
        $brand = BrandRegistry::currentId();
        $ownReceiptNo = trim((string) ($data['own_receipt_no'] ?? ''));
        $ownReceiptNo = $ownReceiptNo === '' ? null : $ownReceiptNo;

        $entry = null;
        $document = null;
        $storagePath = null;

        // Buchung und Beleg entstehen in einer Transaktion: schlägt das
        // Anlegen, die PDF- oder Chiffre-Persistenz fehl, rollt die Datenbank
        // beide Zeilen zurück — es bleibt weder eine Buchung ohne Beleg noch
        // ein Beleg ohne Buchung zurück. Die Datei liegt außerhalb der
        // Transaktion und wird im Fehlerfall best-effort entfernt.
        try {
            [$entry, $document] = DB::transaction(function () use ($data, $brand, $kind, $code, $share, $ownReceiptNo, &$storagePath): array {
                $entry = EaEntry::create([
                    'brand' => $brand,
                    'year' => (int) $data['year'],
                    'month' => (int) $data['month'],
                    'day' => (int) $data['day'],
                    'direction' => 'expense',
                    'kind_type' => $kind,
                    'category' => self::CATEGORY,
                    'description' => $data['description'],
                    'e1a_code' => $code !== '' ? $code : null,
                    'business_share' => $share,
                    'amount_cents' => (int) $data['amount_cents'],
                    'business_amount_cents' => Share::apply((int) $data['amount_cents'], $share),
                    'vat_kind' => $data['vat_kind'] ?? null,
                    'payment_method' => $data['payment_method'] ?? null,
                    'receipt_no' => null,
                    'own_receipt_no' => $ownReceiptNo,
                    'note' => $data['note'] ?? null,
                ]);

                // Die Nummer kommt aus dem eigenen Kreis `ia` und wird
                // direkt nach dem Anlegen gesetzt. Eine bereits vorhandene
                // Nummer wird übernommen, ohne einen Zähler zu verbrauchen.
                $receiptNo = $this->receiptNumber($entry);
                $entry->update(['receipt_no' => $receiptNo]);

                $pdfBytes = $this->pdf->interneAusgabe(
                    (int) $entry->year,
                    (int) $entry->month,
                    (string) $entry->description,
                    (int) $entry->amount_cents,
                );
                $sha256 = hash('sha256', $pdfBytes);
                // Der Pfad enthält die Belegnummer: zwei inhaltsgleiche PDFs
                // (gleicher Text und Betrag) dürfen sich nicht denselben
                // Chiffre-Envelope mit unterschiedlicher Dokument-ID teilen.
                // Historischer Dateiname/-pfad (D-131): Bestandsbelege und die
                // Monatsvollständigkeit hängen an diesem Pfad, deshalb bleibt er
                // trotz der Umbenennung der Belegart unverändert.
                $storagePath = sprintf('ea/%s/eigenbeleg/%s.pdf', $brand, $receiptNo);

                $document = EaDocument::create([
                    'brand' => $brand,
                    'year' => (int) $entry->year,
                    'month' => (int) $entry->month,
                    'receipt_no' => $receiptNo,
                    'original_name' => sprintf('Eigenbeleg-%02d-%d.pdf', (int) $entry->month, (int) $entry->year),
                    'storage_path' => $storagePath,
                    'mime_type' => 'application/pdf',
                    'size_bytes' => strlen($pdfBytes),
                    'sha256' => $sha256,
                    'status' => 'uploaded',
                ]);

                // Context der Chiffre: Brand und eigene Dokument-ID — identisch
                // zum Upload-Pfad in `EaDocumentController::store()`.
                $this->encryption->store($storagePath, $pdfBytes, $brand, (string) $document->id);

                return [$entry, $document];
            });
        } catch (Throwable $exception) {
            $this->discardFile($storagePath);

            throw $exception;
        }

        // Audit erst nach vollständiger Persistenz: ein fehlgeschlagener
        // Versuch hinterlässt weder Buchung, Beleg noch Audit-Eintrag.
        EaAuditLog::create([
            'brand' => $brand,
            'user_id' => auth('api')->id(),
            'action' => 'created',
            'subject_type' => 'ea_entry',
            'subject_id' => $entry->id,
            'payload' => [
                'year' => $entry->year,
                'month' => $entry->month,
                'direction' => $entry->direction,
                'amount_cents' => $entry->amount_cents,
                'business_share' => $entry->business_share,
                'business_amount_cents' => $entry->business_amount_cents,
                'receipt_no' => $entry->receipt_no,
                'document_id' => $document->id,
                'interne_ausgabe' => true,
            ],
        ]);

        EaAuditLog::create([
            'brand' => $brand,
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
            ],
        ]);

        return response()->json([
            'entry' => $this->serialize($entry->refresh()),
            'document' => $this->serializeDocument($document),
        ], 201);
    }

    /**
     * Belegnummer der internen Ausgabe aus dem eigenen Kreis `ia`.
     *
     * Eine Bestandsnummer wird nie überschrieben und verbraucht auch keinen
     * neuen Zählerstand; nur eine neue Buchung erhält eine Nummer der Serie.
     */
    private function receiptNumber(EaEntry $entry): string
    {
        if ($entry->receipt_no !== null && $entry->receipt_no !== '') {
            return $entry->receipt_no;
        }

        $brand = BrandRegistry::normalizeId($entry->brand) ?? BrandRegistry::currentId();
        $number = $this->sequences->next($brand, 'ia', (int) $entry->year);

        return sprintf('IA-%d-%s', (int) $entry->year, EaNumberSequenceService::format($number));
    }

    /**
     * Kennzahl der internen Ausgabe: eine ausdrücklich zugeordnete Kennzahl und der
     * Privatanteil (0 %) behalten die Journalregel. Ohne Zuordnung tragen
     * Reise-Arten 9160, alle anderen Arten den unveränderten Fallback 9230.
     */
    private function expenseCode(string $kind, int $share, ?string $mapped): string
    {
        $normalized = mb_strtolower(trim($kind));

        if ($share > 0 && $mapped === null && in_array($normalized, self::TRAVEL_INTERNE_AUSGABE_KINDS, true)) {
            return '9160';
        }

        return JournalRules::expenseCode($kind, $share, $mapped);
    }

    /**
     * Rückbau der Datei eines fehlgeschlagenen Versuchs. Die Datenbankzeilen
     * hat die Transaktion bereits zurückgerollt; das Löschen der Datei ist
     * best-effort, ein Storage-Fehler darf den ursprünglichen Fehler nicht
     * verdecken.
     */
    private function discardFile(?string $storagePath): void
    {
        if ($storagePath === null) {
            return;
        }

        try {
            $disk = Storage::disk(BoundFileEncryption::DISK);

            if ($disk->exists($storagePath)) {
                $disk->delete($storagePath);
            }
        } catch (Throwable) {
            // Der ursprüngliche Persistenzfehler bleibt maßgeblich.
        }
    }

    /**
     * Belegmetadaten ohne Storage-Pfad; `storage_path` ist ein internes
     * Implementierungsdetail und wird nie ausgeliefert.
     *
     * @return array<string, mixed>
     */
    private function serializeDocument(EaDocument $document): array
    {
        return [
            'id' => (int) $document->id,
            'year' => (int) $document->year,
            'month' => $document->month === null ? null : (int) $document->month,
            'receipt_no' => $document->receipt_no,
            'original_name' => $document->original_name,
            'mime_type' => $document->mime_type,
            'size_bytes' => (int) $document->size_bytes,
            'sha256' => $document->sha256,
            'status' => $document->status,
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
            'receipt_no' => $entry->receipt_no,
            'own_receipt_no' => $entry->own_receipt_no,
            'note' => $entry->note,
            'checks' => JournalRules::checks(array_merge($entry->toArray(), ['kind' => $entry->direction])),
        ];
    }

    /**
     * @return array<int, mixed>
     */
    private function yearRule(): array
    {
        return ['required', 'integer', function (string $attribute, mixed $value, Closure $fail): void {
            try {
                EaYear::assertBookable((int) $value);
            } catch (InvalidArgumentException $exception) {
                $fail($exception->getMessage());
            }
        }];
    }
}
