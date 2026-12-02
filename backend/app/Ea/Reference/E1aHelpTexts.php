<?php

declare(strict_types=1);

namespace App\Ea\Reference;

use App\Ea\Data\HelpTextsData;

/**
 * EAR · Ausfüllhilfe je Kennzahl.
 *
 * Quelle sind die committeten Zeilen in `App\Ea\Data\HelpTextsData`
 * (generiert vom Generator `php artisan ea:export-data`,
 * Abschnitt 3, Issue #74). Die Tabelle ist reine Ausfüllhilfe, keine zweite
 * Regelquelle: die Spalte „Zelle" wird absichtlich nicht ausgeliefert, es wird
 * keine Berechnung aus den Texten abgeleitet.
 *
 * Davon getrennt ist {@see self::CORRECTIONS}: redaktionelle Korrekturen, die
 * nur den angezeigten Text ersetzen. Das gepinnte Artefakt bleibt unverändert;
 * die Korrekturen sind der Ort für Tippfehler und unbrauchbare Doppeltexte.
 */
final class E1aHelpTexts
{
    /**
     * #256: 9215 und 9217 trugen denselben Text mit dem Tippfehler
     * „Vermietung und Vermöglich"; 9134/9135 hatten gar keinen Hilfetext.
     * Die Texte benennen jetzt den fachlichen Unterschied und die Zuordnung.
     *
     * @var array<string, array{bezeichnung: string, hilfetext: string}>
     */
    private const CORRECTIONS = [
        '9134' => [
            'bezeichnung' => 'Degressive AfA',
            'hilfetext' => 'Abschreibung mit fallenden Jahresbeträgen (degressive AfA) für Wirtschaftsgüter, bei denen diese Methode zulässig ist. Die Abschreibung aus dem Anlagenverzeichnis wird hier zugeordnet; für Gebäude gilt Kennzahl 9135.',
        ],
        '9135' => [
            'bezeichnung' => 'Beschleunigte Gebäude-AfA',
            'hilfetext' => 'Beschleunigte Abschreibung für Gebäude, die Wohnzwecken dienen. Die Abschreibung aus dem Anlagenverzeichnis wird hier zugeordnet; für sonstige Wirtschaftsgüter gilt Kennzahl 9134.',
        ],
        '9215' => [
            'bezeichnung' => 'Arbeitsplatzpauschale (klein)',
            'hilfetext' => 'Kleine Arbeitsplatzpauschale: 25 € pro Monat, höchstens 300 € im Jahr. Steht zu, wenn für die betriebliche Tätigkeit kein anderer Raum zur Verfügung steht (E2 2024 Zahl 42, EStR 2000 RZ 1299), tatsächliche Kosten entstehen (nicht zwingend am Hauptwohnsitz, RZ 1298) und kein Arbeitszimmer (Kennzahl 9275) geltend gemacht wird (RZ 1300). Die Pauschale deckt wohnraumbezogene Aufwendungen wie Strom, Heizung, Beleuchtung oder AfA; Arbeitsmittel wie Computer und Drucker bleiben getrennt abzugsfähig. Für jeden vollen oder angefangenen Monat der Tätigkeit steht der Zwölftelbetrag zu. Beträge über 300 € gehören zur großen Pauschale (Kennzahl 9217). Im Formular E1A entscheidet das Feld E40 je nach Betrag zwischen 9215 und 9217.',
        ],
        '9217' => [
            'bezeichnung' => 'Arbeitsplatzpauschale (groß)',
            'hilfetext' => 'Große Arbeitsplatzpauschale: 100 € pro Monat, höchstens 1.200 € im Jahr. Nur zulässig, wenn keine anderen Einkünfte aus einer aktiven Erwerbstätigkeit erzielt werden, für die außerhalb der Wohnung ein anderer Raum zur Verfügung steht (Vermietung und Verpachtung zählen nicht), oder diese höchstens 12.816 € betragen (ändert sich jedes Jahr; E2 2024 Zahl 44, EStR 2000 RZ 1301). Im Übrigen gelten dieselben Voraussetzungen wie bei der kleinen Pauschale; ein Arbeitszimmer (Kennzahl 9275) schließt sie aus. Beträge bis 300 € gehören zur kleinen Pauschale (Kennzahl 9215). Im Formular E1A entscheidet das Feld E40 je nach Betrag zwischen 9215 und 9217.',
        ],
    ];

    /**
     * @return list<array{kz: string, bezeichnung: string, hilfetext: string}>
     */
    public static function all(): array
    {
        $rows = HelpTextsData::ROWS;

        foreach ($rows as $index => $row) {
            $correction = self::CORRECTIONS[$row['kz']] ?? null;

            if ($correction !== null) {
                $rows[$index] = [...$row, ...$correction];
            }
        }

        return $rows;
    }

    /**
     * @return array{kz: string, bezeichnung: string, hilfetext: string}|null
     */
    public static function forCode(string $code): ?array
    {
        foreach (self::all() as $row) {
            if ($row['kz'] === $code) {
                return $row;
            }
        }

        return null;
    }
}
