<?php

namespace App\Http\Requests;

use App\Services\ContractPricingService;
use Illuminate\Foundation\Http\FormRequest;
use Symfony\Component\HtmlSanitizer\HtmlSanitizer;

class UpdateContractRequest extends FormRequest
{
    public function authorize(): bool
    {
        return true;
    }

    /**
     * F7: see StoreContractRequest — `terms_html` reaches the signed PDF
     * raw, so a partial update must not be able to store unsanitised HTML
     * either. Same HtmlSanitizer configuration (AppServiceProvider).
     */
    protected function prepareForValidation(): void
    {
        $termsHtml = $this->input('terms_html');
        if (is_string($termsHtml)) {
            $this->merge([
                'terms_html' => app(HtmlSanitizer::class)->sanitize($termsHtml),
            ]);
        }
    }

    public function rules(): array
    {
        return [
            'type' => 'nullable|string|in:contract,template',
            'expires_at' => 'nullable|date',
            'billing_details' => 'nullable|array',
            'billing_details.name' => 'nullable|string|max:255',
            'billing_details.company' => 'nullable|string|max:255',
            'billing_details.street' => 'nullable|string|max:255',
            'billing_details.zip' => 'nullable|string|max:20',
            'billing_details.city' => 'nullable|string|max:255',
            'billing_details.country' => 'nullable|string|max:255',
            'billing_details.email' => 'nullable|email|max:255',
            'billing_details.uid' => 'nullable|string|max:50',
            'items' => 'nullable|array',
            'items.*.type' => 'string|in:item',
            'items.*.description' => 'string|max:255',
            'items.*.notes' => 'nullable|string|max:2000',
            'items.*.qty' => 'integer|min:1|max:'.ContractPricingService::MAX_SAFE_INTEGER,
            'items.*.price' => 'integer|min:0|max:'.ContractPricingService::MAX_SAFE_INTEGER,
            'discounts' => 'nullable|array',
            'discounts.*.type' => 'string|in:discount_fixed,discount_percent',
            'discounts.*.description' => 'string|max:255',
            'discounts.*.notes' => 'nullable|string|max:2000',
            'discounts.*.price' => 'integer|min:0|max:'.ContractPricingService::MAX_SAFE_INTEGER,
            'terms_html' => 'nullable|string',
            'available_roles' => 'nullable|array|min:1',
            'available_roles.*' => 'string|max:255',
            'allow_multiple_roles_per_signer' => 'boolean',
            'identity_document_required' => 'boolean',
            'is_consumer_contract' => 'sometimes|boolean',
            'identity_document_source_customer_id' => 'nullable|uuid|exists:customers,id',
            'closes_at' => 'nullable|date',
        ];
    }
}
