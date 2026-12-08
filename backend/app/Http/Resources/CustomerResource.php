<?php

namespace App\Http\Resources;

use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\JsonResource;

class CustomerResource extends JsonResource
{
    public function toArray(Request $request): array
    {
        return [
            'id' => $this->id,
            'name' => $this->name,
            'company' => $this->company,
            'email' => $this->email,
            'street' => $this->street,
            'zip' => $this->zip,
            'city' => $this->city,
            'country' => $this->country,
            'uid' => $this->uid,
            'birthdate' => $this->birthdate?->format('Y-m-d'),
            'is_model' => (bool) $this->is_model,
            // Presence flags only; the encrypted paths stay server-side (#351).
            'has_identity_document' => $this->hasIdentityDocument(),
            'has_model_age_proof' => $this->hasModelAgeProof(),
            'created_at' => $this->created_at?->toISOString(),
        ];
    }
}
