<?php

namespace App\Http\Controllers;

use App\Exceptions\ContractBillingRecipientException;
use App\Exceptions\ContractCloseConflictException;
use App\Http\Controllers\Concerns\EnforcesBrandIsolation;
use App\Http\Controllers\Concerns\SerializesContracts;
use App\Http\Requests\StoreContractRequest;
use App\Http\Requests\UpdateContractRequest;
use App\Mail\ContractSignerInvitationMail;
use App\Models\Contract;
use App\Models\ContractSigner;
use App\Models\Customer;
use App\Models\User;
use App\Services\Contract\ContractContentInvalidationService;
use App\Services\Contract\ContractIdentityVerificationService;
use App\Services\Contract\ContractNumberService;
use App\Services\Contract\ContractPartyService;
use App\Services\Contract\ContractReopenService;
use App\Services\Contract\WithdrawalInstructionService;
use App\Services\Contract\WithdrawalPeriodService;
use App\Services\ContractAuditService;
use App\Services\ContractCloseService;
use App\Services\ContractPricingService;
use App\Services\Mcp\McpExecutionContext;
use App\Support\BrandRegistry;
use App\Support\ContractLegalClassification;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Str;
use Illuminate\Validation\ValidationException;
use InvalidArgumentException;

class ContractController extends Controller
{
    use EnforcesBrandIsolation, SerializesContracts;

    private ContractAuditService $contractAuditService;

    private ContractCloseService $contractCloseService;

    public function __construct(
        ContractAuditService $contractAuditService,
        ContractCloseService $contractCloseService,
        ContractPricingService $contractPricingService,
        private WithdrawalInstructionService $withdrawalInstruction,
        private ContractNumberService $contractNumbers,
        ContractIdentityVerificationService $identityVerificationService,
        WithdrawalPeriodService $withdrawalPeriodService,
        private ContractPartyService $parties,
        private ContractContentInvalidationService $contentInvalidation,
    ) {
        $this->contractAuditService = $contractAuditService;
        $this->contractCloseService = $contractCloseService;
        $this->contractPricingService = $contractPricingService;
        $this->identityVerificationService = $identityVerificationService;
        $this->withdrawalPeriodService = $withdrawalPeriodService;
        $this->withdrawalInstructionService = $withdrawalInstruction;
    }

    public function index(Request $request)
    {
        $query = Contract::with(array_merge(
            ['identityDocumentSource.modelProfile'],
            $this->contractReadRelations(),
        ))->where('brand', BrandRegistry::currentOrDefault());

        if ($request->has('type') && in_array($request->query('type'), ['contract', 'template'])) {
            $query->where('type', $request->query('type'));
        }

        $contracts = $query->orderBy('created_at', 'desc')->get();

        return response()->json($contracts->map(
            fn (Contract $contract): array => $this->serializeContract($contract),
        )->values());
    }

