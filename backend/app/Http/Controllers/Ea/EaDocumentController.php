<?php

declare(strict_types=1);

namespace App\Http\Controllers\Ea;

use App\Ea\Reference\EaYear;
use App\Exceptions\DocumentContextMismatchException;
use App\Http\Controllers\Controller;
use App\Models\EaAsset;
use App\Models\EaAssetDocument;
use App\Models\EaAuditLog;
use App\Models\EaDocument;
use App\Models\EaEntry;
use App\Models\EaMonthlyReport;
use App\Services\Ea\EaClosingPreparationService;
use App\Services\Ea\EaCorrectionAuditService;
use App\Services\Ea\EaDocumentIntakeService;
use App\Services\Ea\EaDocumentOcrService;
use App\Services\Ea\EaDocumentPositionService;
use App\Services\Ea\EaMonthCloseResult;
use App\Services\Ea\EaMonthCloseService;
use App\Services\Ea\EaMonthCompletenessService;
use App\Services\Ea\EaMonthDirtyService;
use App\Services\Ea\EaMonthLockService;
use App\Services\Ea\EaMonthlyReportService;
use App\Services\Ea\EaPdfFingerprintService;
use App\Services\Ea\EaPdfService;
use App\Services\Ea\EaPdfSignatureService;
use App\Services\Ea\EaPdfTextService;
use App\Services\Ea\EaYearStatementService;
use App\Support\BoundFileEncryption;
use App\Support\BrandRegistry;
use Carbon\CarbonInterface;
use Closure;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Facades\Validator;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;
use InvalidArgumentException;
use Symfony\Component\HttpFoundation\StreamedResponse;
use Throwable;

/**
 * EA Rechnung · Belege (Portal #27).
 *
 * Dateien liegen ausschließlich verschlüsselt auf dem privaten `local`-Disk
 * unter `ea/{brand}/{documentId}/{sha256}.{ext}`. Der Pfad trägt die
 * Dokument-ID, damit auch gleiche Bytes zweier Uploads getrennte Chiffre-
 * Slots belegen (D-123). Die Verschlüsselung läuft über
 * {@see BoundFileEncryption}: Context sind Brand und die eigene Dokument-ID,
 * der Download gibt nur nach erfolgreicher Prüfung Klartext zurück. Die
 * JSON-Antwort enthält nur Metadaten — niemals den `storage_path` des
 * Ursprungsbelegs oder eine öffentliche URL. Der Download ist authentifiziert und brand-scoped; eine
 * fremde ID ist ein 404.
 *
 * Die Berichtigungs-PDFs werden unsigned erzeugt, extern signiert und mit
 * einer Inhaltsbindung wieder eingeliefert. Zusätzlich prüft der Upload eine
 * vorhandene CMS-/PAdES-Signatur über diese Bytes (D-84, PHP-Bibliothek). Das
 * ist weiterhin keine qualifizierte elektronische Signatur: keine Trust-,
 * Ketten- oder Revocation-Prüfung und kein `pdfsig` im Deployment-Image.
 *
 * Issue #311: der monatliche Regelfall läuft über `storeSignedMonthly()` ohne
 * Marker und ohne gespeicherten unsigned Beleg. Dort bindet der Vergleich des
 * extrahierten Textes die hochgeladene PDF an den aktuellen Monatsbericht;
 * eine inhaltlich identische, extern signierte PDF ist zulässig (kein
 * Ursprungsnachweis). Der alte Dokumentpfad bleibt für alle anderen
 * Dokumentarten unverändert.
 */
class EaDocumentController extends Controller
{
    /** Feste, serverseitige Endungen — nie aus dem Dateinamen übernommen. */
    private const EXTENSIONS = [
        'application/pdf' => 'pdf',
        'image/png' => 'png',
        'image/jpeg' => 'jpeg',
    ];

    /** @var list<string> */
    private const CORRECTION_KINDS = ['monthly', 'interne_ausgabe', 'assets', 'annual', 'berichtigung'];

    private const SIGNED_MAX_KILOBYTES = 10240;

    /** #398/#442: ein ausgeschiedenes Gut erhält keine (weiteren) Belege — auch per API. */
    private const DISPOSED_ASSET_MESSAGE = 'Dieses Gut ist ausgeschieden; der Beleg wurde nicht hochgeladen.';

    /** @var array<string, string> */
    private const FILE_MESSAGES = [
        'file.required' => 'Bitte laden Sie eine PDF-, PNG- oder JPEG-Datei hoch.',
        'file.file' => 'Bitte laden Sie eine PDF-, PNG- oder JPEG-Datei hoch.',
        'file.mimes' => 'Bitte laden Sie eine PDF-, PNG- oder JPEG-Datei hoch.',
        'file.max' => 'Die Datei darf maximal 10 MB groß sein.',
        'asset_id.integer' => 'Das Gut muss eine ganze Zahl sein.',
        'asset_id.min' => 'Das ausgewählte Gut wurde nicht gefunden.',
        'asset_id.exists' => 'Das ausgewählte Gut wurde nicht gefunden.',
    ];

    public function __construct(
        private readonly BoundFileEncryption $encryption,
        private readonly EaPdfService $pdf,
        private readonly EaPdfFingerprintService $fingerprints,
        private readonly EaPdfSignatureService $signatures,
        private readonly EaDocumentPositionService $positions,
        private readonly EaMonthCompletenessService $completeness,
        private readonly EaDocumentOcrService $documentOcr,
        private readonly EaYearStatementService $yearStatement,
        private readonly EaMonthlyReportService $monthlyReport,
        private readonly EaPdfTextService $pdfText,
        private readonly EaMonthCloseService $monthClose,
        private readonly EaDocumentIntakeService $intake,
        private readonly EaCorrectionAuditService $correctionAudit = new EaCorrectionAuditService,
        private readonly EaMonthLockService $monthLock = new EaMonthLockService,
        private readonly EaMonthDirtyService $dirty = new EaMonthDirtyService,
        private readonly EaClosingPreparationService $closingPreparation = new EaClosingPreparationService,
    ) {}

    public function index(Request $request): JsonResponse
    {
        $data = $request->validate([
            'year' => $this->yearRule(),
            'month' => 'nullable|integer|min:1|max:12',
        ]);

        $query = EaDocument::forCurrentBrand();

        if (isset($data['year'])) {
            $query->where('year', (int) $data['year']);
        }

        if (isset($data['month'])) {
            $query->where('month', (int) $data['month']);
        }

        // #183: die gespeicherte Analyse kommt mit, damit Hinweise und Fehler
        // nach einem Reload sichtbar bleiben (kein zweiter Request).
        $documents = $query->with('ocrAnalysis')
            ->orderByDesc('year')
            ->orderByDesc('month')
            ->orderByDesc('id')
            ->get();

        // Lesende Zuordnung über die Belegnummer: es gibt keine eigene
        // Fremdschlüsselspalte in `ea_entries`, daher bleibt dies eine
        // read-only Look-up ohne Migration. Fremde Brands fallen durch den
        // brand-scoped Query heraus.
        $entriesByReceipt = $this->linkedEntriesByReceipt($documents->pluck('receipt_no'));

        return response()->json([
            'documents' => $documents
                // #187: die Liste zeigt nur Badge und Kennzahlen; der erkannte
                // Text gehört zur Detail-/Upload-Antwort.
                ->map(fn (EaDocument $document): array => $this->serialize($document, $entriesByReceipt, false))
                ->values(),
            // #451: additive Bereitschaft je Monat desselben Jahres, damit das
            // Panel den Berichtigung-Knopf an dieselben Voraussetzungen binden
            // kann, die `createCorrection` beim Schreiben ablehnt.
            'berichtigung_readiness' => $this->berichtigungReadiness(
                isset($data['year']) ? (int) $data['year'] : null,
            ),
        ]);
    }

