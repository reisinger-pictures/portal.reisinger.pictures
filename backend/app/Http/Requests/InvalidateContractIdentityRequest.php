<?php

declare(strict_types=1);

namespace App\Http\Requests;

use App\Services\Contract\ContractIdentityInvalidationService;
use Illuminate\Foundation\Http\FormRequest;
use Illuminate\Validation\Rule;

class InvalidateContractIdentityRequest extends FormRequest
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
            'reason_code' => ['required', Rule::in(ContractIdentityInvalidationService::REASONS)],
            'reason_text' => ['required', 'string', 'min:10', 'max:255'],
            'restart' => ['sometimes', 'boolean'],
        ];
    }

    /** @return array<string, string> */
    public function messages(): array
    {
        return [
            'reason_code.required' => 'Bitte wählen Sie einen Grund aus.',
            'reason_code.in' => 'Der gewählte Grund ist ungültig.',
            'reason_text.required' => 'Bitte begründen Sie die Ungültigerklärung.',
            'reason_text.min' => 'Die Begründung muss mindestens 10 Zeichen lang sein.',
            'reason_text.max' => 'Die Begründung darf höchstens 255 Zeichen lang sein.',
            'restart.boolean' => 'Der Neustart muss wahr oder falsch sein.',
        ];
    }
}
