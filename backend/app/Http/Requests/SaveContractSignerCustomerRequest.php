<?php

declare(strict_types=1);

namespace App\Http\Requests;

use Illuminate\Foundation\Http\FormRequest;

class SaveContractSignerCustomerRequest extends FormRequest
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
            'save' => ['required', 'boolean'],
            'name' => ['nullable', 'string', 'max:255'],
            'email' => ['nullable', 'email', 'max:255'],
            'company' => ['nullable', 'string', 'max:255'],
            'street' => ['nullable', 'string', 'max:255'],
            'zip' => ['nullable', 'string', 'max:50'],
            'city' => ['nullable', 'string', 'max:255'],
            'country' => ['nullable', 'string', 'max:255'],
            'uid' => ['nullable', 'string', 'max:100'],
            'birthdate' => ['nullable', 'date', 'before:today', 'before:-16 years'],
            'confirm_create_without_email' => ['sometimes', 'boolean'],
            'replace_identity_document' => ['sometimes', 'boolean'],
        ];
    }

    /** @return array<string, string> */
    public function messages(): array
    {
        return [
            'save.required' => 'Bitte bestätigen Sie das Speichern des Kunden.',
            'save.boolean' => 'Die Speicherauswahl muss wahr oder falsch sein.',
            'email.email' => 'Bitte geben Sie eine gültige E-Mail-Adresse ein.',
            'birthdate.date' => 'Das Geburtsdatum ist ungültig.',
            'birthdate.before' => 'Das Geburtsdatum muss vor dem heutigen Tag liegen (mindestens 16 Jahre).',
            'confirm_create_without_email.boolean' => 'Die Bestätigung muss wahr oder falsch sein.',
            'replace_identity_document.boolean' => 'Die Bestätigung zum Ersetzen muss wahr oder falsch sein.',
        ];
    }
}
