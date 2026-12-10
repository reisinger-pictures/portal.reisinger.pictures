<?php

declare(strict_types=1);

namespace App\Services\Ea;

use App\Ea\Reference\EaYear;
use App\Models\EaEntry;
use App\Models\EaInvoicePreparation;
use App\Models\ManualInvoiceNumberReservation;
use App\Models\User;
use App\Support\BrandRegistry;
use App\Support\PersistedMoney;
use DateTimeImmutable;
use Illuminate\Support\Facades\DB;
use InvalidArgumentException;

/**
 * EAR · Vorbereitete Rechnungen (Portal #87).
 *
 * Eine Vorbereitung ist buchhalterisch unwirksam, solange sie kein
 * Zahlungsdatum hat: sie steht nur in `ea_invoice_preparations` und erzeugt
 * keine `ea_entries`-Zeile. `markPaid()` übernimmt sie über den bestehenden
 * Rechnungsübernahmepfad und ist idempotent — ein zweiter Aufruf findet die
 * bereits gebuchte Zeile statt eine zweite anzulegen.
 *
 * Geld ist ausschließlich ganzzahliger Cent-Betrag. #384: die
 * Rechnungsvorbereitung entsteht ohne Nummer (`R-…` vergibt erst die
 * Abschlussvorbereitung); die externe ID der Buchung ist deshalb stabil
 * `invoice-preparation:<id>`, Altbuchungen mit `invoice:<nummer>` bleiben
 * unverändert auffindbar.
 */
class EaInvoicePreparationService
{
    public const PAID_DELETE_MESSAGE = 'Eine bezahlte Rechnungsvorbereitung kann nicht gelöscht werden.';

    /** #265: der manuelle Kreis ist `R-`, getrennt vom Onlineshop-Kreis `P-`. */
    private const CIRCLE = 'r';

    public function __construct(
        private readonly EaInvoiceTakeoverService $takeover,
        private readonly EaNumberSequenceService $sequences,
    ) {}

    /**
     * #265: reine Vorschau der nächsten `R-`-Nummer, ohne Reservierung.
     *
     * Das Jahr ist das der Rechnung, nicht das Panel-Jahr. Der Floor springt
     * über clientseitig erzeugte Bestandsnummern (`R-2026-347`), damit die
     * Reihe fortlaufend bleibt und keine alte Nummer überschrieben wird.
     */
    public function nextInvoiceNumber(int $year): string
    {
        $brand = BrandRegistry::currentId();
        $floor = $this->invoiceNumberFloor($brand, $year);
        // `peek()` nutzt den Floor nur ohne Zählerzeile; ein höherer
        // Altbestand darf die Vorschau nie auf eine belegte Nummer
        // zurückfallen lassen (RE-10: gedruckte manuelle Nummern haben
        // die Zeile bereits angehoben, Vorbereitungen ggf. noch nicht).
        $number = max($this->sequences->peek($brand, self::CIRCLE, $year, $floor), $floor + 1);

        return $this->formatNumber($year, $number);
    }

    /**
     * @param  array<string, mixed>  $data
     */
    public function create(array $data): EaInvoicePreparation
    {
        $brand = BrandRegistry::currentId();
        $year = (int) $data['year'];
        $month = (int) $data['month'];
        $day = (int) $data['day'];
        $amountCents = (int) $data['amount_cents'];

        // Die Übernahme erzeugt später eine Buchung; 2024/2025 sind reine
        // Regeljahre und keine Buchungsjahre.
        EaYear::assertBookable($year);

        if ($month < 1 || $month > 12 || $day < 1 || $day > 31) {
            throw new InvalidArgumentException('Ungültiges Buchungsdatum der Rechnungsvorbereitung.');
        }

        if ($amountCents < 1) {
            throw new InvalidArgumentException('Der Betrag der Rechnungsvorbereitung muss mindestens 0,01 € betragen.');
        }
        PersistedMoney::assertFitsCents($amountCents, 'invoice_preparation.amount_cents');

        $note = isset($data['note']) ? trim((string) $data['note']) : null;
        if ($note === '') {
            $note = null;
        }
        if ($note !== null && mb_strlen($note) > 2000) {
            throw new InvalidArgumentException('Die Notiz der Rechnungsvorbereitung ist zu lang.');
        }

        // #384: die Vorbereitung entsteht ohne Nummer; ein mitgelieferter
        // Wert wird verworfen. `R-<Jahr>-<NNN>` vergibt erst die
        // Abschlussvorbereitung (mit dem Floor aus dem Bestand unten).
        return EaInvoicePreparation::create([
            'brand' => $brand,
            'invoice_number' => null,
            'year' => $year,
            'month' => $month,
            'day' => $day,
            'amount_cents' => $amountCents,
            'document_id' => isset($data['document_id']) ? (int) $data['document_id'] : null,
            'note' => $note,
        ]);
    }

    private function formatNumber(int $year, int $number): string
    {
        return 'R-'.$year.'-'.EaNumberSequenceService::format($number);
    }

    /** Höchste dreistellige (oder längere) Nummer des Jahres im Altbestand. */
    private function invoiceNumberFloor(string $brand, int $year): int
    {
        // Include trashed rows: their number still holds the unique index, so
        // the preview must never suggest a number creation would reject.
        $numbers = EaInvoicePreparation::withTrashed()
            ->where('brand', $brand)
            ->where('invoice_number', 'like', 'R-'.$year.'-%')
            ->pluck('invoice_number');

        // RE-10: gedruckte manuelle Rechnungen haben den Zähler bereits
        // angehoben; ihre Nummern gehören trotzdem in den Floor, damit
        // die Vorschau eine reservierte Nummer nie erneut anbietet.
        $reserved = ManualInvoiceNumberReservation::where('brand', $brand)
            ->where('invoice_number', 'like', 'R-'.$year.'-%')
            ->pluck('invoice_number');
        $numbers = $numbers->concat($reserved);

        $floor = 0;
        foreach ($numbers as $number) {
            $suffix = $this->numberSuffix((string) $number, $year);
            if ($suffix !== null) {
                $floor = max($floor, $suffix);
            }
        }

        return $floor;
    }

