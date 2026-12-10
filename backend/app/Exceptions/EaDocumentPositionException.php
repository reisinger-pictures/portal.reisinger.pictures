<?php

declare(strict_types=1);

namespace App\Exceptions;

use RuntimeException;

/**
 * Portal #59/D-90: eine Belegaufteilung oder Gruppenzuordnung verletzt die
 * Buchhaltungsregeln (Überallokation, doppelter Split, gebuchtes Jahr).
 * Der API-Layer bildet diese Ausnahme auf HTTP 422 ab.
 */
class EaDocumentPositionException extends RuntimeException
{
    public const DOUBLE_SPLIT_MESSAGE = 'Dieser Beleg wurde bereits aufgeteilt. Eine zweite Aufteilung ist nicht zulässig.';

    public const OVER_ALLOCATION_MESSAGE = 'Die Summe der Positionen darf den Belegbetrag nicht überschreiten.';

    public const BOOKED_MESSAGE = 'Ein Anlagegut mit gebuchtem Jahr kann keiner Gruppe zugeordnet werden.';

    /** #261: ein bereits gebuchter Beleg ist kein Kandidat für Anlagegüter. */
    public const LINKED_DOCUMENT_MESSAGE = 'Dieser Beleg ist bereits einer Buchung zugeordnet und kann nicht auf Anlagegüter aufgeteilt werden.';

    /** #397: eine signierte Monatsbericht-PDF ist Monatsnachweis, nie Anlagegut. */
    public const SIGNED_MONTHLY_MESSAGE = 'Eine signierte Monatsbericht-PDF kann nicht auf Anlagegüter aufgeteilt oder einer Gruppe zugeordnet werden.';

    /** #397: ein bestehendes Gut darf je Beleg nur eine Position tragen. */
    public const DUPLICATE_ASSET_POSITION_MESSAGE = 'Ein bestehendes Anlagegut kann je Beleg nur eine Position haben.';

    /** #397: neue Gruppe beim Split/Sammelzuordnen braucht Name und Anteil. */
    public const GROUP_SPEC_MESSAGE = 'Für eine neue Gruppe werden ein Gruppenname und ein Betriebsanteil in 5-%-Schritten von 0 bis 100 benötigt.';

    /** #397: die Sammelzuordnung braucht mindestens ein verknüpftes Gut. */
    public const NO_LINKED_ASSET_MESSAGE = 'Keiner der gewählten Belege ist mit einem Anlagegut verknüpft. Bitte zuerst ein Gut anlegen oder einen Beleg aufteilen.';
}
