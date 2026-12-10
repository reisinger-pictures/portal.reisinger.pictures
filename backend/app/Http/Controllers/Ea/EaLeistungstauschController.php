<?php

declare(strict_types=1);

namespace App\Http\Controllers\Ea;

use App\Ea\Domain\JournalRules;
use App\Ea\Reference\EaYear;
use App\Http\Controllers\Controller;
use App\Models\EaEntry;
use App\Models\EaWarehouseEntry;
use App\Rules\NotFutureDate;
use App\Services\Ea\EaLeistungstauschService;
use App\Services\SettingResolver;
use Closure;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use InvalidArgumentException;

/**
 * EAR · Leistungstausch (D-115).
 *
 * Ein Benutzeraufruf bucht zwei Journalzeilen — Einnahme und Ausgabe — mit
 * derselben Belegnummer und denselben Stammdaten. Die fachliche Arbeit liegt
 * im {@see EaLeistungstauschService}; dieser Controller validiert den
 * expliziten Dialog-Payload, ruft den Service genau einmal auf und liefert
 * beide Zeilen in derselben Form wie die einzelnen Buchungsendpunkte.
 */
class EaLeistungstauschController extends Controller
{
    public function __construct(
        private readonly EaLeistungstauschService $service,
        private readonly SettingResolver $settings,
    ) {}

    public function store(Request $request): JsonResponse
    {
        $data = $request->validate([
            'year' => $this->yearRule(),
            'month' => 'required|integer|min:1|max:12',
            'day' => [
                'required',
                'integer',
                'min:1',
                'max:31',
                // #404: beide Buchungszeilen tragen dieses Datum — keine Zukunft.
                NotFutureDate::splitRule(
                    static fn (): array => [$request->input('year'), $request->input('month'), $request->input('day')],
                ),
                function (string $attribute, mixed $value, Closure $fail) use ($request): void {
                    $year = (int) $request->input('year');
                    $month = (int) $request->input('month');
                    if ($month >= 1 && $month <= 12
                        && (int) $value > (int) date('t', mktime(0, 0, 0, $month, 1, $year))) {
                        $fail('Der Tag liegt nicht im gewählten Monat.');
                    }
                },
            ],
            'description' => 'required|string|max:190',
            'receipt_no' => [
                'required',
                'string',
                'max:64',
                function (string $attribute, mixed $value, Closure $fail): void {
                    if (trim((string) $value) === '') {
                        $fail('Die Belegnummer darf nicht leer sein.');
                    }
                },
            ],
            'income' => 'required|array',
            'income.type' => 'required|string|max:190',
            'income.amount_cents' => 'required|integer|min:1',
            'income.business_share' => 'required|integer|min:0|max:100|multiple_of:5',
            'expense' => 'required|array',
            'expense.type' => 'required|string|max:190',
            'expense.amount_cents' => 'required|integer|min:1',
            'expense.business_share' => 'required|integer|min:0|max:100|multiple_of:5',
        ]);

        $data['receipt_no'] = trim((string) $data['receipt_no']);

        $entries = $this->service->create($data);

        return response()->json([
            'income' => $this->serialize($entries['income']),
            'expense' => $this->serialize($entries['expense']),
        ], 201);
    }

    /**
     * Gleiche Antwortform wie `EaEntryController::serialize()`, damit die UI
     * beide Zeilen ohne Sonderweg in die vorhandenen Buchungslisten einsortiert.
     *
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
            'project' => $entry->project?->name,
            'customer' => $entry->customer?->name,
            'receipt_no' => $entry->receipt_no,
            // #392-LOW (Serializer-Drift): Spiegel von `EaEntryController`.
            'own_receipt_no' => $entry->own_receipt_no,
            'external_id' => $entry->external_id,
            // #384: Spiegel von `EaEntryController::serialize()` — Altbuchungen
            // `invoice:<nummer>`, Vorbereitungsbuchungen `invoice-preparation:<id>`.
            // #393-LOW: ohne (nicht-leere) Nummer ist die Ursprungsbuchung
            // nicht zuordenbar — dann ist nichts korrigierbar.
            'correctable' => $entry->direction === 'income'
                && is_string($entry->receipt_no) && trim($entry->receipt_no) !== ''
                && is_string($entry->external_id)
                && (str_starts_with($entry->external_id, 'invoice:')
                    || str_starts_with($entry->external_id, 'invoice-preparation:')),
            'note' => $entry->note,
            'checks' => JournalRules::checks(
                array_merge($entry->toArray(), ['kind' => $entry->direction]),
                $this->journalContext($entry),
            ),
        ];
    }

    /**
     * D-108/EUE-042/043: der WEB-Check wird aus echten WEB-Zeilen desselben
     * Brands/Jahres/Monats beantwortet; im FSVG-Modus entfällt er.
     *
     * @return array{web_receipt_numbers: list<string>, sv_mode: string}
     */
    private function journalContext(EaEntry $entry): array
    {
        $webReceiptNumbers = EaWarehouseEntry::forCurrentBrand()
            ->where('year', $entry->year)
            ->where('month', $entry->month)
            ->pluck('receipt_no')
            ->filter(static fn (mixed $number): bool => is_string($number) && trim($number) !== '')
            ->map(static fn (string $number): string => trim($number))
            ->values()
            ->all();

        return [
            'web_receipt_numbers' => $webReceiptNumbers,
            'sv_mode' => (string) ($this->settings->get('ea_sv_mode', 'gsvg') ?? 'gsvg'),
        ];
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
}
