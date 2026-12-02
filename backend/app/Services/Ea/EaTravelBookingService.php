<?php

declare(strict_types=1);

namespace App\Services\Ea;

use App\Models\EaDocument;
use App\Models\EaEntry;
use App\Models\EaTravelTrip;
use App\Support\BoundFileEncryption;
use App\Support\BrandRegistry;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use Throwable;

/**
 * EAR · Reisen werden zu internen Ausgaben und Buchungen (D-126, Issue #97).
 *
 * Der Reisen-Tab ist kein reiner Rechner mehr: Speichern erzeugt aus der
 * serverseitig berechneten Reisezeile genau die Journalbuchung(en) samt
 * verschlüsselter interner Ausgabe. Die Reise bleibt als FR-Zeile sichtbar; ihre
 * betriebliche Wirkung zählt aber nur einmal, weil `MonthStatement` die
 * verknüpften Buchungen erkennt (`external_id = travel:<id>`).
 *
 * Eine Übernachtung mit eigenem Beleg wird zu einer eigenen Buchung und einem
 * eigener internen Ausgabe; ohne eigenen Beleg bleibt sie Teil der Reisebuchung.
 * Alle Beträge sind ganze Cent und kommen aus `EaTravelTrip`; der Service
 * rechnet keine Pauschalen nach. Die Belegnummer der Buchung entspricht der
 * Reise (EUE-077/D-126), damit die Vollständigkeitsprüfung nicht doppelt
 * zählt.
 *
 * Idempotenz: je Reise und Position existiert höchstens eine Buchung
 * (`external_id` ist pro Brand eindeutig). Ein erneuter Aufruf liefert die
 * vorhandenen Zeilen, statt eine zweite interne Ausgabe anzulegen.
 */
final class EaTravelBookingService
{
    public const EXTERNAL_PREFIX = 'travel:';

    public const KIND_TRAVEL = 'Reisen/Diäten';

    public const KIND_NIGHT = 'Nächtigung';

    /** EUE-081: Reisekennzahl im Ausgabenjournal. */
    public const E1A_CODE = '9160';

    public const STORAGE_DIRECTORY = 'travel-eigenbeleg';

    public function __construct(
        private readonly BoundFileEncryption $encryption,
        private readonly EaPdfService $pdf,
    ) {}

