<?php

namespace App\Http\Requests;

use Illuminate\Foundation\Http\FormRequest;

class StoreContractSignerRequest extends FormRequest
{
    public function authorize(): bool
    {
        // Route middleware and the controller enforce the role and brand
        // boundary; validation only checks the shape of the request body.
        return true;
    }

    /** @return array<string, mixed> */
    public function rules(): array
    {
        return [
            'customer_id' => 'required|uuid',
            // Legacy role input (#508): accepted and ignored, the portal
            // assigns "Kunde" to every customer party.
            'roles' => 'sometimes|array',
            'roles.*' => 'string|max:255',
            // Optional: the CRM address is the fallback, and a party may have
            // no address at all (link-only delivery).
            'email' => 'nullable|email|max:255',
            'delivery' => 'nullable|in:email,link',
        ];
    }
}
