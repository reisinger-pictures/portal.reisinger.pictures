<?php

declare(strict_types=1);

namespace App\Http\Controllers\Ea;

use App\Http\Controllers\Controller;
use App\Models\EaAssetDocument;
use App\Models\EaAssetGroupYear;
use App\Models\EaAssetYear;
use App\Models\EaAuditLog;
use App\Models\EaDocument;
use App\Models\EaDocumentOcrAnalysis;
use App\Models\EaEntry;
use App\Models\EaHour;
use App\Models\EaInvoicePreparation;
use App\Models\EaMonthlyReport;
use App\Models\EaSignature;
use App\Models\EaTravelTrip;
use App\Models\EaWarehouseEntry;
use App\Support\BoundFileEncryption;
use App\Support\BrandRegistry;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;

/**
 * EAR · E2E-only state reset.
 *
 * The E2E suite shares one brand and one database per CI job. A closed month,
 * its signed PDF, or a signature row is irreversible server state: a later
 * spec in the same month observes it. These routes delete exactly the
 * month-scoped state of the **current brand** so a spec can start from an
 * untouched period without `migrate:fresh`.
 *
 * Registered only in `local`/`testing` (routes/api.php) and guarded here as
 * well, like {@see EaTestSignatureController}. No production equivalent
 * exists.
 */
final class EaTestStateController extends Controller
{
    public function resetMonth(Request $request): JsonResponse
    {
        abort_unless(app()->environment('local', 'testing'), 404);

        $data = $request->validate([
            'year' => 'required|integer|min:2000|max:2100',
            'month' => 'required|integer|min:1|max:12',
        ]);

        return $this->reset((int) $data['year'], (int) $data['month']);
    }

    public function resetYear(Request $request): JsonResponse
    {
        abort_unless(app()->environment('local', 'testing'), 404);

        $data = $request->validate([
            'year' => 'required|integer|min:2000|max:2100',
        ]);

        return $this->reset((int) $data['year'], null);
    }

    private function reset(int $year, ?int $month): JsonResponse
    {
        $brand = BrandRegistry::currentId();

        $entries = EaEntry::withTrashed()
            ->where('brand', $brand)
            ->where('year', $year)
            ->when($month !== null, static fn ($query) => $query->where('month', $month))
            ->get(['id']);

        $documents = EaDocument::query()
            ->where('brand', $brand)
            ->where('year', $year)
            ->when($month !== null, static fn ($query) => $query->where('month', $month))
            ->get(['id', 'storage_path', 'signed_storage_path']);

        $reports = EaMonthlyReport::query()
            ->where('brand', $brand)
            ->where('year', $year)
            ->when($month !== null, static fn ($query) => $query->where('month', $month))
            ->get(['id']);

        $signatureQuery = EaSignature::query()
            ->where('brand', $brand)
            ->where('year', $year)
            ->when($month !== null, static fn ($query) => $query->where('month', $month));
        $signatureCount = (clone $signatureQuery)->count();

        // Close-gate inputs: `EaMonthCompletenessService` counts warehouse
        // entries, travel trips and hours as rows that need a receipt. Leaving
        // them behind makes the next run of the same month see a missing-proof
        // blocker that belongs to the previous run.
        $warehouseEntries = EaWarehouseEntry::query()
            ->where('brand', $brand)
            ->where('year', $year)
            ->when($month !== null, static fn ($query) => $query->where('month', $month))
            ->get(['id']);

        $travelTrips = EaTravelTrip::query()
            ->where('brand', $brand)
            ->where('year', $year)
            ->when($month !== null, static fn ($query) => $query->where('month', $month))
            ->get(['id']);

        $hours = EaHour::query()
            ->where('brand', $brand)
            ->where('year', $year)
            ->when($month !== null, static fn ($query) => $query->where('month', $month))
            ->get(['id']);

        // Invoice preparations are soft-deletable and carry their own month,
        // so a month reset removes exactly that month and a year reset every
        // preparation of the year — including already soft-deleted rows.
        $invoicePreparations = EaInvoicePreparation::withTrashed()
            ->where('brand', $brand)
            ->where('year', $year)
            ->when($month !== null, static fn ($query) => $query->where('month', $month))
            ->get(['id']);

        $entryIds = $entries->pluck('id')->all();
        $documentIds = $documents->pluck('id')->all();
        $reportIds = $reports->pluck('id')->all();
        $warehouseEntryIds = $warehouseEntries->pluck('id')->all();
        $travelTripIds = $travelTrips->pluck('id')->all();
        $hourIds = $hours->pluck('id')->all();
        $invoicePreparationIds = $invoicePreparations->pluck('id')->all();

        $paths = $documents
            ->flatMap(static fn (EaDocument $document): array => [
                $document->storage_path,
                $document->signed_storage_path,
            ])
            ->filter(static fn (?string $path): bool => $path !== null && $path !== '')
            ->unique()
            ->values()
            ->all();

        DB::transaction(function () use (
            $brand,
            $year,
            $month,
            $signatureQuery,
            $entryIds,
            $documentIds,
            $reportIds,
            $warehouseEntryIds,
            $travelTripIds,
            $hourIds,
            $invoicePreparationIds,
        ): void {
            $this->deleteAuditRows($brand, $year, $month, $entryIds, $documentIds, $reportIds);

            $signatureQuery->delete();

            // The entries are about to be deleted. Reset every asset-year row
            // that points at one first: the FK's `nullOnDelete` would only
            // clear the id and leave the row looking booked.
            $this->unlinkBookedYears($brand, $entryIds);

            if ($documentIds !== []) {
                // Explicit, brand-scoped deletes for the rows whose foreign key
                // is only enforced by the database. The document delete would
                // cascade anyway; keeping these two explicit makes the reset
                // independent of the FK cascade mode.
                EaDocumentOcrAnalysis::query()
                    ->where('brand', $brand)
                    ->whereIn('ea_document_id', $documentIds)
                    ->delete();
                EaAssetDocument::query()
                    ->where('brand', $brand)
                    ->whereIn('ea_document_id', $documentIds)
                    ->delete();
            }

            EaDocument::query()->whereIn('id', $documentIds)->delete();

            if ($entryIds !== []) {
                // Bookings are soft-deletable in the product; the E2E reset
                // must remove them so a later run cannot resurrect them via
                // `withTrashed()` paths.
                EaEntry::withTrashed()->whereIn('id', $entryIds)->forceDelete();
            }

            EaMonthlyReport::query()->whereIn('id', $reportIds)->delete();

            if ($warehouseEntryIds !== []) {
                EaWarehouseEntry::query()->whereIn('id', $warehouseEntryIds)->delete();
            }

            if ($travelTripIds !== []) {
                EaTravelTrip::query()->whereIn('id', $travelTripIds)->delete();
            }

            if ($hourIds !== []) {
                EaHour::query()->whereIn('id', $hourIds)->delete();
            }

            if ($invoicePreparationIds !== []) {
                // Preparations are soft-deletable in the product; the reset
                // removes both the live and the soft-deleted rows.
                EaInvoicePreparation::withTrashed()
                    ->whereIn('id', $invoicePreparationIds)
                    ->forceDelete();
            }
        });

        if ($paths !== []) {
            Storage::disk(BoundFileEncryption::DISK)->delete($paths);
        }

        $period = $month === null
            ? sprintf('Das Jahr %d', $year)
            : sprintf('Der Monat %02d/%d', $month, $year);

        return response()->json([
            'success' => true,
            'message' => $period.' wurde zurückgesetzt.',
            'deleted' => [
                'entries' => count($entryIds),
                'documents' => count($documentIds),
                'monthly_reports' => count($reportIds),
                'signatures' => $signatureCount,
                'warehouse_entries' => count($warehouseEntryIds),
                'travel_trips' => count($travelTripIds),
                'hours' => count($hourIds),
                'invoice_preparations' => count($invoicePreparationIds),
            ],
        ]);
    }

