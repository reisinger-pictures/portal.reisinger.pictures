<?php

declare(strict_types=1);

namespace Tests\Unit\Ea;

use App\Ea\Domain\JournalRules;
use PHPUnit\Framework\TestCase;

/** EAR · Journal-Zeilenprüfung (EUE-032 … EUE-042). */
class JournalRulesTest extends TestCase
{
    /** EUE-032/041 */
    public function test_income_and_expense_fallback_codes(): void
    {
        $this->assertSame('9040', JournalRules::incomeCode('Dienstleistung', 100, null));
        $this->assertSame('9230', JournalRules::expenseCode('Beratung', 100, null));
        $this->assertSame('9090', JournalRules::incomeCode('Förderung', 100, ' 9090 '));
        $this->assertSame('9100', JournalRules::expenseCode('Wareneinkauf', 50, '9100'));
        $this->assertSame('', JournalRules::incomeCode('Dienstleistung', 0, null));
        $this->assertSame('', JournalRules::expenseCode('', 100, null));
    }

    /** EUE-034 */
    public function test_rental_detection_requires_e1b_and_9460(): void
    {
        $this->assertTrue(JournalRules::isRental('E1B 9460'));
        $this->assertTrue(JournalRules::isRental('e1b9460'));
        $this->assertFalse(JournalRules::isRental('9460'));
        $this->assertFalse(JournalRules::isRental('9040'));
        $this->assertFalse(JournalRules::isRental('E1B 9530'));

        $checks = JournalRules::checks([
            'kind' => 'income',
            'code' => 'E1B 9460',
            'day' => 1,
            'category' => 'Vermietung Einnahmen',
            'description' => 'Miete Mai',
        ]);
        $rental = $this->checkByCode($checks, 'RENTAL');
        $this->assertTrue($rental['ok']);
        $this->assertStringContainsString('E1B 9460', $rental['message']);
    }

    /** EUE-039/040 — half-up auf ganze Cent, reine Integer-Arithmetik. */
    public function test_ig_and_reverse_charge_vat_are_rounded_half_up(): void
    {
        // 6,5 ct → 7 ct (kaufmännisch), nicht 6.
        $this->assertSame(7, JournalRules::vatCents(50, 'IG-Erwerb 13 %')['ig_vat_cents']);
        $this->assertSame(7, JournalRules::vatCents(50, 'Reverse Charge 13 %')['rc_vat_cents']);
        $this->assertSame(200, JournalRules::vatCents(1000, 'IG-Erwerb 20 %')['ig_vat_cents']);
        $this->assertSame(100, JournalRules::vatCents(1000, 'IG-Erwerb 10 %')['ig_vat_cents']);
        $this->assertSame(49, JournalRules::vatCents(1000, 'IG-Erwerb 4,9 %')['ig_vat_cents']);
        $this->assertSame(49, JournalRules::vatCents(1000, 'IG-Erwerb 4.9 %')['ig_vat_cents']);
        $this->assertSame(130, JournalRules::vatCents(1000, 'Reverse Charge 13 %')['rc_vat_cents']);
        $this->assertSame(0, JournalRules::vatCents(1000, 'IG-Erwerb 20 %')['rc_vat_cents']);
        $this->assertSame(0, JournalRules::vatCents(1000, 'Reverse Charge 20 %')['ig_vat_cents']);

        foreach (JournalRules::vatCents(1021, 'IG-Erwerb 4,9 %') as $cents) {
            $this->assertIsInt($cents);
        }
    }

    /** EUE-030 — Betriebsanteile nur in 5-%-Schritten. */
    public function test_business_share_five_percent_boundaries(): void
    {
        foreach ([0, 5, 50, 95, 100] as $percent) {
            $this->assertTrue(JournalRules::validBusinessSharePercent($percent));
        }

        foreach ([-5, 1, 6, 99, 101] as $percent) {
            $this->assertFalse(JournalRules::validBusinessSharePercent($percent));
        }

        $checks = JournalRules::checks([
            'kind' => 'expense',
            'business_share' => 6,
            'code' => '9100',
            'day' => 1,
            'description' => 'Ware',
        ]);
        $share = $this->checkByCode($checks, 'SHARE');
        $this->assertFalse($share['ok']);
        $this->assertStringContainsString('⚠', $share['message']);
        $this->assertStringContainsString('💡', $share['hint']);
    }

