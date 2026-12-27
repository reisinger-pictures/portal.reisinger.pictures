<?php

declare(strict_types=1);

namespace App\Services\Contract;

use App\Models\Contract;
use App\Models\ContractIdentityDocument;
use App\Models\ContractSigner;
use App\Models\Customer;
use App\Models\User;
use App\Services\ContractAuditService;
use App\Services\CustomerSearchSyncService;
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
 * The target customer is never chosen by client input alone: an existing
 * signer link wins (brand-checked), otherwise the supplied e-mail must equal
 * the signer's own normalized address. Overwriting an existing customer
 * document requires an explicit replacement confirmation.
 *
 * The contract document stays untouched: its encrypted bytes are decrypted
 * with the contract context and written as a *separate*, customer-owned copy
 * (the same unbound `ModelFileStore` envelope the CRM upload and the #351
 * takeover already use). Invalidating the contract document deliberately does
 * not touch the customer copy: the two records have independent retention
 * (known limitation, documented in features/crm/04-birthdate-age-verification).
 * Deleting the customer removes its copy through CustomerObserver.
 */
final class ContractIdentityCustomerService
{
    public const RESULT_SAVED = 'saved';

    public const RESULT_NOT_VERIFIED = 'not_verified';

    public const RESULT_CONFIRMATION_REQUIRED = 'confirmation_required';

    public const RESULT_DOCUMENT_UNREADABLE = 'document_unreadable';

    public const RESULT_UNKNOWN_SIGNER = 'unknown_signer';

    public const RESULT_EMAIL_MISMATCH = 'email_mismatch';

    public const RESULT_CUSTOMER_CONFLICT = 'customer_conflict';

    public const RESULT_NOT_CUSTOMER_PARTY = 'not_customer_party';

    /** The staff member must confirm creating a customer without an e-mail. */
    public const CONFIRM_CREATE_WITHOUT_EMAIL = 'create_without_email';

