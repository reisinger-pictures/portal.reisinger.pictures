<?php

declare(strict_types=1);

namespace App\Services\Ea;

use App\Ea\Support\Share;
use App\Http\Controllers\Ea\EaEntryController;
use App\Models\EaAuditLog;
use App\Models\EaEntry;
use App\Support\BrandRegistry;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\ValidationException;

/**
 * EAR · Leistungstausch als ein Vorgang mit zwei Journalsuiten (D-115).
 *
 * Ein Tausch ist wirtschaftlich eine Einnahme **und** eine Ausgabe: die
 * hingebende Leistung ist der Erlös, die empfangene Leistung die Ausgabe. Der
 * Dialog sendet beide Seiten ausdrücklich; dieser Service bucht sie in genau
 * einer Transaktion, damit nie nur eine Hälfte in den Journalen steht. Beide
 * Zeilen tragen dieselbe Belegnummer und dieselben Stammdaten (Jahr, Monat,
 * Tag, Beschreibung), ihre Beträge und Betriebsanteile bleiben unabhängig —
 * die Finanzamtsseite kann eine Barzahlungskomponente enthalten.
 *
 * Die Buchungsart wird gegen die brand-scoped gepflegte Liste der jeweiligen
 * Richtung aufgelöst (getrimmt, ohne Groß-/Kleinschreibung). Eine unbekannte
 * Art fällt geschlossen mit 422; es gibt keine Fallback-Art und keinen
 * erfundenen Anteil. Die Kennzahl kommt aus der aufgelösten Katalogzeile.
 *
 * Geld ist ausschließlich ganze Cent; der Betriebsbetrag entsteht einmal an
 * dieser Schreibgrenze über {@see Share::apply()} und wird mitgespeichert.
 */
final class EaLeistungstauschService
{
    public const AUDIT_ACTION = 'leistungstausch_created';

    public function __construct(private readonly EaKindService $kinds) {}

    /**
     * @param  array{
     *     year: int, month: int, day: int, description: string, receipt_no: string,
     *     income: array{type: string, amount_cents: int, business_share: int},
     *     expense: array{type: string, amount_cents: int, business_share: int}
     * }  $data
     * @return array{income: EaEntry, expense: EaEntry}
     *
     * @throws ValidationException wenn eine Seite keine definierte Katalogart ist
     */
    public function create(array $data): array
    {
        $lists = $this->kinds->lists();

        // Beide Seiten werden vor der Transaktion aufgelöst: eine unbekannte
        // Art lässt keinen Teilzustand entstehen.
        $incomeKind = $this->resolve($lists['income'], $data['income']['type'], 'income');
        $expenseKind = $this->resolve($lists['expense'], $data['expense']['type'], 'expense');

        return DB::transaction(function () use ($data, $incomeKind, $expenseKind): array {
            $income = EaEntry::create($this->attributes($data, 'income', $incomeKind));
            $expense = EaEntry::create($this->attributes($data, 'expense', $expenseKind));

            $this->audit($income, $expense);

            return ['income' => $income, 'expense' => $expense];
        });
    }

    /**
     * Eine Katalogzeile der Richtung. Der Vergleich normalisiert wie
     * {@see EaKindService::lists()}; gespeichert wird der kanonische Name der
     * Zeile, nicht die Eingabe.
     *
     * @param  list<array{type: string, e1a: string|null, share_percent: int|null, default_life_years: int|null}>  $rows
     * @return array{type: string, e1a: string|null}
     */
    private function resolve(array $rows, string $type, string $direction): array
    {
        $needle = mb_strtolower(trim($type));

        if ($needle !== '') {
            foreach ($rows as $row) {
                if (mb_strtolower(trim($row['type'])) === $needle) {
                    return ['type' => $row['type'], 'e1a' => $row['e1a'] ?? null];
                }
            }
        }

        throw ValidationException::withMessages([
            $direction.'.type' => sprintf(
                'Die Buchungsart "%s" ist keine definierte %s im Katalog.',
                trim($type),
                $direction === 'income' ? 'Einnahmenart' : 'Ausgabenart',
            ),
        ]);
    }

    /**
     * @param  array<string, mixed>  $data
     * @param  array{type: string, e1a: string|null}  $kind
     * @return array<string, mixed>
     */
    private function attributes(array $data, string $direction, array $kind): array
    {
        $side = $data[$direction];
        $amountCents = (int) $side['amount_cents'];
        $businessShare = (int) $side['business_share'];

        return [
            'brand' => BrandRegistry::currentId(),
            'year' => (int) $data['year'],
            'month' => (int) $data['month'],
            'day' => (int) $data['day'],
            'direction' => $direction,
            'kind_type' => $kind['type'],
            // D-107: die Kategorie ist der Namens-Snapshot der gewählten Art.
            'category' => $kind['type'],
            'description' => (string) $data['description'],
            // EUE-033/EUE-048: bei Anteil 0 bleibt die Kennzahl leer, damit
            // eine vollständig private Seite nicht in die KZ-Auswertung läuft.
            'e1a_code' => $businessShare > 0 ? $this->canonicalE1a($kind['e1a']) : null,
            'business_share' => $businessShare,
            'amount_cents' => $amountCents,
            'business_amount_cents' => Share::apply($amountCents, $businessShare),
            'receipt_no' => (string) $data['receipt_no'],
        ];
    }

    /**
     * Wie {@see EaEntryController}: E1B-Codes behalten
     * ihr Präfix, E1A-Codes werden nackt gespeichert. `null` bleibt `null`
     * (private Buchungen ohne Kennzahl).
     */
    private function canonicalE1a(?string $e1a): ?string
    {
        if ($e1a === null) {
            return null;
        }

        if (preg_match('/^E1B\s*(\d{4})/iu', $e1a, $matches) === 1) {
            return 'E1B '.$matches[1];
        }

        return preg_match('/\A\d+/', $e1a, $matches) === 1
            ? mb_substr($matches[0], 0, 8)
            : null;
    }

    private function audit(EaEntry $income, EaEntry $expense): void
    {
        EaAuditLog::create([
            'brand' => BrandRegistry::currentId(),
            'user_id' => auth('api')->id(),
            'action' => self::AUDIT_ACTION,
            'subject_type' => 'ea_entry',
            'subject_id' => $expense->id,
            'payload' => [
                'year' => (int) $income->year,
                'month' => (int) $income->month,
                'receipt_no' => $income->receipt_no,
                'income_entry_id' => (int) $income->id,
                'expense_entry_id' => (int) $expense->id,
                'income_amount_cents' => (int) $income->amount_cents,
                'expense_amount_cents' => (int) $expense->amount_cents,
                'income_business_share' => (int) $income->business_share,
                'expense_business_share' => (int) $expense->business_share,
            ],
        ]);
    }
}