    /** EUE-036 — fehlende Pflichtfelder sind Hinweise mit Lösungsweg. */
    public function test_missing_day_category_and_description_produce_hints(): void
    {
        $checks = JournalRules::checks(['kind' => 'expense', 'amount_cents' => 1000]);

        foreach (['DAY', 'CATEGORY', 'DESCRIPTION', 'MONTH', 'RECEIPT'] as $code) {
            $check = $this->checkByCode($checks, $code);
            $this->assertFalse($check['ok'], $code.' darf bei fehlendem Pflichtfeld nicht ok sein.');
            $this->assertStringContainsString('⚠', $check['message']);
            $this->assertStringContainsString('💡', $check['hint']);
        }

        $code = $this->checkByCode($checks, 'CODE');
        $this->assertTrue($code['ok']);
        $this->assertStringContainsString('9230', $code['message']);
    }

    /**
     * EUE-036: auch Einnahmen brauchen eine Belegnummer; Altdaten ohne Nummer
     * erzeugen denselben RECEIPT-Hinweis wie eine Ausgabe.
     */
    public function test_income_entries_require_a_receipt_number(): void
    {
        $entry = [
            'kind' => 'income', 'day' => 5, 'month' => 5,
            'kind_type' => 'Dienstleistung', 'category' => 'Dienstleistung',
            'description' => 'Honorar', 'business_share' => 100, 'amount_cents' => 1000,
        ];

        $missing = $this->checkByCode(JournalRules::checks($entry), 'RECEIPT');
        $this->assertFalse($missing['ok']);
        $this->assertStringContainsString('Belegnummer fehlt', $missing['message']);
        $this->assertStringContainsString('⚠', $missing['message']);
        $this->assertStringContainsString('💡', $missing['hint']);

        $withReceipt = JournalRules::checks(array_merge($entry, ['receipt_no' => 'E-2026-1']));
        $this->assertNotContains('RECEIPT', array_column($withReceipt, 'code'));
    }

    /** EUE-036/037/043 — gültige Zeile bleibt ok, 9100 verlangt WEB. */
    public function test_complete_entry_has_no_failed_checks_and_kz_9100_requires_web(): void
    {
        $complete = JournalRules::checks([
            'kind' => 'expense', 'day' => 5, 'month' => 5,
            'kind_type' => 'Büromaterialien', 'category' => 'Büromaterialien',
            'description' => 'Bürobedarf', 'receipt_no' => 'R-1', 'business_share' => 100,
            'amount_cents' => 1000,
        ]);

        foreach ($complete as $check) {
            $this->assertTrue($check['ok'], $check['code'].': '.$check['message']);
        }

        $withWeb = JournalRules::checks([
            'kind' => 'expense', 'day' => 5, 'month' => 5,
            'kind_type' => 'Wareneinkäufe', 'category' => 'Wareneinkäufe',
            'description' => 'Wareneingang', 'receipt_no' => 'R-2', 'business_share' => 100,
            'amount_cents' => 1000, 'e1a_code' => '9100',
        ]);

        $web = $this->checkByCode($withWeb, 'WEB');
        $this->assertFalse($web['ok']);
        $this->assertStringContainsString('Lieferschein', $web['message']);
    }

    /**
     * D-107: die Kategorie ist der Name der Art, kein Freitext. Eine
     * abweichende Kategorie ist ein Hinweis; Systemnamen sind regulär gültig,
     * auch wenn die Buchungsart eine Katalogart bleibt.
     */
    public function test_category_checks_the_kind_not_a_free_text(): void
    {
        $matching = JournalRules::checks([
            'kind' => 'expense', 'day' => 5, 'month' => 5,
            'kind_type' => 'Software', 'category' => 'Software',
            'description' => 'Abo', 'receipt_no' => 'R-3', 'business_share' => 100,
        ]);
        $this->assertTrue($this->checkByCode($matching, 'CATEGORY')['ok']);

        $mismatch = JournalRules::checks([
            'kind' => 'expense', 'day' => 5, 'month' => 5,
            'kind_type' => 'Software', 'category' => 'Freitext',
            'description' => 'Abo', 'receipt_no' => 'R-3', 'business_share' => 100,
        ]);
        $this->assertFalse($this->checkByCode($mismatch, 'CATEGORY')['ok']);
        // D-119: der Hinweis verlangt eine Kategorie, nicht eine Art.
        $this->assertStringContainsString(
            'Bitte eine Kategorie angeben',
            $this->checkByCode($mismatch, 'CATEGORY')['hint'],
        );

        foreach (JournalRules::SYSTEM_NAMES as $category) {
            $system = JournalRules::checks([
                'kind' => 'income', 'day' => 5, 'month' => 5,
                'kind_type' => 'Dienstleistung', 'category' => $category,
                'description' => 'Systembuchung', 'business_share' => 100,
            ]);
            $this->assertTrue($this->checkByCode($system, 'CATEGORY')['ok'], $category);
        }
    }