    /** The staff member must confirm replacing an existing customer document. */
    public const CONFIRM_REPLACE_IDENTITY_DOCUMENT = 'replace_identity_document';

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
        private readonly CustomerSearchSyncService $searchSync,
        private readonly ContractCustomerLinkResolver $customerLinks,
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
     *     document: ?array{id: int, checked_at: ?string},
     *     confirmation: ?string,
     *     existing_document: ?array{customer_id: string, sha256: ?string, uploaded_at: ?string}
     * }
     */
    public function save(Contract $contract, ContractSigner $signer, array $data, User $actor, Request $request): array
    {
        $brand = BrandRegistry::normalizeId($contract->brand);
        if ($brand === null) {
            return $this->result(self::RESULT_NOT_VERIFIED);
        }

        if (! $signer->isCustomerParty()) {
            return $this->result(self::RESULT_NOT_CUSTOMER_PARTY);
        }

        $email = trim((string) ($data['email'] ?? ''));
        $normalizedEmail = $email === '' ? null : EmailNormalizer::normalize($email);
        $confirmWithoutEmail = (bool) ($data['confirm_create_without_email'] ?? false);
        $replaceDocument = (bool) ($data['replace_identity_document'] ?? false);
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
                $replaceDocument,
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

                if (! $lockedSigner->isCustomerParty()) {
                    return $this->result(self::RESULT_NOT_CUSTOMER_PARTY);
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

                if ($resolution['status'] !== null) {
                    return $this->result($resolution['status']);
                }

                if ($resolution['confirmation_required'] === true) {
                    return [
                        'status' => self::RESULT_CONFIRMATION_REQUIRED,
                        'error' => 'Ohne E-Mail-Adresse wird kein bestehender Kunde automatisch zugeordnet. Bitte bestätigen Sie das Anlegen eines neuen Kunden oder geben Sie eine E-Mail-Adresse an.',
                        'customer' => null,
                        'created' => false,
                        'duplicate_warning' => null,
                        'duplicates' => $resolution['duplicates'],
                        'document' => null,
                        'confirmation' => self::CONFIRM_CREATE_WITHOUT_EMAIL,
                        'existing_document' => null,
                    ];
                }

                $resolvedCustomer = $resolution['customer'];
                if (! $resolvedCustomer instanceof Customer) {
                    return $this->result(self::RESULT_NOT_VERIFIED);
                }

                $customer = Customer::query()
                    ->whereKey($resolvedCustomer->getKey())
                    ->lockForUpdate()
                    ->first();

                if ($customer === null) {
                    return $this->result(self::RESULT_CUSTOMER_CONFLICT);
                }
                $customerId = (string) $customer->getKey();

                $previousPath = is_string($customer->identity_document_path) && $customer->identity_document_path !== ''
                    ? $customer->identity_document_path
                    : null;
                $previousSha256 = $customer->identity_document_sha256;
                $previousUploadedAt = $customer->identity_document_uploaded_at;

                if ($previousPath !== null && ! $replaceDocument) {
                    return [
                        'status' => self::RESULT_CONFIRMATION_REQUIRED,
                        'error' => 'Für diesen Kunden ist bereits ein Ausweisdokument gespeichert. Bitte bestätigen Sie ausdrücklich, dass es ersetzt werden soll.',
                        'customer' => null,
                        'created' => false,
                        'duplicate_warning' => null,
                        'duplicates' => [],
                        'document' => null,
                        'confirmation' => self::CONFIRM_REPLACE_IDENTITY_DOCUMENT,
                        'existing_document' => [
                            'customer_id' => (string) $customer->getKey(),
                            'sha256' => $previousSha256,
                            'uploaded_at' => $previousUploadedAt?->toIso8601String(),
                        ],
                    ];
                }

                $path = 'customer-identity/'.$customer->getKey().'/'.bin2hex(random_bytes(20)).'.'.$extension;
                // Written inside the transaction like the contract upload: a
                // rollback removes every attempt's file below.
                $this->files->putEncrypted($path, $bytes);
                $storedPaths[] = $path;

                // Search is not transactional: keep Scout out of the write and
                // index the committed row afterwards (CustomerController
                // pattern).
                $this->searchSync->withoutSync(function () use ($customer, $path, $bytes): void {
                    $customer->forceFill([
                        'identity_document_path' => $path,
                        'identity_document_sha256' => hash('sha256', $bytes),
                        'identity_document_uploaded_at' => now(),
                    ])->save();
                });

                $replaced = $previousPath !== null;
                if ($replaced) {
                    $replacedPaths[] = $previousPath;
                }

                // The save is an explicit staff link decision: a party that had
                // no CRM record is linked to the saved customer. An existing
                // link is never re-pointed. Linking adopts the customer's
                // party fields (company/address/uid) only into signer fields
                // that are still empty; a value already on the signer always
                // wins. The resolver supplies the field mapping and re-checks
                // the same-brand condition, so a foreign-brand customer can
                // never leak its fields onto the signer. This runs for both
                // linking paths (e-mail match and newly created customer)
                // because both end at this single link assignment, inside
                // the same transaction.
                if ($lockedSigner->customer_id === null) {
                    $lockedSigner->customer_id = $customer->getKey();

                    $sameBrandCustomer = $this->customerLinks->customerForContract($contract, $customer);
                    if ($sameBrandCustomer !== null) {
                        foreach ($this->customerLinks->signerFieldsFromCustomer($sameBrandCustomer) as $field => $value) {
                            $current = $lockedSigner->getAttribute($field);
                            $isEmpty = $current === null || (is_string($current) && trim($current) === '');

                            if ($isEmpty && is_string($value) && trim($value) !== '') {
                                $lockedSigner->setAttribute($field, $value);
                            }
                        }
                    }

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
                    'replaced_identity_document' => $replaced,
                ]);

                $this->audit->log($contract->getKey(), $lockedSigner->getKey(), 'customer_identity_linked', $request, [
                    'actor_id' => $actor->getKey(),
                    'actor_email' => $actor->email,
                    'customer_id' => $customer->getKey(),
                    'document_id' => $document->getKey(),
                    'linked_at' => now()->toIso8601String(),
                    'replacement_confirmed' => $replaced && $replaceDocument,
                    'replaced_document_sha256' => $replaced ? $previousSha256 : null,
                    'replaced_document_uploaded_at' => $replaced ? $previousUploadedAt?->toIso8601String() : null,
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
                    'confirmation' => null,
                    'existing_document' => null,
                ];
            }, 3);
        } catch (Throwable $exception) {
            $this->cleanup->immediately($storedPaths, 'customer_identity_rollback', $customerId);

            throw $exception;
        }

        // Only the committed row is indexed, and only after the commit.
        if ($result['status'] === self::RESULT_SAVED && $customerId !== null) {
            $this->searchSync->defer($customerId);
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
     * Resolve the target customer in the contract's brand. An existing signer
     * link is authoritative (but brand-checked). Otherwise the supplied e-mail
     * must be the signer's own address before it may select a customer; without
     * an e-mail staff must confirm the creation deliberately.
     *
     * @param  array<string, mixed>  $data
     * @return array{
     *     status: ?string,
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
        // that link was a deliberate CRM add, never re-pointed here. A stale or
        // foreign link is refused instead of silently saving on another row.
        if (is_string($signer->customer_id) && $signer->customer_id !== '') {
            $linked = Customer::query()
                ->where('brand', $brand)
                ->whereKey($signer->customer_id)
                ->first();

            if ($linked === null) {
                return $this->failedResolution(self::RESULT_CUSTOMER_CONFLICT);
            }

            return $this->resolution($linked, false, 'signer_link');
        }

        if ($normalizedEmail !== null) {
            $signerEmail = is_string($signer->email) && trim($signer->email) !== ''
                ? EmailNormalizer::normalize($signer->email)
                : null;

            // The client-supplied address may only select a customer when it
            // is the signer's own address; otherwise the ID would be filed
            // under an unrelated customer.
            if ($signerEmail === null || $signerEmail !== $normalizedEmail) {
                return $this->failedResolution(self::RESULT_EMAIL_MISMATCH);
            }

            $this->serializeEmailMatch($brand, $normalizedEmail);

            $matched = $this->findCustomerByEmail($brand, $normalizedEmail);
            if ($matched !== null) {
                return $this->resolution($matched, false, 'email');
            }
        }

        $duplicates = $this->sameNameCustomers($brand, $name);

        if ($normalizedEmail === null && ! $confirmWithoutEmail) {
            return [
                'status' => null,
                'customer' => null,
                'created' => false,
                'matched_by' => 'none',
                'confirmation_required' => true,
                'duplicate_warning' => null,
                'duplicates' => $duplicates,
            ];
        }

        $customer = $this->searchSync->withoutSync(
            fn (): Customer => Customer::create($this->customerAttributes($data, $brand, $signer, $normalizedEmail)),
        );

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
            'status' => null,
            'customer' => $customer,
            'created' => true,
            'matched_by' => 'created',
            'confirmation_required' => false,
            'duplicate_warning' => $warning,
            'duplicates' => $duplicates,
        ];
    }

    /**
     * Serialize find-or-create for one brand+address across signers.
     *
     * PostgreSQL is the canonical database and gets a transaction-scoped
     * advisory lock (released on commit/rollback, so a deadlock retry cannot
     * leave it behind). SQLite serializes writers at the database level, and no
     * other driver is canonical here.
     */
    private function serializeEmailMatch(string $brand, string $normalizedEmail): void
    {
        if (DB::connection()->getDriverName() !== 'pgsql') {
            return;
        }

        DB::select('SELECT pg_advisory_xact_lock(hashtext(?), hashtext(?))', [
            'customer_identity',
            $brand.':'.$normalizedEmail,
        ]);
    }

    /**
     * Canonical e-mail match in PHP, so every driver compares with the same
     * Unicode-aware normalizer as the writer (SQL LOWER is ASCII-only on
     * SQLite). Duplicates are not enforceable by a unique index: prefer the
     * row that already carries a document, then the oldest.
     */
    private function findCustomerByEmail(string $brand, string $normalizedEmail): ?Customer
    {
        $match = null;

        Customer::query()
            ->where('brand', $brand)
            ->whereNotNull('email')
            ->where('email', '!=', '')
            ->orderBy('created_at')
            ->orderBy('id')
            ->select(['id', 'email', 'identity_document_path'])
            ->cursor()
            ->each(function (Customer $customer) use ($normalizedEmail, &$match): void {
                if (EmailNormalizer::normalize((string) $customer->email) !== $normalizedEmail) {
                    return;
                }

                $hasDocument = is_string($customer->identity_document_path)
                    && $customer->identity_document_path !== '';
                $matchHasDocument = $match instanceof Customer
                    && is_string($match->identity_document_path)
                    && $match->identity_document_path !== '';

                if ($match === null || (! $matchHasDocument && $hasDocument)) {
                    $match = $customer;
                }
            });

        return $match;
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
     *     status: null,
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
            'status' => null,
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
     *     customer: null,
     *     created: false,
     *     matched_by: string,
     *     confirmation_required: false,
     *     duplicate_warning: null,
     *     duplicates: list<array{id: string, name: ?string, email: ?string}>
     * }
     */
    private function failedResolution(string $status): array
    {
        return [
            'status' => $status,
            'customer' => null,
            'created' => false,
            'matched_by' => 'none',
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
     *     document: ?array{id: int, checked_at: ?string},
     *     confirmation: ?string,
     *     existing_document: ?array{customer_id: string, sha256: ?string, uploaded_at: ?string}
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
                self::RESULT_EMAIL_MISMATCH => 'Die eingegebene E-Mail-Adresse stimmt nicht mit der E-Mail-Adresse des Unterzeichners überein.',
                self::RESULT_CUSTOMER_CONFLICT => 'Der verknüpfte Kunde gehört nicht zu diesem Brand oder existiert nicht mehr. Bitte prüfen Sie die Verknüpfung des Unterzeichners.',
                self::RESULT_NOT_CUSTOMER_PARTY => 'Nur Kundenparteien können einen Ausweis beim Kunden speichern.',
                default => 'Der Kunde konnte nicht gespeichert werden.',
            },
            'customer' => null,
            'created' => false,
            'duplicate_warning' => null,
            'duplicates' => [],
            'document' => null,
            'confirmation' => null,
            'existing_document' => null,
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
