<?php

declare(strict_types=1);

namespace App\Services\Ea;

use App\Ea\Reference\ReferenceTables;
use App\Services\SettingResolver;
use App\Support\BrandRegistry;
use InvalidArgumentException;
use JsonException;

/**
 * EAR · Buchungsarten-Katalog (Portal #80/#81).
 *
 * Die gepinnten Referenztabellen bleiben unverändert und liefern den Fallback
 * für Brands ohne eigene Liste. Sobald ein Brand unter `ea_kinds` speichert,
 * ist seine gespeicherte Liste die vollständige, autoritative Wunschliste: sie
 * ersetzt die Vorgabe, statt sie zu ergänzen — dasselbe Prinzip wie im
 * `DatabaseSeeder`, dessen gespeicherte Werte die gepinnten Werte überstimmen.
 * Gelesen wird über den `SettingResolver`, damit die Brand-Isolation nicht im
 * Katalog dupliziert werden muss. Anteile sind ganze Prozentzahlen in
 * 5-%-Schritten, Geld kommt hier nicht vor.
 */
class EaKindService
{
    public const SETTING_KEY = 'ea_kinds';

    /** @var list<string> */
    private const DIRECTIONS = ['expense', 'income'];

    public function __construct(private readonly SettingResolver $resolver) {}

    /**
     * Die vollständige Liste je Richtung: die gespeicherte Brand-Liste, wenn
     * der Brand eine hat, sonst die gepinnten Vorgabewerte. Innerhalb einer
     * Richtung ist die Liste duplikatfrei; die Normalisierung ist
     * `mb_strtolower(trim(type))`.
     *
     * @return array{
     *     expense: list<array{type: string, e1a: string|null, share_percent: int|null}>,
     *     income: list<array{type: string, e1a: string|null, share_percent: int|null}>
     * }
     */
    public function lists(): array
    {
        $tables = ReferenceTables::load();
        $defaults = [
            'expense' => $tables->expenseKinds(),
            'income' => $tables->incomeKinds(),
        ];
        $stored = $this->storedLists();

        $lists = [];

        foreach (self::DIRECTIONS as $direction) {
            $rows = $stored[$direction] ?? $defaults[$direction];

            $lists[$direction] = array_values(array_map(
                static fn (array $row): array => [
                    'type' => (string) ($row['type'] ?? ''),
                    'e1a' => $row['e1a'] ?? null,
                    'share_percent' => $row['share_percent'] ?? null,
                ],
                $rows,
            ));
        }

        return $lists;
    }

    /**
     * Die Richtung einer kuratierten Buchungsart, `null` bei unbekannter Art.
     *
     * Der Vergleich normalisiert wie {@see self::key()}. Steht eine Art in
     * beiden Listen, ist die Richtung nicht ableitbar und der Aufrufer bleibt
     * bei seiner eigenen Prüfung — ein stilles Raten wäre falsch. Freitext-
     * Arten (CSV-Import, Altdaten) liefern ebenfalls `null`; sie sind keiner
     * Liste zugeordnet und bleiben zulässig.
     */
    public function directionFor(string $kindType): ?string
    {
        $key = $this->key($kindType);

        if ($key === '') {
            return null;
        }

        $matches = [];

        foreach ($this->lists() as $direction => $rows) {
            foreach ($rows as $row) {
                if ($this->key((string) ($row['type'] ?? '')) === $key) {
                    $matches[$direction] = true;

                    break;
                }
            }
        }

        return count($matches) === 1 ? array_key_first($matches) : null;
    }

    /**
     * Validiert beide Richtungen und schreibt die vollständigen Brand-Listen.
     *
     * @param  array<string, mixed>  $lists
     *
     * @throws InvalidArgumentException bei ungültigen Einträgen oder Duplikaten
     */
    public function save(array $lists): void
    {
        $normalized = [];

        foreach (self::DIRECTIONS as $direction) {
            $rows = $lists[$direction] ?? null;

            if (! is_array($rows)) {
                throw new InvalidArgumentException(
                    sprintf('Die Liste "%s" fehlt oder ist kein Array.', $direction)
                );
            }

            $normalized[$direction] = $this->validateRows(array_values($rows), $direction);
        }

        $this->resolver->set(
            self::SETTING_KEY,
            json_encode($normalized, JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE),
        );
    }

    /**
     * Gespeicherte Brand-Listen je Richtung; `null`, wenn der Brand für diese
     * Richtung keine eigene Liste gespeichert hat. Eine bewusst leer gespeicherte
     * Liste ist `[]` und damit autoritativ — sie darf nicht auf die gepinnten
     * Vorgaben zurückfallen.
     *
     * @return array{expense: list<array<string, mixed>>|null, income: list<array<string, mixed>>|null}
     */
    private function storedLists(): array
    {
        $missing = ['expense' => null, 'income' => null];
        $raw = $this->resolver->getForBrand(
            self::SETTING_KEY,
            BrandRegistry::currentOrDefault()->value,
        );

        if (! is_string($raw) || trim($raw) === '') {
            return $missing;
        }

        try {
            $decoded = json_decode($raw, true, 512, JSON_THROW_ON_ERROR);
        } catch (JsonException) {
            return $missing;
        }

        if (! is_array($decoded)) {
            return $missing;
        }

        $result = $missing;

        foreach (self::DIRECTIONS as $direction) {
            $rows = $decoded[$direction] ?? null;

            if (! is_array($rows)) {
                continue;
            }

            $result[$direction] = array_values(array_filter(
                $rows,
                static fn (mixed $row): bool => is_array($row)
                    && is_string($row['type'] ?? null)
                    && trim((string) $row['type']) !== '',
            ));
        }

        return $result;
    }

    /**
     * @param  list<mixed>  $rows
     * @return list<array{type: string, e1a: string|null, share_percent: int|null}>
     */
    private function validateRows(array $rows, string $direction): array
    {
        $validated = [];
        $seen = [];

        foreach ($rows as $index => $row) {
            $label = sprintf('%s[%d]', $direction, $index);

            if (! is_array($row)) {
                throw new InvalidArgumentException(sprintf('%s ist kein Objekt.', $label));
            }

            $type = $row['type'] ?? null;

            if (! is_string($type) || trim($type) === '' || mb_strlen(trim($type)) > 190) {
                throw new InvalidArgumentException(
                    sprintf('%s.type muss ein Text mit 1 bis 190 Zeichen sein.', $label)
                );
            }

            $type = trim($type);
            $key = $this->key($type);

            if (isset($seen[$key])) {
                throw new InvalidArgumentException(
                    sprintf('Die Buchungsart "%s" ist in "%s" doppelt vorhanden.', $type, $direction)
                );
            }

            $seen[$key] = true;

            $e1a = $row['e1a'] ?? null;

            if ($e1a !== null && (! is_string($e1a) || mb_strlen($e1a) > 190)) {
                throw new InvalidArgumentException(
                    sprintf('%s.e1a muss ein Text mit höchstens 190 Zeichen sein oder null.', $label)
                );
            }

            $share = $row['share_percent'] ?? null;

            if ($share !== null && (! is_int($share) || $share < 0 || $share > 100 || $share % 5 !== 0)) {
                throw new InvalidArgumentException(
                    sprintf('%s.share_percent muss eine ganze Prozentzahl in 5-%%-Schritten zwischen 0 und 100 sein.', $label)
                );
            }

            $validated[] = [
                'type' => $type,
                'e1a' => $e1a,
                'share_percent' => $share,
            ];
        }

        return $validated;
    }

    private function key(string $type): string
    {
        return mb_strtolower(trim($type));
    }
}
