<?php

declare(strict_types=1);

namespace App\Services\Contract;

use App\Models\Contract;
use App\Models\ContractIdentityDocument;
use App\Models\ContractSigner;
use App\Models\Customer;
use App\Models\User;
use App\Services\ContractAuditService;
use App\Services\ModelFileCleanupService;
use App\Services\ModelFileStore;
use App\Support\BoundFileEncryption;
use App\Support\BrandRegistry;
use App\Support\EmailNormalizer;
use App\Support\IdentityDocumentRules;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Throwable;

/**
 * Saves a verified contract identity document on a CRM customer (#522), so a
 * returning customer does not have to upload the same ID for every contract.
 *
 * The contract document stays untouched: its encrypted bytes are decrypted
 * with the contract context and written as a *separate*, customer-owned copy
 * (the same unbound `ModelFileStore` envelope the CRM upload and the #351
 * takeover already use). Invalidating or retaining the contract can therefore
 * never break the customer copy, and deleting the customer still removes its
 * copy through CustomerObserver.
 */
final class ContractIdentityCustomerService
{
    public const RESULT_SAVED = 'saved';

    public const RESULT_NOT_VERIFIED = 'not_verified';

    public const RESULT_CONFIRMATION_REQUIRED = 'confirmation_required';

    public const RESULT_DOCUMENT_UNREADABLE = 'document_unreadable';

    public const RESULT_UNKNOWN_SIGNER = 'unknown_signer';

    /** Fields a staff member may hand over when the customer is created. */
    private const CUSTOMER_FIELDS = [
        'name',
        'email',
        'company',
        'street',
        'zip',
        'city',
        'country',
        'uid',
        'birthdate',
    ];

    public function __construct(
        private readonly ModelFileStore $files,
        private readonly BoundFileEncryption $boundFileEncryption,
        private readonly ContractAuditService $audit,
        private readonly ModelFileCleanupService $cleanup,
    ) {}

