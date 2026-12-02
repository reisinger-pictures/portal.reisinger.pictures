<?php

declare(strict_types=1);

namespace App\Services\Ea;

use App\Ea\Domain\DepreciationCalculator;
use App\Ea\Parity\RuleValues;
use App\Ea\Reference\KzCatalogue;
use App\Ea\Reference\ReferenceTables;
use App\Services\SettingResolver;
use App\Support\BrandRegistry;
use Illuminate\Validation\ValidationException;
use InvalidArgumentException;
use JsonException;

/**
 * EAR · Buchungsarten-Katalog (Portal #80/#81).
 *
 * Die gepinnten Referenztabellen bleiben unverändert und liefern den Fallback
 * für Brands ohne eigene Liste; ergänzt werden nur die zusätzlichen gepinnten
 * Ausgaben-Vorgaben aus {@see self::EXTRA_EXPENSE_DEFAULTS} und die
 * Einnahme-Vorgabe aus {@see self::EXTRA_INCOME_DEFAULTS}. Sobald ein Brand
 * unter `ea_kinds` speichert, ist seine gespeicherte Liste die vollständige,
 * autoritative Wunschliste: sie ersetzt die Vorgabe, statt sie zu ergänzen —
 * dasselbe Prinzip wie im `DatabaseSeeder`, dessen gespeicherte Werte die
 * gepinnten Werte überstimmen.
 * Gelesen wird über den `SettingResolver`, damit die Brand-Isolation nicht im
 * Katalog dupliziert werden muss. Anteile sind ganze Prozentzahlen in
 * 5-%-Schritten, Geld kommt hier nicht vor. Seit D-113 trägt jede Zeile
 * zusätzlich `default_life_years` (ganze Jahre 2–99 oder null); der Wert ist
 * nur bei Ausgabenarten mit AfA-Kennzahl zulässig und belegt beim Anlegen
 * eines Anlageguts die Nutzungsdauer vor. Die Zusatz-Vorgaben können ihn
 * ausdrücklich mitbringen (Kameras und Objektive je 5 Jahre, #288); die Zeilen
 * des gepinnten Artefakts lassen ihn leer.
 *
 * D-110: die gepinnten Namen werden erst in dieser Schicht bereinigt — ein
 * Suffix wie „Laptop 40% privat" wird zum eigenen Feld `share_percent = 60`
 * und der Name zu „Laptop". Das Artefakt bleibt byte-identisch. Die alten
 * Namen werden als Aliase gemerkt, damit Altdaten und CSV-Zeilen ihre Richtung
 * weiter auflösen; sie erscheinen nie in der Auswahl. Gespeicherte Brand-Listen
 * werden nicht bereinigt (D-111).
 */
class EaKindService
{
    public const SETTING_KEY = 'ea_kinds';

    /** @var list<string> */
    private const DIRECTIONS = ['expense', 'income'];

    /** Privatanteil im gepinnten Namen, z. B. „Handyvertrag 60% privat". */
    private const PRIVATE_SHARE_SUFFIX = '/\s+(\d{1,3})\s*%\s*privat\s*$/iu';

