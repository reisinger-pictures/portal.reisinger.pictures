<?php

declare(strict_types=1);

namespace App\Services\Ea;

use App\Ea\Domain\E1Statement;
use App\Ea\Domain\JournalRules;
use App\Ea\Reference\EaYear;
use App\Ea\Support\EaReceiptNumberGuard;
use Barryvdh\DomPDF\Facade\Pdf;

/**
 * EAR · PDF-Erzeugung (Monatsbericht, Jahresbericht, Interne Ausgabe, Anlagenverzeichnis,
 * Nutzungseinlagen).
 *
 * Die Daten liegen bereits als ganze Cent vor; die Umrechnung in eine
 * Euro-Anzeige passiert ausschließlich hier an der Lesegrenze. Der Dienst
 * erzeugt HTML und übergibt es dem im Projekt bereits genutzten dompdf-
 * Renderer; er liest selbst keine Datenbank und kennt keine Marke — die
 * brand-scoped Abfrage liegt im Controller.
 */
final class EaPdfService
{
    /**
     * Beschriftungen der USt-Kennzahlen in der Reihenfolge des Formulars U30.
     * Die Texte stammen aus der Monatsübersicht der Clean-Room-Basis; das
     * Portal erfindet keine eigenen Bezeichnungen.
     */
    private const VAT_LABELS = [
        '000' => 'Gesamtbetrag der BMG',
        '016' => 'Umsätze als Kleinunternehmer BMG',
        '057' => 'Reverse Charge Ausgaben',
        '070' => 'Gesamt IG. Erwerbe BMG',
        '072' => 'IG. Erwerbe 20 % Steuersatz BMG',
        '073' => 'IG. Erwerbe 10 % Steuersatz BMG',
        '008' => 'IG. Erwerbe 13 % Steuersatz BMG',
    ];

    /**
     * @param  array<string, mixed>  $statement  Ergebnis von MonthStatement::build(), ergänzt um `receipt_documents`
     */
    public function monthly(array $statement): string
    {
        $year = (int) ($statement['year'] ?? 0);
        $month = (int) ($statement['month'] ?? 0);
        $totals = is_array($statement['totals'] ?? null) ? $statement['totals'] : [];
        $lines = is_array($statement['lines'] ?? null) ? $statement['lines'] : [];
        $e1 = is_array($statement['e1_by_code'] ?? null) ? $statement['e1_by_code'] : [];
        $vat = is_array($statement['vat'] ?? null) ? $statement['vat'] : [];
        $incomeTax = is_array($statement['income_tax'] ?? null) ? $statement['income_tax'] : [];
        $documents = is_array($statement['receipt_documents'] ?? null) ? $statement['receipt_documents'] : [];
        // #137: derselbe Gewinn wie in der Domäne; ein Teil-Statement ohne
        // `income_tax` fällt auf die Summenfelder zurück.
        $profitCents = (int) ($incomeTax['profit_cents'] ?? (
            (int) ($totals['income_cents'] ?? 0)
            - (int) ($totals['expense_cents'] ?? 0)
            - (int) ($totals['warehouse_cents'] ?? 0)
            - (int) ($totals['travel_cents'] ?? 0)
            - (int) ($totals['av_cents'] ?? 0)
            - (int) ($totals['vat_acquisition_cents'] ?? 0)
        ));

        $rows = '';

        foreach ($lines as $line) {
            if (! is_array($line)) {
                continue;
            }

            $rows .= '<tr>'
                .'<td>'.$this->text($line['type'] ?? '').'</td>'
                .'<td>'.$this->text($line['day'] ?? '').'</td>'
                .'<td>'.$this->text($line['description'] ?? '').'</td>'
                .'<td>'.$this->euro((int) ($line['amount_cents'] ?? 0)).'</td>'
                .'<td>'.$this->text(trim((string) ($line['receipt_no'] ?? ''))).'</td>'
                .'</tr>';
        }

        $documentRows = $this->receiptDirectoryRows($documents);
        $codes = '';

        foreach (['E1A', 'E1B'] as $group) {
            foreach (is_array($e1[$group] ?? null) ? $e1[$group] : [] as $code => $amount) {
                $codes .= '<tr><td>'.$this->text($group).'</td><td>'.$this->text($code).'</td>'
                    .'<td>'.$this->euro(E1Statement::netOf($amount)).'</td></tr>';
            }
        }

        $ruleNotice = EaYear::effective($year) === $year
            ? ''
            : '<p>Regelbasis: '.$this->text(EaYear::effective($year))
                .' (für '.$this->text($year).' ist keine eigene Regelbasis gepflegt).</p>';

        $html = $this->document('Monatsbericht '.$month.'/'.$year,
            '<h1>Monatsbericht</h1>'
            .'<p>Zeitraum: '.$this->text($month).'/'.$this->text($year).'</p>'
            .$ruleNotice
            .$this->table(['Kennzahl', 'Wert'], [
                '<tr><td>Betriebliche Einnahmen</td><td>'.$this->euro((int) ($totals['income_cents'] ?? 0)).'</td></tr>'
                .'<tr><td>Betriebliche Ausgaben</td><td>'.$this->euro((int) ($totals['expense_cents'] ?? 0)).'</td></tr>'
                .'<tr><td>Gewinn</td><td>'.$this->euro($profitCents).'</td></tr>'
                .'<tr><td>Wareneingang</td><td>'.$this->euro((int) ($totals['warehouse_cents'] ?? 0)).'</td></tr>'
                .'<tr><td>Reisekosten</td><td>'.$this->euro((int) ($totals['travel_cents'] ?? 0)).'</td></tr>'
                .'<tr><td>Abschreibung (AfA)</td><td>'.$this->euro((int) ($totals['av_cents'] ?? 0)).'</td></tr>'
                .'<tr><td>Erwerbsteuer</td><td>'.$this->euro((int) ($totals['vat_acquisition_cents'] ?? 0)).'</td></tr>'
                .'<tr><td>Umsatzsteuer</td><td>'.$this->euro((int) ($totals['vat_cents'] ?? 0)).'</td></tr>'
                .'<tr><td>Stunden</td><td>'.$this->text($totals['hours_minutes'] ?? 0).'</td></tr>',
            ])
            .'<h2>Buchungen</h2>'
            .($rows === '' ? '<p>Keine Buchungen im Zeitraum.</p>' : '')
            .$this->table(['Art', 'Tag', 'Beschreibung', 'Betrag', 'Beleg'], $rows)
            .'<h2>Belege</h2>'
            .($documentRows === [] ? '<p>Keine Belege im Zeitraum.</p>' : '')
            .$this->table(['Belegnummer', 'Dateiname'], $documentRows)
            .'<p>Das Verzeichnis ersetzt nicht die Aufbewahrung der Belege (§ 11 Abs. 2 UStG / § 132 BAO).</p>'
            .'<h2>Kennzahlen</h2>'
            .$this->table(['Gruppe', 'Kennzahl', 'Betrag'], $codes)
            .$this->vatSection($vat)
        );

        return $this->render($html);
    }

