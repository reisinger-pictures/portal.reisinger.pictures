<?php

declare(strict_types=1);

namespace App\Http\Controllers\Ea;

use App\Ea\Domain\MonthStatement;
use App\Ea\Reference\EaYear;
use App\Http\Controllers\Controller;
use App\Models\EaAsset;
use App\Models\EaEntry;
use App\Models\EaHour;
use App\Models\EaMonthlyReport;
use App\Models\EaSignature;
use App\Models\EaWarehouseEntry;
use App\Services\Ea\EaAusfuellhilfeService;
use App\Services\Ea\EaMonthCompletenessService;
use App\Services\Ea\EaPdfService;
use App\Services\Ea\EaReceiptDirectoryService;
use App\Services\Ea\EaYearStatementService;
use App\Services\SettingResolver;
use Closure;
use Illuminate\Http\Exceptions\HttpResponseException;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Response;
use Illuminate\Support\Facades\Validator;
use Illuminate\Validation\ValidationException;
use InvalidArgumentException;

/**
 * EAR · PDF-Ausgaben (Monatsbericht, Jahresbericht, Interne Ausgabe, Anlagenverzeichnis,
 * Nutzungseinlagen).
 *
 * Alle Abfragen laufen über die brand-scoped Scopes; ein fremder Datensatz
 * erscheint nie im PDF. Der Controller liefert ausschließlich PDF-Bytes mit
 * `application/pdf` — die Formatierung der Cent in Euro liegt im Dienst.
 */
class EaPdfController extends Controller
{
    public function __construct(
        private readonly EaPdfService $pdf,
        private readonly EaMonthCompletenessService $completeness,
        private readonly SettingResolver $settings,
        private readonly EaReceiptDirectoryService $receiptDirectory,
        private readonly EaYearStatementService $yearStatement,
    ) {}