    /**
     * Zusätzliche gepinnte Ausgaben-Vorgaben.
     *
     * Diese Arten nutzt der Test-User, sie stehen aber nicht im gepinnten
     * Referenzartefakt (`ReferenceTablesData`); das Artefakt bleibt unverändert. Die
     * Liste gilt nur als Default, wenn der Brand keine eigene Liste gespeichert
     * hat — eine gespeicherte Brand-Liste bleibt vollständig autoritativ.
     * `9160` ist im Artefakt als Reise-Kennzahl belegt. D-114 pinnt die
     * Einlage-Arten serverseitig, damit sie nicht still auf den
     * Ausgaben-Fallback `9230` und den pauschalen 100-%-Anteil zurückfallen.
     * `Sacheinlagen` und `Nutzungseinlagen` tragen die AfA-Kennzahl `9130`
     * („Anlagegüter" im Kennzahlenkatalog), weil bewegliche private Güter über die
     * Nutzungsdauer abgeschrieben werden; die am selben Tag zuerst
     * festgelegte `9040`-Zuordnung dieser beiden Arten ist damit überholt.
     * `Leistungstausch` bleibt in beiden Richtungen `9040`, der
     * Betriebsanteil für alle drei Arten unverändert 60 %. #236 ergänzt
     * `Kameras` und `Objektive` mit KZ `9130`, ohne vorbelegten
     * Betriebsanteil, aber mit einer Vorgabe-Nutzungsdauer von je 5 Jahren
     * (#288); das gepinnte Artefakt bleibt unverändert.
     *
     * @var list<array{type: string, e1a: string|null, share_percent: int|null, default_life_years?: int|null}>
     */
    private const EXTRA_EXPENSE_DEFAULTS = [
        ['type' => 'Reisen/Diäten', 'e1a' => '9160', 'share_percent' => null],
        ['type' => 'Nächtigung', 'e1a' => '9160', 'share_percent' => null],
        ['type' => 'Sacheinlagen', 'e1a' => '9130', 'share_percent' => 60],
        ['type' => 'Nutzungseinlagen', 'e1a' => '9130', 'share_percent' => 60],
        ['type' => 'Leistungstausch', 'e1a' => '9040', 'share_percent' => 60],
        ['type' => 'Kameras', 'e1a' => '9130', 'share_percent' => null, 'default_life_years' => 5],
        ['type' => 'Objektive', 'e1a' => '9130', 'share_percent' => null, 'default_life_years' => 5],
    ];

    /**
     * Leistungstausch ist immer Einnahme **und** Ausgabe (D-114) und deshalb
     * in beiden gepinnten Listen vorhanden. Die Richtung kommt weiterhin aus
     * der Buchung; `directionFor()` lässt die Art bei Mehrdeutigkeit bewusst
     * unentschieden (fail closed).
     *
     * @var list<array{type: string, e1a: string|null, share_percent: int|null}>
     */
    private const EXTRA_INCOME_DEFAULTS = [
        ['type' => 'Leistungstausch', 'e1a' => '9040', 'share_percent' => null],
    ];

    /**
     * EUE-053: die zulässigen AfA-Kennzahlen, einmal je Instanz aus dem
     * gepinnten Regeltext aufgelöst.
     *
     * @var list<string>|null
     */
    private ?array $afaCodesMemo = null;

    /**
     * Markenbezogene Liste, damit eine Serie von Anlagegütern nicht je Zeile
     * dieselbe settings-Abfrage ausführt. `save()` leert den Cache; der Key
     * ist der Brand, weil der Service innerhalb eines Prozesses für mehrere
     * Marken verwendet werden kann.
     *
     * @var array<string, array{expense: list<array<string, mixed>>, income: list<array<string, mixed>>}>
     */
    private array $listsMemo = [];

    public function __construct(private readonly SettingResolver $resolver) {}

    /**
     * Die vollständige Liste je Richtung: die gespeicherte Brand-Liste, wenn
     * der Brand eine hat, sonst die gepinnten Vorgabewerte. Nur die Defaults
     * werden nach D-110 bereinigt; eine gespeicherte Liste bleibt autoritativ
     * und wird unverändert ausgeliefert (D-111). Aliase aus alten Namen sind
     * hier nie enthalten.
     *
     * @return array{
     *     expense: list<array{type: string, e1a: string|null, share_percent: int|null, default_life_years: int|null}>,
     *     income: list<array{type: string, e1a: string|null, share_percent: int|null, default_life_years: int|null}>
     * }
     */
    public function lists(): array
    {
        $brand = BrandRegistry::currentOrDefault()->value;
        if (isset($this->listsMemo[$brand])) {
            return $this->listsMemo[$brand];
        }

        $tables = ReferenceTables::load();
        $defaults = [
            'expense' => $this->cleanDefaults(array_merge($tables->expenseKinds(), self::EXTRA_EXPENSE_DEFAULTS), 'expense'),
            'income' => $this->cleanDefaults(array_merge($tables->incomeKinds(), self::EXTRA_INCOME_DEFAULTS), 'income'),
        ];
        $stored = $this->storedLists();

        $lists = [];

        foreach (self::DIRECTIONS as $direction) {
            $rows = $stored[$direction] ?? $defaults[$direction];

            $lists[$direction] = array_values(array_map(
                static function (array $row): array {
                    $life = $row['default_life_years'] ?? null;

                    return [
                        'type' => (string) ($row['type'] ?? ''),
                        'e1a' => $row['e1a'] ?? null,
                        'share_percent' => $row['share_percent'] ?? null,
                        // Legacy-Zeilen ohne den Schlüssel lesen als null;
                        // geschrieben wird strikt über validateRows().
                        'default_life_years' => is_int($life) ? $life : null,
                    ];
                },
                $rows,
            ));
        }

        return $this->listsMemo[$brand] = $lists;
    }