    /**
     * Jahresbericht: dieselben Kennzahlen wie im Monatsbericht, ergänzt um
     * Monatsübersicht, alle Buchungszeilen des Jahres, E1- und USt-Kennzahlen.
     *
     * @param  array<string, mixed>  $statement  Ergebnis von EaYearStatementService::build()
     */
    public function annual(int $year, array $statement): string
    {
        $totals = is_array($statement['totals'] ?? null) ? $statement['totals'] : [];
        $months = is_array($statement['months'] ?? null) ? $statement['months'] : [];
        $lines = is_array($statement['lines'] ?? null) ? $statement['lines'] : [];
        $e1 = is_array($statement['e1_by_code'] ?? null) ? $statement['e1_by_code'] : [];
        $vat = is_array($statement['vat'] ?? null) ? $statement['vat'] : [];
        $profitCents = (int) ($statement['profit_cents'] ?? 0);
        $entryCount = (int) ($statement['entry_count'] ?? 0);

        $monthRows = '';

        foreach ($months as $row) {
            if (! is_array($row)) {
                continue;
            }

            $month = (int) ($row['month'] ?? 0);
            $monthRows .= '<tr>'
                .'<td>'.$this->monthName($month).'</td>'
                .'<td>'.$this->euro((int) ($row['income_cents'] ?? 0)).'</td>'
                .'<td>'.$this->euro((int) ($row['expense_cents'] ?? 0)).'</td>'
                .'<td>'.$this->euro((int) ($row['profit_cents'] ?? 0)).'</td>'
                .'<td>'.$this->text($row['count'] ?? 0).'</td>'
                .'</tr>';
        }

        $rows = '';

        foreach ($lines as $line) {
            if (! is_array($line)) {
                continue;
            }

            $rows .= '<tr>'
                .'<td>'.$this->monthName((int) ($line['month'] ?? 0)).'</td>'
                .'<td>'.$this->text($line['type'] ?? '').'</td>'
                .'<td>'.$this->text($line['day'] ?? '').'</td>'
                .'<td>'.$this->text($line['description'] ?? '').'</td>'
                .'<td>'.$this->euro((int) ($line['amount_cents'] ?? 0)).'</td>'
                .'</tr>';
        }

        $codes = '';

        foreach (['E1A', 'E1B'] as $group) {
            foreach (is_array($e1[$group] ?? null) ? $e1[$group] : [] as $code => $amount) {
                $codes .= '<tr><td>'.$this->text($group).'</td><td>'.$this->text($code).'</td>'
                    .'<td>'.$this->euro(E1Statement::netOf($amount)).'</td></tr>';
            }
        }

        $ruleNotice = EaYear::effective($year) === $year
            ? ''
            : '<p>Regelbasis: '.$this->text(EaYear::effective($year))
                .' (für '.$this->text($year).' ist keine eigene Regelbasis gepflegt).</p>';

        $html = $this->document('Jahresbericht '.$year,
            '<h1>Jahresbericht</h1>'
            .'<p>Jahr: '.$this->text($year).'</p>'
            .$ruleNotice
            .$this->table(['Kennzahl', 'Wert'], [
                '<tr><td>Betriebliche Einnahmen</td><td>'.$this->euro((int) ($totals['income_cents'] ?? 0)).'</td></tr>'
                .'<tr><td>Betriebliche Ausgaben</td><td>'.$this->euro((int) ($totals['expense_cents'] ?? 0)).'</td></tr>'
                .'<tr><td>Gewinn</td><td>'.$this->euro($profitCents).'</td></tr>'
                .'<tr><td>Wareneingang</td><td>'.$this->euro((int) ($totals['warehouse_cents'] ?? 0)).'</td></tr>'
                .'<tr><td>Reisekosten</td><td>'.$this->euro((int) ($totals['travel_cents'] ?? 0)).'</td></tr>'
                .'<tr><td>Abschreibung (AfA)</td><td>'.$this->euro((int) ($totals['av_cents'] ?? 0)).'</td></tr>'
                .'<tr><td>Erwerbsteuer</td><td>'.$this->euro((int) ($totals['vat_acquisition_cents'] ?? 0)).'</td></tr>'
                .'<tr><td>Umsatzsteuer</td><td>'.$this->euro((int) ($totals['vat_cents'] ?? 0)).'</td></tr>'
                .'<tr><td>Stunden</td><td>'.$this->text($totals['hours_minutes'] ?? 0).'</td></tr>'
                .'<tr><td>Buchungen</td><td>'.$this->text($entryCount).'</td></tr>',
            ])
            .'<h2>Monatsübersicht</h2>'
            .$this->table(['Monat', 'Einnahmen', 'Ausgaben', 'Gewinn', 'Buchungen'], $monthRows)
            .'<h2>Buchungen</h2>'
            .($rows === '' ? '<p>Keine Buchungen im Zeitraum.</p>' : '')
            .$this->table(['Monat', 'Art', 'Tag', 'Beschreibung', 'Betrag'], $rows)
            .'<h2>Kennzahlen</h2>'
            .$this->table(['Gruppe', 'Kennzahl', 'Betrag'], $codes)
            .$this->vatSection($vat)
        );

        return $this->render($html);
    }

