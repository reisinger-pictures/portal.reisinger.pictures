<?php

declare(strict_types=1);

namespace App\Http\Controllers\Ea;

use App\Ea\Reference\EaYear;
use App\Http\Controllers\Controller;
use App\Models\EaEntry;
use App\Models\EaInvoicePreparation;
use App\Models\User;
use App\Rules\NotFutureDate;
use App\Services\Ea\EaInvoicePreparationService;
use App\Support\BrandRegistry;
use Closure;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Validation\Rule;
use InvalidArgumentException;

/**
 * EAR · Vorbereitete Rechnungen (Portal #87).
 *
 * Die Vorbereitung ist ein Vormerkposten ohne Buchung. Erst `mark-paid` setzt
 * das Zahlungsdatum und erzeugt über die Rechnungsübernahme genau eine
 * Einnahme. Alle Zugriffe sind brand-scoped; fremde IDs liefern 404.
 */
class EaInvoicePreparationController extends Controller
{
    public function __construct(private readonly EaInvoicePreparationService $service) {}

    /**
     * #265: reine Vorschau ohne Reservierung — ein Abbruch lässt keine Lücke.
     */
    public function nextNumber(Request $request): JsonResponse
    {
        $data = $request->validate([
            'year' => $this->yearRule(),
        ]);

        return response()->json([
            'invoice_number' => $this->service->nextInvoiceNumber((int) $data['year']),
        ]);
    }

    public function index(Request $request): JsonResponse
    {
        $validated = $request->validate([
            'year' => 'nullable|integer',
        ]);

        $query = EaInvoicePreparation::forCurrentBrand();

        if (isset($validated['year'])) {
            $query->where('year', $validated['year']);
        }

        $preparations = $query
            ->orderByDesc('year')
            ->orderByDesc('month')
            ->orderByDesc('day')
            ->orderByDesc('id')
            ->get()
            ->map(fn (EaInvoicePreparation $preparation): array => $this->serialize($preparation))
            ->values();

        return response()->json(['preparations' => $preparations]);
    }

    public function store(Request $request): JsonResponse
    {
        $data = $request->validate([
            'invoice_number' => 'nullable|string|max:64',
            'year' => $this->yearRule(),
            'month' => 'required|integer|min:1|max:12',
            // #404: das Rechnungs-/Belegdatum darf nicht in der Zukunft liegen.
            'day' => [
                'required', 'integer', 'min:1', 'max:31',
                NotFutureDate::splitRule(
                    static fn (): array => [$request->input('year'), $request->input('month'), $request->input('day')],
                ),
            ],
            'amount_cents' => 'required|integer|min:1',
            'document_id' => [
                'nullable', 'integer', 'min:1',
                Rule::exists('ea_documents', 'id')->where('brand', BrandRegistry::currentId()),
            ],
            'note' => 'nullable|string|max:2000',
        ]);

        try {
            $preparation = $this->service->create($data);
        } catch (InvalidArgumentException $exception) {
            abort(422, $exception->getMessage());
        }

        return response()->json([
            'preparation' => $this->serialize($preparation->refresh()),
        ], 201);
    }

    public function markPaid(Request $request, int $id): JsonResponse
    {
        $preparation = EaInvoicePreparation::forCurrentBrand()->findOrFail($id);
        $data = $request->validate([
            // #404: eine Zahlung hat heute oder früher stattgefunden.
            'paid_date' => ['required', 'date_format:Y-m-d', new NotFutureDate],
        ]);

        try {
            $entry = $this->service->markPaid($preparation, $data['paid_date']);
        } catch (InvalidArgumentException $exception) {
            abort(422, $exception->getMessage());
        }

        return response()->json([
            'preparation' => $this->serialize($preparation->refresh()),
            'entry' => $entry instanceof EaEntry ? $this->serializeEntry($entry) : null,
        ]);
    }

    public function destroy(int $id): JsonResponse
    {
        $preparation = EaInvoicePreparation::forCurrentBrand()->findOrFail($id);

        /** @var User $actor */
        $actor = auth('api')->user();

        try {
            $this->service->destroy($preparation, $actor);
        } catch (InvalidArgumentException $exception) {
            abort(422, $exception->getMessage());
        }

        return response()->json(['success' => true]);
    }

    /**
     * @return array<int, mixed>
     */
    private function yearRule(): array
    {
        return [
            'required',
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

    /**
     * @return array<string, mixed>
     */
    private function serialize(EaInvoicePreparation $preparation): array
    {
        return [
            'id' => (int) $preparation->id,
            'invoice_number' => $preparation->invoice_number,
            'year' => (int) $preparation->year,
            'month' => (int) $preparation->month,
            'day' => (int) $preparation->day,
            'amount_cents' => (int) $preparation->amount_cents,
            'document_id' => $preparation->document_id === null ? null : (int) $preparation->document_id,
            'paid_at' => $preparation->paid_at?->toIso8601String(),
            'note' => $preparation->note,
        ];
    }

    /**
     * @return array<string, mixed>
     */
    private function serializeEntry(EaEntry $entry): array
    {
        return [
            'id' => (int) $entry->id,
            'year' => (int) $entry->year,
            'month' => (int) $entry->month,
            'day' => (int) $entry->day,
            'direction' => $entry->direction,
            'amount_cents' => (int) $entry->amount_cents,
            'receipt_no' => $entry->receipt_no,
            'external_id' => $entry->external_id,
            // #392-LOW (Serializer-Drift): Spiegel von `EaEntryController` —
            // eine bezahlte Vorbereitung mit Nummer ist korrigierbar.
            'correctable' => $entry->direction === 'income'
                && is_string($entry->receipt_no) && trim($entry->receipt_no) !== ''
                && is_string($entry->external_id)
                && (str_starts_with($entry->external_id, 'invoice:')
                    || str_starts_with($entry->external_id, 'invoice-preparation:')),
        ];
    }
}
