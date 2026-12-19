<?php

declare(strict_types=1);

namespace Tests\Unit\Services;

use App\Enums\Brand;
use App\Models\Contract;
use App\Models\Setting;
use App\Services\Contract\WithdrawalInstructionService;
use App\Services\SettingResolver;
use App\Support\BrandRegistry;
use App\Support\ContractLegalClassification;
use App\Values\BrandConfig;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * The frozen instruction is what the consumer received; it must be complete,
 * brand-specific and never overwritten after the first freeze.
 */
final class WithdrawalInstructionServiceTest extends TestCase
{
    use RefreshDatabase;

    private WithdrawalInstructionService $service;

    protected function setUp(): void
    {
        parent::setUp();

        BrandRegistry::set(Brand::B2B);
        config(['app.frontend_url' => 'https://portal.example.test']);

        $settings = app(SettingResolver::class);
        $settings->set('company_street', 'Musterstraße 1');
        $settings->set('company_zip', '1010');
        $settings->set('company_city', 'Wien');
        $settings->set('company_country', 'Österreich');
        $settings->set('company_phone', '+43 1 234 5678');
        $settings->set('company_email', 'office@example.test');

        $this->service = app(WithdrawalInstructionService::class);
    }

    public function test_instruction_is_the_statutory_model_text_with_the_real_contact_and_function_url(): void
    {
        $text = $this->service->renderInstruction(BrandRegistry::configOrDefault());

        $this->assertStringContainsString(
            'Sie haben das Recht, binnen vierzehn Tagen ohne Angabe von Gründen diesen Vertrag zu widerrufen.',
            $text,
        );
        $this->assertStringContainsString('Die Widerrufsfrist beträgt vierzehn Tage ab dem Tag des Vertragsabschlusses.', $text);
        $this->assertStringContainsString('Musterstraße 1', $text);
        $this->assertStringContainsString('+43 1 234 5678', $text);
        $this->assertStringContainsString('office@example.test', $text);
        $this->assertStringContainsString('https://portal.example.test/vertrag-widerrufen', $text);
        $this->assertStringContainsString('Folgen des Widerrufs', $text);
    }

    public function test_model_form_contains_the_statutory_annex_and_the_trader_address(): void
    {
        $text = $this->service->renderModelForm(BrandRegistry::configOrDefault());

        $this->assertStringContainsString('Muster-Widerrufsformular', $text);
        $this->assertStringContainsString('1010 Wien', $text);
        $this->assertStringContainsString('An [Name, Anschrift, E-Mail-Adresse des Unternehmers]:', $text);
        $this->assertStringContainsString(
            'Hiermit widerrufe(n) ich/wir (*) den von mir/uns (*) abgeschlossenen Vertrag über die Erbringung der folgenden Dienstleistung (*):',
            $text,
        );
        // The service-specific Anhang I Teil B wording keeps both markers.
        $this->assertStringContainsString('Bestellt am (*)/erhalten am (*):', $text);
        $this->assertStringContainsString('(*) Unzutreffendes streichen.', $text);
    }

    public function test_freeze_stores_version_and_text_once(): void
    {
        $contract = $this->contract(ContractLegalClassification::CONSUMER_DISTANCE);

        $this->service->freeze($contract);
        $contract->refresh();

        $this->assertSame(WithdrawalInstructionService::VERSION, $contract->withdrawal_instruction_version);
        $this->assertStringContainsString('Widerrufsbelehrung', (string) $contract->withdrawal_instruction_text);
        $this->assertStringContainsString('Muster-Widerrufsformular', (string) $contract->withdrawal_model_form_text);

        $frozenText = $contract->withdrawal_instruction_text;

        // A later settings change must never rewrite what the signer received.
        app(SettingResolver::class)->set('company_street', 'Geänderte Straße 9');
        $this->service->freeze($contract);
        $contract->refresh();

        $this->assertSame($frozenText, $contract->withdrawal_instruction_text);
        $this->assertStringNotContainsString('Geänderte Straße 9', (string) $contract->withdrawal_instruction_text);
    }

    public function test_freeze_does_nothing_for_a_business_contract(): void
    {
        $contract = $this->contract(ContractLegalClassification::BUSINESS);

        $this->service->freeze($contract);
        $contract->refresh();

        $this->assertNull($contract->withdrawal_instruction_text);
        $this->assertNull($contract->withdrawal_instruction_version);
    }

    public function test_completeness_treats_phone_as_optional_and_reports_missing_required_fields(): void
    {
        $config = BrandRegistry::configOrDefault();
        $this->assertTrue($this->service->isComplete($config));

        // The Muster requires name, address and e-mail; the phone is optional.
        app(SettingResolver::class)->set('company_phone', '');
        $this->assertTrue($this->service->isComplete($config));

        foreach (['company_street', 'company_zip', 'company_city', 'company_country', 'company_email'] as $setting) {
            app(SettingResolver::class)->set($setting, '');
            $this->assertFalse(
                $this->service->isComplete($config),
                "missing {$setting} must mark the instruction incomplete",
            );
            app(SettingResolver::class)->set($setting, 'restored');
        }

        $this->assertTrue($this->service->isComplete($config));
    }

    public function test_trader_data_uses_the_explicit_contract_brand_not_the_ambient_brand(): void
    {
        BrandRegistry::set(Brand::B2B);
        Setting::updateOrCreate(
            ['key' => 'company_street', 'brand' => 'other'],
            ['value' => 'Andere Straße 7'],
        );

        $other = new BrandConfig(
            id: 'other',
            name: 'Andere Marke',
            theme: 'rp',
            portalName: 'Andere Marke',
            impressumUrl: null,
            logoPath: null,
        );

        $data = $this->service->traderData($other);

        $this->assertSame('Andere Marke', $data['name']);
        $this->assertSame('Andere Straße 7', $data['street']);
        // A brand without its own zip falls back to the canonical B2B row,
        // never to an unrelated ambient setting context.
        $this->assertSame('1010', $data['zip']);
    }

    private function contract(string $classification): Contract
    {
        return Contract::factory()->create([
            'brand' => Brand::B2B,
            'type' => 'contract',
            'status' => 'draft',
            'legal_classification' => $classification,
            'is_consumer_contract' => $classification !== ContractLegalClassification::BUSINESS,
        ]);
    }
}