    /**
     * D-131: der Beleg der Nutzungseinlage (Art A) teilte sich früher den
     * Endpunkt mit der internen Ausgabe. Der eigene Dienstname bildet die
     * eindeutige Vertragsgrenze, rendert aber weiterhin byte-identisch denselben
     * Beleg — Bestandsschutz für abgelegte und verlinkte PDFs.
     */
    public function nutzungseinlageBeleg(int $year, int $month, string $description, int $amountCents): string
    {
        return $this->interneAusgabe($year, $month, $description, $amountCents);
    }

    /**
     * #466: Sammelbeleg der Nutzungseinlagen des Jahrs. Eine Zeile je
     * Jahreszeile mit vergebener `NE-`-Nummer (Einzelgut oder private
     * Gruppe): Name, theoretische AfA, Nutzungsanteil, Belegnummer,
     * Beleg-Betrag und Buchungsstatus, mit Summe der Beleg-Beträge. Die
     * `NE-`-Nummern bleiben die Zeilen-Referenz der Buchungen und der
     * Änderungsbelege (`NEÄ-…`).
     *
     * @param  list<array{name: string, theoretical_cents: int, usage_percent: int, beleg_no: string, beleg_cents: int, booking_status: string}>  $lines
     */
    public function nutzungseinlagenSammelbeleg(int $year, string $receiptNo, array $lines): string
    {
        $rows = '';
        $sum = 0;

        foreach ($lines as $line) {
            $sum += (int) ($line['beleg_cents'] ?? 0);
            $rows .= '<tr>'
                .'<td>'.$this->text($line['name'] ?? '').'</td>'
                .'<td>'.$this->euro((int) ($line['theoretical_cents'] ?? 0)).'</td>'
                .'<td>'.$this->text((int) ($line['usage_percent'] ?? 0)).' %</td>'
                .'<td>'.$this->text($line['beleg_no'] ?? '').'</td>'
                .'<td>'.$this->euro((int) ($line['beleg_cents'] ?? 0)).'</td>'
                .'<td>'.$this->text($line['booking_status'] ?? '').'</td>'
                .'</tr>';
        }

        $rows .= '<tr><td>Summe</td><td></td><td></td><td></td>'
            .'<td>'.$this->euro($sum).'</td><td></td></tr>';

        $html = $this->document('Sammelbeleg Nutzungseinlagen '.$receiptNo,
            '<h1>Sammelbeleg der Nutzungseinlagen</h1>'
            .'<p>Jahr: '.$this->text($year).' · Belegnummer: '.$this->text($receiptNo).'</p>'
            .$this->table(
                ['Anlagegut', 'Theoretische AfA', 'Nutzungsanteil', 'Belegnummer', 'Beleg-Betrag', 'Buchungsstatus'],
                $rows,
            )
            .'<p>Die Belegnummern der Zeilen bleiben die Referenz der 31.12.-Buchungen und der Änderungsbelege.</p>'
        );

        return $this->render($html);
    }