    public function monthly(Request $request): Response|JsonResponse
    {
        $data = $this->validatePdfRequest($request, [
            'year' => ['required', 'integer', ...$this->yearRule()],
            'month' => 'required|integer|min:1|max:12',
        ]);

        $year = (int) $data['year'];
        $month = (int) $data['month'];

        // Portal #91: der Monatsbericht entsteht nur mit vollständiger Beleglage.
        $missing = $this->completeness->missingReceipts($year, $month);

        if ($missing !== []) {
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

        $entries = EaEntry::forCurrentBrand()->where('year', $year)->where('month', $month)->get();
        $warehouse = EaWarehouseEntry::forCurrentBrand()->where('year', $year)->where('month', $month)->get();
        $hours = EaHour::forCurrentBrand()->where('year', $year)->where('month', $month)->get();
        $report = EaMonthlyReport::forCurrentBrand()->where('year', $year)->where('month', $month)->first();
        $signature = EaSignature::forCurrentBrand()->where('year', $year)->where('month', $month)->first();

        $statement = MonthStatement::build(
            $year,
            $month,
            $entries->map(static function (EaEntry $entry): array {
                $row = $entry->toArray();
                $row['kind'] = $entry->direction;

                return $row;
            })->all(),
            $warehouse->toArray(),
            $hours->toArray(),
            [
                'report_status' => $report?->status,
                'closed_at' => $report?->closed_at?->toIso8601String(),
                'signature_status' => $signature?->status,
                'signature_provider' => $signature?->provider,
                // D-117: dieselbe Prüfquelle wie die Monatsansicht.
                'sv_mode' => (string) ($this->settings->get('ea_sv_mode', 'gsvg') ?? 'gsvg'),
            ],
        );

        // #269: nur die PDF-Vorlage bekommt das Belegverzeichnis; der
        // JSON-Vertrag von MonthStatement bleibt unverändert.
        $statement['receipt_documents'] = $this->receiptDirectory->forMonth($year, $month);

        return $this->response(
            $this->pdf->monthly($statement),
            sprintf('Monatsbericht-%d-%02d.pdf', $year, $month),
            'attachment',
        );
    }

    /** #270: Jahresbericht als Download, ohne Dokumentzeile und ohne Signatur. */
    public function annual(Request $request): Response
    {
        $data = $this->validatePdfRequest($request, [
            'year' => ['required', 'integer', ...$this->yearRule()],
        ]);

        $year = (int) $data['year'];

        return $this->response(
            $this->pdf->annual($year, $this->yearStatement->build($year)),
            'Jahresbericht-'.$year.'.pdf',
            'attachment',
        );
    }

    /**
     * D-131: eigener Endpunkt für den Beleg der Nutzungseinlage (Art A). Er
     * rendert denselben Beleg wie die interne Ausgabe — nur Pfad und Name des
     * Vertrags sind eindeutig. Der historische Download-Name bleibt erhalten.
     */
    public function nutzungseinlageBeleg(Request $request): Response
    {
        $data = $this->validatePdfRequest($request, [
            'year' => ['required', 'integer', ...$this->yearRule()],
            'month' => 'required|integer|min:1|max:12',
            'description' => 'required|string|max:255',
            'amount_cents' => 'required|integer|min:0',
        ]);

        $year = (int) $data['year'];
        $month = (int) $data['month'];

        return $this->response(
            $this->pdf->nutzungseinlageBeleg($year, $month, (string) $data['description'], (int) $data['amount_cents']),
            // Historischer Download-Name (D-131), unverändert für Bestandsbelege.
            sprintf('Eigenbeleg-%d-%02d.pdf', $year, $month),
        );
    }

    public function interneAusgabe(Request $request): Response
    {
        $data = $this->validatePdfRequest($request, [
            'year' => ['required', 'integer', ...$this->yearRule()],
            'month' => 'required|integer|min:1|max:12',
            'description' => 'required|string|max:255',
            'amount_cents' => 'required|integer|min:0',
        ]);

        $year = (int) $data['year'];
        $month = (int) $data['month'];

        return $this->response(
            $this->pdf->interneAusgabe($year, $month, (string) $data['description'], (int) $data['amount_cents']),
            // Historischer Download-Name (D-131), unverändert für Bestandsbelege.
            sprintf('Eigenbeleg-%d-%02d.pdf', $year, $month),
        );
    }

    /**
     * D-85/D-131: zwei getrennte Verzeichnisse. Der Scope ist Pflicht; ein
     * Gut erscheint genau in dem Verzeichnis, das `resolvedScope()` ergibt —
     * auch Altzeilen ohne gespeicherten Scope und 50-%-Güter mit gespeicherter
     * Wahl. Die Brand-Isolation bleibt vor dem Filtern wirksam.
     */
    public function assets(Request $request): Response
    {
        $data = $this->validatePdfRequest($request, [
            'year' => ['required', 'integer', ...$this->yearRule()],
            'scope' => 'required|in:business,nutzungseinlage',
        ]);

        $year = (int) $data['year'];
        $scope = (string) $data['scope'];
        $assets = EaAsset::forCurrentBrand()->with('years')->orderBy('name')->get()
            ->filter(static fn (EaAsset $asset): bool => $asset->resolvedScope() === $scope);

        $rows = $assets->map(static function (EaAsset $asset): array {
            $row = $asset->toArray();
            $row['years'] = $asset->years->map(static fn ($year): array => $year->toArray())->values()->all();

            return $row;
        })->all();

        return $scope === 'business'
            ? $this->response($this->pdf->assets($year, $rows), 'Anlagenverzeichnis-'.$year.'.pdf')
            : $this->response($this->pdf->nutzungseinlagen($year, $rows), 'Nutzungseinlagen-'.$year.'.pdf');
    }

    public function ausfuellhilfe(Request $request, EaAusfuellhilfeService $service): Response
    {
        $data = $this->validatePdfRequest($request, [
            'year' => ['required', 'integer', ...$this->yearRule()],
            'e39_cents' => 'nullable|integer|min:0',
            'e40_cents' => 'nullable|integer|min:0',
            'arbeitszimmer_cents' => 'nullable|integer|min:0',
            'employment_income_cents' => 'nullable|integer|min:0',
            'rental_income_cents' => 'nullable|integer|min:0',
            'rental_forecast_cents' => 'nullable|integer|min:0',
            'prepayment_cents' => 'nullable|integer|min:0',
            'wage_tax_cents' => 'nullable|integer|min:0',
        ]);

        $year = (int) $data['year'];
        unset($data['year']);

        return $this->response(
            $this->pdf->ausfuellhilfe($service->build($year, $data)),
            'Ausfuellhilfe-'.$year.'.pdf',
        );
    }

    /**
     * #272: `$request->validate()` lässt Laravel bei fehlendem
     * `Accept: application/json` eine ValidationException in eine 302 zum SPA
     * umschreiben. apiDownload folgt der Umleitung und speichert die HTML-
     * Antwort als PDF. Die PDF-Endpunkte bauen daher ihre 422 selbst — ohne
     * Rücksicht auf den Accept-Header des Clients.
     *
     * @param  array<string, mixed>  $rules
     * @return array<string, mixed>
     */
    private function validatePdfRequest(Request $request, array $rules): array
    {
        try {
            return Validator::make($request->all(), $rules)->validate();
        } catch (ValidationException $exception) {
            throw new HttpResponseException(response()->json([
                'message' => 'Die Angaben für den PDF-Ausdruck sind ungültig.',
                'errors' => $exception->errors(),
            ], 422));
        }
    }

    private function response(string $bytes, string $filename, string $disposition = 'inline'): Response
    {
        return response($bytes, 200, [
            'Content-Type' => 'application/pdf',
            'Content-Disposition' => $disposition.'; filename="'.$filename.'"',
        ]);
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
}
