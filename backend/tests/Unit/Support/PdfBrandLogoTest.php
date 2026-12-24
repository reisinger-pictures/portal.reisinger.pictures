<?php

declare(strict_types=1);

namespace Tests\Unit\Support;

use App\Models\Contract;
use App\Models\Setting;
use App\Support\PdfBrandLogo;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Storage;
use Tests\TestCase;

final class PdfBrandLogoTest extends TestCase
{
    use RefreshDatabase;

    private const WATERMARK_SVG = '<svg xmlns="http://www.w3.org/2000/svg"><path fill="#2A9D8F" stroke="#2A9D8F" d="M0 0"/></svg>';

    public function test_data_uri_tints_the_svg_without_modifying_the_photo_watermark(): void
    {
        Storage::fake('photos');
        Storage::disk('photos')->put('_watermarks/watermark.svg', self::WATERMARK_SVG);

        $uri = PdfBrandLogo::dataUri();

        $this->assertNotNull($uri);
        $svg = base64_decode(substr($uri, strlen('data:image/svg+xml;base64,')), true);
        $this->assertIsString($svg);
        $this->assertStringContainsString('fill="#1E5631"', $svg);
        $this->assertStringContainsString('stroke="#1E5631"', $svg);
        $this->assertStringNotContainsString('#2A9D8F', $svg);
        $this->assertSame(self::WATERMARK_SVG, Storage::disk('photos')->get('_watermarks/watermark.svg'));
    }

    public function test_data_uri_prefers_a_brand_prefixed_logo_and_falls_back_to_the_default(): void
    {
        Storage::fake('photos');
        Storage::disk('photos')->put('_watermarks/watermark.svg', self::WATERMARK_SVG);
        Storage::disk('photos')->put('_watermarks/rp-watermark.svg', '<svg><rect fill="#2A9D8F"/></svg>');

        $prefixed = PdfBrandLogo::dataUri('rp-');
        $fallback = PdfBrandLogo::dataUri('unknown-');

        $this->assertNotNull($prefixed);
        $this->assertNotNull($fallback);
        $this->assertSame(
            '<svg><rect fill="#1E5631"/></svg>',
            base64_decode(substr($prefixed, strlen('data:image/svg+xml;base64,')), true),
        );
        $this->assertStringContainsString(
            'fill="#1E5631"',
            (string) base64_decode(substr($fallback, strlen('data:image/svg+xml;base64,')), true),
        );
    }

    public function test_contract_pdf_view_uses_dark_green_branding_page_breaks_and_no_parties_block(): void
    {
        Storage::fake('photos');
        Storage::disk('photos')->put('_watermarks/watermark.svg', self::WATERMARK_SVG);

        $contract = Contract::factory()->create([
            'status' => 'draft',
            'terms_html' => '<p>Vertragstext Absatz</p>',
            'items' => [['type' => 'item', 'description' => 'Honorar', 'qty' => 1, 'price' => 1000]],
            'discounts' => [],
            'legal_classification' => 'consumer_distance',
            'withdrawal_instruction_text' => 'Widerrufsbelehrung Absatz',
        ]);

        $html = view('pdf.contract_signatures', [
            'contract' => $contract,
            'items' => [['type' => 'item', 'filename' => 'Honorar', 'qty' => 1, 'price' => 1000, 'row_total' => 1000]],
            'total' => 1000,
            'bankHolder' => 'Bank',
            'bankIban' => 'AT00',
            'bankBic' => 'BIC',
            'signers' => collect(),
            'offerMarker' => '',
            'pfx' => '',
            'ageLabel' => null,
            'identityPages' => [],
            'invoiceSnapshot' => null,
            'invoiceItems' => [],
            'identityWarning' => 'OCR ist keine rechtsverbindliche Altersprüfung — das Dokument ist manuell zu prüfen.',
            'primaryColor' => '#1E5631',
            'secondaryColor' => '#A4B494',
        ])->render();

        $this->assertStringContainsString('color: #1E5631; border-bottom: 2px solid #1E5631;', $html);
        $this->assertStringContainsString('<div class="contract-text-section">', $html);
        $this->assertSame(2, substr_count($html, '<div class="page-break-before">'));
        $this->assertStringNotContainsString('parties-section', $html);
        $this->assertStringNotContainsString('Vertragsparteien', $html);
        $this->assertStringNotContainsString('Unterschriften', $html);
        $this->assertStringNotContainsString('Keine Unterschriften vorhanden.', $html);
        $this->assertStringContainsString('data:image/svg+xml;base64,', $html);
        $this->assertStringContainsString(
            base64_encode(str_replace('#2A9D8F', '#1E5631', self::WATERMARK_SVG)),
            $html,
        );
    }