    /**
     * #466: Sammelbeleg der Abschreibungen des Jahrs. Zeilen sind die
     * tatsächlich gebuchten 31.12.-AfA-Buchungen: betriebliche AfA je
     * Anlagegut und die Nutzungseinlagen-Buchungen (Einzelgut und Gruppe).
     * Jede Buchung erscheint genau einmal; die Summen sind Teilsummen je
     * Herkunft und die Gesamtsumme. Änderungsbuchungen (`NEÄ-…`) bleiben
     * eigene Änderungsbelege und sind hier nicht enthalten.
     *
     * @param  list<array{name: string, amount_cents: int, entry_ref: string}>  $businessLines
     * @param  list<array{name: string, amount_cents: int, entry_ref: string}>  $neLines
     */
    public function abschreibungenSammelbeleg(int $year, string $receiptNo, array $businessLines, array $neLines): string
    {
        $renderLines = function (array $lines, int &$subtotal): string {
            $rows = '';

            foreach ($lines as $line) {
                $amount = (int) ($line['amount_cents'] ?? 0);
                $subtotal += $amount;
                $rows .= '<tr>'
                    .'<td>'.$this->text($line['name'] ?? '').'</td>'
                    .'<td>'.$this->euro($amount).'</td>'
                    .'<td>'.$this->text($line['entry_ref'] ?? '').'</td>'
                    .'</tr>';
            }

            return $rows;
        };

        $businessSubtotal = 0;
        $businessRows = $renderLines($businessLines, $businessSubtotal);
        $neSubtotal = 0;
        $neRows = $renderLines($neLines, $neSubtotal);

        $html = $this->document('Sammelbeleg Abschreibungen '.$receiptNo,
            '<h1>Sammelbeleg der Abschreibungen</h1>'
            .'<p>Jahr: '.$this->text($year).' · Belegnummer: '.$this->text($receiptNo).'</p>'
            .'<h2>Betriebliche AfA</h2>'
            .$this->table(['Anlagegut', 'Betrag', 'Buchungsreferenz'], $businessRows)
            .'<h2>Nutzungseinlagen (31.12.)</h2>'
            .$this->table(['Anlagegut', 'Betrag', 'Buchungsreferenz'], $neRows)
            .$this->table(['Art', 'Betrag'], [
                '<tr><td>Betriebliche AfA</td><td>'.$this->euro($businessSubtotal).'</td></tr>'
                .'<tr><td>Nutzungseinlagen (31.12.)</td><td>'.$this->euro($neSubtotal).'</td></tr>'
                .'<tr><td>Gesamt</td><td>'.$this->euro($businessSubtotal + $neSubtotal).'</td></tr>',
            ])
        );

        return $this->render($html);
    }

    public function interneAusgabe(int $year, int $month, string $description, int $amountCents): string
    {
        $html = $this->document('Interne Ausgabe '.$month.'/'.$year,
            '<h1>Interne Ausgabe</h1>'
            .$this->table(['Feld', 'Wert'], [
                '<tr><td>Jahr</td><td>'.$this->text($year).'</td></tr>'
                .'<tr><td>Monat</td><td>'.$this->text($month).'</td></tr>'
                .'<tr><td>Beschreibung</td><td>'.$this->text($description).'</td></tr>'
                .'<tr><td>Betrag</td><td>'.$this->euro($amountCents).'</td></tr>',
            ])
        );

        return $this->render($html);
    }