    /**
     * @param  array<string, mixed>  $data  validated request payload
     * @return array{
     *     status: string,
     *     error: ?string,
     *     customer: ?Customer,
     *     created: bool,
     *     duplicate_warning: ?string,
     *     duplicates: list<array{id: string, name: ?string, email: ?string}>,
     *     document: ?array{id: int, checked_at: ?string}
     * }
     */
    public function save(Contract $contract, ContractSigner $signer, array $data, User $actor, Request $request): array
    {
        $brand = BrandRegistry::normalizeId($contract->brand);
        if ($brand === null) {
            return $this->result(self::RESULT_NOT_VERIFIED);
        }

        $email = trim((string) ($data['email'] ?? ''));
        $normalizedEmail = $email === '' ? null : EmailNormalizer::normalize($email);
        $confirmWithoutEmail = (bool) ($data['confirm_create_without_email'] ?? false);
        $name = trim((string) ($data['name'] ?? ''));
        if ($name === '') {
            // Same fallback as the created customer row: the party name.
            $name = trim((string) $signer->name);
        }

        /** @var list<string> $storedPaths */
        $storedPaths = [];
        $replacedPaths = [];
        $committedPath = null;
        $customerId = null;

        try {
            $result = DB::transaction(function () use (
                $contract,
                $signer,
                $data,
                $actor,
                $request,
                $brand,
                $normalizedEmail,
                $confirmWithoutEmail,
                $name,
                &$storedPaths,
                &$replacedPaths,
                &$committedPath,
                &$customerId,
            ): array {
                // The signer row serializes concurrent saves for the same party:
                // two checkouts of the same signer cannot both create a customer.
                $lockedSigner = ContractSigner::query()
                    ->whereKey($signer->getKey())
                    ->where('contract_id', $contract->getKey())
                    ->lockForUpdate()
                    ->first();

                if ($lockedSigner === null) {
                    return $this->result(self::RESULT_UNKNOWN_SIGNER);
                }

                $document = ContractIdentityDocument::query()
                    ->where('contract_id', $contract->getKey())
                    ->where('contract_signer_id', $lockedSigner->getKey())
                    ->where('brand', $brand)
                    ->where('status', 'verified')
                    ->where('age_ok', true)
                    ->whereNull('invalidated_at')
                    ->whereNotNull('checked_at')
                    ->orderByDesc('checked_at')
                    ->orderByDesc('id')
                    ->first();

                if ($document === null) {
                    return $this->result(self::RESULT_NOT_VERIFIED);
                }

                try {
                    // The contract file is context-bound; the customer copy is
                    // deliberately stored through the unbound CRM envelope.
                    $bytes = $this->boundFileEncryption->read(
                        (string) $document->storage_path,
                        $brand,
                        (string) $document->getKey(),
                    );
                } catch (Throwable) {
                    return $this->result(self::RESULT_DOCUMENT_UNREADABLE);
                }

                $extension = $this->extensionFor($bytes, (string) $document->mime_type);
                if ($extension === null) {
                    return $this->result(self::RESULT_DOCUMENT_UNREADABLE);
                }

                $resolution = $this->resolveCustomer(
                    $lockedSigner,
                    $brand,
                    $name,
                    $normalizedEmail,
                    $data,
                    $confirmWithoutEmail,
                );

                if ($resolution['confirmation_required'] === true) {
                    return [
                        'status' => self::RESULT_CONFIRMATION_REQUIRED,
                        'error' => 'Ohne E-Mail-Adresse wird kein bestehender Kunde automatisch zugeordnet. Bitte bestätigen Sie das Anlegen eines neuen Kunden oder geben Sie eine E-Mail-Adresse an.',
                        'customer' => null,
                        'created' => false,
                        'duplicate_warning' => null,
                        'duplicates' => $resolution['duplicates'],
                        'document' => null,
                    ];
                }

                $resolvedCustomer = $resolution['customer'];
                if (! $resolvedCustomer instanceof Customer) {
                    return $this->result(self::RESULT_NOT_VERIFIED);
                }

                $customer = Customer::query()
                    ->whereKey($resolvedCustomer->getKey())
                    ->lockForUpdate()
                    ->firstOrFail();
                $customerId = (string) $customer->getKey();

                $previousPath = is_string($customer->identity_document_path) && $customer->identity_document_path !== ''
                    ? $customer->identity_document_path
                    : null;

                $path = 'customer-identity/'.$customer->getKey().'/'.bin2hex(random_bytes(20)).'.'.$extension;
                // Written inside the transaction like the contract upload: a
                // rollback removes every attempt's file below.
                $this->files->putEncrypted($path, $bytes);
                $storedPaths[] = $path;

                $customer->forceFill([
                    'identity_document_path' => $path,
                    'identity_document_sha256' => hash('sha256', $bytes),
                    'identity_document_uploaded_at' => now(),
                ])->save();

                if ($previousPath !== null && $previousPath !== $path) {
                    $replacedPaths[] = $previousPath;
                }

                // The save is an explicit staff link decision: a party that had
                // no CRM record is linked to the saved customer. An existing
                // link is never re-pointed.
                if ($lockedSigner->customer_id === null) {
                    $lockedSigner->customer_id = $customer->getKey();
                    $lockedSigner->save();
                }

                $this->audit->log($contract->getKey(), $lockedSigner->getKey(), 'customer_saved', $request, [
                    'actor_id' => $actor->getKey(),
                    'actor_email' => $actor->email,
                    'customer_id' => $customer->getKey(),
                    'customer_created' => $resolution['created'],
                    'matched_by' => $resolution['matched_by'],
                    'has_email' => $normalizedEmail !== null,
                    'duplicate_count' => count($resolution['duplicates']),
                ]);

                $this->audit->log($contract->getKey(), $lockedSigner->getKey(), 'customer_identity_linked', $request, [
                    'actor_id' => $actor->getKey(),
                    'actor_email' => $actor->email,
                    'customer_id' => $customer->getKey(),
                    'document_id' => $document->getKey(),
                    'linked_at' => now()->toIso8601String(),
                ]);

                $committedPath = $path;

                return [
                    'status' => self::RESULT_SAVED,
                    'error' => null,
                    'customer' => $customer,
                    'created' => $resolution['created'],
                    'duplicate_warning' => $resolution['duplicate_warning'],
                    'duplicates' => $resolution['duplicates'],
                    'document' => [
                        'id' => $document->getKey(),
                        'checked_at' => $document->checked_at?->toIso8601String(),
                    ],
                ];
            }, 3);
        } catch (Throwable $exception) {
            $this->cleanup->immediately($storedPaths, 'customer_identity_rollback', $customerId);

            throw $exception;
        }

        // A deadlock retry may have written several files; only the committed
        // copy and the replaced predecessor cleanup remain.
        $orphans = array_values(array_filter(
            $storedPaths,
            static fn (string $path): bool => $path !== $committedPath,
        ));
        $this->cleanup->afterCommit(
            array_values(array_unique(array_merge($orphans, $replacedPaths))),
            'customer_identity_replaced',
            $customerId,
        );

        return $result;
    }

