<?php

declare(strict_types=1);

namespace Tests\Unit\Ea;

use App\Ea\Reference\E1aHelpTexts;
use PHPUnit\Framework\TestCase;

/** Ausfüllhilfe ist keine Regelquelle: Text wird unverändert aus dem Artefakt gelesen. */
class E1aHelpTextsTest extends TestCase
{
    public function test_all_rows_come_from_the_pinned_artifact_without_cell_column(): void
    {
        $rows = E1aHelpTexts::all();

        $this->assertGreaterThanOrEqual(28, count($rows));

        foreach ($rows as $row) {
            $this->assertMatchesRegularExpression('/^\d{4}$/', $row['kz']);
            $this->assertNotSame('', $row['bezeichnung']);
            $this->assertArrayNotHasKey('zelle', $row);
            $this->assertArrayNotHasKey('cell', $row);
        }
    }

    public function test_d39_and_d40_codes_and_verbatim_text_are_available(): void
    {
        $ergonomics = E1aHelpTexts::forCode('9216');

        $this->assertNotNull($ergonomics);
        $this->assertSame('Ergonomisches Mobiliar', $ergonomics['bezeichnung']);
        $this->assertStringContainsString('höchstens 300 Euro', $ergonomics['hilfetext']);
    }

    public function test_the_two_workplace_flat_rates_are_distinguishable_and_typo_free(): void
    {
        $small = E1aHelpTexts::forCode('9215');
        $large = E1aHelpTexts::forCode('9217');

        $this->assertNotNull($small);
        $this->assertNotNull($large);
        $this->assertNotSame($small['bezeichnung'], $large['bezeichnung']);
        $this->assertNotSame($small['hilfetext'], $large['hilfetext']);
        $this->assertStringContainsString('25 € pro Monat', $small['hilfetext']);
        $this->assertStringContainsString('300 € im Jahr', $small['hilfetext']);
        $this->assertStringContainsString('100 € pro Monat', $large['hilfetext']);
        $this->assertStringContainsString('1.200 € im Jahr', $large['hilfetext']);
        $this->assertStringContainsString('12.816 € betragen (ändert sich jedes Jahr', $large['hilfetext']);
        $this->assertStringContainsString('Vermietung und Verpachtung', $large['hilfetext']);
        // #256: die Zuordnung über das Formularfeld E1A E40 muss sichtbar sein.
        $this->assertStringContainsString('E40', $small['hilfetext']);
        $this->assertStringContainsString('E40', $large['hilfetext']);

        foreach (E1aHelpTexts::all() as $row) {
            $this->assertStringNotContainsString('Vermöglich', $row['hilfetext']);
        }
    }

    public function test_the_depreciation_codes_have_help_texts(): void
    {
        foreach (['9134', '9135'] as $code) {
            $row = E1aHelpTexts::forCode($code);
            $this->assertNotNull($row);
            $this->assertNotSame('', $row['hilfetext']);
        }
    }

    public function test_unknown_code_has_no_help_text(): void
    {
        $this->assertNull(E1aHelpTexts::forCode('9999'));
    }
}