    /**
     * Legt die Buchungen und Interne Ausgaben einer Reise an oder liefert die
     * vorhandenen. `$storagePaths` sammelt die geschriebenen Dateien, damit
     * der Aufrufer sie bei einem späteren Fehler best-effort entfernen kann.
     *
     * @param  list<string>  $storagePaths
     * @return array{entries: list<EaEntry>, documents: list<EaDocument>}
     */
    public function book(EaTravelTrip $trip, ?string $nightReceiptNo, array &$storagePaths = []): array
    {
        $existing = $this->existingEntries($trip);

        if ($existing !== []) {
            return [
                'entries' => $existing,
                'documents' => $this->documentsFor($existing),
            ];
        }

        $brand = BrandRegistry::currentId();
        $share = (int) $trip->business_share;
        // Issue #285 (Review F1): eine Reise MIT gespeicherter Aufteilung bucht
        // immer die summierten Nacht-Cent aus `night_cents`. Das Sammelfeld
        // `actual_night_cents` bleibt zwar als Eingabe-Rückmeldung erhalten,
        // gilt aber nur als Legacy-Fallback für Aggregatzeilen ohne Aufteilung:
        // ein Sammelbetrag je Nacht wäre sonst nur einmal gebucht und der Rest
        // fälschlich der Hauptbuchung zugeschlagen (Doppelbuchung/Lücke).
        $hasNightSplit = $trip->night_plan !== null || $trip->night_business_cents !== null;
        $nightCents = $hasNightSplit
            ? (int) $trip->night_cents
            : ($trip->actual_night_cents !== null
                ? (int) $trip->actual_night_cents
                : (int) $trip->night_cents);
        $nightReceiptNo = $nightReceiptNo !== null ? trim($nightReceiptNo) : null;
        $ownNightReceipt = $nightReceiptNo !== null && $nightReceiptNo !== '' && $nightCents > 0;

        $parts = [];

        if ($ownNightReceipt) {
            // Issue #285: die betrieblichen Nacht-Cent liegen explizit in der
            // Reisezeile. Es wird kein Anteil mehr auf die Pauschale angewendet;
            // Bestandszeilen ohne Aufteilung fallen auf ihren gespeicherten
            // Gesamtbetrag zurück.
            $nightBusiness = $trip->night_business_cents !== null
                ? max(0, min($nightCents, (int) $trip->night_business_cents))
                : max(0, min($nightCents, (int) $trip->business_cents));
            $mainCents = (int) $trip->total_cents - $nightCents;
            $mainBusiness = max(0, (int) $trip->business_cents - $nightBusiness);

            if ($mainCents > 0) {
                $parts[] = [
                    'external_id' => self::EXTERNAL_PREFIX.$trip->id,
                    'kind' => self::KIND_TRAVEL,
                    'description' => $this->travelDescription($trip),
                    'amount_cents' => $mainCents,
                    'business_cents' => $mainBusiness,
                    'receipt_no' => (string) $trip->receipt_no,
                    'part' => 'reise',
                ];
            }

            $parts[] = [
                'external_id' => self::EXTERNAL_PREFIX.$trip->id.':night',
                'kind' => self::KIND_NIGHT,
                'description' => $this->nightDescription($trip),
                'amount_cents' => $nightCents,
                'business_cents' => $nightBusiness,
                'receipt_no' => $nightReceiptNo,
                'part' => 'uebernachtung',
            ];
        } else {
            $parts[] = [
                'external_id' => self::EXTERNAL_PREFIX.$trip->id,
                'kind' => self::KIND_TRAVEL,
                'description' => $this->travelDescription($trip),
                'amount_cents' => (int) $trip->total_cents,
                'business_cents' => (int) $trip->business_cents,
                'receipt_no' => (string) $trip->receipt_no,
                'part' => 'reise',
            ];
        }

        $entries = [];
        $documents = [];

        foreach ($parts as $part) {
            if ((int) $part['amount_cents'] <= 0) {
                continue;
            }

            $entry = EaEntry::create([
                'brand' => $brand,
                'year' => (int) $trip->year,
                'month' => (int) $trip->month,
                // Eine Reise trägt kein eigenes Tagesdatum; der Monatsanfang
                // hält die Journalprüfung (`DAY`) gültig und ist deterministisch.
                'day' => 1,
                'direction' => 'expense',
                'kind_type' => $part['kind'],
                'category' => $part['kind'],
                'description' => $part['description'],
                'e1a_code' => $share > 0 ? self::E1A_CODE : null,
                'business_share' => $share,
                'amount_cents' => (int) $part['amount_cents'],
                'business_amount_cents' => (int) $part['business_cents'],
                'receipt_no' => $part['receipt_no'],
                'external_id' => $part['external_id'],
                'note' => $trip->note,
            ]);

            $document = $this->createDocument($trip, $entry, $part, $storagePaths);

            $entries[] = $entry;
            $documents[] = $document;
        }

        return ['entries' => $entries, 'documents' => $documents];
    }

    /**
     * Entfernt Buchungen und Interne Ausgaben einer Reise. Dateien werden
     * best-effort gelöscht; ein Storage-Fehler darf das Löschen der
     * Datenbankzeilen nicht verhindern.
     *
     * @return int Anzahl der gelöschten Buchungen
     */
    public function removeForTrip(EaTravelTrip $trip): int
    {
        $entries = $this->existingEntries($trip);

        if ($entries === []) {
            return 0;
        }

        $documents = $this->documentsFor($entries);

        foreach ($documents as $document) {
            $this->discardDocumentFile($document);
            $document->delete();
        }

        foreach ($entries as $entry) {
            $entry->delete();
        }

        return count($entries);
    }

    /**
     * @return list<EaEntry>
     */
    public function existingEntries(EaTravelTrip $trip): array
    {
        $prefix = self::EXTERNAL_PREFIX.$trip->id;

        return EaEntry::forCurrentBrand()
            ->where(function ($query) use ($prefix): void {
                $query->where('external_id', $prefix)
                    ->orWhere('external_id', $prefix.':night');
            })
            ->orderBy('id')
            ->get()
            ->all();
    }

    /**
     * @param  list<EaEntry>  $entries
     * @return list<EaDocument>
     */
    private function documentsFor(array $entries): array
    {
        $receipts = array_values(array_unique(array_filter(array_map(
            static fn (EaEntry $entry): string => trim((string) $entry->receipt_no),
            $entries,
        ))));

        if ($receipts === []) {
            return [];
        }

        return EaDocument::forCurrentBrand()
            ->whereIn('receipt_no', $receipts)
            ->where('storage_path', 'like', 'ea/%/'.self::STORAGE_DIRECTORY.'/%')
            ->orderBy('id')
            ->get()
            ->all();
    }