    /**
     * Find-or-create the customer in the contract's brand. With an e-mail the
     * normalized address is the unique match; without one staff must confirm
     * deliberately and gets the same-name customers as a duplicate warning.
     *
     * @param  array<string, mixed>  $data
     * @return array{
     *     customer: ?Customer,
     *     created: bool,
     *     matched_by: string,
     *     confirmation_required: bool,
     *     duplicate_warning: ?string,
     *     duplicates: list<array{id: string, name: ?string, email: ?string}>
     * }
     */
    private function resolveCustomer(
        ContractSigner $signer,
        string $brand,
        string $name,
        ?string $normalizedEmail,
        array $data,
        bool $confirmWithoutEmail,
    ): array {
        // A party already linked to a customer of this brand is authoritative:
        // that link was a deliberate CRM add, never re-pointed here.
        if (is_string($signer->customer_id) && $signer->customer_id !== '') {
            $linked = Customer::query()
                ->where('brand', $brand)
                ->whereKey($signer->customer_id)
                ->first();

            if ($linked !== null) {
                return $this->resolution($linked, false, 'signer_link');
            }
        }

        if ($normalizedEmail !== null) {
            $matched = Customer::query()
                ->where('brand', $brand)
                // Legacy rows may not be normalized yet; compare canonically.
                ->whereRaw('LOWER(TRIM(email)) = ?', [$normalizedEmail])
                // Duplicates are not enforceable by a unique index: prefer the
                // row that already carries a document, then the oldest.
                ->orderByRaw("CASE WHEN identity_document_path IS NULL OR identity_document_path = '' THEN 1 ELSE 0 END")
                ->orderBy('created_at')
                ->orderBy('id')
                ->first();

            if ($matched !== null) {
                return $this->resolution($matched, false, 'email');
            }
        }

        $duplicates = $this->sameNameCustomers($brand, $name);

        if ($normalizedEmail === null && ! $confirmWithoutEmail) {
            return [
                'customer' => null,
                'created' => false,
                'matched_by' => 'none',
                'confirmation_required' => true,
                'duplicate_warning' => null,
                'duplicates' => $duplicates,
            ];
        }

        $customer = Customer::create($this->customerAttributes($data, $brand, $signer, $normalizedEmail));

        $warning = null;
        if ($normalizedEmail === null) {
            $warning = $duplicates === []
                ? 'Ohne E-Mail-Adresse wurde bewusst ein neuer Kunde angelegt; es wurde kein bestehender Kunde automatisch zugeordnet.'
                : sprintf(
                    'Achtung: %d bestehende(r) Kunde(n) mit ähnlichem Namen (%s). Ohne E-Mail-Adresse wurde bewusst ein neuer Kunde angelegt.',
                    count($duplicates),
                    implode(', ', array_values(array_unique(array_filter(array_column($duplicates, 'name'))))),
                );
        }

        return [
            'customer' => $customer,
            'created' => true,
            'matched_by' => 'created',
            'confirmation_required' => false,
            'duplicate_warning' => $warning,
            'duplicates' => $duplicates,
        ];
    }

