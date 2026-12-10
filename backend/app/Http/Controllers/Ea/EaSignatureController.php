<?php

declare(strict_types=1);

namespace App\Http\Controllers\Ea;

use App\Ea\Reference\EaYear;
use App\Http\Controllers\Controller;
use App\Models\EaAuditLog;
use App\Models\EaDocument;
use App\Models\EaSignature;
use App\Services\Ea\EaClosingPreparationService;
use App\Services\Ea\EaMonthCompletenessService;
use App\Support\BrandRegistry;
use Closure;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use InvalidArgumentException;

/**
 * EAR · Signaturen (Portal #27).
 *
 * Je Brand/Jahr/Monat existiert genau eine Signatur; ein erneuter POST ist
 * idempotent (200, kein zweiter Datensatz). Provider mit `test` im Namen
 * werden als Testprovider gekennzeichnet und nie als echte Signatur gewertet.
 */
class EaSignatureController extends Controller
{
    public function __construct(
        private readonly EaMonthCompletenessService $completeness,
        private readonly EaClosingPreparationService $closingPreparation,
    ) {}

    public function index(Request $request): JsonResponse
    {
        $data = $request->validate([
            'year' => $this->yearRule(),
        ]);

        $query = EaSignature::forCurrentBrand();

        if (isset($data['year'])) {
            $query->where('year', (int) $data['year']);
        }

        $signatures = $query->orderBy('year')->orderBy('month')->get();

        return response()->json([
            'signatures' => $signatures->map(fn (EaSignature $signature): array => $this->serialize($signature))->values(),
        ]);
    }

    public function store(Request $request): JsonResponse
    {
        $data = $request->validate([
            'year' => $this->yearRule(),
            'month' => 'required|integer|min:1|max:12',
            'ea_document_id' => 'nullable|integer',
            'provider' => 'required|string|max:64',
            'status' => 'nullable|in:pending,signed,failed',
            'note' => 'nullable|string|max:2000',
        ]);

        if (! empty($data['ea_document_id'])) {
            EaDocument::forCurrentBrand()->findOrFail((int) $data['ea_document_id']);
        }

        $year = (int) ($data['year'] ?? EaYear::currentOrLast());
        $month = (int) $data['month'];
        $status = $data['status'] ?? 'pending';

        // Portal #91: ohne Beleg zu jeder Buchung entsteht keine Signatur.
        $missing = $this->completeness->missingReceipts($year, $month);

        if ($missing !== []) {
            $count = count($missing);

            return response()->json([
                'message' => sprintf(
                    'Der Monat %02d/%d ist unvollständig: %d Beleg(e) fehlen. Bitte ergänze die fehlenden Belege — auch eine selbst erstellte interne Ausgabe zählt — vor der Signatur.',
                    $month,
                    $year,
                    $count,
                ),
                'error' => sprintf('Unvollständige Beleglage: %d Beleg(e) ohne Dokument.', $count),
                'missing_receipts' => $missing,
                'count' => $count,
            ], 422);
        }

        // #392-F3: ein signierter Dezember sperrt die Abschlussvorbereitung
        // für immer — eine noch ungebuchte betriebliche AfA muss vorher
        // über die Vorbereitung gebucht sein, nicht still fehlen.
        if ($month === 12 && $this->closingPreparation->hasPendingBusinessDepreciation($year)) {
            return response()->json([
                'message' => sprintf(
                    'Der Monat %02d/%d ist unvollständig: Die betriebliche AfA ist noch nicht gebucht. Bitte bereiten Sie den Abschluss vor, bevor Sie den Dezember signieren.',
                    $month,
                    $year,
                ),
                'error' => 'Unvollständige AfA-Buchung: Die betriebliche AfA des Jahres ist noch nicht gebucht.',
                'pending_afa' => true,
            ], 422);
        }

        $existing = EaSignature::forCurrentBrand()
            ->where('year', $year)
            ->where('month', $month)
            ->first();

        $signature = EaSignature::updateOrCreate(
            [
                'brand' => BrandRegistry::currentId(),
                'year' => $year,
                'month' => $month,
            ],
            [
                'ea_document_id' => isset($data['ea_document_id']) ? (int) $data['ea_document_id'] : null,
                'provider' => $data['provider'],
                'status' => $status,
                // `signed_at` exists exactly for a signed record: a repeated
                // signed POST keeps the first timestamp, every other status
                // clears it so the record cannot claim a signature it no
                // longer has (Portal #91).
                'signed_at' => $status === 'signed' ? ($existing?->signed_at ?? now()) : null,
                'note' => $data['note'] ?? null,
            ],
        );

        if ($existing === null || $existing->status !== $signature->status || $existing->provider !== $signature->provider) {
            EaAuditLog::create([
                'brand' => BrandRegistry::currentId(),
                'user_id' => auth('api')->id(),
                'action' => 'signed',
                'subject_type' => 'ea_signature',
                'subject_id' => $signature->id,
                'payload' => [
                    'year' => $signature->year,
                    'month' => $signature->month,
                    'provider' => $signature->provider,
                    'status' => $signature->status,
                    'is_test' => $this->isTest($signature->provider),
                ],
            ]);
        }

        return response()->json([
            'signature' => $this->serialize($signature->refresh()),
            'is_test' => $this->isTest($signature->provider),
        ]);
    }