    /**
     * D-107: ein Systemname trägt die Kennzahl in der Kategorie; die fehlende
     * Beschreibung ist dort kein Hinweis — weder für AfA noch für eine
     * Gruppen-Entnahme. Normale Zeilen bleiben rot.
     */
    public function test_system_name_category_does_not_require_a_description(): void
    {
        $depreciation = JournalRules::checks([
            'kind' => 'expense', 'day' => 5, 'month' => 5,
            'kind_type' => 'AfA', 'category' => 'AfA',
            'receipt_no' => 'AV-1-2026', 'business_share' => 100,
            'description' => '',
        ]);
        $this->assertTrue($this->checkByCode($depreciation, 'CATEGORY')['ok'], 'AfA-Kategorie');
        $this->assertNotContains('DESCRIPTION', array_column($depreciation, 'code'), 'AfA');

        $withdrawal = JournalRules::checks([
            'kind' => 'expense', 'day' => 5, 'month' => 5,
            'kind_type' => 'Entnahme', 'category' => 'Entnahme',
            'receipt_no' => 'GR-42', 'business_share' => 100,
            'description' => '',
        ]);
        $this->assertTrue($this->checkByCode($withdrawal, 'CATEGORY')['ok'], 'GR-Kategorie');
        $this->assertNotContains('DESCRIPTION', array_column($withdrawal, 'code'), 'GR');

        $normal = JournalRules::checks([
            'kind' => 'expense', 'day' => 5, 'month' => 5,
            'kind_type' => 'Software', 'category' => 'Software',
            'receipt_no' => 'R-5', 'business_share' => 100,
            'description' => '',
        ]);
        $this->assertTrue($this->checkByCode($normal, 'CATEGORY')['ok']);
        $this->assertFalse($this->checkByCode($normal, 'DESCRIPTION')['ok']);
    }

    /** D-108/EUE-042/043: der WEB-Check ist datengetrieben und FSVG entfällt. */
    public function test_web_check_is_data_driven_and_skipped_in_fsvg_mode(): void
    {
        $entry = [
            'kind' => 'expense', 'day' => 5, 'month' => 5,
            'kind_type' => 'Wareneinkäufe', 'category' => 'Wareneinkäufe',
            'description' => 'Wareneingang', 'receipt_no' => 'WEB-1',
            'business_share' => 100, 'amount_cents' => 1000, 'e1a_code' => '9100',
        ];

        $hit = $this->checkByCode(JournalRules::checks($entry, [
            'web_receipt_numbers' => ['WEB-2', ' WEB-1 '],
        ]), 'WEB');
        $this->assertTrue($hit['ok']);

        $miss = $this->checkByCode(JournalRules::checks($entry, [
            'web_receipt_numbers' => ['WEB-2'],
        ]), 'WEB');
        $this->assertFalse($miss['ok']);

        // Ohne Kontext bleibt das Verhalten bestehender Aufrufer unverändert.
        $this->assertFalse($this->checkByCode(JournalRules::checks($entry), 'WEB')['ok']);

        $fsvg = JournalRules::checks($entry, [
            'web_receipt_numbers' => [], 'sv_mode' => 'fsvg',
        ]);
        $this->assertNotContains('WEB', array_column($fsvg, 'code'));
    }

    /**
     * EUE-043: das Artefakt zählt `9100*`; der WEB-Check folgt derselben
     * Präfixregel wie die Auswertung. Andere Kennzahlen bleiben unberührt.
     */
    public function test_web_check_matches_the_9100_prefix_including_legacy_codes(): void
    {
        foreach (['9100', '9100 - Waren', ' 9100 '] as $code) {
            $checks = JournalRules::checks([
                'kind' => 'expense', 'day' => 5, 'month' => 5,
                'kind_type' => 'Wareneinkäufe', 'category' => 'Wareneinkäufe',
                'description' => 'Wareneingang', 'receipt_no' => 'WE-1',
                'business_share' => 100, 'amount_cents' => 1000, 'e1a_code' => $code,
            ], ['web_receipt_numbers' => ['WE-1']]);

            $web = $this->checkByCode($checks, 'WEB');
            $this->assertTrue($web['ok'], $code);
            $this->assertStringContainsString('passendem Lieferschein', $web['message'], $code);
            $this->assertTrue($this->checkByCode($checks, 'CODE')['ok'], $code);
            $this->assertStringContainsString(trim($code), $this->checkByCode($checks, 'CODE')['message'], $code);
        }

        $other = JournalRules::checks([
            'kind' => 'expense', 'day' => 5, 'month' => 5,
            'kind_type' => 'Wareneinkäufe', 'category' => 'Wareneinkäufe',
            'description' => 'Wareneingang', 'receipt_no' => 'WE-1',
            'business_share' => 100, 'amount_cents' => 1000, 'e1a_code' => '19100',
        ], ['web_receipt_numbers' => ['WE-1']]);

        $this->assertNotContains('WEB', array_column($other, 'code'));
        $this->assertTrue($this->checkByCode($other, 'CODE')['ok']);
        $this->assertStringContainsString('19100', $this->checkByCode($other, 'CODE')['message']);
    }