    /**
     * Bereinigt ausschließlich gepinnte Vorgaben: der Privatanteil wandert aus
     * dem Namen in `share_percent`, und eine ausdrücklich vorgegebene
     * Nutzungsdauer bleibt erhalten, wenn sie von einer AfA-Kennzahl gedeckt
     * wird. Ein unplausibler oder kein 5-%-Schritt lässt den überlieferten
     * Wert stehen — ein geratenes Feld wäre schlimmer als der gepinnte Wert.
     * Die Zeilen des gepinnten Artefakts haben kein `default_life_years` und
     * lesen daher weiterhin `null`.
     *
     * @param  list<array{type: string, e1a: string|null, share_percent: int|null, default_life_years?: int|null}>  $rows
     * @return list<array{type: string, e1a: string|null, share_percent: int|null, default_life_years: int|null}>
     */
    private function cleanDefaults(array $rows, string $direction): array
    {
        return array_map(function (array $row) use ($direction): array {
            $type = trim((string) ($row['type'] ?? ''));
            $share = $row['share_percent'] ?? null;
            $life = $row['default_life_years'] ?? null;
            $e1a = $row['e1a'] ?? null;

            if (preg_match(self::PRIVATE_SHARE_SUFFIX, $type, $matches) === 1) {
                $private = (int) $matches[1];
                $business = 100 - $private;
                $type = trim((string) preg_replace(self::PRIVATE_SHARE_SUFFIX, '', $type));

                if ($business >= 0 && $business <= 100 && $business % 5 === 0) {
                    $share = $business;
                }
            }

            // Dieselbe AfA-Prüfung wie beim Schreiben (D-113): ohne AfA-Kennzahl
            // oder in der Einnahme-Richtung bleibt die Vorgabe leer.
            $lifeAllowed = $direction === 'expense'
                && is_int($life)
                && $life >= 2
                && $life <= 99
                && is_string($e1a)
                && $this->isAfaCode($e1a);

            return [
                'type' => $type,
                'e1a' => $e1a,
                'share_percent' => $share,
                'default_life_years' => $lifeAllowed ? $life : null,
            ];
        }, $rows);
    }

    /**
     * Die Richtung einer kuratierten Buchungsart, `null` bei unbekannter Art.
     *
     * Der Vergleich normalisiert wie {@see self::key()}. Steht eine Art in
     * beiden Listen, ist die Richtung nicht ableitbar und der Aufrufer bleibt
     * bei seiner eigenen Prüfung — ein stilles Raten wäre falsch. Freitext-
     * Arten (CSV-Import, Altdaten) liefern ebenfalls `null`; sie sind keiner
     * Liste zugeordnet und bleiben zulässig.
     *
     * Alte Namen aus D-110 werden nur herangezogen, wenn kein aktueller Name
     * matcht. Damit lösen bestehende Buchungen und CSV-Zeilen mit „Laptop
     * 40% privat" weiterhin ihre Richtung auf, ohne dass der Alias in der
     * Auswahl erscheint oder eine entfernte Art still wiederhergestellt wird.
     */
    public function directionFor(string $kindType): ?string
    {
        return $this->resolveKind($kindType)['direction'] ?? null;
    }