    public function store(StoreContractRequest $request)
    {
        $data = array_merge(
            $this->normalizeWriteSnapshot($request->validated()),
            ['status' => 'draft', 'brand' => BrandRegistry::currentOrDefault()]
        );

        // Roles are legacy party metadata (#508): the portal assigns
        // "Fotograf" to the creator and "Kunde" to every other party. Caller
        // role input (older clients may still send it) is ignored. The column
        // is NOT NULL and old readers still display it, so a new row stores
        // the fixed default; existing rows are never rewritten.
        unset($data['available_roles'], $data['allow_multiple_roles_per_signer']);
        $data['available_roles'] = [
            ContractSigner::SELF_ROLE_FALLBACK,
            ContractSigner::CUSTOMER_ROLE,
        ];

        $this->assertIdentitySourceBrand($data['identity_document_source_customer_id'] ?? null);

        if (empty($data['type'])) {
            $data['type'] = 'contract';
        }

        // Make the default visible in the create response as well as in the
        // row: Eloquent does not reload database defaults after INSERT.
        $data['identity_document_required'] = $request->has('identity_document_required')
            ? $request->boolean('identity_document_required')
            : false;

        // The classification is authoritative; `is_consumer_contract` is a
        // derived read/write compatibility flag and is only honoured when the
        // client still sends the legacy boolean without a classification.
        // A new contract without any signal is a consumer contract: the
        // withdrawal right is never taken away by an omission.
        $classification = $data['legal_classification'] ?? null;
        if ($classification === null && $request->has('is_consumer_contract')) {
            $classification = $request->boolean('is_consumer_contract')
                ? ContractLegalClassification::CONSUMER_DISTANCE
                : ContractLegalClassification::BUSINESS;
        }
        $classification ??= ContractLegalClassification::CONSUMER_DISTANCE;
        $data['legal_classification'] = $classification;
        $data['is_consumer_contract'] = ContractLegalClassification::isConsumer($classification);

        $result = DB::transaction(function () use ($data, $request): array {
            $contract = Contract::create($data);
            $creator = $request->user('api');

            // The studio party is implicit: every direct contract gets its
            // creator as an invited signer. Templates cannot carry signers
            // before an instance exists (signerJoinScopeKey rejects them).
            $signer = null;
            if ($creator instanceof User && $contract->type === 'contract') {
                $added = $this->parties->addStudioSigner($contract, $creator, lock: false);
                $signer = $added['signer'] ?? null;
            }

            return ['contract' => $contract, 'signer' => $signer];
        });

        /** @var Contract $contract */
        $contract = $result['contract'];
        /** @var ContractSigner|null $signer */
        $signer = $result['signer'] ?? null;

        return response()->json([
            'success' => true,
            'contract' => $this->serializeContract($contract->load($this->contractReadRelations())),
            'creator_sign_link' => $signer === null ? null : $this->parties->link($contract, $signer),
        ], 201)->header('Cache-Control', 'private, no-store');
    }

    public function show($id)
    {
        $contract = Contract::with($this->contractReadRelations())->findOrFail($id);

        if ($this->isBrandMismatch(auth('api')->user(), $contract)) {
            return response()->json(['error' => 'Forbidden (Brand Isolation)'], 403);
        }

        return response()->json(['contract' => $this->serializeContract($contract)]);
    }