    /**
     * D-131/#289: Verzeichniswechsel-Beleg. Er dokumentiert ausschließlich den
     * Wechsel — es wird keine Buchung und kein Betrag ausgewiesen. Die Angaben
     * liegen bereits als deutsche Werte vor; hier passiert nur die Darstellung
     * im PDF.
     *
     * @param  array{name: string, old_scope: string, new_scope: string, business_share: int, reason: string, receipt_no: string}  $data
     */
    public function verzeichniswechselBeleg(array $data): string
    {
        $html = $this->document('Verzeichniswechsel-Beleg '.(string) ($data['receipt_no'] ?? ''),
            '<h1>Verzeichniswechsel-Beleg</h1>'
            .$this->table(['Feld', 'Wert'], [
                '<tr><td>Belegnummer</td><td>'.$this->text($data['receipt_no'] ?? '').'</td></tr>'
                .'<tr><td>Anlagegut</td><td>'.$this->text($data['name'] ?? '').'</td></tr>'
                .'<tr><td>Bisheriges Verzeichnis</td><td>'.$this->text($data['old_scope'] ?? '').'</td></tr>'
                .'<tr><td>Neues Verzeichnis</td><td>'.$this->text($data['new_scope'] ?? '').'</td></tr>'
                .'<tr><td>Betriebsanteil</td><td>'.$this->text((string) ($data['business_share'] ?? '')).' %</td></tr>'
                .'<tr><td>Begründung</td><td>'.$this->text($data['reason'] ?? '').'</td></tr>',
            ])
            .'<p>Dieser Beleg dokumentiert nur und bucht selbst nichts. Die Buchungswirkung folgt ausschließlich aus dem Zielverzeichnis.</p>'
        );

        return $this->render($html);
    }

    /**
     * Berichtigung: eine Zeile je steuerlich relevanter Audit-Änderung seit dem
     * letzten wirksamen Nachweis. Die Zeilen kommen gefiltert und brand-scoped
     * aus `EaCorrectionAuditService`; hier passiert nur die deutsche Darstellung.
     * Betriebsanteil kann ein einzelner Wert oder eine alte→neue Angabe sein;
     * Beträge bleiben bis zu dieser Lesegrenze ganze Cent.
     *
     * @param  array{year: int, month: int, signed_at?: string, proof_at?: string, changes: list<array<string, mixed>>}  $data
     */
    public function berichtigung(array $data): string
    {
        $year = (int) ($data['year'] ?? 0);
        $month = (int) ($data['month'] ?? 0);
        $rows = '';

        foreach ($data['changes'] ?? [] as $change) {
            if (! is_array($change)) {
                continue;
            }

            $shareText = $this->text($change['business_share'] ?? '');

            $rows .= '<tr>'
                .'<td>'.$this->text($change['created_at'] ?? '').'</td>'
                .'<td>'.$this->text($change['action_label'] ?? '').'</td>'
                .'<td>'.$this->text($change['receipt_no'] ?? '').'</td>'
                .'<td>'.$this->text($change['direction_label'] ?? '').'</td>'
                .'<td>'.$this->euro((int) ($change['amount_cents'] ?? 0)).'</td>'
                .'<td>'.$shareText.'</td>'
                .'<td>'.$this->text($change['description'] ?? '').'</td>'
                .'</tr>';
        }

        $proofAt = $this->text($data['proof_at'] ?? $data['signed_at'] ?? '');

        $html = $this->document('Berichtigung '.$month.'/'.$year,
            '<h1>Berichtigung</h1>'
            .'<p>Monat: '.$this->text($month).'/'.$this->text($year).'</p>'
            .'<p>Letzter wirksamer Nachweis (Signatur) vom '.$proofAt.'.</p>'
            .$this->table(
                ['Zeitpunkt', 'Änderung', 'Belegnummer', 'Richtung', 'Betrag', 'Betriebsanteil', 'Beschreibung'],
                $rows,
            )
            .'<p>Diese Berichtigung listet alle steuerlich relevanten Änderungen seit der Signatur des letzten wirksamen Nachweises auf, einschließlich Anteilsänderungen mit Wirkung in anderen Monaten (Nutzungseinlage Dezember, Betriebsgut im AV Januar des Folgejahres).</p>'
        );

        return $this->render($html);
    }

