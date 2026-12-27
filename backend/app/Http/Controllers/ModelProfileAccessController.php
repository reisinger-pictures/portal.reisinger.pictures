<?php

namespace App\Http\Controllers;

use App\Enums\Brand;
use App\Mail\ModelProfileUpdatedMail;
use App\Models\Act;
use App\Models\ActMember;
use App\Models\Customer;
use App\Models\ModelAccessToken;
use App\Models\ModelPhoto;
use App\Models\ModelProfile;
use App\Models\ModelRegistrationInvite;
use App\Services\CustomerSearchSyncService;
use App\Services\ModelFileCleanupService;
use App\Services\ModelFileStore;
use App\Services\ModelPhotoPrimaryService;
use App\Services\ModelQuestionnaire;
use App\Support\ActorIdentity;
use App\Support\BearerRouteCachePolicy;
use App\Support\IdentityDocumentRules;
use Illuminate\Http\Request;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Validator;
use Illuminate\Validation\ValidationException;

/**
 * Profil-Zugang für Models: öffentlicher Magic-Link (Token = Credential) zum
 * Einsehen/Bestätigen/Aktualisieren des eigenen Profils sowie „Meine Profile"
 * für eingeloggte Portal-Konten.
 *
 * Die öffentlichen Endpunkte halten sich an die 404/410-Semantik des
 * Invite-Flows: unbekanntes Token = 404, widerrufen/abgelaufen = 410.
 */
class ModelProfileAccessController extends Controller
{
    public function __construct(
        private readonly ModelQuestionnaire $questionnaire,
        private readonly ModelFileStore $fileStore,
        private readonly ModelFileCleanupService $fileCleanup,
        private readonly ModelPhotoPrimaryService $photoPrimary,
        private readonly CustomerSearchSyncService $searchSync,
    ) {}

    public function show(string $token)
    {
        $accessToken = $this->resolveToken($token);
        $profile = $this->profileFor($accessToken);
        $customer = $profile->customer;

        $this->touch($accessToken);

        return response()->json($this->serialize($accessToken, $profile, $customer));
    }

    /**
     * MD-06: token-authorized inline delivery of one of the owner's own
     * photos so the profile view can show recognisable thumbnails instead
     * of bare MIME types. The photo must belong to the token's profile —
     * another profile's photo id is a 404, never a cross-profile leak.
     */
    public function photo(string $token, string $photoId)
    {
        $accessToken = $this->resolveToken($token);
        $profile = $this->profileFor($accessToken);
        $photo = $profile->photos()->findOrFail($photoId);

        if (! $this->fileStore->exists($photo->path)) {
            abort(response()->json(['error' => 'Foto nicht gefunden.'], 404));
        }

        $this->touch($accessToken);

        // #431 (5): CR/LF aus einem gespeicherten Dateinamen dürfen weder die
        // Header-Validierung scheitern lassen noch einen Header einschleusen;
        // Quotes bleiben wie bisher entfernt, damit der zitierte Wert endet.
        $filename = str_replace(['"', "\r", "\n"], '', $photo->original_name ?? 'foto');

        $response = response()->stream(function () use ($photo): void {
            $this->fileStore->streamDecrypted($photo->path, function (string $chunk): void {
                echo $chunk;
            });
        }, 200, [
            'Content-Type' => $photo->mime_type ?: 'application/octet-stream',
            'Content-Disposition' => 'inline; filename="'.$filename.'"',
            'X-Content-Type-Options' => 'nosniff',
        ]);

        return BearerRouteCachePolicy::applyHeader($response);
    }

    public function confirm(string $token)
    {
        $accessToken = $this->resolveToken($token);
        $profile = $this->profileFor($accessToken);

        $profile->forceFill(['last_confirmed_at' => now()])->save();
        $this->touch($accessToken);

        return response()->json([
            'success' => true,
            'last_confirmed_at' => $profile->last_confirmed_at?->toIso8601String(),
            'lifecycle_status' => $profile->lifecycleStatus(),
        ]);
    }