    /**
     * Nachtrag zu D-97/#94: alle vollständigen, noch unsignierten Monate bis
     * zum aktuellen Monat in einem Vorgang signieren.
     *
     * Der Zeitraum ist das angeforderte Jahr (Default: aktuelles Buchungsjahr)
     * von Januar bis zum aktuellen Monat; ein früheres Jahr wird vollständig
     * (1–12) betrachtet. Jeder Monat ohne vorhandene Signatur durchläuft
     * dieselbe Vollständigkeitsprüfung wie {@see self::store()}: vollständige
     * Monate werden signiert, unvollständige als `skipped` mit Grund
     * `missing_receipts` gemeldet (kein Fehler). Vorhandene Signaturen —
     * auch die eines anderen Brands — bleiben unangetastet. Der Aufruf ist
     * idempotent.
     */
    public function signAll(Request $request): JsonResponse
    {
        $data = $request->validate([
            'year' => $this->yearRule(),
            'ea_document_id' => 'nullable|integer',
            'provider' => 'required|string|max:64',
            'status' => 'nullable|in:pending,signed,failed',
            'note' => 'nullable|string|max:2000',
        ]);

        if (! empty($data['ea_document_id'])) {
            EaDocument::forCurrentBrand()->findOrFail((int) $data['ea_document_id']);
        }

        $year = (int) ($data['year'] ?? EaYear::currentOrLast());
        $status = $data['status'] ?? 'signed';

        $created = [];
        $skipped = [];

        foreach ($this->plan($year) as $row) {
            $month = (int) $row['month'];

            if ($row['action'] === 'skip') {
                $entry = ['year' => $year, 'month' => $month, 'reason' => $row['reason']];

                if (isset($row['missing_receipts'])) {
                    $entry['missing_receipts'] = $row['missing_receipts'];
                    $entry['count'] = $row['count'];
                }

                $skipped[] = $entry;

                continue;
            }

            // firstOrCreate statt updateOrCreate: hat ein paralleler Aufruf den
            // Monat inzwischen angelegt, wird dessen Signatur weder überschrieben
            // noch auditiert, sondern als `already_signed` gemeldet.
            $signature = EaSignature::firstOrCreate(
                [
                    'brand' => BrandRegistry::currentId(),
                    'year' => $year,
                    'month' => $month,
                ],
                [
                    'ea_document_id' => isset($data['ea_document_id']) ? (int) $data['ea_document_id'] : null,
                    'provider' => $data['provider'],
                    'status' => $status,
                    'signed_at' => $status === 'signed' ? now() : null,
                    'note' => $data['note'] ?? null,
                ],
            );

            if (! $signature->wasRecentlyCreated) {
                $skipped[] = [
                    'year' => $year,
                    'month' => $month,
                    'reason' => 'already_signed',
                ];

                continue;
            }

            // Nur die hier tatsächlich neu angelegte Signatur wird auditiert.
            EaAuditLog::create([
                'brand' => BrandRegistry::currentId(),
                'user_id' => auth('api')->id(),
                'action' => 'signed',
                'subject_type' => 'ea_signature',
                'subject_id' => $signature->id,
                'payload' => [
                    'year' => $signature->year,
                    'month' => $signature->month,
                    'provider' => $signature->provider,
                    'status' => $signature->status,
                    'is_test' => $this->isTest($signature->provider),
                ],
            ]);

            $created[] = $this->serialize($signature->refresh());
        }

        return response()->json([
            'created' => $created,
            'skipped' => $skipped,
            'count' => count($created),
        ]);
    }