    /**
     * Die eindeutige Katalogzeile zu einer Art — auch für Legacy-Namen aus
     * D-110. Der gelieferte Name ist der bereinigte, kanonische Name, damit
     * eine Buchung den Namens-Snapshot und nicht den Alias speichert. Ein
     * Alias ist nur ein Nachschlageeintrag für Altdaten und CSV-Zeilen, kein
     * Listeneintrag und keine Wiederherstellung einer entfernten Art.
     *
     * D-114/D-115: steht eine Art in beiden Listen („Leistungstausch"), ist
     * sie ohne Richtung bewusst mehrdeutig. Ein Schreibpfad mit bekannter
     * Richtung übergibt sie und erhält genau die Zeile dieser Richtung; die
     * Richtung bleibt damit Teil der Buchung und wird nicht geraten.
     *
     * @return array{direction: string, type: string, e1a: string|null}|null
     */
    public function resolveKind(string $kindType, ?string $preferredDirection = null): ?array
    {
        $key = $this->key($kindType);

        if ($key === '') {
            return null;
        }

        $matches = [];

        foreach ($this->lists() as $direction => $rows) {
            foreach ($rows as $row) {
                if ($this->key((string) ($row['type'] ?? '')) === $key) {
                    $matches[] = [
                        'direction' => (string) $direction,
                        'type' => (string) $row['type'],
                        'e1a' => $row['e1a'] ?? null,
                    ];

                    break;
                }
            }
        }

        if ($matches !== []) {
            if (count($matches) === 1) {
                return $matches[0];
            }

            if ($preferredDirection !== null) {
                foreach ($matches as $match) {
                    if ($match['direction'] === $preferredDirection) {
                        return $match;
                    }
                }
            }

            return null;
        }

        // Alte Namen stehen nur im gepinnten Artefakt, nie in `lists()`.
        $tables = ReferenceTables::load();
        $sources = [
            'expense' => $tables->expenseKinds(),
            'income' => $tables->incomeKinds(),
        ];

        foreach ($sources as $direction => $rows) {
            foreach ($rows as $row) {
                if ($this->key((string) ($row['type'] ?? '')) !== $key) {
                    continue;
                }

                $clean = $this->cleanDefaults([$row], $direction)[0];

                if ($this->key($clean['type']) === $key) {
                    continue;
                }

                $matches[] = [
                    'direction' => (string) $direction,
                    'type' => $clean['type'],
                    'e1a' => $clean['e1a'] ?? null,
                ];

                break;
            }
        }

        return count($matches) === 1 ? $matches[0] : null;
    }