    public function update(Request $request, string $token)
    {
        $accessToken = $this->resolveToken($token);
        $profile = $this->profileFor($accessToken);
        $customer = $profile->customer;
        $version = $this->questionnaire->currentVersion();

        $answers = (array) $request->input('answers', []);
        $isManager = $customer->actMembers()->where('role', 'manager')->exists();
        $context = ['is_manager' => $isManager, 'person_count' => 1];

        $rules = ['answers' => ['required', 'array']];
        foreach ($this->questionnaire->rules('person', $answers, $context) as $key => $questionRules) {
            $rules["answers.{$key}"] = $questionRules;
        }

        // Invariant: the profile must have an age proof after this update
        // (current catalogue makes it mandatory). An upload is only required
        // while no proof exists yet; an existing one may be replaced optionally.
        $rules['age_proof'] = $profile->age_proof_path
            ? ['sometimes', 'nullable', 'file', 'mimes:'.IdentityDocumentRules::MIMES, 'max:'.IdentityDocumentRules::MAX_KILOBYTES]
            : ['required', 'file', 'mimes:'.IdentityDocumentRules::MIMES, 'max:'.IdentityDocumentRules::MAX_KILOBYTES];

        // The owner may adjust visibility / primary flag of existing photos.
        $rules['photos'] = ['sometimes', 'array'];
        $rules['photos.*.id'] = ['required', 'uuid', 'distinct'];
        $rules['photos.*.visibility'] = ['sometimes', 'in:public,internal'];
        $rules['photos.*.is_primary'] = ['sometimes'];

        $validator = Validator::make($request->all(), $rules);

        foreach ($this->questionnaire->contactChannelErrors($answers) as $field => $message) {
            $validator->after(function ($validator) use ($field, $message): void {
                $validator->errors()->add("answers.{$field}", $message);
            });
        }

        // Same age gate as the registration submit (§6.10): the owner update
        // must not re-select an akt/bikini category below age 18.
        foreach ($this->questionnaire->ageGatedCategoryErrors($answers) as $field => $message) {
            $validator->after(function ($validator) use ($field, $message): void {
                $validator->errors()->add("answers.{$field}", $message);
            });
        }

        // Same guardian consent gate as the registration submit (#473,
        // §6.10): a minor's update is only accepted with guardian consent
        // evidence in the answers.
        foreach ($this->questionnaire->guardianConsentErrors($answers) as $field => $message) {
            $validator->after(function ($validator) use ($field, $message): void {
                $validator->errors()->add("answers.{$field}", $message);
            });
        }

        if ($validator->fails()) {
            throw new ValidationException($validator);
        }

        // Resolve (and validate) before storing the age proof, so a rejected
        // primary/visibility combination cannot orphan a freshly stored file.
        $photoUpdates = $this->resolvePhotoUpdates($request, $profile);

        $previousAgeProof = $profile->age_proof_path;
        $newAgeProof = $request->file('age_proof');
        $storedAgeProof = null;
        if ($newAgeProof instanceof UploadedFile) {
            $stored = $this->fileStore->storeUpload("model-age-proofs/{$profile->customer_id}", $newAgeProof);
            $storedAgeProof = $stored['path'];
        }

        $profile->forceFill([
            'catalog_version' => $version,
            'answers' => $this->questionnaire->buildSnapshot('person', $answers, $context),
            'gender' => $this->questionnaire->genderCode($answers['gender'] ?? null),
            'age_proof_required' => true,
            'age_proof_path' => $storedAgeProof ?? $profile->age_proof_path,
            'age_proof_uploaded_at' => $storedAgeProof ? now() : $profile->age_proof_uploaded_at,
            'submitted_at' => now(),
            'last_confirmed_at' => now(),
        ]);

        try {
            // All metadata writes are atomic; the encrypted file store stays
            // outside the transaction and is cleaned up on failure below. The
            // photo service keeps the profile/cache lock around the complete
            // owner transaction, including these later writes, until commit.
            $this->photoPrimary->updateOwner(
                $profile,
                $photoUpdates,
                function () use ($profile, $customer, $answers, $accessToken): void {
                    if ($profile->save() !== true) {
                        throw new \RuntimeException('Model profile update was cancelled.');
                    }
                    $this->searchSync->withoutSync(function () use ($customer, $answers): void {
                        $this->applyCustomerFields($customer, $answers);
                    });
                    $this->touch($accessToken);
                },
            );
        } catch (\Throwable $exception) {
            // Never orphan a freshly stored proof on a failed metadata write.
            if ($storedAgeProof !== null) {
                $this->fileCleanup->immediately(
                    $storedAgeProof,
                    'profile_update_rollback',
                    $customer->id,
                );
            }

            throw $exception;
        }

        // The transaction has committed. Scout now reads the canonical customer
        // row in a retryable job, so a later failure cannot roll the DB back or
        // publish the pre-commit address.
        $this->searchSync->defer($customer);

        // Replaced proof: drop the superseded file only after the new path stuck.
        if ($storedAgeProof !== null && $previousAgeProof && $previousAgeProof !== $storedAgeProof) {
            $this->fileCleanup->afterCommit(
                $previousAgeProof,
                'profile_proof_replaced',
                $customer->id,
            );
        }

        // Notify the inviting admin only after the transaction committed, so a
        // rollback can never send a notification for data that was never stored.
        $this->notifyInviter($profile, $customer);

        return response()->json([
            'success' => true,
            'catalog_version' => $profile->catalog_version,
            'last_confirmed_at' => $profile->last_confirmed_at?->toIso8601String(),
        ]);
    }

