<?php

declare(strict_types=1);

namespace App\Http\Controllers\Ea;

use App\Ea\Reference\EaYear;
use App\Ea\Reference\ReferenceTables;
use App\Http\Controllers\Controller;
use App\Models\EaAuditLog;
use App\Models\EaEntry;
use App\Models\EaWarehouseEntry;
use App\Support\BrandRegistry;
use Closure;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Validation\Rule;
use InvalidArgumentException;

/**
 * EAR · Wareneingangsbuch (Portal #27, D-83b).
 *
 * Beträge sind ausschließlich ganze Cent. Der Wareneingang ist eine eigene
 * Summe im Monatsabschluss und wird nicht in die Buchungen gemischt. Die
 * WEB-Pflichtfelder und die Ausgaben-Art-Validierung folgen EUE-047; der
 * betriebliche Anteil kommt aus der gepinnten Ausgabenarten-Zuordnung (EUE-045)
 * und wird nie vom Client übernommen. D-109: nur die reine WEB-Dokumentation
 * einer vorhandenen A-Buchung darf ohne Art bleiben und erbt deren Anteil;
 * die Kennzahl bleibt unabhängig davon immer 9100 (EUE-099).
 */
class EaWarehouseController extends Controller
{
    public function index(Request $request): JsonResponse
    {
        $data = $request->validate([
            'year' => $this->yearRule(),
            'month' => 'nullable|integer|min:1|max:12',
        ]);

        $query = EaWarehouseEntry::forCurrentBrand();

        if (isset($data['year'])) {
            $query->where('year', (int) $data['year']);
        }

        if (isset($data['month'])) {
            $query->where('month', (int) $data['month']);
        }

        $entries = $query->orderBy('year')->orderBy('month')->orderBy('day')->orderBy('id')->get();

        return response()->json([
            'entries' => $entries->map(fn (EaWarehouseEntry $entry): array => $this->serialize($entry))->values(),
            'total_cents' => (int) $entries->sum('amount_cents'),
        ]);
    }

    public function store(Request $request): JsonResponse
    {
        $kinds = ReferenceTables::load()->expenseKinds();
        $receiptInput = $request->input('receipt_no');
        $receiptNo = is_string($receiptInput) ? trim($receiptInput) : '';
        $isWeReceipt = str_starts_with(strtoupper($receiptNo), 'WE');
        $linkedEntry = $isWeReceipt ? null : $this->linkedExpense($request, $receiptNo);

        $data = $request->validate([
            'year' => $this->yearRule(),
            'month' => 'required|integer|min:1|max:12',
            'day' => 'required|integer|min:1|max:31',
            'description' => 'required|string|max:190',
            'supplier' => 'required|string|max:190',
            'amount_cents' => 'required|integer|min:0',
            'receipt_no' => 'required|string|max:64',
            'expense_kind' => [
                $isWeReceipt || $linkedEntry === null ? 'required' : 'nullable',
                'string',
                'max:190',
                Rule::in(array_column($kinds, 'type')),
            ],
            // Nie eine Eingabe: der Anteil wird aus dem Katalog abgeleitet.
            'business_share' => 'prohibited',
        ], [
            'expense_kind.required' => $isWeReceipt
                ? 'Bei Belegnummern mit WE ist die Ausgaben-Art erforderlich.'
                : 'Ohne passende A-Buchung ist die Ausgaben-Art erforderlich.',
            'expense_kind.in' => 'Die Ausgaben-Art ist nicht definiert.',
        ]);

        $kind = isset($data['expense_kind']) ? (string) $data['expense_kind'] : '';
        if ($kind === '' && $linkedEntry === null) {
            // Nach der Validierung unreachable; nie still 100 % annehmen.
            abort(422, 'Ohne passende A-Buchung ist die Ausgaben-Art erforderlich.');
        }

        // D-109: die Art bestimmt den Anteil; fehlt sie, erbt die reine
        // Dokumentationszeile ihn von der zugehörigen A-Buchung (EUE-046).
        $share = $kind === ''
            ? (int) $linkedEntry->business_share
            : $this->businessShare($kind, $kinds);

        $entry = EaWarehouseEntry::create([
            'brand' => BrandRegistry::currentId(),
            'year' => (int) ($data['year'] ?? EaYear::currentOrLast()),
            'month' => (int) $data['month'],
            'day' => (int) $data['day'],
            'description' => $data['description'],
            'supplier' => $data['supplier'],
            'expense_kind' => $data['expense_kind'] ?? null,
            'amount_cents' => (int) $data['amount_cents'],
            'business_share' => $share,
            'receipt_no' => $data['receipt_no'],
        ]);

        EaAuditLog::create([
            'brand' => BrandRegistry::currentId(),
            'user_id' => auth('api')->id(),
            'action' => 'created',
            'subject_type' => 'ea_warehouse_entry',
            'subject_id' => $entry->id,
            'payload' => [
                'year' => $entry->year,
                'month' => $entry->month,
                'amount_cents' => $entry->amount_cents,
                'business_share' => $share,
                'expense_kind' => $entry->expense_kind,
                'linked_entry_id' => $linkedEntry?->id,
            ],
        ]);

        return response()->json(['entry' => $this->serialize($entry)], 201);
    }

    /**
     * EUE-045: der Anteil kommt aus der Ausgabenarten-Zuordnung. Ohne
     * hinterlegten Anteil gilt der volle Betrag (ODS: `IF(P="",1,P)`).
     * Eine leere Art erreicht diese Methode nicht mehr (D-109): dann erbt
     * die WEB-Zeile den Anteil der A-Buchung.
     *
     * @param  list<array{type: string, e1a: string|null, share_percent: int|null}>  $kinds
     */
    private function businessShare(string $kind, array $kinds): int
    {
        foreach ($kinds as $candidate) {
            if (($candidate['type'] ?? '') === $kind) {
                return $candidate['share_percent'] ?? 100;
            }
        }

        return 100;
    }

    /**
     * D-109/EUE-046: eine WEB-Zeile ohne WE-Präfix dokumentiert genau dann eine
     * A-Buchung, wenn dieselbe Belegnummer im selben Brand, Jahr und Monat als
     * Ausgabe existiert. Einnahmen und andere Zeiträume zählen nicht.
     */
    private function linkedExpense(Request $request, string $receiptNo): ?EaEntry
    {
        if ($receiptNo === '') {
            return null;
        }

        $year = $request->input('year') ?? EaYear::currentOrLast();
        $month = $request->input('month');

        if (! is_numeric($year) || ! is_numeric($month)) {
            return null;
        }

        return EaEntry::forCurrentBrand()
            ->where('direction', 'expense')
            ->where('year', (int) $year)
            ->where('month', (int) $month)
            ->where('receipt_no', $receiptNo)
            ->first();
    }

    /**
     * @return array<string, mixed>
     */
    private function serialize(EaWarehouseEntry $entry): array
    {
        return [
            'id' => (int) $entry->id,
            'year' => (int) $entry->year,
            'month' => (int) $entry->month,
            'day' => $entry->day === null ? null : (int) $entry->day,
            'description' => $entry->description,
            'supplier' => $entry->supplier,
            'expense_kind' => $entry->expense_kind,
            'business_share' => $entry->business_share === null ? null : (int) $entry->business_share,
            'amount_cents' => (int) $entry->amount_cents,
            'receipt_no' => $entry->receipt_no,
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