    /**
     * @param  list<array<string, mixed>>  $assets
     */
    public function assets(int $year, array $assets): string
    {
        $rows = '';
        $booking = 0;
        $private = 0;
        $residual = 0;

        foreach ($assets as $asset) {
            if (! is_array($asset)) {
                continue;
            }

            $plan = [];

            foreach (is_array($asset['years'] ?? null) ? $asset['years'] : [] as $row) {
                if (is_array($row) && (int) ($row['year'] ?? 0) === $year) {
                    $plan = $row;

                    break;
                }
            }

            $business = (int) ($plan['business_use_cents'] ?? 0);
            $privateCents = (int) ($plan['private_use_cents'] ?? 0);
            $rest = (int) ($plan['book_value_cents'] ?? 0);
            $booking += $business;
            $private += $privateCents;
            $residual += $rest;

            $rows .= '<tr>'
                .'<td>'.$this->text($asset['name'] ?? '').'</td>'
                .'<td>'.$this->text($this->supplierInvoiceNumber($asset)).'</td>'
                .'<td>'.$this->text($asset['purchase_date'] ?? '').'</td>'
                .'<td>'.$this->euro((int) ($asset['cost_cents'] ?? 0)).'</td>'
                .'<td>'.$this->euro($business).'</td>'
                .'<td>'.$this->euro($privateCents).'</td>'
                .'<td>'.$this->euro($rest).'</td>'
                .'</tr>';
        }

        $html = $this->document('Anlagenverzeichnis '.$year,
            '<h1>Anlagenverzeichnis</h1>'
            .'<p>Jahr: '.$this->text($year).'</p>'
            .$this->table(
                ['Anlagegut', 'Rechnungsnummer', 'Anschaffung', 'Kosten', 'AfA betrieblich', 'Privatanteil', 'Restbuchwert'],
                $rows,
            )
            .$this->table(['Summe', 'Wert'], [
                '<tr><td>Betriebliche AfA</td><td>'.$this->euro($booking).'</td></tr>'
                .'<tr><td>Privatanteil</td><td>'.$this->euro($private).'</td></tr>'
                .'<tr><td>Restbuchwert</td><td>'.$this->euro($residual).'</td></tr>',
            ])
        );

        return $this->render($html);
    }

    /**
     * D-85/D-131: das eigene Verzeichnis der Nutzungseinlagen. Die Werte
     * kommen aus dem Jahresplan: die theoretische AfA ist fiktiv, der Beleg
     * der Nutzungseinlage hat einen eigenen Betrag. Bewusst fehlen die
     * Spalten „AfA betrieblich" und „Privatanteil" — im privaten Verzeichnis
     * entstehen diese Werte nicht.
     *
     * @param  list<array<string, mixed>>  $assets
     */
    public function nutzungseinlagen(int $year, array $assets): string
    {
        $rows = '';
        $cost = 0;
        $theoretical = 0;
        $receipt = 0;
        $residual = 0;

        foreach ($assets as $asset) {
            if (! is_array($asset)) {
                continue;
            }

            $plan = [];

            foreach (is_array($asset['years'] ?? null) ? $asset['years'] : [] as $row) {
                if (is_array($row) && (int) ($row['year'] ?? 0) === $year) {
                    $plan = $row;

                    break;
                }
            }

            $costCents = (int) ($asset['cost_cents'] ?? 0);
            $theoreticalCents = (int) ($plan['theoretical_depreciation_cents'] ?? 0);
            $usagePercent = (int) ($plan['usage_percent'] ?? 0);
            $receiptNo = (string) ($plan['nutzungseinlage_beleg_no'] ?? '');
            $receiptCents = (int) ($plan['nutzungseinlage_beleg_cents'] ?? 0);
            $rest = (int) ($plan['book_value_cents'] ?? 0);

            $cost += $costCents;
            $theoretical += $theoreticalCents;
            $receipt += $receiptCents;
            $residual += $rest;

            $rows .= '<tr>'
                .'<td>'.$this->text($asset['name'] ?? '').'</td>'
                .'<td>'.$this->text($this->supplierInvoiceNumber($asset)).'</td>'
                .'<td>'.$this->text($asset['purchase_date'] ?? '').'</td>'
                .'<td>'.$this->euro($costCents).'</td>'
                .'<td>'.$this->euro($theoreticalCents).'</td>'
                .'<td>'.$this->text($usagePercent).' %</td>'
                .'<td>'.$this->text($receiptNo).'</td>'
                .'<td>'.$this->euro($receiptCents).'</td>'
                .'<td>'.$this->euro($rest).'</td>'
                .'</tr>';
        }

        $rows .= '<tr><td>Summe</td><td></td><td></td>'
            .'<td>'.$this->euro($cost).'</td>'
            .'<td>'.$this->euro($theoretical).'</td>'
            .'<td></td><td></td>'
            .'<td>'.$this->euro($receipt).'</td>'
            .'<td>'.$this->euro($residual).'</td></tr>';

        $html = $this->document('Nutzungseinlagen '.$year,
            '<h1>Nutzungseinlagen</h1>'
            .'<p>Jahr: '.$this->text($year).'</p>'
            .$this->table(
                [
                    'Anlagegut', 'Rechnungsnummer', 'Anschaffung', 'Kosten', 'Theoretische AfA',
                    'Nutzungsanteil', 'Beleg der Nutzungseinlage (Nummer)', 'Beleg-Betrag', 'Restbuchwert',
                ],
                $rows,
            )
        );

        return $this->render($html);
    }

