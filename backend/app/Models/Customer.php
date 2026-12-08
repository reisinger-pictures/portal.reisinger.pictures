<?php

namespace App\Models;

use App\Casts\AsBrand;
use App\Enums\Brand;
use App\Observers\CustomerObserver;
use App\Support\BrandRegistry;
use App\Support\EmailNormalizer;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Laravel\Scout\Searchable;

class Customer extends Model
{
    use HasFactory, HasUuids, Searchable;

    public const UPDATED_AT = null;

    protected $fillable = [
        'name',
        'company',
        'email',
        'street',
        'zip',
        'city',
        'country',
        'uid',
        'brand',
        'birthdate',
        'user_id',
        'is_model',
        'identity_document_path',
        'identity_document_sha256',
        'identity_document_uploaded_at',
    ];

    protected $casts = [
        'brand' => AsBrand::class,
        'birthdate' => 'date:Y-m-d',
        'is_model' => 'boolean',
        'identity_document_uploaded_at' => 'datetime',
    ];

    /** The encrypted path never leaves the server (#351). */
    protected $hidden = [
        'identity_document_path',
    ];

    public function setEmailAttribute(?string $email): void
    {
        $this->attributes['email'] = $email === null ? null : EmailNormalizer::normalize($email);
    }

    /**
     * Scope to the current brand (host-derived). See spec §3.3 / §3.4.
     */
    public function scopeForCurrentBrand(Builder $query): Builder
    {
        return $query->where($query->getQuery()->from.'.brand', BrandRegistry::currentId());
    }

    public function user()
    {
        return $this->belongsTo(User::class, 'user_id');
    }

    public function modelProfile()
    {
        return $this->hasOne(ModelProfile::class);
    }

    public function modelPhotos()
    {
        return $this->hasMany(ModelPhoto::class);
    }

    public function modelAccessTokens()
    {
        return $this->hasMany(ModelAccessToken::class);
    }

    public function actMembers()
    {
        return $this->hasMany(ActMember::class);
    }

    public function acts()
    {
        return $this->belongsToMany(Act::class, 'act_members')->withPivot(['role', 'position']);
    }

    public function scopeModels(Builder $query): Builder
    {
        return $query->where($query->getQuery()->from.'.is_model', true);
    }

    /** Whether a customer-level identity document exists (#351). */
    public function hasIdentityDocument(): bool
    {
        return is_string($this->identity_document_path) && $this->identity_document_path !== '';
    }

    /** Whether the linked model profile has an age-proof document (#351). */
    public function hasModelAgeProof(): bool
    {
        $profile = $this->modelProfile;

        return $profile !== null
            && is_string($profile->age_proof_path)
            && $profile->age_proof_path !== '';
    }

    /**
     * Delete the customer without making Scout an in-transaction side effect.
     * CustomerObserver schedules the ID-only removal after the commit.
     */
    public function delete()
    {
        try {
            $result = self::withoutSyncingToSearch(function () {
                return parent::delete();
            });

            if ($result !== true) {
                CustomerObserver::clearDeletionStateFor($this);
            }

            return $result;
        } catch (\Throwable $exception) {
            // A deleting/deleted listener may abort after the observer has
            // captured paths. Never leave that process-local state behind.
            CustomerObserver::clearDeletionStateFor($this);
            throw $exception;
        }
    }

    public function toSearchableArray()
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
            'created_at' => $this->created_at?->timestamp,
        ];
    }
}
