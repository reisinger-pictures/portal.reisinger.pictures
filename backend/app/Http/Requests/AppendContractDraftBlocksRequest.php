<?php

namespace App\Http\Requests;

use Illuminate\Contracts\Validation\Validator;
use Illuminate\Foundation\Http\FormRequest;

class AppendContractDraftBlocksRequest extends FormRequest
{
    public function authorize(): bool
    {
        return true;
    }

    /** @return array<string, mixed> */
    public function rules(): array
    {
        return [
            'blocks' => ['required', 'array', 'min:1', 'max:50'],
            'blocks.*.kind' => ['required', 'string', 'in:html,snippet'],
            'blocks.*.html' => ['nullable', 'string', 'max:200000'],
            'blocks.*.snippet_id' => ['nullable', 'string', 'uuid'],
            'blocks.*.shortcut' => ['nullable', 'string', 'max:100'],
        ];
    }

    public function withValidator($validator): void
    {
        $validator->after(function (Validator $validator): void {
            foreach ($this->input('blocks', []) as $index => $block) {
                if (! is_array($block)) {
                    continue;
                }

                if (($block['kind'] ?? null) === 'html'
                    && (! array_key_exists('html', $block) || ! is_string($block['html']))) {
                    $validator->errors()->add(
                        'blocks',
                        sprintf('Block %d: Für einen HTML-Block wird html benötigt.', $index + 1),
                    );
                }

                if (($block['kind'] ?? null) !== 'snippet') {
                    continue;
                }

                $hasId = isset($block['snippet_id']) && $block['snippet_id'] !== '';
                $hasShortcut = isset($block['shortcut']) && $block['shortcut'] !== '';

                if ($hasId === $hasShortcut) {
                    $validator->errors()->add(
                        'blocks',
                        sprintf('Block %d: Geben Sie genau eines von snippet_id oder shortcut an.', $index + 1),
                    );
                }
            }
        });
    }
}
