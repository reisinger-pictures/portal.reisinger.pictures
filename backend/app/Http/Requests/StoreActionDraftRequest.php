<?php

declare(strict_types=1);

namespace App\Http\Requests;

use App\Models\ActionDraft;
use App\Services\AuthorizationService;
use Illuminate\Foundation\Http\FormRequest;
use Illuminate\Validation\Rule;

class StoreActionDraftRequest extends FormRequest
{
    public function authorize(): bool
    {
        $user = $this->user();

        return $user !== null && app(AuthorizationService::class)->isAdmin($user);
    }

    /**
     * @return array<string, mixed>
     */
    public function rules(): array
    {
        return [
            'action' => ['required', Rule::in(ActionDraft::ACTIONS)],
            'payload' => ['required', 'array'],
            'summary' => ['sometimes', 'nullable', 'string', 'max:255'],
        ];
    }
}