    public function update(UpdateContractRequest $request, $id)
    {
        $contract = Contract::findOrFail($id);

        if ($this->isBrandMismatch($request->user(), $contract)) {
            return response()->json(['error' => 'Forbidden (Brand Isolation)'], 403);
        }

        $flagRequested = $request->has('identity_document_required');

        if ($request->has('type') && $request->input('type') !== $contract->type) {
            return response()->json(['error' => 'Der Vertragstyp kann nach der Erstellung nicht mehr geändert werden'], 422);
        }

        $data = $this->normalizeWriteSnapshot($request->validated(), $contract);

        // Legacy role metadata is never rewritten (#508): caller input is
        // accepted for older clients and ignored, the free role concept is gone.
        unset($data['available_roles'], $data['allow_multiple_roles_per_signer']);

        if (array_key_exists('identity_document_source_customer_id', $data)) {
            $this->assertIdentitySourceBrand($data['identity_document_source_customer_id']);
        }

        if ($flagRequested) {
            $data['identity_document_required'] = $request->boolean('identity_document_required');
        }

        if (array_key_exists('legal_classification', $data)) {
            $classification = $data['legal_classification'];
            $data['is_consumer_contract'] = $classification !== null
                && ContractLegalClassification::isConsumer($classification);
            if ($classification !== ContractLegalClassification::CONSUMER_NO_WITHDRAWAL
                && ! $request->has('withdrawal_exclusion_basis')) {
                $data['withdrawal_exclusion_basis'] = null;
            }
        } elseif ($request->has('is_consumer_contract')) {
            // Legacy clients still send only the compatibility boolean. Map it
            // into the authoritative classification so the two fields can
            // never contradict each other.
            $classification = $request->boolean('is_consumer_contract')
                ? ContractLegalClassification::CONSUMER_DISTANCE
                : ContractLegalClassification::BUSINESS;
            $data['legal_classification'] = $classification;
            $data['is_consumer_contract'] = ContractLegalClassification::isConsumer($classification);
            if ($classification !== ContractLegalClassification::CONSUMER_NO_WITHDRAWAL
                && ! $request->has('withdrawal_exclusion_basis')) {
                $data['withdrawal_exclusion_basis'] = null;
            }
        }

        // Content and content_version must move together. In autocommit mode a
        // concurrent sign() could otherwise take the row lock between the
        // content UPDATE and the version increment, observe new content with
        // the old version, pass the staleness check, and bind to terms the
        // signer never saw.
        //
        // The lifecycle checks run under the same row lock. An active contract
        // stays editable while its signing period runs and not every party has
        // signed; an edit past that point would change what already-executed
        // signatures stand for. Once every party signed, the contract is final.
        // A content change after signatures discards those signatures and
        // starts a 48-hour re-sign window (ContractContentInvalidationService).
        $rejection = DB::transaction(function () use ($contract, $data, $request): ?array {
            $locked = Contract::query()->whereKey($contract->getKey())->lockForUpdate()->firstOrFail();

            if ($locked->status !== 'draft' && $locked->status !== 'active') {
                return [
                    'status' => 403,
                    'error' => 'Nur Entwürfe oder aktive Verträge können bearbeitet werden',
                ];
            }

            if ($locked->status === 'active') {
                $availabilityError = $locked->publicAvailabilityError();
                if ($availabilityError !== null || ! $locked->isPubliclyAvailableAtDatabaseTime()) {
                    return [
                        'status' => 403,
                        'error' => $availabilityError ?? 'Die Signaturphase ist beendet',
                    ];
                }

                // Finality needs a customer party: a creator-only contract
                // stays editable after the photographer's publish signature.
                if ($locked->isFullySigned()) {
                    return [
                        'status' => 403,
                        'error' => 'Alle Parteien haben unterschrieben. Der Vertrag ist endgültig und kann nicht mehr bearbeitet werden.',
                    ];
                }
            }

            $before = $locked->getRawOriginal();
            $locked->update($data);

            // `updated_at` is always dirty, and the signing-period bounds are
            // not signed content: neither may discard signatures. `title` is a
            // staff overview label (#531), not part of
            // ContractSignContentService::payload(). Empty billing details
            // (`null` vs. an all-empty object) and `null` vs. empty contract
            // text are the editor echoing defaults back, not an edit.
            // Everything else (text, items, roles, flags) is content.
            $contentChanged = false;
            foreach (array_keys($locked->getChanges()) as $attribute) {
                if (in_array($attribute, ['updated_at', 'closes_at', 'expires_at', 'title'], true)) {
                    continue;
                }

                $old = $before[$attribute] ?? null;
                $new = $locked->getAttributes()[$attribute] ?? null;

                if ($attribute === 'billing_details'
                    && $this->normalizeBillingDetails($old) === $this->normalizeBillingDetails($new)) {
                    continue;
                }

                if ($attribute === 'terms_html'
                    && (string) $old === '' && (string) $new === '') {
                    continue;
                }

                $contentChanged = true;
                break;
            }

            if ($contentChanged && $locked->status === 'active') {
                $locked->increment('content_version');
                // `action` is a DB enum/check constraint on contract_audit_logs;
                // this admin change therefore uses the existing `modified`
                // action (with the admin IP), like every other active edit.
                $this->contractAuditService->log(
                    $locked->id,
                    null,
                    'modified',
                    $request
                );
                $this->contentInvalidation->invalidateForContentChange($locked, $request);
            }

            return null;
        });

        if ($rejection !== null) {
            return response()->json(['error' => $rejection['error']], $rejection['status']);
        }

        // The locked instance inside the transaction carried the authoritative
        // state (content, version, resign deadline); mirror it for the response.
        $contract->refresh();

        return response()->json([
            'success' => true,
            'contract' => $this->serializeContract($contract->load($this->contractReadRelations())),
        ]);
    }