    /**
     * #211: die Spalte „Rechnungsnummer" zeigt die Nummer des Lieferanten.
     * Nur Altbestände ohne Suppliernummer fallen auf `invoice_no` zurück;
     * die interne `ANG-`-Belegnummer darf dort nie erscheinen.
     *
     * @param  array<string, mixed>  $asset
     */
    private function supplierInvoiceNumber(array $asset): string
    {
        $supplierNumber = trim((string) ($asset['supplier_invoice_no'] ?? ''));
        if ($supplierNumber !== '') {
            return $supplierNumber;
        }

        $invoiceNumber = (string) ($asset['invoice_no'] ?? '');

        return str_starts_with(mb_strtoupper($invoiceNumber, 'UTF-8'), EaReceiptNumberGuard::PREFIX)
            ? ''
            : $invoiceNumber;
    }

    /**
     * #269: Belegverzeichnis des Monats. Die Reihenfolge wird auch hier
     * erzwungen, damit die PDF-Ausgabe unabhängig von der Reihenfolge des
     * übergebenen Arrays nach Belegnummer und dann Dateiname sortiert ist.
     *
     * @param  array<mixed>  $documents
     * @return list<string>
     */
    private function receiptDirectoryRows(array $documents): array
    {
        $rows = [];

        foreach ($documents as $document) {
            if (! is_array($document)) {
                continue;
            }

            $number = trim((string) ($document['receipt_no'] ?? ''));
            if ($number === '') {
                continue;
            }

            $rows[] = ['receipt_no' => $number, 'original_name' => (string) ($document['original_name'] ?? '')];
        }

        usort($rows, static function (array $left, array $right): int {
            $byNumber = strcmp($left['receipt_no'], $right['receipt_no']);

            return $byNumber !== 0
                ? $byNumber
                : strcmp($left['original_name'], $right['original_name']);
        });

        return array_map(fn (array $row): string => '<tr>'
            .'<td>'.$this->text($row['receipt_no']).'</td>'
            .'<td>'.$this->text($row['original_name']).'</td>'
            .'</tr>', $rows);
    }

    /**
     * EUE-124: die USt-Kennzahlen wie im Formular U30 — Bemessungsgrundlagen
     * und Umsatzsteuer mit den Beschriftungen aus der Monatsübersicht. Ein
     * leerer oder nuller Wert bleibt in der Betragsspalte leer; die Zeile selbst
     * bleibt stehen, damit die Kennzahl sichtbar bleibt.
     *
     * @param  array<string, mixed>  $vat
     */
    private function vatSection(array $vat): string
    {
        $kennzahlen = is_array($vat['kennzahlen'] ?? null) ? $vat['kennzahlen'] : [];
        $rows = '<tr><th colspan="3">Umsatzsteuer-Kennzahlen</th></tr>';

        foreach ([
            'Bemessungsgrundlagen' => ['000', '016'],
            'Umsatzsteuer' => ['057', '070', '072', '073', '008'],
        ] as $title => $codes) {
            $rows .= '<tr><th colspan="3">'.$this->text($title).'</th></tr>';

            foreach ($codes as $code) {
                $amount = $kennzahlen[$code] ?? null;
                $value = is_int($amount) && $amount !== 0 ? $this->euro($amount) : '';

                $rows .= '<tr><td>'.$this->text(self::VAT_LABELS[$code]).'</td>'
                    .'<td>'.$this->text($code).'</td>'
                    .'<td>'.$value.'</td></tr>';
            }
        }

        return $this->table(['Bezeichnung', 'KZ', 'Betrag'], $rows);
    }

