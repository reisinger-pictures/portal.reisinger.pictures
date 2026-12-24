<?php

namespace App\Http\Requests;

use App\Services\ContractPricingService;
use App\Support\ContractLegalClassification;
use Illuminate\Foundation\Http\FormRequest;
use Symfony\Component\HtmlSanitizer\HtmlSanitizer;

class StoreContractRequest extends FormRequest
{
    public function authorize(): bool
    {
        return true;
    }

    /**
     * F7: `terms_html` is rendered raw (`{!! !!}`) into the signed contract
     * PDF, so it is sanitised here, on save, with the same Symfony HtmlSanitizer
     * configuration the text-snippet write path uses (AppServiceProvider) —
     * the web view's client-side sanitising is not a server boundary.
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
            'title' => 'nullable|string|max:255',
            'type' => 'nullable|string|in:contract,template',
            'expires_at' => 'nullable|date|after:now',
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
            'items.*.type' => 'required|string|in:item',
            'items.*.description' => 'required|string|max:255',
            'items.*.notes' => 'nullable|string|max:2000',
            'items.*.qty' => 'required|integer|min:1|max:'.ContractPricingService::MAX_SAFE_INTEGER,
            'items.*.price' => 'required|integer|min:0|max:'.ContractPricingService::MAX_SAFE_INTEGER,
            'discounts' => 'nullable|array',
            'discounts.*.type' => 'required|string|in:discount_fixed,discount_percent',
            'discounts.*.description' => 'required|string|max:255',
            'discounts.*.notes' => 'nullable|string|max:2000',
            'discounts.*.price' => 'required|integer|min:0|max:'.ContractPricingService::MAX_SAFE_INTEGER,
            'terms_html' => 'nullable|string',
            // Legacy role metadata (#508): accepted for older clients, the
            // portal assigns the party roles itself and never writes these.
            'available_roles' => 'sometimes|array',
            'available_roles.*' => 'string|max:255',
            'allow_multiple_roles_per_signer' => 'boolean',
            'identity_document_required' => 'boolean',
            'is_consumer_contract' => 'sometimes|boolean',
            'legal_classification' => 'sometimes|string|in:'.implode(',', ContractLegalClassification::ALL),
            'withdrawal_exclusion_basis' => 'nullable|string|in:'.implode(',', ContractLegalClassification::EXCLUSION_BASES),
            'identity_document_source_customer_id' => 'nullable|uuid|exists:customers,id',
            'closes_at' => 'nullable|date',
        ];
    }

    public function withValidator($validator): void
    {
        $validator->after(function ($validator): void {
            $classification = $this->input('legal_classification');
            $basis = $this->input('withdrawal_exclusion_basis');
            $error = ContractLegalClassification::exclusionBasisError(
                is_string($classification) ? $classification : null,
                is_string($basis) ? $basis : null,
            );

            if ($error !== null) {
                $validator->errors()->add('withdrawal_exclusion_basis', $error);
            }
        });
    }
}