    public function open(Request $request, $id)
    {
        $contract = Contract::findOrFail($id);

        if ($this->isBrandMismatch(auth('api')->user(), $contract)) {
            return response()->json(['error' => 'Forbidden (Brand Isolation)'], 403);
        }

        try {
            // Publishing is one unit under the contract row lock: lifecycle
            // state, frozen instruction, contract number and join token must
            // land together or not at all. The status checks are repeated
            // inside the transaction so two concurrent opens cannot both
            // allocate a number and overwrite each other's join token.
            $result = DB::transaction(function () use ($contract, $request): array {
                $locked = Contract::query()
                    ->whereKey($contract->getKey())
                    ->lockForUpdate()
                    ->firstOrFail();

                if ($locked->status !== 'draft') {
                    return ['status' => 400, 'error' => 'Nur Entwürfe können geöffnet werden'];
                }

                if ($locked->type === 'template' && (! $locked->expires_at || $locked->expires_at->isPast())) {
                    return ['status' => 422, 'error' => 'Für Vorlagen muss ein gültiges Ablaufdatum in der Zukunft gesetzt sein'];
                }

                // Validate the authoritative amount before changing lifecycle
                // state or generating a join token. This also enforces the
                // persisted order/invoice money ceiling.
                $this->contractCloseService->calculateTotal($locked);
                if ($locked->type === 'template'
                    && ! $this->contractPricingService->canCopySnapshotWithoutReordering($locked->items, $locked->discounts)
                ) {
                    return [
                        'status' => 422,
                        'error' => 'Die Reihenfolge der Legacy-Preiszpositionen dieser Vorlage kann nicht verlustfrei kopiert werden.',
                    ];
                }

                $locked->status = 'active';
                $locked->join_token = Str::random(64);

                // A frozen withdrawal instruction is part of the published
                // contract: once the signing period starts, the text the signer
                // will see is fixed.
                $this->withdrawalInstruction->freeze($locked);

                if ($locked->contract_number === null) {
                    $locked->contract_number = $this->contractNumbers->allocate(
                        (string) BrandRegistry::normalizeId($locked->brand),
                    );
                }

                $locked->save();

                // #509: publishing records the photographer's own signature on
                // their behalf. It lands in the same transaction as the publish
                // state, binds to the current content version and deliberately
                // sends no mail and stamps no withdrawal delivery. Only a
                // STORED studio party may be signed: a legacy role list is no
                // proof of creator identity and must never authorize a
                // signature (such drafts keep the old behaviour: nobody is
                // auto-signed and the party signs for themselves).
                $parties = $locked->signers()->get();
                $locked->setRelation('signers', $parties);
                $studio = $locked->storedCreatorParty();
                $signedPartyId = null;

                if ($locked->type === 'contract' && $studio !== null) {
                    $signedAtPublish = ContractSigner::query()
                        ->whereKey($studio->getKey())
                        ->where('contract_id', $locked->getKey())
                        ->where('status', '!=', 'signed')
                        ->update([
                            'status' => 'signed',
                            'signed_at' => DB::raw('CURRENT_TIMESTAMP'),
                            'updated_at' => DB::raw('CURRENT_TIMESTAMP'),
                        ]);

                    if ($signedAtPublish === 1) {
                        $signedPartyId = $studio->getKey();
                        $this->contractAuditService->log(
                            $locked->getKey(),
                            $studio->getKey(),
                            'signed',
                            $request,
                            [
                                'signed_at_publish' => true,
                                'content_version' => (int) $locked->content_version,
                            ],
                        );
                    }
                }

                // #509: an e-mail invitation waits for the active contract.
                // The draft add only stores the delivery choice (#507). Only
                // the party signed in THIS request is excluded - never a
                // creatorParty() fallback that may be a customer - and MCP
                // never queues a notification (D-140). Recipients are only
                // collected here: queueing happens after commit, so a rolled
                // back (or retried) transaction never sends twice.
                $invitations = [];
                if (! app(McpExecutionContext::class)->isActive()) {
                    foreach ($parties as $party) {
                        if ($signedPartyId !== null && $party->getKey() === $signedPartyId) {
                            continue;
                        }

                        if ($party->status === 'signed' || ! $party->shouldReceiveMail()) {
                            continue;
                        }

                        $invitations[] = $party;
                    }
                }

                return ['contract' => $locked, 'invitations' => $invitations];
            }, 3);
        } catch (InvalidArgumentException $exception) {
            return response()->json(['error' => $exception->getMessage()], 422);
        }

        if (isset($result['error'])) {
            return response()->json(['error' => $result['error']], $result['status']);
        }

        $contract = $result['contract'];

        // Queue only after the publishing transaction committed: a rollback
        // sends nothing, and a deadlock retry queues each invitation once.
        foreach ($result['invitations'] as $party) {
            Mail::to((string) $party->email)->queue(new ContractSignerInvitationMail($contract, $party));
        }

        $frontendUrl = BrandRegistry::frontendUrl();

        return response()->json([
            'success' => true,
            'join_link' => rtrim($frontendUrl, '/').'/contracts/join/'.$contract->join_token,
            'contract' => $this->serializeContract($contract->load($this->contractReadRelations())),
        ])->header('Cache-Control', 'private, no-store');
    }