    /**
     * D-91: druckbare Ausfüllhilfe. Leere Zeilen werden ausgelassen, die
     * letzte Spalte zeigt die Codes der bewussten Abweichungen vom ODS.
     *
     * @param  array<string, mixed>  $data  Ergebnis von EaAusfuellhilfeService::build()
     */
    public function ausfuellhilfe(array $data): string
    {
        $year = (int) ($data['year'] ?? 0);
        $body = '<h1>Werte für FinanzOnline</h1>'
            .'<p>Jahr: '.$this->text($year).'</p>'
            .'<p>'.$this->text($data['notice'] ?? '').'</p>';

        foreach (is_array($data['sections'] ?? null) ? $data['sections'] : [] as $section) {
            if (! is_array($section)) {
                continue;
            }

            $rows = '';

            foreach (is_array($section['fields'] ?? null) ? $section['fields'] : [] as $field) {
                if (! is_array($field) || ($field['value_cents'] ?? null) === null
                    && ($field['value_text'] ?? null) === null) {
                    continue;
                }

                $value = ($field['value_cents'] ?? null) !== null
                    ? $this->euro((int) $field['value_cents'])
                    : $this->text($field['value_text']);
                $codes = [];

                foreach (is_array($field['deviations'] ?? null) ? $field['deviations'] : [] as $deviation) {
                    if (is_array($deviation) && isset($deviation['code'])) {
                        $codes[] = (string) $deviation['code'];
                    }
                }

                $rows .= '<tr>'
                    .'<td>'.$this->text($field['cell'] ?? '').'</td>'
                    .'<td>'.$this->text($field['kz'] ?? '').'</td>'
                    .'<td>'.$this->text($field['label_de'] ?? '').'</td>'
                    .'<td>'.$value.'</td>'
                    .'<td>'.$this->text(implode(', ', $codes)).'</td>'
                    .'</tr>';
            }

            if ($rows === '') {
                continue;
            }

            $body .= '<h2>'.$this->text($section['title_de'] ?? ($section['id'] ?? '')).'</h2>'
                .$this->table(['Zelle', 'KZ', 'Bezeichnung', 'Wert', 'Abweichung'], $rows);
        }

        return $this->render($this->document('Ausfuellhilfe '.$year, $body));
    }

    /**
     * Schlankes Dokument ohne CSS-Block: nur Struktur (Überschriften, Absätze,
     * Tabellen) und wenige Präsentationsattribute für Schriftgröße und
     * Seitenumbruch. Die Formatierung kommt sonst aus dompdfs eigenem
     * Standard-Stylesheet, das kein eingebettetes Asset und keinen
     * zusätzlichen Content-Stream erzeugt.
     */
    private function document(string $title, string $body): string
    {
        return '<!DOCTYPE html><html lang="de"><head><meta charset="UTF-8">'
            .'<title>'.$this->text($title).'</title></head><body style="font-size:9pt">'.$body.'</body></html>';
    }

    /**
     * Sichtbare Rahmen und gleichmäßige Spalten als HTML-Präsentationsattribute
     * (`rules="all"` plus Spaltenbreiten, kein CSS-Block), damit der schlanke
     * Beleg klein und signierbar bleibt. Ohne Zeilen entfällt die Tabelle ganz —
     * sonst bliebe bei leeren Ergebnissen eine sichtbare Kopfzeilen-Box stehen.
     *
     * @param  list<string>  $headers
     * @param  list<string>|string  $rows
     */
    private function table(array $headers, array|string $rows): string
    {
        $body = is_array($rows) ? implode('', $rows) : $rows;

        if (trim($body) === '') {
            return '';
        }

        $head = '';

        foreach ($headers as $header) {
            $head .= '<th>'.$this->text($header).'</th>';
        }

        $count = count($headers);
        $share = $count > 0 ? intdiv(100, $count) : 100;
        $cols = '';

        for ($index = 0; $index < $count; $index++) {
            $width = $index === $count - 1 ? 100 - $share * ($count - 1) : $share;
            $cols .= '<col width="'.$width.'%">';
        }

        return '<table rules="all" cellspacing="0" width="100%" style="page-break-inside:avoid">'
            .'<colgroup>'.$cols.'</colgroup>'
            .'<thead><tr>'.$head.'</tr></thead><tbody>'.$body.'</tbody></table>';
    }

    /** Ausgabe nur an der Lesegrenze: ganze Cent → deutsche Euro-Schreibweise. */
    private function euro(int $cents): string
    {
        $negative = $cents < 0;
        $absolute = abs($cents);
        $value = number_format(intdiv($absolute, 100), 0, ',', '.')
            .','.str_pad((string) ($absolute % 100), 2, '0', STR_PAD_LEFT);

        return ($negative ? '-' : '').$value.' €';
    }

    private function text(mixed $value): string
    {
        return htmlspecialchars((string) $value, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
    }

    /** Deutsche Monatsnamen aus derselben Quelle wie die Journalregeln. */
    private function monthName(int $month): string
    {
        return $this->text(JournalRules::MONTHS[$month - 1] ?? $month);
    }

    private function render(string $html): string
    {
        return (string) Pdf::loadHTML($html)
            ->setPaper('a4')
            ->setWarnings(false)
            ->setOption('enable_font_subsetting', true)
            ->output();
    }
}
