<?php

declare(strict_types=1);

namespace App\Http\Controllers\Ea;

use App\Ea\Reference\EaYear;
use App\Exceptions\DocumentContextMismatchException;
use App\Http\Controllers\Controller;
use App\Models\EaDocument;
use App\Services\Ea\EaMonthCompletenessService;
use App\Services\Ea\EaMonthLockService;
use App\Services\Ea\EaMonthlyReportService;
use App\Services\Ea\EaPdfService;
use App\Services\Ea\EaYearStatementService;
use App\Support\BoundFileEncryption;
use App\Support\BrandRegistry;
use Closure;
use Illuminate\Http\Exceptions\HttpResponseException;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Facades\Validator;
use Illuminate\Validation\ValidationException;
use InvalidArgumentException;
use Symfony\Component\HttpFoundation\StreamedResponse;
use ZipStream\ZipStream;

/**
 * EAR · Export-Pakete für Monat und Jahr.
 *
 * `scope=signed` liefert ausschließlich die gespeicherte signierte Fassung der
 * vorhandenen Berichtsdokumentzeile — entschlüsselt über denselben Pfad wie
 * `EaDocumentController::downloadSigned()`. Ein Eintrag in `ea_signatures`
 * (auch mit Testanbieter) ist kein Nachweis einer PDF-Fassung (D-81/D-84/D-97).
 * `scope=all` liefert den signierten Bericht oder — falls keiner vorhanden ist —
 * den jetzt berechneten Bericht aus denselben Quellen wie die PDF-Endpunkte,
 * zusammen mit allen Belegen des Zeitraums als ZIP.
 *
 * Alle Abfragen sind brand-scoped; es gibt keinen QES-/Trust-Chain-Verspruch
 * und keine neue Abhängigkeit.
 */
final class EaExportController extends Controller
{
    public function __construct(
        private readonly EaPdfService $pdf,
        private readonly EaMonthCompletenessService $completeness,
        private readonly EaMonthlyReportService $monthlyReport,
        private readonly EaYearStatementService $yearStatement,
        private readonly EaMonthLockService $monthLock,
        private readonly BoundFileEncryption $encryption,
    ) {}

    public function month(Request $request): JsonResponse|StreamedResponse
    {
        return $this->export($request, true);
    }

    public function year(Request $request): JsonResponse|StreamedResponse
    {
        return $this->export($request, false);
    }

    private function export(Request $request, bool $monthScope): JsonResponse|StreamedResponse
    {
        $data = $this->validated($request, $monthScope);
        $year = (int) $data['year'];
        $month = $monthScope ? (int) $data['month'] : null;
        $scope = (string) $data['scope'];
        $reportName = $this->reportFilename($year, $month);
        $signedReport = $this->signedReport($year, $month);
        $signedBytes = $signedReport === null
            ? null
            : $this->readBytes($signedReport, (string) $signedReport->signed_storage_path);

        if ($scope === 'signed') {
            if ($signedBytes === null) {
                return $this->missingSignedPdf($year, $month);
            }

            return response()->streamDownload(
                static function () use ($signedBytes): void {
                    echo $signedBytes;
                },
                $reportName,
                ['Content-Type' => 'application/pdf'],
            );
        }

        if ($signedBytes === null) {
            if ($monthScope) {
                $missing = $this->completeness->missingReceipts($year, (int) $month);
                if ($missing !== []) {
                    return $this->incompleteMonth($year, (int) $month, $missing);
                }

                $signedBytes = $this->pdf->monthly($this->monthlyReport->statement($year, (int) $month));
            } else {
                $signedBytes = $this->pdf->annual($year, $this->yearStatement->build($year));
            }
        }

        $usedNames = [$reportName => 1];
        $files = [[$reportName, $signedBytes]];

        $documents = EaDocument::forCurrentBrand()
            ->where('year', $year)
            ->when($monthScope, static fn ($query) => $query->where('month', $month))
            ->orderBy('id')
            ->get();

        foreach ($documents as $document) {
            $original = $this->readBytes($document, (string) $document->storage_path);
            if ($original !== null) {
                $files[] = [$this->uniqueName($this->receiptPath($document), $usedNames), $original];
            }

            if ($document->signed_storage_path !== null) {
                $signed = $this->readBytes($document, (string) $document->signed_storage_path);
                if ($signed !== null) {
                    $files[] = [$this->uniqueName($this->signedReceiptPath($document), $usedNames), $signed];
                }
            }
        }

        $downloadName = $monthScope
            ? sprintf('EA-Monat-%d-%02d.zip', $year, $month)
            : sprintf('EA-Jahr-%d.zip', $year);

        return response()->streamDownload(
            static function () use ($files): void {
                $zip = new ZipStream(sendHttpHeaders: false);
                foreach ($files as [$name, $bytes]) {
                    $zip->addFile($name, $bytes);
                }
                $zip->finish();
            },
            $downloadName,
            ['Content-Type' => 'application/zip'],
        );
    }

    /**
     * Die gespeicherte signierte Fassung des Berichts: für den Monat dieselbe
     * Erkennung wie bei der Monats-Sperre, für das Jahr die Jahresbericht-Zeile
     * ohne Monat. Nur `signed_storage_path` zählt, nie `ea_signatures`.
     */
    private function signedReport(int $year, ?int $month): ?EaDocument
    {
        if ($month !== null) {
            return $this->monthLock->signedMonthlyPdf($year, $month);
        }

        return EaDocument::forCurrentBrand()
            ->where('year', $year)
            ->whereNull('month')
            ->where('original_name', sprintf('Jahresbericht-%d.pdf', $year))
            ->whereNotNull('signed_storage_path')
            ->orderByDesc('id')
            ->first();
    }

