<?php

declare(strict_types=1);

namespace App\Http\Requests;

use App\Services\AuthorizationService;
use Illuminate\Foundation\Http\FormRequest;

class UpdateActionDraftRequest extends FormRequest
{
    public function authorize(): bool
    {
        $user = $this->user();

        return $user !== null && app(AuthorizationService::class)->isAdmin($user);
    }

    /**
     * `action` cannot change through PUT: a draft always belongs to the
     * business action it was created for. `status` is set only by a human in
     * the domain UI, never through this endpoint.
     *
     * @return array<string, mixed>
     */
    public function rules(): array
    {
        return [
            'action' => ['prohibited'],
            'status' => ['prohibited'],
            'payload' => ['sometimes', 'required', 'array'],
            'summary' => ['sometimes', 'nullable', 'string', 'max:255'],
        ];
    }
}