    /**
     * „Meine Profile": owner-scoped profiles for the logged-in portal account.
     */
    public function mine(Request $request)
    {
        $user = auth('api')->user();
        if (! ActorIdentity::isRegistered($user)) {
            return response()->json([
                'error' => 'Meine Profile sind nur für registrierte Konten verfügbar.',
            ], 403);
        }

        $ownerId = ActorIdentity::registeredId($user);
        $ownerBrand = $user->brand instanceof Brand ? $user->brand->value : $user->brand;
        $query = ModelProfile::query()
            ->with(['customer.modelAccessTokens', 'photos'])
            ->whereHas('customer', function ($customer) use ($ownerId, $ownerBrand): void {
                $customer->where('user_id', $ownerId)->where('is_model', true);
                $brand = $ownerBrand;
                if ($brand !== null) {
                    $customer->where('brand', $brand);
                }
            });

        $profiles = $query->orderByDesc('updated_at')->get();

        return response()->json($profiles->map(fn (ModelProfile $profile) => $this->serializeMine($profile)));
    }

    /**
     * Hand management of one of the owner's acts to another member.
     *
     * Guards: the token owner must be the act's current manager (403 otherwise)
     * and the target must be a member of the same act (422). Only the manager
     * acts here — no super-admin involvement.
     */
    public function transferManager(Request $request, string $token)
    {
        $accessToken = $this->resolveToken($token);
        $profile = $this->profileFor($accessToken);
        $customer = $profile->customer;

        $validated = Validator::make($request->all(), [
            'act_id' => ['required', 'uuid'],
            'new_manager_customer_id' => ['required', 'uuid'],
        ])->validate();

        $act = Act::where('id', $validated['act_id'])->first();

        if ($act === null || $act->manager_customer_id !== $customer->id) {
            abort(response()->json(['error' => 'Nur der aktuelle Manager kann die Verwaltung abgeben.'], 403));
        }

        $newManagerId = $validated['new_manager_customer_id'];

        if ($newManagerId === $customer->id) {
            throw ValidationException::withMessages([
                'new_manager_customer_id' => 'Du bist bereits Manager dieses Acts.',
            ]);
        }

        $isMember = ActMember::where('act_id', $act->id)
            ->where('customer_id', $newManagerId)
            ->exists();

        if (! $isMember) {
            throw ValidationException::withMessages([
                'new_manager_customer_id' => 'Die gewählte Person gehört nicht zu diesem Act.',
            ]);
        }

        DB::transaction(function () use ($act, $newManagerId): void {
            // Exactly one manager per act.
            ActMember::where('act_id', $act->id)->update(['role' => 'member']);
            ActMember::where('act_id', $act->id)
                ->where('customer_id', $newManagerId)
                ->update(['role' => 'manager']);

            $act->forceFill(['manager_customer_id' => $newManagerId])->save();
        });

        $this->touch($accessToken);

        $act->refresh()->load(['manager', 'members.customer']);

        return response()->json([
            'success' => true,
            'act' => $this->serializeAct($act, $customer->id),
        ]);
    }