    public function test_data_uri_rejects_untrusted_prefix_and_color_inputs(): void
    {
        Storage::fake('photos');
        Storage::disk('photos')->put('_watermarks/watermark.svg', self::WATERMARK_SVG);

        $uri = PdfBrandLogo::dataUri('../../other/', '" onload="alert(1)');

        $this->assertNotNull($uri);
        $this->assertStringContainsString(
            'fill="#1E5631"',
            (string) base64_decode(substr($uri, strlen('data:image/svg+xml;base64,')), true),
        );
    }

    public function test_pdf_header_renders_the_photographer_address_from_settings_without_birth_date(): void
    {
        Storage::fake('photos');
        Storage::disk('photos')->put('_watermarks/watermark.svg', self::WATERMARK_SVG);

        foreach ([
            'company_street' => 'Robert-Stolz-Straße 8',
            'company_zip' => '4020',
            'company_city' => 'Linz',
            'company_country' => 'Österreich',
            'company_email' => 'florian@reisinger.pictures',
        ] as $key => $value) {
            Setting::create(['key' => $key, 'value' => $value]);
        }

        $html = view('pdf.header', [
            'title' => 'VERTRAG',
            'bankHolder' => 'Florian Reisinger',
            'pfx' => '',
        ])->render();

        $this->assertStringContainsString('Robert-Stolz-Straße 8', $html);
        $this->assertStringContainsString('4020 Linz, Österreich', $html);
        $this->assertStringContainsString('florian@reisinger.pictures', $html);
        $this->assertStringNotContainsString('Geburtsdatum', $html);
    }

    public function test_contract_view_hides_compensation_when_discounts_reduce_total_to_zero(): void
    {
        Storage::fake('photos');
        Storage::disk('photos')->put('_watermarks/watermark.svg', self::WATERMARK_SVG);

        $contract = Contract::factory()->create([
            'status' => 'draft',
            'terms_html' => '<p>Vertragstext</p>',
            'legal_classification' => 'consumer_distance',
        ]);

        $html = view('pdf.contract_signatures', [
            'contract' => $contract,
            'items' => [['type' => 'item', 'filename' => 'Honorar', 'qty' => 1, 'price' => 1000, 'row_total' => 1000]],
            'total' => 0,
            'bankHolder' => 'Bank',
            'bankIban' => 'AT00',
            'bankBic' => 'BIC',
            'signers' => collect(),
            'offerMarker' => '',
            'pfx' => '',
            'ageLabel' => null,
            'identityPages' => [],
            'invoiceSnapshot' => null,
            'invoiceItems' => [],
            'identityWarning' => 'OCR ist keine rechtsverbindliche Altersprüfung — das Dokument ist manuell zu prüfen.',
            'primaryColor' => '#1E5631',
            'secondaryColor' => '#A4B494',
        ])->render();

        $this->assertStringNotContainsString('Leistungen und Vergütung', $html);
        $this->assertStringNotContainsString('0,00', $html);
    }

    public function test_data_uri_tints_css_style_and_single_quoted_svg_colors(): void
    {
        Storage::fake('photos');
        Storage::disk('photos')->put(
            '_watermarks/watermark.svg',
            "<svg><path style=\"fill:#2A9D8F\" stroke='#2A9D8F'/></svg>",
        );

        $uri = PdfBrandLogo::dataUri();

        $this->assertNotNull($uri);
        $this->assertStringContainsString(
            'style="fill:#1E5631"',
            (string) base64_decode(substr($uri, strlen('data:image/svg+xml;base64,')), true),
        );
        $this->assertStringNotContainsString(
            '#2A9D8F',
            (string) base64_decode(substr($uri, strlen('data:image/svg+xml;base64,')), true),
        );
    }
}