    /**
     * #451: Berichtigungs-Voraussetzungen je Monat — dieselben Bedingungen wie
     * der `berichtigung`-Zweig von `createCorrection`: eine signierte
     * Monats-PDF für den Monat und Änderungen an Buchungen seit dem letzten
     * wirksamen Nachweis. Nur Monate mit signierter Fassung lösen die
     * Audit-Prüfung aus.
     *
     * Kosten je Request: eine jahresweite Abfrage der signierten Monats-
     * fassungen (`signedMonthlyPdfsForYear`, statt zwölf Einzelabfragen)
     * plus je signiertem Monat eine Existenzprüfung auf dem Auditlog
     * (`hasChangesAfterSignature`, lazy und abbrechend statt aller
     * Zeilen). Single-Tenant-Adminpfad, also ≤ 12 solcher Prüfungen.
     *
     * @return list<array{month: int, signed_pdf: bool, has_changes: bool, allowed: bool}>
     */
    private function berichtigungReadiness(?int $year): array
    {
        if ($year === null) {
            return [];
        }

        $signedByMonth = $this->monthLock->signedMonthlyPdfsForYear($year);

        $readiness = [];

        for ($month = 1; $month <= 12; $month++) {
            $prerequisite = $this->berichtigungPrerequisite(
                $year,
                $month,
                false,
                $signedByMonth[$month] ?? null,
                true,
            );

            $readiness[] = [
                'month' => $month,
                'signed_pdf' => $prerequisite['signed_pdf'],
                'has_changes' => $prerequisite['has_changes'],
                'allowed' => $prerequisite['allowed'],
            ];
        }

        return $readiness;
    }

    /**
     * Die eine Berichtigungs-Voraussetzung je Monat, von der
     * Lesebereitschaft und Schreibpfad gleichermaßen abhängen: signierte
     * Monats-PDF, letzter wirksamer Nachweis und Änderungen seitdem. Die
     * Änderungsliste wird nur für den Schreibpfad (`$loadChanges`)
     * geladen; sonst zählt die Existenzprüfung.
     *
     * @return array{report: ?EaDocument, signed_pdf: bool, effective_proof: ?CarbonInterface, has_changes: bool, allowed: bool, changes: list<array<string, mixed>>}
     */
    private function berichtigungPrerequisite(
        int $year,
        int $month,
        bool $loadChanges = false,
        ?EaDocument $report = null,
        bool $reportResolved = false,
    ): array {
        if (! $reportResolved) {
            $report = $this->monthLock->signedMonthlyPdf($year, $month);
        }

        if ($report === null || $report->signed_at === null) {
            return [
                'report' => $report,
                'signed_pdf' => false,
                'effective_proof' => null,
                'has_changes' => false,
                'allowed' => false,
                'changes' => [],
            ];
        }

        // D-136: die Grenze ist der letzte wirksame Nachweis, nicht
        // zwingend die erste signierte Monats-PDF.
        $proofAt = $this->dirty->resolveEffectiveProofAt($year, $month) ?? $report->signed_at;
        // Schreibpfad: die geladene Liste selbst ist die Leere-Prüfung
        // (wie bisher, ein Fetch). Lesepfad: nur die Existenzprüfung.
        $changes = $loadChanges
            ? $this->correctionAudit->changesAfterSignature($year, $month, $proofAt)
            : [];
        $hasChanges = $loadChanges
            ? $changes !== []
            : $this->correctionAudit->hasChangesAfterSignature($year, $month, $proofAt);

        return [
            'report' => $report,
            'signed_pdf' => true,
            'effective_proof' => $proofAt,
            'has_changes' => $hasChanges,
            'allowed' => $hasChanges,
            'changes' => $changes,
        ];
    }

    public function store(Request $request): JsonResponse
    {
        $stored = $this->persistDocument($request);

        if ($stored instanceof JsonResponse) {
            return $stored;
        }

        $payload = ['document' => $this->serialize($stored['document'], [])];

        if ($stored['attachment'] !== null) {
            $payload['attached'] = true;
            $payload['already_linked'] = $stored['attachment']['already_linked'];
        }

        return response()->json($payload, 201);
    }

    /**
     * Portal #183: Beleg anlegen **und** im selben Request prüfen.
     *
     * Dieselbe Validierung und derselbe idempotente Speicherpfad wie `store()`;
     * zusätzlich dürfen die Erwartungswerte des Entwurfs mitkommen. Ein
     * OCR-Fehler ist kein Upload-Fehler: der Beleg bleibt gespeichert und die
     * Analyse trägt den typisierten Grund. Es wird nichts gebucht.
     */
    public function storeWithOcr(Request $request): JsonResponse
    {
        $expectations = $this->validateExpectations($request);
        $stored = $this->persistDocument($request);

        if ($stored instanceof JsonResponse) {
            return $stored;
        }

        $analysis = $this->documentOcr->analyse(
            $stored['document'],
            $expectations['expected_amount_cents'] ?? null,
            $expectations['expected_date'] ?? null,
            $expectations['draft_kind'] ?? null,
        );

        $payload = [
            'document' => $this->serialize($stored['document']->fresh('ocrAnalysis'), []),
            'ocr' => $this->documentOcr->serialize($analysis),
        ];

        if ($stored['attachment'] !== null) {
            $payload['attached'] = true;
            $payload['already_linked'] = $stored['attachment']['already_linked'];
        }

        return response()->json($payload, 201);
    }

    /**
     * Legt den Beleg an. Ein Fehlerfall ist die fertige JSON-Antwort (422),
     * kein halber Datensatz. Der SHA-256 wird gespeichert, aber nicht
     * ausgewertet: jeder Upload erzeugt ein eigenes Dokument (D-123).
     *
     * Owner-Entscheidung 2026-12-10 (Ausnahme von D-106/D-120): Ein Beleg,
     * der mit einem Gut erstellt und über `asset_id` an dieses Gut gebunden
     * wird, trägt beim Upload noch **keine** System-Belegnummer. `month`
     * bleibt Pflicht, `receipt_no` wird dann optional und bei Fehlen/Leerheit
     * als `null` gespeichert — die Nummer folgt erst in der
     * Abschlussvorbereitung des Buchungsjahrs der Nummer des Guts
     * (`EaClosingPreparationService::prepareAng()`); eine Lieferanten- oder
     * Dateinummer wird dafür nie erfunden. Eine mitgeschickte `receipt_no`
     * bleibt unverändert (getrimmt) bestehen. Ohne `asset_id` gilt
     * D-106/D-120 unverändert: `month` und `receipt_no` sind beide Pflicht.
     * Ein unbekanntes oder fremdes `asset_id` ist eine deutsche 422
     * (`{message,error,errors}`) — kein 404, kein halber Datensatz.
     *
     * @return array{document: EaDocument, attachment: array{attached: bool, already_linked: bool}|null}|JsonResponse
     */
    private function persistDocument(Request $request): array|JsonResponse
    {
        try {
            $data = $request->validate([
                'file' => 'bail|required|file|mimes:pdf,png,jpeg|max:10240',
                'year' => $this->yearRule(),
                'month' => 'nullable|integer|min:1|max:12',
                'receipt_no' => 'nullable|string|max:64',
                'asset_id' => [
                    'nullable', 'integer', 'min:1',
                    Rule::exists('ea_assets', 'id')->where('brand', BrandRegistry::currentId()),
                ],
            ], self::FILE_MESSAGES);
        } catch (ValidationException $exception) {
            if (isset($exception->errors()['asset_id'])) {
                return response()->json([
                    'message' => 'Das ausgewählte Gut wurde nicht gefunden.',
                    'error' => 'Das mitgeschickte Gut gehört nicht zu diesem Bestand oder existiert nicht.',
                    'errors' => $exception->errors(),
                ], 422);
            }

            throw $exception;
        }

        $assetId = isset($data['asset_id']) ? (int) $data['asset_id'] : null;
        $assetBound = $assetId !== null;

        // #442: ein asset-gebundener Upload an ein ausgeschiedenes Gut wird
        // vor jeder Persistenz (Beleg, Pivot, Datei) mit 422 abgewiesen —
        // dieselbe deutsche Meldung wie die UI-Sperre (#398). Ohne `asset_id`
        // bleibt der Pfad unverändert; das Lösen einer Verknüpfung ist davon
        // unberührt. Die Validierung oben ist brand-scoped, also kein 404-Orakel.
        if ($assetBound) {
            $boundAsset = EaAsset::forCurrentBrand()->findOrFail($assetId);

            if ($boundAsset->disposed_on !== null || $boundAsset->status === 'disposed') {
                return response()->json([
                    'message' => self::DISPOSED_ASSET_MESSAGE,
                    'error' => self::DISPOSED_ASSET_MESSAGE,
                ], 422);
            }
        }

        // #130/D-104: keinen Beleg ohne Zuordnung. Monat und Belegnummer sind
        // Pflicht (getrimmt nicht leer); ohne sie wäre der Beleg weder einer
        // Buchung noch einem Monat zuzuordnen. Die Antwort ist bewusst
        // {message,error} und der Upload selbst bleibt unverändert — die OCR
        // läuft je nach Endpunkt direkt mit oder später über die erneute Prüfung.
        // Ausnahme (s. o.): mit `asset_id` ist nur der Monat Pflicht.
        $receiptNo = is_string($data['receipt_no'] ?? null) ? trim($data['receipt_no']) : '';
        $missing = [];

        if (! isset($data['month'])) {
            $missing[] = 'month';
        }

        if (! $assetBound && $receiptNo === '') {
            $missing[] = 'receipt_no';
        }

        if ($missing !== []) {
            return response()->json([
                'message' => $assetBound
                    ? 'Der Beleg braucht eine Zuordnung: Der Monat ist erforderlich.'
                    : 'Der Beleg braucht eine Zuordnung: Monat und Belegnummer sind erforderlich.',
                'error' => $assetBound
                    ? 'Ohne Monat kann der Beleg keiner Buchung zugeordnet werden.'
                    : 'Ohne Monat und Belegnummer kann der Beleg keiner Buchung zugeordnet werden.',
                'missing' => $missing,
            ], 422);
        }

        $file = $request->file('file');

        // #398/Q9: ein asset-gebundener Upload wird vor dem Persistieren
        // eingestuft; markierte Einnahmen, signierte Portal-Dokumente und
        // Marker-Fehler landen nie am Gut. Ohne `asset_id` bleibt der Pfad
        // unverändert. `classify()` liest die Datei nur — das `getContent()`
        // unten liest dieselbe Upload-Datei danach unverändert erneut.
        if ($assetBound && $file instanceof UploadedFile) {
            $rejection = $this->assetBoundIntakeRejection($file);

            if ($rejection !== null) {
                return $rejection;
            }
        }

        $content = $file->getContent();
        $sha256 = hash('sha256', $content);
        $brand = BrandRegistry::currentId();

        $extension = self::EXTENSIONS[$file->getMimeType()] ?? null;

        if ($extension === null) {
            abort(422, 'Nicht unterstützter Dateityp.');
        }

        // D-123: Jeder Upload ist ein eigenes Dokument. Identische Bytes und
        // abweichende Metadaten sind kein Konflikt — es gibt weder einen
        // SHA-Lookup noch eine Wiederverwendung oder Umwidmung.
        $document = $this->storeDocument([
            'year' => (int) ($data['year'] ?? EaYear::currentOrLast()),
            'month' => (int) $data['month'],
            // Asset-gebunden ohne Nummer: `null` bis zur Abschlussvorbereitung.
            'receipt_no' => $receiptNo === '' ? null : $receiptNo,
            'original_name' => $file->getClientOriginalName(),
            'mime_type' => $file->getMimeType(),
            'sha256' => $sha256,
            'status' => 'uploaded',
        ], $content, $brand, $extension);

        $this->audit('uploaded', $document);

        $attachment = null;

        if ($assetBound) {
            // Die Validierung oben ist brand-scoped; das Gut existiert hier.
            // Pivot + Audit wie `EaAssetController::attachDocument()` — erst
            // nach dem Speichern der Datei, nie bei einem Validierungsfehler.
            $asset = EaAsset::forCurrentBrand()->findOrFail($assetId);
            $pivot = EaAssetDocument::firstOrCreate([
                'brand' => $asset->brand,
                'ea_asset_id' => $asset->id,
                'ea_document_id' => $document->id,
            ]);

            if ($pivot->wasRecentlyCreated) {
                EaAuditLog::create([
                    'brand' => BrandRegistry::currentId(),
                    'user_id' => auth('api')->id(),
                    'action' => 'document_attached',
                    'subject_type' => 'ea_asset',
                    'subject_id' => $asset->id,
                    'payload' => [
                        'cost_cents' => $asset->cost_cents,
                        'method' => $asset->method,
                        'business_share' => $asset->business_share,
                        'document_id' => $document->id,
                    ],
                ]);
            }

            $attachment = [
                'attached' => true,
                'already_linked' => ! $pivot->wasRecentlyCreated,
            ];
        }

        return ['document' => $document, 'attachment' => $attachment];
    }