    /** EUE-042: eine einzige Regelquelle für die USt-Art-Validierung. */
    public function test_valid_vat_types_lists_all_pinned_names(): void
    {
        $types = JournalRules::validVatTypes();

        $this->assertCount(8, $types);
        $this->assertContains('IG-Erwerb 4,9 %', $types);
        $this->assertContains('Reverse Charge 10 %', $types);
        $this->assertNotContains('Unbekannt', $types);

        foreach ($types as $type) {
            $this->assertTrue(JournalRules::validVatType($type), $type);
        }
    }

    /** Die Vorsteuer-Prüfung zeigt Euro-Beträge, keine Cent-Zahlen. */
    public function test_vat_check_message_renders_euro_amounts(): void
    {
        $checks = JournalRules::checks([
            'kind' => 'expense', 'day' => 5, 'month' => 5,
            'kind_type' => 'Software', 'category' => 'Software',
            'description' => 'Abo', 'receipt_no' => 'R-VAT', 'business_share' => 100,
            'amount_cents' => 1000, 'vat_kind' => 'IG-Erwerb 20 %',
        ]);

        $vat = $this->checkByCode($checks, 'VAT');
        $this->assertTrue($vat['ok']);
        $this->assertStringContainsString('Vorsteuer 2,00 € aus 10,00 € Brutto (IG-Erwerb 20 %).', $vat['message']);
        $this->assertStringNotContainsString(' ct', $vat['message']);
        $this->assertStringNotContainsString('Cent', $vat['hint']);
        $this->assertStringContainsString('in Euro angezeigt', $vat['hint']);
    }

    /** EUE-037/042 — Tagesbereich, USt-Arten, Monatsnamen, Kopfhinweis. */
    public function test_day_range_vat_kind_months_and_header_hint(): void
    {
        $this->assertTrue(JournalRules::validDay(1));
        $this->assertTrue(JournalRules::validDay(31));
        $this->assertFalse(JournalRules::validDay(0));
        $this->assertFalse(JournalRules::validDay(32));
        $this->assertFalse(JournalRules::validDay('5'));

        $this->assertTrue(JournalRules::validVatType('IG-Erwerb 4,9 %'));
        $this->assertTrue(JournalRules::validVatType('IG-Erwerb 4.9 %'));
        $this->assertTrue(JournalRules::validVatType('Reverse Charge 10 %'));
        $this->assertFalse(JournalRules::validVatType('Reverse Charge 4,9 %'));
        $this->assertFalse(JournalRules::validVatType('Unbekannt'));

        $checks = JournalRules::checks([
            'kind' => 'expense',
            'day' => 5,
            'category' => 'Software',
            'description' => 'Abo',
            'vat_kind' => 'Unbekannt',
        ]);
        $vat = $this->checkByCode($checks, 'VAT_KIND');
        $this->assertFalse($vat['ok']);
        $this->assertStringContainsString('⚠', $vat['message']);

        $this->assertCount(12, JournalRules::MONTHS);
        $this->assertSame('Jänner', JournalRules::MONTHS[0]);
        $this->assertSame('Dezember', JournalRules::MONTHS[11]);
        $this->assertSame(
            '💡 Rechenaufwendige Kalkulation: Bitte nach Verwendung wieder auf OFF setzten!',
            JournalRules::headerHint(),
        );
    }

    /**
     * @param  list<array{code: string, ok: bool, message: string, hint: string}>  $checks
     * @return array{code: string, ok: bool, message: string, hint: string}
     */
    private function checkByCode(array $checks, string $code): array
    {
        foreach ($checks as $check) {
            if ($check['code'] === $code) {
                return $check;
            }
        }

        $this->fail(sprintf('Prüfung %s fehlt.', $code));
    }
}