    /** Nur `R-<Jahr>-<Ziffern>` zählt; alles andere ist eine fremde Nummer. */
    private function numberSuffix(string $invoiceNumber, int $year): ?int
    {
        $prefix = 'R-'.$year.'-';
        if (! str_starts_with($invoiceNumber, $prefix)) {
            return null;
        }

        $suffix = substr($invoiceNumber, strlen($prefix));

        // Nur echte Ziffernfolgen zählen; eine absurd lange Kette (Adversarial-
        // Eingabe, max. 64 Zeichen) würde beim Cast auf den int-Überlauf
        // springen und die Vorschau unbrauchbar machen.
        if ($suffix === '' || ! ctype_digit($suffix) || strlen($suffix) > 9) {
            return null;
        }

        return (int) $suffix;
    }

    /**
     * Setzt das Zahlungsdatum und bucht die Vorbereitung genau einmal.
     *
     * Ist die Vorbereitung bereits bezahlt, wird die vorhandene Buchung
     * zurückgegeben — es entsteht keine zweite Zeile und das ursprüngliche
     * Zahlungsdatum bleibt unverändert.
     *
     * Das Zahlungsdatum ist die Buchungsgrenze: ein Datum in einem Regeljahr
     * (2024/2025) dürfte keine Buchung erzeugen ({@see EaYear::accepts()}),
     * die Vorbereitung stünde danach aber als „bezahlt" ohne Buchung da.
     * Deshalb wird fail-closed geprüft und `paid_at` nur zusammen mit einer
     * wirklich angelegten Buchung gesetzt.
     */
    public function markPaid(EaInvoicePreparation $preparation, string $paidDate): ?EaEntry
    {
        $date = $this->parsePaidDate($paidDate);
        $year = (int) $date->format('Y');

        if (! EaYear::accepts($year)) {
            throw new InvalidArgumentException(sprintf(
                'Das Zahlungsdatum %s liegt in %d; Buchungen sind erst ab %d möglich.',
                $date->format('d.m.Y'),
                $year,
                EaYear::BOOKING_FROM,
            ));
        }

        if ($preparation->paid_at !== null) {
            return $this->findEntry($preparation);
        }

        $data = new EaInvoiceTakeoverData(
            // #384: stabil aus der Vorbereitungs-ID, nicht aus der Nummer,
            // die es vor der Abschlussvorbereitung noch nicht gibt.
            externalId: self::externalIdFor($preparation),
            source: EaInvoiceTakeoverData::SOURCE_MANUAL_INVOICE,
            invoiceNumber: $preparation->invoice_number,
            amountCents: (int) $preparation->amount_cents,
            year: $year,
            month: (int) $date->format('n'),
            day: (int) $date->format('j'),
            brand: BrandRegistry::normalizeId($preparation->brand) ?? BrandRegistry::currentId(),
        );

        return DB::transaction(function () use ($preparation, $date, $data): EaEntry {
            $entry = $this->takeover->takeover($data);

            if (! $entry instanceof EaEntry) {
                // Kein Weg darf „bezahlt" ohne Buchung hinterlassen: der
                // Skip-Grund der Übernahme ist im Audit sichtbar, der Aufruf
                // scheitert und `paid_at` bleibt unverändert.
                throw new InvalidArgumentException(
                    'Die Rechnung konnte nicht gebucht werden; die Rechnungsvorbereitung bleibt unbezahlt.'
                );
            }

            $preparation->update(['paid_at' => $date->format('Y-m-d').' 00:00:00']);

            return $entry;
        });
    }

    public function destroy(EaInvoicePreparation $preparation, User $actor): void
    {
        if ($preparation->paid_at !== null) {
            throw new InvalidArgumentException(self::PAID_DELETE_MESSAGE);
        }

        $preparation->deleteBy($actor);
    }

    private function parsePaidDate(string $paidDate): DateTimeImmutable
    {
        $date = DateTimeImmutable::createFromFormat('!Y-m-d', $paidDate);
        $errors = DateTimeImmutable::getLastErrors();

        if ($date === false
            || ($errors !== false && ($errors['warning_count'] > 0 || $errors['error_count'] > 0))
            || $date->format('Y-m-d') !== $paidDate) {
            throw new InvalidArgumentException('Ungültiges Zahlungsdatum der Rechnungsvorbereitung.');
        }

        return $date;
    }

    /** Stabiler Buchungsschlüssel einer Vorbereitung (#384). */
    public static function externalIdFor(EaInvoicePreparation $preparation): string
    {
        return 'invoice-preparation:'.$preparation->id;
    }

    private function findEntry(EaInvoicePreparation $preparation): ?EaEntry
    {
        $brand = BrandRegistry::normalizeId($preparation->brand);

        $entry = EaEntry::query()
            ->where('brand', $brand)
            ->where('external_id', self::externalIdFor($preparation))
            ->first();

        if ($entry instanceof EaEntry) {
            return $entry;
        }

        // Altbestand: vor #384 gebuchte Vorbereitungen tragen
        // `invoice:<nummer>` und bleiben byte-identisch auffindbar.
        if ($preparation->invoice_number !== null && $preparation->invoice_number !== '') {
            return EaEntry::query()
                ->where('brand', $brand)
                ->where('external_id', 'invoice:'.$preparation->invoice_number)
                ->first();
        }

        return null;
    }
}