    public function instances($id)
    {
        $template = Contract::findOrFail($id);

        if ($this->isBrandMismatch(auth('api')->user(), $template)) {
            return response()->json(['error' => 'Forbidden (Brand Isolation)'], 403);
        }

        if ($template->type !== 'template') {
            return response()->json(['error' => 'Nicht gefunden'], 404);
        }

        $instances = Contract::with($this->contractReadRelations())->where('template_id', $id)
            ->orderBy('created_at', 'desc')
            ->get();

        // Defend against an anomalous instance row whose brand drifted from
        // its template: never serialize an instance the actor may not see.
        $instances = $instances->reject(
            fn (Contract $contract): bool => $this->isBrandMismatch(auth('api')->user(), $contract),
        );

        return response()->json($instances->map(
            fn (Contract $contract): array => $this->serializeContract($contract),
        )->values());
    }

    public function close($id)
    {
        $contract = Contract::with('signers')->findOrFail($id);

        if ($this->isBrandMismatch(auth('api')->user(), $contract)) {
            return response()->json(['error' => 'Forbidden (Brand Isolation)'], 403);
        }

        try {
            $result = $this->contractCloseService->close($contract);
        } catch (ContractCloseConflictException) {
            return $this->closeConflictResponse();
        } catch (ContractBillingRecipientException $exception) {
            // #510: no customer party and no usable legacy snapshot. The
            // photographer is never billed silently, so the close is refused
            // with a German message before any write.
            return response()->json(['error' => $exception->getMessage()], 422);
        } catch (InvalidArgumentException) {
            return response()->json(['error' => 'Der Vertragsbetrag ist ungültig.'], 422);
        }

        if ($result['status'] === ContractCloseService::RESULT_NOT_ACTIVE) {
            return response()->json(['error' => 'Nur aktive Verträge können geschlossen werden'], 400);
        }

        if ($result['status'] === ContractCloseService::RESULT_WITHDRAWN) {
            return response()->json(['error' => 'Der Vertrag wurde widerrufen und kann nicht geschlossen werden'], 400);
        }

        if ($result['status'] === ContractCloseService::RESULT_CONFLICT) {
            return $this->closeConflictResponse();
        }

        return response()->json([
            'success' => true,
            'contract' => $this->serializeContract($result['contract']->load($this->contractReadRelations())),
        ]);
    }

    /**
     * #531: reopen a prematurely closed contract into the draft state. The
     * service repeats the lifecycle checks under the row lock; this endpoint
     * only authorizes and translates the result.
     */
    public function reopen(Request $request, $id, ContractReopenService $reopenService)
    {
        // A non-UUID id would reach the uuid column and turn into a database
        // error on PostgreSQL; the resource simply does not exist.
        if (! is_string($id) || ! Str::isUuid($id)) {
            abort(404);
        }

        $contract = Contract::findOrFail($id);

        if ($this->isBrandMismatch(auth('api')->user(), $contract)) {
            return response()->json(['error' => 'Forbidden (Brand Isolation)'], 403);
        }

        $actor = $request->user('api');
        if (! $actor instanceof User) {
            return response()->json(['error' => 'Nicht angemeldet.'], 401);
        }

        $result = $reopenService->reopen($contract, $actor, $request);
        if ($result['status'] !== ContractReopenService::RESULT_REOPENED) {
            $status = $result['status'] === ContractReopenService::RESULT_CONFLICT ? 409 : 422;

            return response()->json(['error' => $result['error']], $status);
        }

        return response()->json([
            'success' => true,
            'contract' => $this->serializeContract($result['contract']->load($this->contractReadRelations())),
        ]);
    }