    /**
     * #398/Q9: Ablehnung für asset-gebundene Uploads, deren Einstufung eine
     * markierte Einnahme, ein signiertes Portal-Dokument, eine signierte
     * Monatsbericht-PDF oder eine Vorschau mit Marker-Fehler ist. Die
     * Einstufung ist nebenwirkungsfrei; eine
     * Ablehnung entsteht, bevor Beleg, Pivot oder Datei geschrieben werden.
     */
    private function assetBoundIntakeRejection(UploadedFile $file): ?JsonResponse
    {
        $decision = $this->intake->classify($file);
        $kind = $decision['kind'] ?? null;
        $reasonCode = is_string($decision['reason_code'] ?? null) ? $decision['reason_code'] : null;

        $isMarkerError = $kind === 'preview'
            && $reasonCode !== null
            && in_array($reasonCode, ['marker_modified', 'marker_foreign', 'payload_invalid'], true);

        if ($kind !== 'manual_invoice' && $kind !== 'signed_document' && $kind !== 'signed_monthly' && ! $isMarkerError) {
            return null;
        }

        $error = match (true) {
            $kind === 'manual_invoice' => 'Das ist eine markierte Einnahmen-Rechnung; bitte laden Sie sie außerhalb der Gut-Zuordnung hoch, damit sie als Einnahme gebucht wird.',
            $kind === 'signed_document' => 'Das ist ein signiertes Portal-Dokument; bitte im Belege-Bereich hochladen, damit die Signatur zugeordnet wird.',
            $kind === 'signed_monthly' => 'Das ist eine signierte Monatsbericht-PDF; bitte laden Sie sie im Belege-Bereich hoch, damit sie dem richtigen Monat zugeordnet wird.',
            default => is_string($decision['reason'] ?? null) && $decision['reason'] !== ''
                ? $decision['reason']
                : 'Die Datei enthält einen ungültigen oder fremden Marker.',
        };

        return response()->json([
            'message' => 'Diese Datei kann nicht mit einem Anlagegut verknüpft werden.',
            'error' => $error,
            'reason_code' => $kind === 'preview' ? $reasonCode : $kind,
        ], 422);
    }

    /**
     * Legt die Zeile an und schreibt die Chiffre unter einem Pfad, der die
     * Dokument-ID trägt.
     *
     * Der endgültige Pfad ist erst nach dem Insert bekannt; die Zeile entsteht
     * deshalb mit einem zufälligen Platzhalter, der vor dem Schreiben ersetzt
     * wird. Damit kann auch gleicher Inhalt niemals denselben Chiffre-Slot
     * belegen: der Kontext bindet Brand und Dokument-ID, zwei Dokumente
     * brauchen also zwei Dateien. Schlägt die Verschlüsselung fehl, bleibt
     * keine halb angelegte Zeile zurück.
     *
     * @param  array<string, mixed>  $attributes
     */
    private function storeDocument(array $attributes, string $contents, string $brand, string $extension): EaDocument
    {
        $document = EaDocument::create($attributes + [
            'brand' => $brand,
            'size_bytes' => strlen($contents),
            'storage_path' => sprintf(
                'ea/%s/pending/%s.%s',
                $brand,
                bin2hex(random_bytes(16)),
                $extension,
            ),
        ]);

        $storagePath = sprintf(
            'ea/%s/%d/%s.%s',
            $brand,
            (int) $document->id,
            (string) $document->sha256,
            $extension,
        );
        $document->update(['storage_path' => $storagePath]);

        try {
            $this->encryption->store($storagePath, $contents, $brand, (string) $document->id);
        } catch (Throwable $e) {
            $document->delete();
            throw $e;
        }

        return $document;
    }

    /**
     * Optionale Erwartungswerte für den OCR-Vergleich (#183). Sie sind
     * ausschließlich Prüfgrößen und überschreiben nie den Entwurf.
     *
     * @return array<string, mixed>
     */
    private function validateExpectations(Request $request): array
    {
        $data = $request->validate([
            'expected_amount_cents' => 'nullable|integer',
            'expected_date' => 'nullable|date_format:Y-m-d',
            'draft_kind' => 'nullable|string|max:32',
        ]);

        // `integer` akzeptiert eine numerische Zeichenkette, lässt sie aber als
        // String stehen. Multipart-FormData liefert genau diese Form; ohne die
        // Umwandlung scheitert der strikte ?int-Parameter des OCR-Dienstes mit
        // einem TypeError (HTTP 500 statt der erwarteten Analyse).
        if (($data['expected_amount_cents'] ?? null) !== null) {
            $data['expected_amount_cents'] = (int) $data['expected_amount_cents'];
        }

        return $data;
    }