    /**
     * Validiert beide Richtungen und schreibt die vollständigen Brand-Listen.
     * Genau diese Listen sind danach die Auswahl — es gibt keine versteckte
     * Wiederherstellung gelöschter oder gepinnter Einträge. Die `category`
     * einer Buchung ist der Namens-Snapshot aus D-107: das Entfernen einer Art
     * ändert keine bestehende Buchung und schreibt keinen Backfill.
     *
     * @param  array<string, mixed>  $lists
     *
     * @throws InvalidArgumentException bei ungültigen Einträgen oder Duplikaten
     * @throws ValidationException bei einer Kennzahl außerhalb des Katalogs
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
        // Die folgende Antwort muss die gerade gespeicherten Listen sehen.
        $this->listsMemo = [];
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
     * @return list<array{type: string, e1a: string|null, share_percent: int|null, default_life_years: int|null}>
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

            if ($e1a !== null) {
                if (! is_string($e1a) || trim($e1a) === '' || mb_strlen($e1a) > 190) {
                    throw new InvalidArgumentException(
                        sprintf('%s.e1a muss ein Text mit höchstens 190 Zeichen sein oder null.', $label)
                    );
                }

                $code = $this->canonicalKz($e1a);

                if ($code === null) {
                    throw ValidationException::withMessages([
                        sprintf('%s.%d.e1a', $direction, $index) => sprintf(
                            'Die Kennzahl "%s" ist nicht im Kennzahlenkatalog zulässig; bitte eine gültige Kennzahl wählen oder das Feld leer lassen.',
                            $e1a,
                        ),
                    ]);
                }

                // Bare Codes und Label-Formen („9160 - Reisen…", „E1B 9530 - …")
                // werden auf genau einen kanonischen Code normalisiert.
                $e1a = $code;
            }

            $share = $row['share_percent'] ?? null;

            if ($share !== null && (! is_int($share) || $share < 0 || $share > 100 || $share % 5 !== 0)) {
                throw new InvalidArgumentException(
                    sprintf('%s.share_percent muss eine ganze Prozentzahl in 5-%%-Schritten zwischen 0 und 100 sein.', $label)
                );
            }

            $life = $row['default_life_years'] ?? null;

            if ($life !== null) {
                if (! is_int($life) || $life < 2 || $life > 99) {
                    throw new InvalidArgumentException(
                        sprintf('%s.default_life_years muss eine ganze Zahl zwischen 2 und 99 sein oder null.', $label)
                    );
                }

                // Eine Vorgabe-Nutzungsdauer ist nur dort sinnvoll, wo die
                // Buchungsart eine Anlagegut-Kennzahl trägt; alles andere
                // landet nicht im Anlagenverzeichnis.
                if ($direction !== 'expense' || ! $this->isAfaCode($e1a)) {
                    throw new InvalidArgumentException(sprintf(
                        '%s.default_life_years: eine Vorgabe-Nutzungsdauer ist nur bei AfA-Kennzahlen (%s) zulässig.',
                        $label,
                        implode(', ', $this->afaCodes()),
                    ));
                }
            }

            $validated[] = [
                'type' => $type,
                'e1a' => $e1a,
                'share_percent' => $share,
                'default_life_years' => $life,
            ];
        }

        return $validated;
    }

    /**
     * Löst einen überlieferten Kennzahl-Wert auf genau einen Kanonischen Code
     * aus dem gepinnten Katalog auf. E1A-Codes werden nackt gespeichert;
     * E1B-Codes behalten zwingend ihr Präfix (`E1B 9530`, `E1B 9460`), weil
     * `E1Statement::codeFor()` und `JournalRules::isRental()` die Zugehörigkeit
     * ausschließlich daraus lesen — ein nacktes `9530` würde als E1A/9230
     * enden. Ein E1B-Code ohne Präfix wird daher mit Präfix versehen; ein Code
     * im Fließtext ist ungültig (fail closed). `null` bleibt ausdrücklich
     * erlaubt (D-107: private Einnahmen ohne KZ).
     */
    private function canonicalKz(string $value): ?string
    {
        $value = trim($value);
        $catalogue = (new KzCatalogue)->all();
        $allCodes = array_merge(
            $catalogue['expense_codes'],
            $catalogue['income_codes'],
            $catalogue['e1b_codes'],
        );

        if (preg_match('/^E1B\s*(\d{4})(?=\s|$|[-,\/])/iu', $value, $matches) === 1) {
            return in_array($matches[1], $allCodes, true)
                ? sprintf('E1B %s', $matches[1])
                : null;
        }

        if (preg_match('/^(?:E1A\s*)?(\d{4})(?=\s|$|[-,\/])/iu', $value, $matches) !== 1) {
            return null;
        }

        $code = $matches[1];

        // E1B gewinnt auch bei Codes, die zusätzlich in der E1A-Liste stehen
        // (z. B. 9530, 9135): ein nacktes E1B-Code lässt E1Statement die Zeile
        // als E1A/9230 buchen. Nur eindeutige E1A-Codes bleiben nackt.
        if (in_array($code, $catalogue['e1b_codes'], true)) {
            return sprintf('E1B %s', $code);
        }

        return in_array($code, $catalogue['expense_codes'], true)
            || in_array($code, $catalogue['income_codes'], true)
                ? $code
                : null;
    }

    /**
     * EUE-053: die zulässigen AfA-Kennzahlen stehen im gepinnten Regeltext,
     * nicht in einer zweiten Hardcoded-Liste — dieselbe Quelle wie
     * `EaAssetController::isAcceptedAssetCategoryCode()`. Die Reihenfolge ist
     * sortiert, damit die Fehlermeldung deterministisch bleibt.
     *
     * @return list<string>
     */
    private function afaCodes(): array
    {
        if ($this->afaCodesMemo === null) {
            $codes = (new DepreciationCalculator(new RuleValues))->afaCodes();
            sort($codes);

            $this->afaCodesMemo = $codes;
        }

        return $this->afaCodesMemo;
    }

    /**
     * Ein kanonischer Kennzahl-Code ist genau dann eine AfA-Kennzahl, wenn er
     * nach dem Abstreifen eines E1B-Präfixes (`E1B 9135`, `E1B 9500`) in
     * EUE-053 steht. Unbekannte oder fehlende Codes sind keine AfA-Kennzahl.
     */
    private function isAfaCode(?string $code): bool
    {
        if ($code === null) {
            return false;
        }

        $bare = str_starts_with(strtoupper($code), 'E1B')
            ? trim(substr($code, 3))
            : $code;

        return in_array($bare, $this->afaCodes(), true);
    }

    private function key(string $type): string
    {
        return mb_strtolower(trim($type));
    }
}