    private function resolveToken(string $token): ModelAccessToken
    {
        $accessToken = ModelAccessToken::where('token', $token)->first();

        if (! $accessToken) {
            abort(response()->json(['error' => 'Profil-Link nicht gefunden.'], 404));
        }

        if ($accessToken->revoked_at !== null) {
            abort(response()->json(['error' => 'Dieser Profil-Link wurde widerrufen.'], 410));
        }

        if ($accessToken->expires_at !== null && $accessToken->expires_at->isPast()) {
            abort(response()->json(['error' => 'Dieser Profil-Link ist abgelaufen.'], 410));
        }

        return $accessToken;
    }

    private function profileFor(ModelAccessToken $accessToken): ModelProfile
    {
        $profile = ModelProfile::with('customer')->where('customer_id', $accessToken->customer_id)->first();

        if (! $profile) {
            abort(response()->json(['error' => 'Profil nicht gefunden.'], 404));
        }

        return $profile;
    }

    private function touch(ModelAccessToken $accessToken): void
    {
        $accessToken->forceFill(['last_used_at' => now()])->save();
    }

    /**
     * Mail the admin who invited this model. A customer can belong to several
     * acts, and the invite may hang on any of them, so the inviter is resolved
     * over ALL acts of the customer (Customer → Acts → latest Invite). The
     * invite's own act provides the act metadata in the mail. Without a usable
     * act/invite (e.g. an admin-created profile) the update simply sends no
     * notification — it is not an error.
     */
    private function notifyInviter(ModelProfile $profile, Customer $customer): void
    {
        $actIds = $customer->acts()->pluck('acts.id');
        if ($actIds->isEmpty()) {
            return;
        }

        $invite = ModelRegistrationInvite::query()
            ->whereIn('act_id', $actIds)
            ->whereNotNull('invited_by')
            ->with(['inviter', 'act'])
            ->latest()
            ->first();

        $inviter = $invite?->inviter;
        $act = $invite?->act;
        if ($inviter === null || $act === null) {
            return;
        }

        Mail::to($inviter->email)->queue(new ModelProfileUpdatedMail(
            $inviter->name,
            $customer->name ?? '',
            $act->act_type,
            $act->person_count,
            $customer->id,
            now()->format('d.m.Y H:i'),
            Brand::tryFrom($profile->brandValue() ?? ''),
        ));
    }

    /**
     * @param  array<string, mixed>  $answers
     */
    private function applyCustomerFields(Customer $customer, array $answers): void
    {
        $name = trim(($answers['first_name'] ?? '').' '.($answers['last_name'] ?? ''));

        $customer->fill(array_filter([
            'name' => $name !== '' ? $name : $customer->name,
            // The profile snapshot is the encrypted source of the submitted
            // answers; keep the canonical customer record in the same
            // transaction so lifecycle/contact-sheet/search consumers cannot
            // drift to an older address.
            'email' => $answers['email'] ?? $customer->email,
            'street' => $answers['street'] ?? null,
            'zip' => $answers['zip'] ?? null,
            'city' => $answers['city'] ?? null,
            'country' => $answers['country'] ?? null,
            'birthdate' => $answers['birthdate'] ?? null,
        ], static fn ($value) => $value !== null && $value !== ''));
        if ($customer->save() !== true) {
            throw new \RuntimeException('Model customer update was cancelled.');
        }
    }

