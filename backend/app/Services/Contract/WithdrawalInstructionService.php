<?php

declare(strict_types=1);

namespace App\Services\Contract;

use App\Models\Contract;
use App\Services\SettingResolver;
use App\Support\BrandRegistry;
use App\Support\ContractLegalClassification;
use App\Values\BrandConfig;

/**
 * Freezes the FAGG withdrawal instruction and model form on a contract.
 *
 * The text is rendered once and then never overwritten: a later template or
 * settings edit must not change what a signer actually received. The frozen
 * version identifier names the source text (FAGG Anhang I Teil A/B as amended
 * by BGBl. I 59/2026, in force 1 October 2026).
 */
final class WithdrawalInstructionService
{
    public const VERSION = 'fagg-2026-10-01';

    public const FUNCTION_PATH = '/vertrag-widerrufen';

    public function __construct(private SettingResolver $settings) {}

    /**
     * FAGG Anhang I Teil A Muster-Widerrufsbelehrung for a service contract,
     * with [1] = day of conclusion, [2] = trader block, [3] = the § 13a online
     * function with the real URL, and [6] = the pro-rata payment sentence.
     * There are no goods, so [4] and [5] are omitted.
     */
    public function renderInstruction(BrandConfig $brand): string
    {
        $trader = $this->traderBlock($brand);
        $url = $this->functionUrl($brand);

        return implode("\n", [
            'Widerrufsbelehrung',
            '',
            'Widerrufsrecht',
            'Sie haben das Recht, binnen vierzehn Tagen ohne Angabe von Gründen diesen Vertrag zu widerrufen.',
            'Die Widerrufsfrist beträgt vierzehn Tage ab dem Tag des Vertragsabschlusses.',
            '',
            'Um Ihr Widerrufsrecht auszuüben, müssen Sie uns ('.$trader.') mittels einer eindeutigen Erklärung (zum Beispiel ein mit der Post versandter Brief oder eine E-Mail) über Ihren Entschluss, diesen Vertrag zu widerrufen, informieren. Sie können dafür das beigefügte Muster-Widerrufsformular verwenden, das jedoch nicht vorgeschrieben ist.',
            '',
            'Sie können das Muster-Widerrufsformular oder eine andere eindeutige Erklärung auch auf unserer Webseite '.$url.' elektronisch ausfüllen und übermitteln. Machen Sie von dieser Möglichkeit Gebrauch, so werden wir Ihnen unverzüglich (zum Beispiel per E-Mail) eine Bestätigung über den Eingang eines solchen Widerrufs übermitteln.',
            '',
            'Folgen des Widerrufs',
            'Wenn Sie diesen Vertrag widerrufen, haben wir Ihnen alle Zahlungen, die wir von Ihnen erhalten haben, unverzüglich und spätestens binnen vierzehn Tagen ab dem Tag zurückzuzahlen, an dem die Mitteilung über Ihren Widerruf dieses Vertrags bei uns eingegangen ist. Für diese Rückzahlung verwenden wir dasselbe Zahlungsmittel, das Sie bei der ursprünglichen Transaktion eingesetzt haben, es sei denn, mit Ihnen wurde ausdrücklich etwas anderes vereinbart; in keinem Fall werden Ihnen wegen dieser Rückzahlung Entgelte berechnet.',
            'Haben Sie verlangt, dass die Dienstleistungen während der Widerrufsfrist beginnen, so haben Sie uns einen Betrag zu zahlen, der dem Anteil der bis zu dem Zeitpunkt, zu dem Sie uns von der Ausübung des Widerrufsrechts hinsichtlich dieses Vertrags unterrichten, bereits erbrachten Dienstleistungen im Vergleich zum Gesamtumfang der im Vertrag vorgesehenen Dienstleistungen entspricht.',
        ]);
    }