    /**
     * Reset the asset-year rows that were booked from a deleted entry.
     *
     * `ea_entry_id` is `nullOnDelete`, so deleting the entry alone leaves the
     * annual row with `status = 'booked'` and `booked_at` set, and
     * `EaAssetController::hasBookedYear()` keeps reporting the year as booked
     * even though the booking is gone. The reset keeps the row and restores
     * the never-booked shape the schema default defines (`status = 'planned'`,
     * no entry, no booking timestamp).
     *
     * @param  list<int|string>  $entryIds
     */
    private function unlinkBookedYears(string $brand, array $entryIds): void
    {
        if ($entryIds === []) {
            return;
        }

        $unbooked = [
            'ea_entry_id' => null,
            'booked_at' => null,
            'status' => 'planned',
        ];

        EaAssetYear::query()
            ->where('brand', $brand)
            ->whereIn('ea_entry_id', $entryIds)
            ->update($unbooked);

        EaAssetGroupYear::query()
            ->where('brand', $brand)
            ->whereIn('ea_entry_id', $entryIds)
            ->update($unbooked);
    }

    /**
     * Remove the month's audit trail so a reset month is genuinely fresh.
     *
     * `EaMonthDirtyService` derives `dirty` and the effective proof boundary
     * from these rows; leaving a `month_dirtied` or `month_closed` behind would
     * make the next run see a stale proof even though the report and signed PDF
     * are gone. Both the month-specific payload and the deleted subject ids are
     * matched, and every query stays brand-scoped.
     *
     * @param  list<int|string>  $entryIds
     * @param  list<int|string>  $documentIds
     * @param  list<int|string>  $reportIds
     */
    private function deleteAuditRows(
        string $brand,
        int $year,
        ?int $month,
        array $entryIds,
        array $documentIds,
        array $reportIds,
    ): void {
        EaAuditLog::query()
            ->where('brand', $brand)
            ->where(function ($query) use ($year, $month, $entryIds, $documentIds, $reportIds): void {
                $query->where(function ($payloadQuery) use ($year, $month): void {
                    $payloadQuery->where('payload->year', $year);

                    if ($month !== null) {
                        $payloadQuery->where('payload->month', $month);
                    }
                });

                foreach ([
                    'ea_entry' => $entryIds,
                    'ea_document' => $documentIds,
                    'ea_monthly_report' => $reportIds,
                ] as $subjectType => $subjectIds) {
                    if ($subjectIds === []) {
                        continue;
                    }

                    $query->orWhere(function ($subjectQuery) use ($subjectType, $subjectIds): void {
                        $subjectQuery->where('subject_type', $subjectType)
                            ->whereIn('subject_id', $subjectIds);
                    });
                }
            })
            ->delete();
    }
}