    /**
     * #183: erneute Prüfung eines bereits hochgeladenen Belegs. Sie schreibt
     * dieselbe Analysezeile fort (idempotent, kein zweiter Beleg, keine zweite
     * Zeile) und ändert weder Buchungen noch Audit-Einträge.
     *
     * Fehlt ein Erwartungswert im Request, gilt der zuletzt gespeicherte —
     * sonst verlöre eine Wiederholung den Vergleich, den sie fortsetzen soll.
     */
    public function ocr(Request $request, int $id): JsonResponse
    {
        $document = EaDocument::forCurrentBrand()->findOrFail($id);
        $data = $this->validateExpectations($request);
        $previous = $document->ocrAnalysis;

        try {
            $analysis = $this->documentOcr->analyse(
                $document,
                $data['expected_amount_cents'] ?? $previous?->expected_amount_cents,
                $data['expected_date'] ?? $previous?->expected_date?->format('Y-m-d'),
                $data['draft_kind'] ?? $previous?->draft_kind,
            );
        } catch (DocumentContextMismatchException) {
            abort(422, 'Der Beleg kann nicht gelesen werden.');
        }

        return response()->json([
            'document' => $this->serialize($document->fresh('ocrAnalysis'), []),
            'ocr' => $this->documentOcr->serialize($analysis),
        ]);
    }