    /**
     * FAGG Anhang I Teil B Muster-Widerrufsformular.
     */
    public function renderModelForm(BrandConfig $brand): string
    {
        $data = $this->traderData($brand);

        return implode("\n", [
            'Muster-Widerrufsformular',
            '(Wenn Sie den Vertrag widerrufen wollen, dann füllen Sie bitte dieses Formular aus und senden Sie es zurück.)',
            '',
            '– An [Name, Anschrift, E-Mail-Adresse des Unternehmers]:',
            $data['name'],
            $data['street'],
            trim($data['zip'].' '.$data['city']),
            $data['country'],
            'E-Mail: '.$data['email'],
            '',
            '– Hiermit widerrufe(n) ich/wir (*) den von mir/uns (*) abgeschlossenen Vertrag über die Erbringung der folgenden Dienstleistung (*):',
            '',
            '– Bestellt am (*)/erhalten am (*):',
            '',
            '– Name des/der Verbraucher(s):',
            '',
            '– Anschrift des/der Verbraucher(s):',
            '',
            '– Unterschrift des/der Verbraucher(s) (nur bei Mitteilung auf Papier):',
            '',
            '– Datum:',
            '',
            '(*) Unzutreffendes streichen.',
        ]);
    }

    /**
     * Freeze the instruction on first need. Existing text is never replaced;
     * `content_version` is deliberately not touched because the instruction is
     * not contract content the signer must re-consent to.
     */
    public function freeze(Contract $contract): void
    {
        if ($contract->withdrawal_instruction_text !== null) {
            return;
        }

        $classification = ContractLegalClassification::resolve(
            $contract->legal_classification,
            (bool) $contract->is_consumer_contract,
        );

        if (! ContractLegalClassification::hasWithdrawalRight($classification)) {
            return;
        }

        $brand = $this->brandConfig($contract);

        $contract->forceFill([
            'withdrawal_instruction_version' => self::VERSION,
            'withdrawal_instruction_text' => $this->renderInstruction($brand),
            'withdrawal_model_form_text' => $this->renderModelForm($brand),
        ])->save();
    }

    /**
     * Trader name, address, e-mail and optional phone. The Muster requires the
     * name, address and e-mail; `isComplete()` reports any missing required
     * field so management can warn without blocking a signature.
     */
    public function isComplete(?BrandConfig $brand = null): bool
    {
        $data = $this->traderData($brand ?? BrandRegistry::configOrDefault());

        foreach (['name', 'street', 'zip', 'city', 'country', 'email'] as $field) {
            if (trim($data[$field]) === '') {
                return false;
            }
        }

        return true;
    }

    /**
     * @return array{name: string, street: string, zip: string, city: string, country: string, phone: string, email: string}
     */
    public function traderData(BrandConfig $brand): array
    {
        return [
            'name' => $brand->name,
            'street' => (string) $this->settings->getForBrandWithFallback('company_street', $brand->id, ''),
            'zip' => (string) $this->settings->getForBrandWithFallback('company_zip', $brand->id, ''),
            'city' => (string) $this->settings->getForBrandWithFallback('company_city', $brand->id, ''),
            'country' => (string) $this->settings->getForBrandWithFallback('company_country', $brand->id, ''),
            'phone' => (string) $this->settings->getForBrandWithFallback('company_phone', $brand->id, ''),
            'email' => (string) $this->settings->getForBrandWithFallback('company_email', $brand->id, ''),
        ];
    }

    public function functionUrl(BrandConfig $brand): string
    {
        return rtrim(BrandRegistry::frontendUrl($brand->id), '/').self::FUNCTION_PATH;
    }

    private function traderBlock(BrandConfig $brand): string
    {
        $data = $this->traderData($brand);

        $parts = array_filter([
            $data['name'],
            $data['street'],
            trim($data['zip'].' '.$data['city']),
            $data['country'],
            $data['phone'] !== '' ? 'Telefon: '.$data['phone'] : '',
            $data['email'] !== '' ? 'E-Mail: '.$data['email'] : '',
        ], static fn (string $part): bool => $part !== '');

        return implode(', ', $parts);
    }

    private function brandConfig(Contract $contract): BrandConfig
    {
        $brand = BrandRegistry::resolveFromContract($contract);

        return BrandRegistry::configForBrand($brand->value) ?? BrandRegistry::configOrDefault();
    }
}
