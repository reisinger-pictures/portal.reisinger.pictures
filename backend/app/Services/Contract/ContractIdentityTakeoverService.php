<?php

declare(strict_types=1);

namespace App\Services\Contract;

use App\Models\Contract;
use App\Models\ContractIdentityDocument;
use App\Models\ContractSigner;
use App\Models\Customer;
use App\Services\Ea\EaReceiptOcrService;
use App\Services\ModelFileStore;
use App\Support\BoundFileEncryption;
use Illuminate\Support\Facades\Storage;
use Throwable;

/**
 * Takes over a staff-selected profile/customer identity document into the sign
 * flow (#351). The takeover is never blind: the stored document is decrypted
 * and run through the same OCR verification as a signer upload, against the
 * signer's own name. Only a fresh `verified` result satisfies the signing gate.
 */
final class ContractIdentityTakeoverService
{
    public const SOURCE_PROFILE = 'profile_age_proof';

    public const SOURCE_CUSTOMER = 'customer_document';

    private const EXTENSIONS = [
        'image/png' => 'png',
        'image/jpeg' => 'jpg',
        'image/webp' => 'webp',
        'application/pdf' => 'pdf',
    ];

    public function __construct(
        private readonly ModelFileStore $files,
        private readonly ContractIdentityVerificationService $verification,
        private readonly EaReceiptOcrService $ocr,
    ) {}

    /**
     * Materialise a verified document for the signer when the contract names a
     * source. The caller owns the sign lock and transaction: the row and its
     * bound file are therefore rolled back together with a rejected signature,
     * and a concurrent sign cannot create a second document (#351 review F1/F2).
     *
     * @return ContractIdentityDocument|null the new verified row, or null when
     *                                       no takeover happened
     */
    public function takeOver(ContractSigner $signer, Contract $contract): ?ContractIdentityDocument
    {
        if (! (bool) $contract->identity_document_required) {
            return null;
        }

        // Inside the signer row lock: an already valid document makes the
        // takeover a no-op, so one signing act never yields two documents.
        if ($this->verification->hasValidDocument($signer)) {
            return null;
        }

        $sourceId = $contract->identity_document_source_customer_id;
        if (! is_string($sourceId) || $sourceId === '') {
            return null;
        }

        $brand = $contract->brand?->value;
        if (! is_string($brand) || $brand === '') {
            return null;
        }

        $customer = Customer::query()
            ->whereKey($sourceId)
            ->where('brand', $brand)
            ->with('modelProfile')
            ->first();

        if ($customer === null) {
            return null;
        }

        $profilePath = $customer->modelProfile?->age_proof_path;
        if (is_string($profilePath) && $profilePath !== '') {
            $path = $profilePath;
            $source = self::SOURCE_PROFILE;
        } elseif ($customer->hasIdentityDocument()) {
            $path = (string) $customer->identity_document_path;
            $source = self::SOURCE_CUSTOMER;
        } else {
            return null;
        }

        if (! $this->files->exists($path)) {
            return null;
        }

        try {
            $bytes = $this->files->getDecrypted($path);
        } catch (Throwable) {
            return null;
        }

        $mime = $this->detectMime($bytes);
        if ($mime === null) {
            return null;
        }

        $checkedAt = now();
        $result = $this->verification->verify(
            $this->ocr,
            $bytes,
            $mime,
            (string) $signer->name,
            $checkedAt,
        );

        // A mismatch (other person, unrecognisable birthdate) stores nothing;
        // the signer keeps the upload path and the server-side 422.
        if ($result['status'] !== 'verified') {
            return null;
        }

        $document = null;
        $path = '';
        try {
            // No nested transaction: the sign caller's transaction owns both
            // writes. A retry re-runs the whole closure with a fresh row id.
            $document = ContractIdentityDocument::create([
                'brand' => $brand,
                'contract_id' => $contract->getKey(),
                'contract_signer_id' => $signer->getKey(),
                'storage_path' => '',
                'mime_type' => $mime,
                'size_bytes' => strlen($bytes),
                'sha256' => hash('sha256', $bytes),
                'status' => 'verified',
                'reason' => null,
                'name_matches' => $result['name_matches'],
                'birthdate_valid' => $result['birthdate_valid'],
                'age_ok' => $result['age_ok'],
                'checked_at' => $checkedAt,
                'source' => $source,
                'source_customer_id' => $customer->getKey(),
            ]);

            $path = sprintf(
                'contracts/%s/%s/identity/%s.%s',
                $brand,
                $contract->getKey(),
                $document->getKey(),
                self::EXTENSIONS[$mime],
            );

            $document->forceFill(['storage_path' => $path])->save();
            app(BoundFileEncryption::class)->store($path, $bytes, $brand, (string) $document->getKey());
        } catch (Throwable) {
            if ($path !== '') {
                Storage::disk(BoundFileEncryption::DISK)->delete($path);
            }

            $document?->delete();

            return null;
        }

        return $document;
    }

    private function detectMime(string $bytes): ?string
    {
        $finfo = new \finfo(FILEINFO_MIME_TYPE);
        $mime = $finfo->buffer($bytes);

        return is_string($mime) && isset(self::EXTENSIONS[$mime]) ? $mime : null;
    }
}
