<?php

namespace App\Http\Requests;

use Illuminate\Contracts\Validation\Validator;
use Illuminate\Foundation\Http\FormRequest;

class PatchContractDraftRequest extends FormRequest
{
    public function authorize(): bool
    {
        return true;
    }

    /** @return array<string, mixed> */
    public function rules(): array
    {
        return [
            'operations' => ['required', 'array', 'min:1', 'max:50'],
            'operations.*.op' => ['required', 'string', 'in:replace,append_html'],
            'operations.*.search' => ['nullable', 'string'],
            'operations.*.replace' => ['nullable', 'string'],
            'operations.*.html' => ['nullable', 'string', 'max:200000'],
        ];
    }

    public function withValidator($validator): void
    {
        $validator->after(function (Validator $validator): void {
            foreach ($this->input('operations', []) as $index => $operation) {
                if (! is_array($operation)) {
                    continue;
                }

                if (($operation['op'] ?? null) === 'replace') {
                    if (! isset($operation['search']) || $operation['search'] === '') {
                        $validator->errors()->add(
                            'operations',
                            sprintf('Operation %d: Für replace wird ein nicht leerer search-Text benötigt.', $index + 1),
                        );
                    }
                    if (! array_key_exists('replace', $operation) || ! is_string($operation['replace'])) {
                        $validator->errors()->add(
                            'operations',
                            sprintf('Operation %d: Für replace wird ein replace-Text benötigt.', $index + 1),
                        );
                    }
                }

                if (($operation['op'] ?? null) === 'append_html'
                    && (! array_key_exists('html', $operation) || ! is_string($operation['html']))) {
                    $validator->errors()->add(
                        'operations',
                        sprintf('Operation %d: Für append_html wird html benötigt.', $index + 1),
                    );
                }
            }
        });
    }
}