    /**
     * @param  array{external_id: string, kind: string, description: string, amount_cents: int, business_cents: int, receipt_no: string, part: string}  $part
     * @param  list<string>  $storagePaths
     */
    private function createDocument(EaTravelTrip $trip, EaEntry $entry, array $part, array &$storagePaths): EaDocument
    {
        $brand = BrandRegistry::currentId();
        $receiptNo = (string) $entry->receipt_no;
        $pdfBytes = $this->pdf->interneAusgabe(
            (int) $entry->year,
            (int) $entry->month,
            $part['description'].' · Beleg '.$receiptNo,
            (int) $entry->amount_cents,
        );

        $storagePath = sprintf(
            'ea/%s/%s/%d-%s-%s.pdf',
            $brand,
            self::STORAGE_DIRECTORY,
            (int) $trip->id,
            $this->slug($receiptNo),
            $part['part'],
        );

        $document = EaDocument::create([
            'brand' => $brand,
            'year' => (int) $entry->year,
            'month' => (int) $entry->month,
            'receipt_no' => $receiptNo,
            'original_name' => sprintf(
                'Reise-Eigenbeleg-%s-%02d-%d.pdf',
                $part['part'],
                (int) $entry->month,
                (int) $entry->year,
            ),
            'storage_path' => $storagePath,
            'mime_type' => 'application/pdf',
            'size_bytes' => strlen($pdfBytes),
            'sha256' => hash('sha256', $pdfBytes),
            'status' => 'uploaded',
        ]);

        $this->encryption->store($storagePath, $pdfBytes, $brand, (string) $document->id);
        $storagePaths[] = $storagePath;

        return $document;
    }

    private function travelDescription(EaTravelTrip $trip): string
    {
        $description = 'Reise '.trim((string) $trip->country);
        $note = trim((string) $trip->note);

        return Str::limit($note !== '' ? $description.' · '.$note : $description, 190, '');
    }

    private function nightDescription(EaTravelTrip $trip): string
    {
        return Str::limit('Übernachtung '.trim((string) $trip->country), 190, '');
    }

    private function slug(string $value): string
    {
        $slug = preg_replace('/[^A-Za-z0-9._-]+/', '-', $value) ?? '';

        return trim($slug, '-') !== '' ? mb_substr(trim($slug, '-'), 0, 48) : 'beleg';
    }

    /**
     * Datei der internen Ausgabe best-effort entfernen.
     */
    private function discardDocumentFile(EaDocument $document): void
    {
        try {
            $disk = Storage::disk(BoundFileEncryption::DISK);

            if ($disk->exists($document->storage_path)) {
                $disk->delete($document->storage_path);
            }
        } catch (Throwable) {
            // Die Datenbankzeilen bleiben maßgeblich; der Speicher ist best-effort.
        }
    }

    /**
     * Rückbau der Dateien eines fehlgeschlagenen Versuchs (Controller).
     *
     * @param  list<string>  $storagePaths
     */
    public function discardFiles(array $storagePaths): void
    {
        foreach ($storagePaths as $storagePath) {
            try {
                $disk = Storage::disk(BoundFileEncryption::DISK);

                if ($disk->exists($storagePath)) {
                    $disk->delete($storagePath);
                }
            } catch (Throwable) {
                // Der ursprüngliche Persistenzfehler bleibt maßgeblich.
            }
        }
    }

    /**
     * @return array<string, mixed>
     */
    public function serializeEntry(EaEntry $entry): array
    {
        return [
            'id' => (int) $entry->id,
            'year' => (int) $entry->year,
            'month' => (int) $entry->month,
            'day' => (int) $entry->day,
            'direction' => $entry->direction,
            'kind_type' => $entry->kind_type,
            'category' => $entry->category,
            'description' => $entry->description,
            'e1a_code' => $entry->e1a_code,
            'business_share' => (int) $entry->business_share,
            'amount_cents' => (int) $entry->amount_cents,
            'business_amount_cents' => (int) $entry->business_amount_cents,
            'receipt_no' => $entry->receipt_no,
            'external_id' => $entry->external_id,
        ];
    }

    /**
     * @return array<string, mixed>
     */
    public function serializeDocument(EaDocument $document): array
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
}