    /**
     * Resolve and validate the owner's photo changes (visibility / primary).
     *
     * Rule: a primary photo must be public. Setting an internal photo as primary
     * yields a 422 field error. An explicit `is_primary: false` on the current
     * primary clears it (no primary) instead of failing — so a single public
     * photo can be demoted to internal without a replacement.
     *
     * @return array{visibility: array<string, string>, primary: ?string, clear: bool, primary_error_key: ?string}
     */
    private function resolvePhotoUpdates(Request $request, ModelProfile $profile): array
    {
        $changes = (array) $request->input('photos', []);
        if ($changes === []) {
            return [
                'visibility' => [],
                'primary' => null,
                'clear' => false,
                'primary_error_key' => null,
            ];
        }

        $owned = $profile->photos()->get()->keyBy('id');
        $errors = [];
        $visibility = [];
        $requestedPrimaryId = null;
        $requestedPrimaryIndex = null;
        $clearPrimary = false;
        $currentPrimaryId = $owned->firstWhere('is_primary', true)?->id;

        foreach ($changes as $index => $change) {
            if (! is_array($change)) {
                continue;
            }

            $id = $change['id'] ?? null;
            if (! is_string($id) || ! $owned->has($id)) {
                $errors["photos.{$index}.id"] = 'Unbekanntes Foto.';

                continue;
            }

            if (array_key_exists('visibility', $change)) {
                $value = $change['visibility'];
                if (! in_array($value, [ModelPhoto::VISIBILITY_PUBLIC, ModelPhoto::VISIBILITY_INTERNAL], true)) {
                    $errors["photos.{$index}.visibility"] = 'Ungültige Sichtbarkeit.';

                    continue;
                }
                $visibility[$id] = $value;
            }

            if (array_key_exists('is_primary', $change)) {
                if ($this->toBoolean($change['is_primary'])) {
                    if ($requestedPrimaryId === null) {
                        $requestedPrimaryId = $id;
                        $requestedPrimaryIndex = $index;
                    }
                } elseif ($id === $currentPrimaryId) {
                    // Explicitly demoting the current primary clears it instead
                    // of failing — the owner may prefer no primary at all.
                    $clearPrimary = true;
                }
            }
        }

        if ($errors !== []) {
            throw ValidationException::withMessages($errors);
        }

        if ($requestedPrimaryId !== null) {
            $primaryId = $requestedPrimaryId;
        } else {
            // A visibility-only request must not implicitly re-elect the
            // current primary. The service will still validate/repair the
            // persisted primary set under the same profile lock.
            $primaryId = null;
        }

        $primaryErrorKey = null;

        // "Primary must be public" only applies when this request explicitly
        // sets a primary. The service performs the invariant check again after
        // applying visibility changes for legacy/concurrent states.
        if ($primaryId !== null) {
            $resolved = $visibility[$primaryId] ?? $owned->get($primaryId)->visibility;
            $primaryErrorKey = $requestedPrimaryIndex !== null
                ? "photos.{$requestedPrimaryIndex}.is_primary"
                : 'photos';

            if ($resolved !== ModelPhoto::VISIBILITY_PUBLIC) {
                throw ValidationException::withMessages([
                    $primaryErrorKey => 'Das Hauptbild muss öffentlich sein.',
                ]);
            }
        }

        return [
            'visibility' => $visibility,
            'primary' => $primaryId,
            'clear' => $primaryId === null && $clearPrimary,
            'primary_error_key' => $primaryErrorKey,
        ];
    }

    private function toBoolean(mixed $value): bool
    {
        if (is_bool($value)) {
            return $value;
        }

        if (! is_scalar($value)) {
            return false;
        }

        return filter_var($value, FILTER_VALIDATE_BOOLEAN, FILTER_NULL_ON_FAILURE) ?? false;
    }