    /**
     * #251: dieselbe Auswahl wie {@see self::signAll()} ohne Schreibzugriff.
     *
     * Der Bestätigungsdialog nennt damit vor dem Klick die betroffenen Monate
     * und ihren Status; die Regeln (vollständig, bis zum aktuellen Monat,
     * bereits signiert bleibt unverändert) kommen aus derselben Funktion wie
     * der Lauf selbst.
     */
    public function signAllPreview(Request $request): JsonResponse
    {
        $data = $request->validate([
            'year' => $this->yearRule(),
        ]);

        $year = (int) ($data['year'] ?? EaYear::currentOrLast());
        $months = $this->plan($year);

        return response()->json([
            'year' => $year,
            'months' => $months,
            'count' => count(array_filter(
                $months,
                static fn (array $row): bool => $row['action'] === 'create',
            )),
        ]);
    }

    /**
     * Der Monatsplan für ein Jahr — einmal ausgewertet, von Vorschau und Lauf
     * gemeinsam verwendet.
     *
     * @return list<array{month:int, action:'create'|'skip', reason:?string, missing_receipts?:list<string>, count?:int}>
     */
    private function plan(int $year): array
    {
        $currentYear = (int) now()->format('Y');
        $lastMonth = $year < $currentYear ? 12 : min(12, (int) now()->format('n'));
        $rows = [];

        for ($month = 1; $month <= $lastMonth; $month++) {
            $existing = EaSignature::forCurrentBrand()
                ->where('year', $year)
                ->where('month', $month)
                ->first();

            if ($existing !== null) {
                $rows[] = ['month' => $month, 'action' => 'skip', 'reason' => 'already_signed'];

                continue;
            }

            $missing = $this->completeness->missingReceipts($year, $month);

            if ($missing !== []) {
                $rows[] = [
                    'month' => $month,
                    'action' => 'skip',
                    'reason' => 'missing_receipts',
                    'missing_receipts' => $missing,
                    'count' => count($missing),
                ];

                continue;
            }

            // #392-F3: wie im Einzel-Gate — ohne gebuchte Dezember-AfA wird
            // der Dezember nicht still mit-signiert.
            if ($month === 12 && $this->closingPreparation->hasPendingBusinessDepreciation($year)) {
                $rows[] = ['month' => $month, 'action' => 'skip', 'reason' => 'pending_afa'];

                continue;
            }

            $rows[] = ['month' => $month, 'action' => 'create', 'reason' => null];
        }

        return $rows;
    }

    private function isTest(string $provider): bool
    {
        return str_contains(mb_strtolower($provider), 'test');
    }

    /**
     * @return array<string, mixed>
     */
    private function serialize(EaSignature $signature): array
    {
        return [
            'id' => (int) $signature->id,
            'year' => (int) $signature->year,
            'month' => (int) $signature->month,
            'ea_document_id' => $signature->ea_document_id === null ? null : (int) $signature->ea_document_id,
            'provider' => $signature->provider,
            'status' => $signature->status,
            'signed_at' => $signature->signed_at?->toIso8601String(),
            'note' => $signature->note,
            'is_test' => $this->isTest($signature->provider),
        ];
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
