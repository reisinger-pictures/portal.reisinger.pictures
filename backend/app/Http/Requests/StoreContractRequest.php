<?php

namespace App\Http\Requests;

use App\Services\ContractPricingService;
use Illuminate\Foundation\Http\FormRequest;

class StoreContractRequest extends FormRequest
{
    public function authorize(): bool
    {
        return true;
    }

    public function rules(): array
    {
        return [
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
            'available_roles' => 'required|array|min:1',
            'available_roles.*' => 'required|string|max:255',
            'allow_multiple_roles_per_signer' => 'boolean',
            'identity_document_required' => 'boolean',
            'is_consumer_contract' => 'sometimes|boolean',
            'identity_document_source_customer_id' => 'nullable|uuid|exists:customers,id',
            'closes_at' => 'nullable|date',
        ];
    }
}