    /**
     * @return array<string, mixed>
     */
    private function serialize(ModelAccessToken $accessToken, ModelProfile $profile, ?Customer $customer): array
    {
        return [
            'brand' => $profile->brandValue(),
            'display_name' => $customer?->name,
            'email' => $customer?->email,
            'catalog_version' => $profile->catalog_version,
            'current_catalog_version' => $this->questionnaire->currentVersion(),
            'is_catalog_outdated' => $profile->catalog_version !== $this->questionnaire->currentVersion(),
            'answers' => $profile->answers,
            'gender' => $profile->gender,
            'age_proof_required' => (bool) $profile->age_proof_required,
            'age_proof_uploaded_at' => $profile->age_proof_uploaded_at?->toIso8601String(),
            'submitted_at' => $profile->submitted_at?->toIso8601String(),
            'last_confirmed_at' => $profile->last_confirmed_at?->toIso8601String(),
            'lifecycle_status' => $profile->lifecycleStatus(),
            'categories' => $this->questionnaire->categoriesPayload(),
            'sections' => $this->questionnaire->sections(),
            'acts' => $customer !== null ? $this->serializeActs($customer) : [],
            'photos' => $profile->photos->map(fn (ModelPhoto $photo) => [
                'id' => $photo->id,
                'visibility' => $photo->visibility,
                'is_primary' => (bool) $photo->is_primary,
                'mime_type' => $photo->mime_type,
                // MD-06: name/position + token-authorized thumbnail URL so
                // the owner can tell their photos apart in the profile view.
                'original_name' => $photo->original_name,
                'position' => $photo->position,
                'thumbnail_url' => "/api/model-profil/{$accessToken->token}/photos/{$photo->id}",
            ])->values(),
            'expires_at' => $accessToken->expires_at?->toIso8601String(),
        ];
    }

    /**
     * Acts the token owner belongs to, with the current manager and members.
     * Members are only exposed inside this owner-scoped magic-link context; the
     * owner needs the member list to hand management over.
     *
     * @return array<int, array<string, mixed>>
     */
    private function serializeActs(Customer $customer): array
    {
        $acts = Act::query()
            ->with(['manager', 'members.customer'])
            ->whereHas('members', fn ($query) => $query->where('customer_id', $customer->id))
            ->orderByDesc('submitted_at')
            ->get();

        return $acts->map(fn (Act $act) => $this->serializeAct($act, $customer->id))->values()->all();
    }

    /**
     * @return array<string, mixed>
     */
    private function serializeAct(Act $act, string $viewerCustomerId): array
    {
        return [
            'id' => $act->id,
            'act_type' => $act->act_type,
            'person_count' => (int) $act->person_count,
            'is_manager' => $act->manager_customer_id === $viewerCustomerId,
            'manager_customer_id' => $act->manager_customer_id,
            'manager_name' => $act->manager?->name,
            'members' => $act->members
                ->sortBy('position')
                ->values()
                ->map(fn (ActMember $member) => [
                    'customer_id' => $member->customer_id,
                    'name' => $member->customer?->name,
                    'is_manager' => $member->customer_id === $act->manager_customer_id,
                ])
                ->all(),
        ];
    }

    /**
     * @return array<string, mixed>
     */
    private function serializeMine(ModelProfile $profile): array
    {
        return [
            'id' => $profile->id,
            'customer_id' => $profile->customer_id,
            'display_name' => $profile->customer?->name,
            'brand' => $profile->brandValue(),
            'catalog_version' => $profile->catalog_version,
            'current_catalog_version' => $this->questionnaire->currentVersion(),
            'is_catalog_outdated' => $profile->catalog_version !== $this->questionnaire->currentVersion(),
            'last_confirmed_at' => $profile->last_confirmed_at?->toIso8601String(),
            'lifecycle_status' => $profile->lifecycleStatus(),
            'categories' => $profile->categories(),
            'age_proof_required' => (bool) $profile->age_proof_required,
            'photos' => $profile->photos->map(fn (ModelPhoto $photo) => [
                'id' => $photo->id,
                'visibility' => $photo->visibility,
                'is_primary' => (bool) $photo->is_primary,
                'mime_type' => $photo->mime_type,
            ])->values(),
        ];
    }
}