    /** Entschlüsselt wie `downloadSigned()`; ein Kontextbruch ist kein Inhalt. */
    private function readBytes(EaDocument $document, string $path): ?string
    {
        if ($path === '' || ! Storage::disk('local')->exists($path)) {
            return null;
        }

        try {
            return $this->encryption->read($path, BrandRegistry::currentId(), (string) $document->id);
        } catch (DocumentContextMismatchException) {
            return null;
        }
    }

    /** @param array<string, mixed> $rules */
    private function validated(Request $request, bool $monthScope): array
    {
        $rules = [
            'year' => ['required', 'integer', ...$this->yearRule()],
            'scope' => 'required|string|in:signed,all',
        ];
        if ($monthScope) {
            $rules['month'] = 'required|integer|min:1|max:12';
        }

        try {
            return Validator::make($request->all(), $rules, [
                'year.required' => 'Das Buchungsjahr ist erforderlich.',
                'year.integer' => 'Das Buchungsjahr muss eine ganze Zahl sein.',
                'month.required' => 'Der Monat ist erforderlich.',
                'month.integer' => 'Der Monat muss eine ganze Zahl sein.',
                'month.min' => 'Der Monat muss zwischen 1 und 12 liegen.',
                'month.max' => 'Der Monat muss zwischen 1 und 12 liegen.',
                'scope.required' => 'Der Export-Umfang ist erforderlich.',
                'scope.string' => 'Der Export-Umfang ist ungültig.',
                'scope.in' => 'Der Export-Umfang muss "signed" oder "all" sein.',
            ])->validate();
        } catch (ValidationException $exception) {
            throw new HttpResponseException(response()->json([
                'message' => 'Die Angaben für den EA-Export sind ungültig.',
                'errors' => $exception->errors(),
            ], 422));
        }
    }

    /** @return array<int, mixed> */
    private function yearRule(): array
    {
        return [function (string $attribute, mixed $value, Closure $fail): void {
            try {
                EaYear::assertBookable((int) $value);
            } catch (InvalidArgumentException $exception) {
                $fail($exception->getMessage());
            }
        }];
    }

    private function missingSignedPdf(int $year, ?int $month): JsonResponse
    {
        $label = $month === null
            ? sprintf('das Jahr %d', $year)
            : sprintf('%02d/%d', $month, $year);
        $report = $month === null ? 'Jahresbericht' : 'Monatsbericht';

        return response()->json([
            'message' => sprintf(
                'Für %s liegt noch keine signierte PDF vor. Bitte zuerst den %s signieren und hochladen.',
                $label,
                $report,
            ),
            'error' => sprintf('Keine signierte Fassung des %s für %s.', $report, $label),
            'reason' => 'missing_signed_pdf',
        ], 409);
    }

    /**
     * Dieselbe deutsche 422 wie `GET /ea/pdf/month`: der Bericht entsteht nicht
     * mit unvollständiger Beleglage, auch nicht im Sammel-ZIP.
     *
     * @param  list<string>  $missing
     */
    private function incompleteMonth(int $year, int $month, array $missing): JsonResponse
    {
        $count = count($missing);

        return response()->json([
            'message' => sprintf(
                'Der Monat %02d/%d ist unvollständig: %d Beleg(e) fehlen. Bitte ergänze die fehlenden Belege — auch eine selbst erstellte interne Ausgabe zählt — vor dem Monatsbericht.',
                $month,
                $year,
                $count,
            ),
            'error' => sprintf('Unvollständige Beleglage: %d Beleg(e) ohne Dokument.', $count),
            'missing_receipts' => $missing,
            'count' => $count,
        ], 422);
    }

    private function reportFilename(int $year, ?int $month): string
    {
        return $month === null
            ? sprintf('Jahresbericht-%d.pdf', $year)
            : sprintf('Monatsbericht-%d-%02d.pdf', $year, $month);
    }

    /** Belege liegen unter `Belege/<Belegnummer>-<Originalname>`. */
    private function receiptPath(EaDocument $document): string
    {
        $receipt = trim((string) $document->receipt_no);
        $receipt = $receipt === '' ? 'ohne-belegnummer' : $this->safeSegment($receipt);

        return 'Belege/'.$receipt.'-'.$this->safeSegment((string) $document->original_name);
    }

    private function signedReceiptPath(EaDocument $document): string
    {
        $path = $this->receiptPath($document);

        return str_ends_with($path, '.pdf')
            ? substr($path, 0, -4).'-signiert.pdf'
            : $path.'-signiert';
    }

    /** Pfadsegmente dürfen weder Verzeichnisse noch Kontrollzeichen enthalten. */
    private function safeSegment(string $value): string
    {
        $value = trim(str_replace(['/', '\\', "\0"], '_', $value));

        return $value === '' ? 'beleg' : $value;
    }

    /**
     * ZIP-Einträge müssen eindeutig sein: gleiche Belegnummer und gleicher
     * Originalname dürfen nicht denselben Eintrag überschreiben.
     *
     * @param  array<string, int>  $used
     */
    private function uniqueName(string $name, array &$used): string
    {
        $count = $used[$name] ?? 0;
        $used[$name] = $count + 1;

        if ($count === 0) {
            return $name;
        }

        $suffix = '-'.($count + 1);
        $extension = pathinfo($name, PATHINFO_EXTENSION);

        if ($extension === '') {
            return $name.$suffix;
        }

        return substr($name, 0, -strlen($extension) - 1).$suffix.'.'.$extension;
    }
}