    /**
     * Regeldokument oder Berichtigung erzeugen und mit Inhaltsmarker als
     * `unsigned` ablegen.
     *
     * Der jwt-Hash bindet die PDF-Bytes VOR dem Marker; die Zeile speichert
     * weiterhin den Hash der kompletten (markierten) Datei.
     */
    public function createCorrection(Request $request): JsonResponse
    {
        $data = $request->validate([
            'kind' => ['required', 'string', 'in:'.implode(',', self::CORRECTION_KINDS)],
            'year' => ['required', 'integer', ...$this->yearRule()],
            'month' => 'nullable|integer|min:1|max:12',
        ]);

        $kind = (string) $data['kind'];
        $year = (int) $data['year'];
        $month = isset($data['month']) ? (int) $data['month'] : null;

        if (in_array($kind, ['monthly', 'interne_ausgabe', 'berichtigung'], true) && $month === null) {
            abort(422, 'Für diesen Beleg ist ein Monat erforderlich.');
        }

        // Der Jahresbericht umfasst das ganze Jahr; ein mitgeschickter Monat
        // wird verworfen, damit Marker und Zeile keinen Monat vortäuschen.
        if ($kind === 'annual') {
            $month = null;
        }

        // Portal #91: derselbe Vollständigkeits-Gate wie der PDF-Endpunkt. Ein
        // Berichtigungs-PDF für einen unvollständigen Monat würde sonst als
        // `unsigned` entstehen und über den Signatur-Upload zu einer signierten
        // Monatsfassung werden, die `GET /ea/pdf/month` verweigert.
        if ($kind === 'monthly') {
            $missing = $this->completeness->missingReceipts($year, (int) $month);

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
                    'action' => 'missing_receipts',
                    'missing_receipts' => $missing,
                    'count' => $count,
                ], 422);
            }
        }

        // Die Berichtigung ist kein Regeldokument: sie existiert nur, wenn eine
        // signierte Monatsfassung vorliegt und danach Buchungen geändert wurden.
        $report = null;
        $changes = [];

        if ($kind === 'berichtigung') {
            $prerequisite = $this->berichtigungPrerequisite($year, (int) $month, true);
            $report = $prerequisite['report'];

            if (! $prerequisite['signed_pdf']) {
                return response()->json([
                    'message' => sprintf(
                        'Für %02d/%d fehlt die signierte Fassung des Monatsberichts (%s). Erzeugen und signieren Sie zuerst den Monatsbericht.',
                        (int) $month,
                        $year,
                        sprintf('Monatsbericht-%d-%02d.pdf', $year, (int) $month),
                    ),
                    'error' => sprintf('Keine signierte Monatsbericht-PDF für %02d/%d.', (int) $month, $year),
                    'action' => 'Erzeugen Sie den Monatsbericht und laden Sie seine signierte Fassung hoch.',
                ], 422);
            }

            if (! $prerequisite['has_changes']) {
                return response()->json([
                    'message' => sprintf(
                        'Seit der Signatur des Monatsberichts am %s gibt es keine Änderungen an Buchungen des Monats %02d/%d. Es wird kein Berichtigungs-PDF erzeugt.',
                        $prerequisite['effective_proof']->format('d.m.Y H:i'),
                        (int) $month,
                        $year,
                    ),
                    'error' => 'Keine Änderungen seit der Signatur.',
                    'action' => 'Erstellen Sie die Berichtigung erst, wenn Buchungen nach der Signatur geändert wurden.',
                ], 422);
            }

            $changes = $prerequisite['changes'];
        }

        // #384-B2: dieses POST vergibt vor dem Rendern die fehlenden
        // `NEÄ`-Nummern über den gesonderten Berichtigungs-Haken (nicht über
        // `prepare()` — dessen Sperr-Guard den signierten Zielmonat zu Recht
        // ablehnt, den die Berichtigung aber gerade behandelt).
        $this->closingPreparation->prepareForCorrection($year);

        $pdfBytes = $this->correctionPdf($kind, $year, $month, $report, $changes);
        $brand = BrandRegistry::currentId();
        $marker = $this->fingerprints->issueMarker($brand, $kind, $year, $month, hash('sha256', $pdfBytes));
        $markedBytes = $this->fingerprints->appendMarker($pdfBytes, $marker);
        $markedSha256 = hash('sha256', $markedBytes);

        $document = $this->storeDocument([
            'year' => $year,
            'month' => $month,
            'original_name' => $this->correctionFilename($kind, $year, $month),
            'mime_type' => 'application/pdf',
            'sha256' => $markedSha256,
            'status' => 'unsigned',
        ], $markedBytes, $brand, 'pdf');

        $this->audit('correction_created', $document);

        return response()->json(['document' => $this->serialize($document, [])], 201);
    }

    /**
     * Extern signierte PDF wieder einliefern.
     *
     * Drei Prüfungen müssen bestehen: die Upload-Bytes beginnen mit den exakten
     * gespeicherten Bytes (damit eine neu erzeugte Datei mit kopiertem Marker
     * scheitert), der Marker bindet Brand/Art/Jahr/Monat sowie den Hash der
     * Ursprungsbytes, und eine CMS-/PAdES-Signatur verifiziert diese Bytes.
     * Keine Trust-, Ketten- oder Revocation-Prüfung.
     */
    public function storeSigned(Request $request, int $id): JsonResponse
    {
        $document = EaDocument::forCurrentBrand()->findOrFail($id);

        // D-124: die signierte Fassung ist unveränderlich. Ein zweiter Upload
        // darf weder die Bytes noch die Prüfsumme überschreiben — eine weitere
        // Signatur entsteht ausschließlich über eine Berichtigung mit eigener
        // PDF und eigenem Signaturzustand. Die Prüfung läuft vor jedem
        // Byte-Vergleich und jedem Schreibzugriff.
        if ($document->signed_at !== null
            || $document->signed_storage_path !== null
            || $document->signed_sha256 !== null) {
            return $this->rejection(
                'Dieser Beleg ist bereits signiert. Eine erneute Signatur ist nicht möglich.',
                'Erstellen Sie eine Berichtigung über „Beleg berichtigen“, um eine neue signierbare Fassung zu erhalten.',
                'already_signed',
                409,
            );
        }

        // D-135: bei einem offenen Monat darf die signierte Fassung nicht
        // entstehen, solange Prüfungen oder Belege fehlen — sonst bietet die
        // Oberfläche erneut „Monat signieren“ an, während der zweite Upload
        // bereits als `already_signed` abgelehnt wird. Ein bereits geschlossener
        // Monat bleibt nach D-124 signierbar (Berichtigung) und verändert seinen
        // Abschlusszeitpunkt nicht.
        $period = $this->monthLock->monthlyReportPeriod($document);
        // D-136: die gesonderte signierte Berichtigung ist der neue Nachweis
        // eines dirty gewordenen Monats und schließt ihn beim Upload.
        $berichtigung = $this->berichtigungPeriod($document);
        $target = $period ?? $berichtigung;

        if ($target !== null && ! $this->monthLock->isClosed($target['year'], $target['month'])) {
            $blocked = $this->monthClose->blockingClose($target['year'], $target['month']);

            if ($blocked !== null) {
                return $this->blockedCloseRejection($blocked);
            }
        }

        // D-136: die unsignierte Berichtigung listet die Änderungen bis zu
        // ihrer Erzeugung. Kam danach eine weitere steuerlich relevante
        // Änderung hinzu, wäre die signierte Fassung unvollständig. Als Grenze
        // dient die ID der `correction_created`-Audit der Berichtigung — ein
        // Zeitvergleich wäre bei Sekundenpräzision nicht trennscharf. Die
        // Grenze ist zwingend: ohne sie ist die Vollständigkeit nicht bewiesen.
        if ($berichtigung !== null) {
            $audit = EaAuditLog::forCurrentBrand()
                ->where('subject_type', 'ea_document')
                ->where('subject_id', $document->id)
                ->where('action', 'correction_created')
                ->orderByDesc('id')
                ->first();

            $laterChanges = $audit === null
                ? null
                : array_values(array_filter(
                    $this->correctionAudit->changesAfterSignature(
                        $berichtigung['year'],
                        $berichtigung['month'],
                        $document->created_at,
                        (int) $audit->id,
                    ),
                    static fn (array $change): bool => ($change['action'] ?? '') !== 'correction_created',
                ));

            if ($audit === null || $laterChanges !== []) {
                return $this->rejection(
                    sprintf(
                        'Die Berichtigung für %02d/%d enthält nicht alle Änderungen: seit ihrer Erzeugung wurde der Monat erneut geändert.',
                        $berichtigung['month'],
                        $berichtigung['year'],
                    ),
                    'Erzeugen Sie eine neue Berichtigung und signieren Sie deren aktuelle Fassung.',
                    'stale_content',
                );
            }
        }

        $file = $request->file('file');

        if (($signedPdfRejection = $this->assertSignedPdf(
            $file,
            'Prüfen Sie Dateityp und Dateigröße und wählen Sie die extern signierte PDF-Datei erneut aus.',
        )) !== null) {
            return $signedPdfRejection;
        }

        $brand = BrandRegistry::currentId();

        try {
            $originalBytes = $this->encryption->read(
                $document->storage_path,
                $brand,
                (string) $document->id,
            );
        } catch (DocumentContextMismatchException) {
            abort(404, 'Belegdatei nicht gefunden');
        }

        $uploadedBytes = $file->getContent();
        $prefix = substr($uploadedBytes, 0, strlen($originalBytes));

        if (! str_starts_with($uploadedBytes, $originalBytes) || ! hash_equals($originalBytes, $prefix)) {
            // #277: der Präfix-Vergleich scheitert auch bei einer reinen
            // Markeränderung. Die Diagnose liefert den Grund, damit die
            // Oberfläche den passenden Reparaturhinweis zeigt.
            return $this->prefixRejection(
                $this->fingerprints->diagnose(
                    $uploadedBytes,
                    $brand,
                    (int) $document->year,
                    $document->month === null ? null : (int) $document->month,
                ),
            );
        }

        if (! $this->fingerprints->verify(
            $originalBytes,
            $brand,
            (int) $document->year,
            $document->month === null ? null : (int) $document->month,
        )) {
            // Zweite Verteidigungslinie: der Präfix stimmt, die gespeicherte
            // Bindung aber nicht. Auch hier den konkret betroffenen Fall nennen.
            return $this->prefixRejection(
                $this->fingerprints->diagnose(
                    $originalBytes,
                    $brand,
                    (int) $document->year,
                    $document->month === null ? null : (int) $document->month,
                ),
            );
        }

        // D-81/D-84: zusätzlich zur Inhaltsbindung muss die PDF eine gültige
        // Signatur über genau diese Bytes enthalten. Keine Trust-/QES-Prüfung.
        if (! $this->signatures->verify($uploadedBytes, $originalBytes)) {
            return $this->rejection(
                'Die hochgeladene PDF-Datei enthält keine gültige Signatur über unseren Beleg.',
                'Signieren Sie die aus diesem Portal heruntergeladene PDF-Datei extern und laden Sie das signierte Ergebnis erneut hoch.',
                'invalid_signature',
            );
        }

        $signedSha256 = hash('sha256', $uploadedBytes);
        $signedPath = sprintf('ea/%s/signed/%d/%s.pdf', $brand, (int) $document->id, $signedSha256);

        try {
            $this->encryption->store($signedPath, $uploadedBytes, $brand, (string) $document->id);
        } catch (Throwable $e) {
            if (Storage::disk('local')->exists($signedPath)) {
                Storage::disk('local')->delete($signedPath);
            }

            throw $e;
        }

        // Die Ursprungszeile (Bytes, Pfad, Prüfsumme) bleibt unverändert.
        // D-136: bei einer Berichtigung gehören signierte Bytes, Audit und
        // Abschluss in eine Transaktion — kein Nachweis ohne `closed`.
        $signedAt = now();
        $closeResult = null;

        try {
            DB::transaction(function () use (
                $document,
                $signedPath,
                $signedSha256,
                $uploadedBytes,
                $signedAt,
                $berichtigung,
                &$closeResult,
            ): void {
                $document->update([
                    'signed_storage_path' => $signedPath,
                    'signed_sha256' => $signedSha256,
                    'signed_mime_type' => 'application/pdf',
                    'signed_size_bytes' => strlen($uploadedBytes),
                    'signed_at' => $signedAt,
                    'status' => 'signed',
                ]);

                $this->audit('signed_uploaded', $document);

                if ($berichtigung !== null) {
                    $closeResult = $this->monthClose->close(
                        $berichtigung['year'],
                        $berichtigung['month'],
                        null,
                        $signedAt,
                        'berichtigung',
                    );

                    if (! $closeResult->closed) {
                        throw new InvalidArgumentException(
                            $closeResult->message ?? 'Der Monat konnte nicht abgeschlossen werden.',
                        );
                    }
                }
            });
        } catch (Throwable $exception) {
            if (Storage::disk('local')->exists($signedPath)) {
                Storage::disk('local')->delete($signedPath);
            }

            throw $exception;
        }

        $payload = ['document' => $this->serialize($document->fresh(), [])];

        // Issue #320: auch der klassische Pfad kann die signierte
        // Monatsbericht-PDF eines Monats sein (alter Name eingeschlossen).
        // Nur dann wird der Monat geschlossen; alle anderen Belege bleiben
        // unberührt und behalten ihre bisherige Antwort.
        if ($berichtigung !== null && $closeResult !== null) {
            $payload['closed'] = true;
            $payload['report'] = $closeResult->reportPayload();
        } elseif ($period !== null) {
            $payload = $this->withMonthClose($payload, $period['year'], $period['month'], $signedAt);
        }

        return response()->json($payload);
    }

    /**
     * Issue #311: eigenständiger Upload des extern signierten **standard**
     * Monatsberichts (`GET /ea/pdf/month`). Es gibt keinen Marker und keinen
     * gespeicherten unsigned Beleg: geprüft werden die CMS-Signatur über den
     * ByteRange der hochgeladenen Datei und der Textvergleich mit dem jetzt
     * berechneten Monatsbericht. Geänderte Buchungen oder Belege führen zur
     * deutschen Ablehnung. Erst bei Erfolg entsteht die Dokumentzeile.
     */
    public function storeSignedMonthly(Request $request): JsonResponse
    {
        try {
            $data = Validator::make($request->all(), [
                'year' => ['required', 'integer', function (string $attribute, mixed $value, Closure $fail): void {
                    try {
                        EaYear::assertBookable((int) $value);
                    } catch (InvalidArgumentException $exception) {
                        $fail($exception->getMessage());
                    }
                }],
                'month' => 'required|integer|min:1|max:12',
            ], [
                'year.required' => 'Das Buchungsjahr ist erforderlich.',
                'year.integer' => 'Das Buchungsjahr muss eine ganze Zahl sein.',
                'month.required' => 'Der Monat ist erforderlich.',
                'month.integer' => 'Der Monat muss eine ganze Zahl sein.',
                'month.min' => 'Der Monat muss zwischen 1 und 12 liegen.',
                'month.max' => 'Der Monat muss zwischen 1 und 12 liegen.',
            ])->validate();
        } catch (ValidationException $exception) {
            return response()->json([
                'message' => 'Die Angaben für den Monatsbericht sind ungültig.',
                'errors' => $exception->errors(),
                'reason' => 'invalid_request',
            ], 422);
        }

        $year = (int) $data['year'];
        $month = (int) $data['month'];

        // D-136: ein dirty gewordener Monat braucht die signierte
        // Berichtigung als neuen Nachweis. Die alte Monats-PDF bleibt zwar
        // gespeichert und herunterladbar, darf den Monat aber nicht erneut
        // schließen. Die Prüfung läuft vor jedem Schreibzugriff.
        if ($this->dirty->isDirty($year, $month)) {
            return $this->rejection(
                sprintf(
                    'Für %02d/%d liegen Änderungen nach der Signatur vor. Bitte die Berichtigung signieren und hochladen, statt die Monats-PDF erneut zu signieren.',
                    $month,
                    $year,
                ),
                'Erzeugen Sie die Berichtigung mit allen Änderungen seit dem letzten Nachweis und laden Sie die signierte Fassung hoch.',
                'correction_required',
                409,
            );
        }

        // Die alte signierte PDF bleibt als Nachweis gespeichert und
        // herunterladbar. Ein sauber geschlossener Monat ist unveränderlich.
        if ($this->monthLock->hasSignedMonthPdf($year, $month)
            && $this->monthLock->isClosed($year, $month)
            && ! $this->dirty->isDirty($year, $month)) {
            return $this->rejection(
                'Für diesen Monat liegt bereits eine signierte Monatsbericht-PDF vor.',
                'Eine weitere Signatur entsteht ausschließlich über eine Berichtigung mit eigener PDF.',
                'already_signed',
                409,
            );
        }

        $incomplete = $this->incompleteMonthRejection($year, $month);
        if ($incomplete !== null) {
            return $incomplete;
        }

        // D-135: ablehnen, bevor irgendwelche signierten Bytes gespeichert
        // werden. Ohne diese Vorprüfung bliebe der Monat bei offenen Checks
        // offen, während die gespeicherte PDF jeden zweiten Upload als
        // `already_signed` (409) zurückweist — ein Dead End für die Oberfläche.
        $blocked = $this->monthClose->blockingClose($year, $month);

        if ($blocked !== null) {
            return $this->blockedCloseRejection($blocked);
        }

        $file = $request->file('file');

        if (($signedPdfRejection = $this->assertSignedPdf(
            $file,
            'Prüfen Sie Dateityp und Dateigröße und wählen Sie die extern signierte Monats-PDF erneut aus.',
        )) !== null) {
            return $signedPdfRejection;
        }

        $uploadedBytes = $file->getContent();

        if (! $this->pdfText->matchesCurrentReport($uploadedBytes, $year, $month)) {
            // Ein unlesbares PDF und eine abweichende Fassung teilen sich den
            // Grund: der Client soll in beiden Fällen die aktuelle Fassung
            // erzeugen und erneut signieren.
            return $this->rejection(
                sprintf('Die hochgeladene PDF entspricht nicht dem aktuellen Monatsbericht für %02d/%d.', $month, $year),
                'Erzeugen Sie den Monatsbericht neu, signieren Sie die aktuelle Fassung und laden Sie sie erneut hoch.',
                'stale_content',
            );
        }

        if (! $this->signatures->verifyStandalone($uploadedBytes)) {
            return $this->rejection(
                'Die hochgeladene PDF-Datei enthält keine gültige Signatur über ihren eigenen Inhalt.',
                'Signieren Sie den aktuellen Monatsbericht extern und laden Sie das signierte Ergebnis erneut hoch. Es wird keine qualifizierte elektronische Signatur geprüft.',
                'invalid_signature',
            );
        }

        $signedSha256 = hash('sha256', $uploadedBytes);
        $brand = BrandRegistry::currentId();
        $document = $this->storeDocument([
            'year' => $year,
            'month' => $month,
            'original_name' => sprintf('Monatsbericht-%d-%02d.pdf', $year, $month),
            'mime_type' => 'application/pdf',
            'sha256' => $signedSha256,
            'status' => 'signed',
        ], $uploadedBytes, $brand, 'pdf');

        // Die signierten Bytes liegen nur einmal: derselbe verschlüsselte Pfad
        // dient als Ursprung und als signierte Fassung. `downloadSigned()`
        // entschlüsselt mit Brand und Dokument-ID und liefert genau diese
        // Bytes aus — der Kontext bleibt der gleiche wie beim Schreiben.
        $signedAt = now();
        $document->update([
            'signed_storage_path' => $document->storage_path,
            'signed_sha256' => $signedSha256,
            'signed_mime_type' => 'application/pdf',
            'signed_size_bytes' => strlen($uploadedBytes),
            'signed_at' => $signedAt,
        ]);

        $this->audit('signed_uploaded', $document);

        // Issue #320: die signierte Monats-PDF ist der Abschlussnachweis.
        // D-135: die blockierenden Prüfungen laufen vor dem Speichern; hier
        // bleibt nur der Erfolgsfall. Der defensive blockierte Pfad in
        // `withMonthClose()` fängt Änderungen zwischen Vorprüfung und Abschluss.
        return response()->json($this->withMonthClose(
            ['document' => $this->serialize($document->fresh(), [])],
            $year,
            $month,
            $signedAt,
        ));
    }

    /** Signierte Fassung brand-scoped ausliefern (Content-Identity, keine QES). */
    public function downloadSigned(int $id): StreamedResponse
    {
        $document = EaDocument::forCurrentBrand()->findOrFail($id);
        $path = $document->signed_storage_path;

        if ($path === null || ! Storage::disk('local')->exists($path)) {
            abort(404, 'Signierte Belegdatei nicht gefunden');
        }

        try {
            $plain = $this->encryption->read($path, BrandRegistry::currentId(), (string) $document->id);
        } catch (DocumentContextMismatchException) {
            abort(404, 'Signierte Belegdatei nicht gefunden');
        }

        $filename = sprintf(
            'signierter-beleg-%d-%s-%d.pdf',
            (int) $document->year,
            $document->month === null ? '00' : str_pad((string) (int) $document->month, 2, '0', STR_PAD_LEFT),
            (int) $document->id,
        );

        return response()->streamDownload(
            static function () use ($plain): void {
                echo $plain;
            },
            $filename,
            ['Content-Type' => 'application/pdf'],
        );
    }

    public function download(int $id): StreamedResponse
    {
        [$document, $plain] = $this->readableViewerDocument($id);

        return response()->streamDownload(
            static function () use ($plain): void {
                echo $plain;
            },
            $document->original_name,
            ['Content-Type' => $document->mime_type],
        );
    }

    /**
     * #104: derselbe entschlüsselte Lesepfad wie `download()`, aber inline
     * für die Browser-Vorschau. Ein falscher Brand oder ein gebrochener
     * Chiffre-Context bleibt ein 404 — kein Klartext, keine unterscheidbare
     * Meldung.
     */
    public function preview(int $id): StreamedResponse
    {
        [$document, $plain] = $this->readableViewerDocument($id);

        return response()->streamDownload(
            static function () use ($plain): void {
                echo $plain;
            },
            $document->original_name,
            [
                'Content-Type' => $document->mime_type,
                'Cache-Control' => 'no-store',
            ],
            'inline',
        );
    }

    /**
     * Gemeinsamer Lesepfad für Download und Vorschau: brand-scoped Zeile,
     * vorhandene Datei, erfolgreiche Entschlüsselung mit Context-Bindung.
     *
     * @return array{0: EaDocument, 1: string}
     */
    private function readableViewerDocument(int $id): array
    {
        $document = EaDocument::forCurrentBrand()->findOrFail($id);

        if (! Storage::disk('local')->exists($document->storage_path)) {
            abort(404, 'Belegdatei nicht gefunden');
        }

        try {
            $plain = $this->encryption->read(
                $document->storage_path,
                BrandRegistry::currentId(),
                (string) $document->id,
            );
        } catch (DocumentContextMismatchException) {
            // Fehlgeschlagene Bindung ist kein Download-Fehler mit Inhalt:
            // kein Klartext, kein Context, keine unterscheidbare Meldung.
            abort(404, 'Belegdatei nicht gefunden');
        }

        return [$document, $plain];
    }

    public function destroy(int $id): JsonResponse
    {
        $document = EaDocument::forCurrentBrand()->findOrFail($id);

        // Eine signierte Fassung ist der Nachweis des Monats. Sie verschwindet
        // nicht durch das Löschen der Ursprungszeile: ohne die Zeile gäbe es
        // die signierte Datei nicht mehr zuordenbar.
        if ($document->status === 'signed' || $document->signed_storage_path !== null) {
            return $this->rejection(
                'Ein Beleg mit signierter Fassung kann nicht gelöscht werden.',
                'Die signierte Datei ist der Nachweis des Monats. Behalten Sie den Beleg; löschen Sie nur Belege ohne signierte Fassung.',
            );
        }

        // D-136: ein Löschen ist eine steuerlich relevante Änderung. Sie wird
        // zugelassen; der zentrale Guard markiert den Buchungsmonat danach
        // automatisch dirty. Nur die signierte Fassung selbst bleibt wegen des
        // Nachweises unantastbar (Prüfung oben).
        $path = $document->storage_path;
        $document->delete();

        if (Storage::disk('local')->exists($path)) {
            Storage::disk('local')->delete($path);
        }

        $this->audit('deleted', $document);

        return response()->json(['success' => true]);
    }

    /**
     * @param  list<array<string, mixed>>  $changes
     */
    private function correctionPdf(
        string $kind,
        int $year,
        ?int $month,
        ?EaDocument $report = null,
        array $changes = [],
    ): string {
        return match ($kind) {
            'monthly' => $this->pdf->monthly($this->monthStatement($year, (int) $month)),
            'interne_ausgabe' => $this->pdf->interneAusgabe(
                $year,
                (int) $month,
                'Extern zu signierende Interne Ausgabe',
                0,
            ),
            'assets' => $this->pdf->assets($year, $this->assetRows()),
            'annual' => $this->pdf->annual($year, $this->yearStatement->build($year)),
            'berichtigung' => $this->pdf->berichtigung([
                'year' => $year,
                'month' => (int) $month,
                // D-136: nach einer signierten Berichtigung ist deren
                // `signed_at` der neue wirksame Nachweis und steht im PDF.
                'proof_at' => ($month === null
                    ? null
                    : $this->dirty->resolveEffectiveProofAt($year, $month))?->format('d.m.Y H:i')
                    ?? $report?->signed_at?->format('d.m.Y H:i')
                    ?? '',
                'signed_at' => $report?->signed_at?->format('d.m.Y H:i') ?? '',
                'changes' => $changes,
            ]),
        };
    }

    /**
     * #311: das Statement kommt aus derselben Quelle wie der Download und die
     * Inhaltsprüfung; die alte Methode bleibt als dünne Delegation erhalten.
     *
     * @return array<string, mixed>
     */
    private function monthStatement(int $year, int $month): array
    {
        return $this->monthlyReport->statement($year, $month);
    }

    /** @return list<array<string, mixed>> */
    private function assetRows(): array
    {
        return EaAsset::forCurrentBrand()->with('years')->orderBy('name')->get()
            ->map(static function (EaAsset $asset): array {
                $row = $asset->toArray();
                $row['years'] = $asset->years->map(static fn ($year): array => $year->toArray())->values()->all();

                return $row;
            })->all();
    }

    /**
     * Die Dateinamen beschreiben das Dokument, nicht den Signaturweg. Die
     * interne Ausgabe behält einen monatsbezogenen Namen, der sich vom
     * Monatsbericht unterscheidet; die Alt-Namen bleiben nur in der Erkennung
     * (D-124). Der Name `Eigenbeleg-…` ist historisch (D-131): Bestandsbelege,
     * Monatsvollständigkeit und Fingerabdruck-Prüfung hängen daran.
     */
    private function correctionFilename(string $kind, int $year, ?int $month): string
    {
        $mm = $month === null ? '00' : str_pad((string) $month, 2, '0', STR_PAD_LEFT);

        return match ($kind) {
            'monthly' => sprintf('Monatsbericht-%d-%s.pdf', $year, $mm),
            'annual' => sprintf('Jahresbericht-%d.pdf', $year),
            'assets' => sprintf('Anlagenverzeichnis-%d.pdf', $year),
            'interne_ausgabe' => sprintf('Eigenbeleg-%d-%s.pdf', $year, $mm),
            'berichtigung' => sprintf('Berichtigung-%d-%s.pdf', $year, $mm),
        };
    }

    /**
     * #91: derselbe Vollständigkeits-Gate und dieselbe deutsche 422 wie
     * `GET /ea/pdf/month` — nur mit einem maschinenlesbaren Grund für den
     * Upload-Dialog.
     */
    private function incompleteMonthRejection(int $year, int $month): ?JsonResponse
    {
        $missing = $this->completeness->missingReceipts($year, $month);

        if ($missing === []) {
            return null;
        }

        $count = count($missing);

        return response()->json([
            'message' => sprintf(
                'Der Monat %02d/%d ist unvollständig: %d Beleg(e) fehlen. Bitte ergänze die fehlenden Belege — auch eine selbst erstellte interne Ausgabe zählt — vor dem Monatsbericht.',
                $month,
                $year,
                $count,
            ),
            'error' => sprintf('Unvollständige Beleglage: %d Beleg(e) ohne Dokument.', $count),
            'action' => 'missing_receipts',
            'reason' => 'missing_receipts',
            'missing_receipts' => $missing,
            'count' => $count,
        ], 422);
    }

    /**
     * Gemeinsame PDF-+10-MiB-Prüfung für beide Signatur-Uploads. Die
     * Ablehnung bleibt je Endpunkt eigenständig: nur der Aktionshinweis
     * unterscheidet sich, Fehlertext, Grund und Status sind identisch.
     */
    private function assertSignedPdf(mixed $file, string $retryAction): ?JsonResponse
    {
        if (! $file instanceof UploadedFile || ! $file->isValid()
            || $file->getMimeType() !== 'application/pdf'
            || $file->getSize() > self::SIGNED_MAX_KILOBYTES * 1024) {
            return $this->rejection(
                'Bitte laden Sie eine gültige PDF-Datei mit maximal 10 MB hoch.',
                $retryAction,
                'invalid_file',
            );
        }

        return null;
    }

    private function rejection(string $error, string $action, ?string $reason = null, int $status = 422): JsonResponse
    {
        return response()->json([
            'error' => $error,
            'action' => $action,
            'reason' => $reason,
        ], $status);
    }

    /**
     * D-136: die gesonderte Berichtigung (`Berichtigung-<Jahr>-<MM>.pdf`) ist
     * der Nachweis für einen zuvor dirty gewordenen Monat — im Gegensatz zu
     * den Monatsbericht-Namen, die {@see EaMonthLockService} erkennt.
     *
     * @return array{year: int, month: int}|null
     */
    private function berichtigungPeriod(EaDocument $document): ?array
    {
        $name = (string) $document->original_name;

        if (preg_match('/^Berichtigung-(\d{4})-(\d{2})\.pdf\z/D', $name, $matches) !== 1) {
            return null;
        }

        $month = (int) $matches[2];
        if ($month < 1 || $month > 12) {
            return null;
        }

        return ['year' => (int) $matches[1], 'month' => $month];
    }

    /** D-135: die Vorprüfung blockiert vor jedem Schreibzugriff. */
    private function blockedCloseRejection(EaMonthCloseResult $blocked): JsonResponse
    {
        $payload = [
            'error' => $blocked->error,
            'action' => $blocked->message,
            'reason' => $blocked->blocked,
        ];

        if ($blocked->failedChecks !== []) {
            $payload['failed_checks'] = $blocked->failedChecks;
        }

        if ($blocked->missingReceipts !== []) {
            $payload['missing_receipts'] = $blocked->missingReceipts;
        }

        $payload['count'] = $blocked->count();

        return response()->json($payload, 422);
    }

    /**
     * Issue #320: beide signierten Upload-Pfade melden denselben Abschluss-
     * zustand. `document` bleibt unverändert; `closed` und `report` sind neu.
     * D-135 weist blockierende Prüfungen bereits vor dem Upload zurück; der
     * blockierte Pfad bleibt als defensive Absicherung für zwischenzeitliche
     * Zustandsänderungen erhalten und berührt die gespeicherte PDF nicht.
     *
     * @param  array<string, mixed>  $payload
     * @return array<string, mixed>
     */
    private function withMonthClose(array $payload, int $year, int $month, ?CarbonInterface $proofAt = null): array
    {
        // Ein sauber geschlossener Monat bleibt geschlossen — auch wenn
        // nachträglich Prüfungen offen sind (D-118 guard order im manuellen
        // Endpunkt). D-136: ein dirty gewordener Monat darf hier nicht als
        // geschlossen gemeldet werden, selbst wenn der Status noch `closed`
        // steht; der Abschluss braucht den neuen Nachweis.
        if ($this->monthLock->isClosed($year, $month) && ! $this->dirty->isDirty($year, $month)) {
            $report = EaMonthlyReport::forCurrentBrand()
                ->where('year', $year)
                ->where('month', $month)
                ->firstOrFail();

            $payload['closed'] = true;
            $payload['report'] = EaMonthCloseResult::closed($report)->reportPayload();

            return $payload;
        }

        $result = $this->monthClose->close($year, $month, null, $proofAt);
        $payload['closed'] = $result->closed;
        $payload['report'] = $result->reportPayload();

        if (! $result->closed) {
            $payload['reason'] = $result->blocked;
            $payload['message'] = $result->message;
            $payload['error'] = $result->error;
            $payload['count'] = $result->count();

            if ($result->failedChecks !== []) {
                $payload['failed_checks'] = $result->failedChecks;
            }

            if ($result->missingReceipts !== []) {
                $payload['missing_receipts'] = $result->missingReceipts;
            }
        }

        return $payload;
    }

    /**
     * #277: konkreter Reparaturhinweis je Marker-Befund.
     */
    private function prefixRejection(string $reason): JsonResponse
    {
        [$error, $action] = match ($reason) {
            'marker_missing' => [
                'Der Beleg-Marker fehlt in der hochgeladenen Datei.',
                'Laden Sie die PDF-Datei aus diesem Portal erneut herunter – ohne den unsichtbaren Beleg-Marker zu entfernen.',
            ],
            'marker_modified' => [
                'Der Beleg-Marker wurde verändert und ist nicht mehr gültig.',
                'Laden Sie die unveränderte Datei aus diesem Portal erneut herunter und signieren Sie sie ohne weitere Bearbeitung.',
            ],
            'marker_foreign' => [
                'Der Beleg-Marker gehört zu einem anderen Beleg.',
                'Verwenden Sie ausschließlich die PDF-Datei, die Sie für genau diesen Beleg heruntergeladen haben.',
            ],
            default => [
                'Die hochgeladene Datei enthält nicht den unveränderten Beleg aus diesem Portal.',
                'Laden Sie genau die PDF-Datei hoch, die Sie aus diesem Portal heruntergeladen und extern signiert haben.',
            ],
        };

        return $this->rejection($error, $action, $reason);
    }

    /**
     * Belegnummer → verknüpfte Buchungen desselben Brands, je Monat der
     * Buchung. Es gibt keine Fremdschlüsselspalte in `ea_entries`; die
     * Belegnummer ist die einzige Zuordnung. `index` und `destroy` nutzen
     * dieselbe Regel, damit die angezeigten IDs und die Löschprüfung nicht
     * auseinanderlaufen. Fremde Brands fallen durch den brand-scoped Query
     * heraus.
     *
     * @param  iterable<int, mixed>  $receiptNumbers
     * @return array<string, list<array{id: int, year: int, month: int, own_receipt_no: string|null}>>
     */
    private function linkedEntriesByReceipt(iterable $receiptNumbers): array
    {
        $wanted = [];
        foreach ($receiptNumbers as $receiptNumber) {
            if (! is_string($receiptNumber)) {
                continue;
            }

            $trimmed = trim($receiptNumber);
            if ($trimmed !== '') {
                $wanted[$trimmed] = true;
            }
        }

        if ($wanted === []) {
            return [];
        }

        $linked = [];
        $entries = EaEntry::forCurrentBrand()
            ->whereIn('receipt_no', array_keys($wanted))
            ->orderBy('id')
            ->get(['id', 'receipt_no', 'year', 'month', 'own_receipt_no', 'business_amount_cents']);

        foreach ($entries as $entry) {
            $linked[(string) $entry->receipt_no][] = [
                'id' => (int) $entry->id,
                'year' => (int) $entry->year,
                'month' => (int) $entry->month,
                // #172: the linked booking's own reference, shown as its own
                // column in the receipt list.
                'own_receipt_no' => $entry->own_receipt_no,
                // #260: the booking amount is the only known receipt amount
                // when the receipt itself carries no total.
                'business_amount_cents' => (int) $entry->business_amount_cents,
            ];
        }

        return $linked;
    }

    /**
     * #393-HIGH1: eine interne Ausgabe entsteht ohne Nummer; ihr Beleg trägt
     * `receipt_no = null` und liegt unter `ea/<brand>/eigenbeleg/ia-<entryId>.pdf`
     * (siehe `EaInterneAusgabeController`). Die Zuordnung Buchung↔Beleg folgt
     * diesem Pfad — derselbe Brand (Pfadsegment = Beleg-Brand, Abfrage
     * brand-scoped) und derselbe Jahr/Monat wie der Beleg. Nach der
     * Abschlussvorbereitung trägt der Beleg die `IA`-Nummer und die normale
     * Nummern-Zuordnung greift wieder.
     *
     * @return list<array{id: int, year: int, month: int, own_receipt_no: string|null, business_amount_cents: int}>
     */
    private function linkedIaEntries(EaDocument $document): array
    {
        if (preg_match('#^ea/([^/]+)/eigenbeleg/ia-(\d+)\.pdf$#', (string) $document->storage_path, $matches) !== 1) {
            return [];
        }

        if ($matches[1] !== (BrandRegistry::normalizeId($document->brand) ?? '')) {
            return [];
        }

        $entry = EaEntry::forCurrentBrand()->find((int) $matches[2]);

        if ($entry === null
            || (int) $entry->year !== (int) $document->year
            || (int) $entry->month !== (int) $document->month) {
            return [];
        }

        return [[
            'id' => (int) $entry->id,
            'year' => (int) $entry->year,
            'month' => (int) $entry->month,
            'own_receipt_no' => $entry->own_receipt_no,
            'business_amount_cents' => (int) $entry->business_amount_cents,
        ]];
    }

    /**
     * #187: `$includeOcrText` ist in der Liste `false` — sie rendert nur Badge
     * und Kennzahlen, der erkannte Text bleibt der Detail-/Upload-Antwort
     * vorbehalten. Alle anderen Antworten liefern ihn unverändert.
     *
     * @param  array<string, list<array{id: int, year: int, month: int, own_receipt_no: string|null}>>  $entriesByReceipt
     * @return array<string, mixed>
     */
    private function serialize(EaDocument $document, array $entriesByReceipt, bool $includeOcrText = true): array
    {
        // `storage_path` wird bewusst nicht ausgeliefert.
        $allocation = $this->positions->serializeDocument($document);
        $linkedEntries = $document->receipt_no === null
            ? $this->linkedIaEntries($document)
            : ($entriesByReceipt[trim($document->receipt_no)] ?? []);

        return [
            'id' => (int) $document->id,
            'year' => (int) $document->year,
            'month' => $document->month === null ? null : (int) $document->month,
            'receipt_no' => $document->receipt_no,
            'linked_entry_ids' => array_map(
                static fn (array $entry): int => $entry['id'],
                $linkedEntries,
            ),
            // #172: read-only projection of the linked bookings' own receipt
            // numbers; the receipt list shows them in their own column.
            'linked_own_receipt_nos' => array_values(array_unique(array_filter(
                array_map(static fn (array $entry): ?string => $entry['own_receipt_no'], $linkedEntries),
                static fn (?string $value): bool => $value !== null && $value !== '',
            ))),
            'original_name' => $document->original_name,
            // Portal #59/D-90: Positionsdaten aus der Pivot, nie aus dem Dateipfad.
            'total_cents' => $allocation['total_cents'],
            'allocated_cents' => $allocation['allocated_cents'],
            'remaining_cents' => $allocation['remaining_cents'],
            // #260: the receipt's amount from the bookings that point at it
            // (receipt_no match). Read-only fallback for the allocation column;
            // the persisted total stays null so the split cap is unchanged.
            'linked_total_cents' => array_sum(array_map(
                static fn (array $entry): int => $entry['business_amount_cents'],
                $linkedEntries,
            )),
            'positions' => $allocation['positions'],
            'mime_type' => $document->mime_type,
            'size_bytes' => (int) $document->size_bytes,
            'sha256' => $document->sha256,
            'status' => $document->status,
            // Signierte Fassung: Pfad auf dem privaten Disk, keine öffentliche URL.
            'signed_storage_path' => $document->signed_storage_path,
            'signed_sha256' => $document->signed_sha256,
            'signed_mime_type' => $document->signed_mime_type,
            'signed_size_bytes' => $document->signed_size_bytes === null
                ? null
                : (int) $document->signed_size_bytes,
            'signed_at' => $document->signed_at?->toIso8601String(),
            // #183: die gespeicherte OCR-Analyse (null, solange keine lief).
            'ocr' => $this->documentOcr->serializeDocument($document, $includeOcrText),
        ];
    }

    private function audit(string $action, EaDocument $document): void
    {
        EaAuditLog::create([
            'brand' => BrandRegistry::currentId(),
            'user_id' => auth('api')->id(),
            'action' => $action,
            'subject_type' => 'ea_document',
            'subject_id' => $document->id,
            'payload' => [
                'year' => $document->year,
                'month' => $document->month,
                'mime_type' => $document->mime_type,
                'size_bytes' => $document->size_bytes,
                'sha256' => $document->sha256,
            ],
        ]);
    }

    /**
     * @return array<int, mixed>
     */
    private function yearRule(): array
    {
        return ['nullable', 'integer', function (string $attribute, mixed $value, Closure $fail): void {
            try {
                EaYear::assertBookable((int) $value);
            } catch (InvalidArgumentException $exception) {
                $fail($exception->getMessage());
            }
        }];
    }
}