    /**
     * Same-name customers of the brand, for the deliberate no-e-mail decision.
     *
     * @return list<array{id: string, name: ?string, email: ?string}>
     */
    private function sameNameCustomers(string $brand, string $name): array
    {
        $needle = mb_strtolower(trim($name), 'UTF-8');
        if ($needle === '') {
            return [];
        }

        return Customer::query()
            ->where('brand', $brand)
            ->whereRaw('LOWER(TRIM(name)) = ?', [$needle])
            ->orderBy('created_at')
            ->orderBy('id')
            ->limit(5)
            ->get(['id', 'name', 'email'])
            ->map(static fn (Customer $customer): array => [
                'id' => (string) $customer->getKey(),
                'name' => $customer->name,
                'email' => $customer->email,
            ])
            ->values()
            ->all();
    }

    /**
     * @param  array<string, mixed>  $data
     * @return array<string, mixed>
     */
    private function customerAttributes(array $data, string $brand, ContractSigner $signer, ?string $normalizedEmail): array
    {
        $attributes = ['brand' => $brand];
        foreach (self::CUSTOMER_FIELDS as $field) {
            if (! array_key_exists($field, $data)) {
                continue;
            }
            $value = $data[$field];
            if ($value === null || (is_string($value) && trim($value) === '')) {
                continue;
            }
            $attributes[$field] = $value;
        }

        if (! isset($attributes['name']) || trim((string) $attributes['name']) === '') {
            $attributes['name'] = $signer->name;
        }
        $attributes['email'] = $normalizedEmail;

        return $attributes;
    }

    /**
     * @return array{
     *     customer: ?Customer,
     *     created: bool,
     *     matched_by: string,
     *     confirmation_required: bool,
     *     duplicate_warning: ?string,
     *     duplicates: list<array{id: string, name: ?string, email: ?string}>
     * }
     */
    private function resolution(Customer $customer, bool $created, string $matchedBy): array
    {
        return [
            'customer' => $customer,
            'created' => $created,
            'matched_by' => $matchedBy,
            'confirmation_required' => false,
            'duplicate_warning' => null,
            'duplicates' => [],
        ];
    }

    /**
     * @return array{
     *     status: string,
     *     error: ?string,
     *     customer: ?Customer,
     *     created: bool,
     *     duplicate_warning: ?string,
     *     duplicates: list<array{id: string, name: ?string, email: ?string}>,
     *     document: ?array{id: int, checked_at: ?string}
     * }
     */
    private function result(string $status): array
    {
        return [
            'status' => $status,
            'error' => match ($status) {
                self::RESULT_NOT_VERIFIED => 'Für diesen Unterzeichner liegt kein gültiges, verifiziertes Ausweisdokument vor.',
                self::RESULT_DOCUMENT_UNREADABLE => 'Das Ausweisdokument konnte nicht gelesen werden.',
                self::RESULT_UNKNOWN_SIGNER => 'Unterzeichner nicht gefunden.',
                default => 'Der Kunde konnte nicht gespeichert werden.',
            },
            'customer' => null,
            'created' => false,
            'duplicate_warning' => null,
            'duplicates' => [],
            'document' => null,
        ];
    }

    /** Stored extension from the actual bytes, falling back to the recorded mime. */
    private function extensionFor(string $bytes, string $storedMime): ?string
    {
        $mime = (new \finfo(FILEINFO_MIME_TYPE))->buffer($bytes);

        return IdentityDocumentRules::MIME_TO_EXTENSION[
            is_string($mime) && isset(IdentityDocumentRules::MIME_TO_EXTENSION[$mime]) ? $mime : $storedMime
        ] ?? null;
    }
}