    private function closeConflictResponse()
    {
        return response()->json([
            'error' => ContractCloseConflictException::RETRY_MESSAGE,
        ], 409);
    }

    /**
     * Canonicalize a write before it reaches the model. A partial update keeps
     * omitted arrays from the existing row, while a legacy row is normalized
     * through the read path before the changed fields are validated.
     *
     * @param  array<string, mixed>  $data
     * @return array<string, mixed>
     */
    /**
     * A chosen takeover source must belong to the active brand; the exists
     * rule alone would accept another tenant's customer id (#351).
     */
    private function assertIdentitySourceBrand(?string $customerId): void
    {
        if ($customerId === null) {
            return;
        }

        if (! Customer::query()
            ->where('brand', BrandRegistry::currentOrDefault()->value)
            ->whereKey($customerId)
            ->exists()) {
            throw ValidationException::withMessages([
                'identity_document_source_customer_id' => 'Der gewählte Kunde gehört nicht zu dieser Marke.',
            ]);
        }
    }

    private function normalizeWriteSnapshot(array $data, ?Contract $contract = null): array
    {
        $hasItems = array_key_exists('items', $data);
        $hasDiscounts = array_key_exists('discounts', $data);

        // A new contract always receives canonical empty arrays when the
        // client omits both fields. An unrelated partial update, however,
        // must not rewrite a legacy snapshot just because it did not mention
        // either pricing field. It still preflights the existing amount so an
        // invalid legacy row cannot turn a harmless update into a later 500.
        if ($contract !== null && ! $hasItems && ! $hasDiscounts) {
            try {
                $this->contractCloseService->calculateTotal($contract);
            } catch (InvalidArgumentException $exception) {
                throw ValidationException::withMessages([
                    'items' => $exception->getMessage(),
                ]);
            }

            return $data;
        }

        try {
            // A rewrite of an existing snapshot must never silently change the
            // authoritative total. A legacy mixed placement that cannot be
            // copied into the canonical items/discounts partitions without
            // reordering fails closed for every contract type, not only for
            // templates.
            if ($contract !== null
                && ! $this->contractPricingService->canCopySnapshotWithoutReordering($contract->items, $contract->discounts)
            ) {
                throw ValidationException::withMessages([
                    'items' => 'Die Reihenfolge der Legacy-Preispositionen kann nicht verlustfrei erhalten werden.',
                ]);
            }

            $existing = $contract === null
                ? ['items' => [], 'discounts' => []]
                : $this->contractPricingService->normalizeSnapshot(
                    $contract->items,
                    $contract->discounts,
                );

            $items = $hasItems ? $data['items'] : $existing['items'];
            $discounts = $hasDiscounts ? $data['discounts'] : $existing['discounts'];
            $snapshot = $this->contractPricingService->preflightForWrite($items, $discounts);
        } catch (InvalidArgumentException $exception) {
            throw ValidationException::withMessages([
                'items' => $exception->getMessage(),
            ]);
        }

        // Persist both canonical partitions whenever either one is edited. This
        // also migrates a legacy mixed row without clearing an omitted field.
        $data['items'] = $snapshot['items'];
        $data['discounts'] = $snapshot['discounts'];

        return $data;
    }

    /**
     * @return array<string, string>
     */
    private function normalizeBillingDetails(mixed $value): array
    {
        $data = is_string($value) ? json_decode($value, true) : $value;
        if (! is_array($data)) {
            return [];
        }

        $data = array_filter(
            $data,
            static fn (mixed $entry): bool => $entry !== null && $entry !== '',
        );
        ksort($data);

        return $data;
    }
}
