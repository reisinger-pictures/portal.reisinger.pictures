<?php

namespace App\Http\Controllers;

use App\Enums\Brand;
use App\Exceptions\ContractBillingRecipientException;
use App\Exceptions\ContractCloseConflictException;
use App\Exceptions\ContractIdentityException;
use App\Exceptions\ContractUnavailableException;
use App\Models\Contract;
use App\Models\ContractIdentityDocument;
use App\Models\ContractSigner;
use App\Services\Contract\ContractIdentityTakeoverService;
use App\Services\Contract\ContractIdentityVerificationService;
use App\Services\Contract\WithdrawalInstructionService;
use App\Services\Contract\WithdrawalPeriodService;
use App\Services\ContractAuditService;
use App\Services\ContractCloseService;
use App\Services\ContractPdfService;
use App\Services\ContractSignatureConfirmationDispatcher;
use App\Services\ContractTemplateService;
use App\Services\Ea\EaReceiptOcrService;
use App\Support\BoundFileEncryption;
use App\Support\BrandRegistry;
use App\Support\ContractLegalClassification;
use App\Support\IdentityDocumentRules;
use Carbon\CarbonInterface;
use finfo;
use Illuminate\Contracts\Cache\LockTimeoutException;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use InvalidArgumentException;
use Throwable;

class ContractJoinController extends Controller
{
    private ContractTemplateService $contractTemplateService;

    private ContractAuditService $contractAuditService;

    private ContractCloseService $contractCloseService;

    private ContractIdentityVerificationService $identityVerification;

    private EaReceiptOcrService $identityOcr;

    private ContractIdentityTakeoverService $identityTakeover;

    public function __construct(
        ContractTemplateService $contractTemplateService,
        ContractAuditService $contractAuditService,
        ContractCloseService $contractCloseService,
        ContractIdentityVerificationService $identityVerification,
        EaReceiptOcrService $identityOcr,
        ContractIdentityTakeoverService $identityTakeover,
        private WithdrawalInstructionService $withdrawalInstruction,
        private WithdrawalPeriodService $withdrawalPeriod,
        private ContractSignatureConfirmationDispatcher $signatureConfirmation,
    ) {
        $this->contractTemplateService = $contractTemplateService;
        $this->contractAuditService = $contractAuditService;
        $this->contractCloseService = $contractCloseService;
        $this->identityVerification = $identityVerification;
        $this->identityOcr = $identityOcr;
        $this->identityTakeover = $identityTakeover;
    }

    public function check($token)
    {
        $contract = Contract::where('join_token', $token)->first();
        if (! $contract) {
            return response()->json(['error' => 'Ungültiger Vertragslink'], 404);
        }

        $availabilityResponse = $this->availabilityResponse($contract);
        if ($availabilityResponse !== null) {
            return $availabilityResponse;
        }

        return response()->json([
            'contract_id' => $contract->id,
            'status' => $contract->status,
            'type' => $contract->type,
            'available_roles' => $contract->available_roles,
            'allow_multiple_roles' => $contract->allow_multiple_roles_per_signer,
            'terms_html' => $contract->terms_html,
        ]);
    }

    public function join(Request $request, $token)
    {
        $contract = Contract::where('join_token', $token)->first();
        if (! $contract) {
            return response()->json(['error' => 'Vertrag nicht verfügbar'], 410);
        }

        // Reject an expired/closed link before exposing its role metadata.
        $availabilityResponse = $this->availabilityResponse($contract);
        if ($availabilityResponse !== null) {
            return $availabilityResponse;
        }

        $validated = $this->validateJoinRequest($request);

        try {
            $email = Contract::normalizeSignerEmail($validated['email']);
            $result = $contract->type === 'template'
                ? $this->contractTemplateService->createInstance($contract, [
                    'name' => $validated['name'],
                    'email' => $email,
                    'personal_token' => Str::random(64),
                ])
                : $this->createStandardJoin($contract, $request, $email);
        } catch (ContractUnavailableException $exception) {
            return response()->json([
                'error' => $exception->getMessage(),
            ], 410);
        } catch (LockTimeoutException) {
            return response()->json([
                'error' => 'Der Vertrag wird gerade bearbeitet. Bitte versuche es erneut.',
            ], 409);
        } catch (ContractIdentityException) {
            return response()->json([
                'error' => 'Die Vertragsidentität ist ungültig.',
            ], 422);
        } catch (UniqueConstraintViolationException $exception) {
            if (! ContractSigner::isIdentityUniqueViolation($exception)) {
                throw $exception;
            }

            return response()->json([
                'error' => ContractSigner::DUPLICATE_JOIN_ERROR,
            ], 409);
        } catch (InvalidArgumentException) {
            return response()->json([
                'error' => 'Der Vertragsbetrag ist ungültig.',
            ], 422);
        }

        if (($result['created'] ?? false) !== true) {
            return response()->json([
                'error' => $result['error'] ?? 'Der Beitritt konnte nicht verarbeitet werden.',
            ], (int) ($result['status'] ?? 409));
        }

        /** @var ContractSigner $signer */
        $signer = $result['signer'];
        /** @var Contract $instance */
        $instance = $result['instance'];

        $this->contractAuditService->log($instance->getKey(), $signer->getKey(), 'opened', $request);

        return response()->json([
            'personal_token' => $signer->personal_token,
            'name' => $signer->name,
            'roles' => $signer->roles,
        ], 201);
    }

    public function contractContent($personalToken)
    {
        $signer = ContractSigner::where('personal_token', $personalToken)->with('contract')->first();
        if (! $signer || ! $signer->contract) {
            return response()->json(['error' => 'Ungültiger persönlicher Link'], 404);
        }

        try {
            $result = DB::transaction(function () use ($personalToken, $signer): array {
                // Use the same lock order as sign(): contract first, then its
                // optional template, then the signer. A read therefore observes
                // either the state before a concurrent close or the state after
                // it, never a stale parent/deadline mix.
                $lockedContract = $this->lockContractAndTemplate($signer->contract_id);
                if ($lockedContract === null) {
                    return [
                        'status' => 404,
                        'error' => 'Ungültiger persönlicher Link',
                        'payload' => null,
                    ];
                }

                $lockedSigner = ContractSigner::query()
                    ->whereKey($signer->getKey())
                    ->where('contract_id', $lockedContract->getKey())
                    ->where('personal_token', $personalToken)
                    ->lockForUpdate()
                    ->first();

                if ($lockedSigner === null) {
                    return [
                        'status' => 404,
                        'error' => 'Ungültiger persönlicher Link',
                        'payload' => null,
                    ];
                }

                $databaseNow = Contract::databaseNow();
                $deadlineError = $this->resignDeadlineError(
                    $lockedContract,
                    $lockedSigner,
                    $databaseNow,
                );
                if ($deadlineError !== null) {
                    return [
                        'status' => 410,
                        'error' => $deadlineError,
                        'payload' => null,
                        // A party of an already closed contract may still
                        // download the archive; an unsigned party of an
                        // active contract may not (#509).
                        'download_available' => $lockedSigner->status === 'signed' || $lockedContract->status === 'closed',
                    ];
                }

                $ignorePeriodDeadlines = $this->signerInResignWindow($lockedContract, $lockedSigner, $databaseNow);
                $availabilityError = $lockedContract->publicAvailabilityError($databaseNow, $ignorePeriodDeadlines);
                if ($availabilityError !== null || (! $ignorePeriodDeadlines && ! $lockedContract->isPubliclyAvailableAtDatabaseTime())) {
                    $availabilityError ??= $lockedContract->fresh()?->publicAvailabilityError($databaseNow, $ignorePeriodDeadlines)
                        ?? 'Dieser Vertrag nimmt keine Unterschriften mehr an';

                    return [
                        'status' => 410,
                        'error' => $availabilityError,
                        'payload' => null,
                        // Same rule as the deadline 410: closed contracts stay
                        // downloadable for every party (#509).
                        'download_available' => $lockedSigner->status === 'signed' || $lockedContract->status === 'closed',
                    ];
                }

                if ($lockedSigner->status === 'signed') {
                    return [
                        'status' => 409,
                        'error' => 'Bereits unterschrieben',
                        'payload' => null,
                        // The signer's own signed PDF is available (#509).
                        'download_available' => true,
                    ];
                }

                $this->contractAuditService->log($lockedContract->getKey(), $lockedSigner->getKey(), 'heartbeat', request());
                $snapshot = $this->contractCloseService->normalizedSnapshot($lockedContract);

                $classification = ContractLegalClassification::resolve(
                    $lockedContract->legal_classification,
                    (bool) $lockedContract->is_consumer_contract,
                );
                $hasWithdrawalRight = ContractLegalClassification::hasWithdrawalRight($classification);

                if ($hasWithdrawalRight) {
                    // Freeze on first display and record this signer's delivery
                    // before any signature can happen. The timestamp is the only
                    // period source; signing itself proves nothing about delivery.
                    $this->withdrawalInstruction->freeze($lockedContract);
                    $deliveredAt = Contract::databaseNow();

                    if ($lockedSigner->withdrawal_instruction_delivered_at === null) {
                        $lockedSigner->forceFill([
                            'withdrawal_instruction_delivered_at' => $deliveredAt,
                        ])->save();
                    }

                    if ($lockedContract->withdrawal_instruction_delivered_at === null) {
                        // First-delivery summary for management only.
                        $lockedContract->forceFill([
                            'withdrawal_instruction_delivered_at' => $deliveredAt,
                        ])->save();
                    }
                }

                $withdrawalWindow = $hasWithdrawalRight
                    ? $this->withdrawalPeriod->window($lockedContract, $lockedSigner)
                    : null;
                $brandConfig = BrandRegistry::configForBrand(
                    BrandRegistry::resolveFromContract($lockedContract)->value,
                ) ?? BrandRegistry::configOrDefault();

                // Signer-scoped display reason (#345, #506): an invalidated
                // document asks for a new one, an edited contract asks for a
                // re-read of the current version. The 410 stays authoritative.
                $resignReason = $this->identityVerification->hasCurrentInvalidatedDocument($lockedSigner)
                    ? 'identity'
                    : ($lockedSigner->hasPendingContentResign() ? 'content' : null);

                return [
                    'status' => 200,
                    'error' => null,
                    'payload' => [
                        'contract' => [
                            'id' => $lockedContract->id,
                            'contract_number' => $lockedContract->contract_number ?? $lockedContract->getKey(),
                            'terms_html' => $lockedContract->terms_html,
                            'items' => $snapshot['items'],
                            'discounts' => $snapshot['discounts'],
                            'total' => $this->contractCloseService->calculateTotal($lockedContract),
                            'billing_details' => $lockedContract->billing_details,
                            'available_roles' => $lockedContract->available_roles,
                            'content_version' => $lockedContract->content_version,
                            // UI info for the signer. The authoritative signing
                            // gate is sign(), which checks a verified document
                            // inside its transaction (#344). This payload field
                            // is never used as an authorization check.
                            'identity_document_required' => (bool) $lockedContract->identity_document_required,
                            // UI info only, like identity_document_required
                            // above: sign() repeats the check inside its
                            // transaction and stays authoritative (#467).
                            'is_consumer_contract' => (bool) $lockedContract->is_consumer_contract,
                            // V108: resolved legal classification, the
                            // withdrawal window of this signer and the frozen
                            // instruction. Display only; the public withdrawal
                            // endpoint repeats every check server-side.
                            'legal_classification' => $classification,
                            'withdrawal' => [
                                'available' => $hasWithdrawalRight,
                                'ends_at' => $withdrawalWindow === null ? null : $withdrawalWindow['ends_at']->toIso8601String(),
                                'ends_at_label' => $withdrawalWindow === null ? null : $withdrawalWindow['ends_at']->format('d.m.Y'),
                                'open' => $withdrawalWindow !== null && $withdrawalWindow['ends_at']->isFuture(),
                                'instruction_text' => $lockedContract->withdrawal_instruction_text,
                                'model_form_text' => $lockedContract->withdrawal_model_form_text,
                                'function_url' => $this->withdrawalInstruction->functionUrl($brandConfig),
                            ],
                            ...($hasWithdrawalRight ? [
                                // Two independent declarations (#467): the sign
                                // view renders both and the client sends each one
                                // separately. `early_performance_text` is kept for
                                // one release and carries the request sentence.
                                'early_performance' => [
                                    ContractAuditService::EARLY_PERFORMANCE_REQUEST_TEXT_KEY => ContractAuditService::EARLY_PERFORMANCE_REQUEST_TEXT,
                                    ContractAuditService::EARLY_PERFORMANCE_ACKNOWLEDGEMENT_TEXT_KEY => ContractAuditService::EARLY_PERFORMANCE_ACKNOWLEDGEMENT_TEXT,
                                ],
                                'early_performance_text' => ContractAuditService::EARLY_PERFORMANCE_REQUEST_TEXT,
                            ] : []),
                            // #351: a staff-chosen profile/customer document
                            // exists. UI info only — sign() repeats the OCR
                            // check and stays the authoritative gate. A bare
                            // boolean, never a path, name or customer id.
                            'identity_document_on_file' => $this->identityDocumentOnFile($lockedContract),
                            // Display only. The deadline is enforced in the
                            // locked read/sign paths, never from this payload.
                            'resign_deadline_at' => $lockedContract->resign_deadline_at?->toIso8601String(),
                        ],
                        'signer' => [
                            'id' => $lockedSigner->id,
                            'name' => $lockedSigner->name,
                            'email' => $lockedSigner->email,
                            'roles' => $lockedSigner->roles,
                            'status' => $lockedSigner->status,
                            // Signer-scoped display flag (#345): only the signer
                            // whose document was invalidated (or whose
                            // signature a contract edit discarded) sees the
                            // re-sign hint. The 410 itself stays authoritative.
                            // The reason picks the hint text: an edited contract
                            // never asks for a new identity document.
                            'resign_required' => $resignReason !== null,
                            'resign_reason' => $resignReason,
                        ],
                    ],
                ];
            }, 3);
        } catch (InvalidArgumentException) {
            return response()->json(['error' => 'Der Vertragsbetrag ist ungültig.'], 422);
        }

        if (($result['status'] ?? 500) !== 200) {
            return response()->json([
                'error' => $result['error'] ?? 'Der Vertrag konnte nicht gelesen werden.',
                ...(array_key_exists('download_available', $result)
                    ? ['download_available' => (bool) $result['download_available']]
                    : []),
            ], (int) ($result['status'] ?? 500));
        }

        return response()->json($result['payload']);
    }

    /**
     * Token-scoped PDF download for one signer (#509).
     *
     * The personal token is the credential (link-only parties included): the
     * party may download after its own signature or once the contract is
     * closed. The PDF is generated for this signer - scoped by signer id, so a
     * party without an e-mail address still receives its own identity page -
     * with the contract's brand context set like the close mail.
     */
    public function download($personalToken)
    {
        $signer = ContractSigner::where('personal_token', $personalToken)->with('contract')->first();
        if (! $signer || ! $signer->contract) {
            return response()->json(['error' => 'Ungültiger persönlicher Link'], 404);
        }

        $contract = $signer->contract;

        if ($signer->status !== 'signed' && $contract->status !== 'closed') {
            return response()->json([
                'error' => 'Der Vertrag kann erst nach Ihrer Unterschrift oder nach Abschluss heruntergeladen werden.',
            ], 403);
        }

        $brand = BrandRegistry::resolveFromContract($contract);
        // Keep the exact previous context (a custom BrandConfig included).
        $previousBrand = BrandRegistry::config();
        BrandRegistry::set($brand);

        try {
            // Recipient-scoped by signer id: the party sees its own signer row
            // and identity audit only, never a co-signer's - and a party
            // without an e-mail address still matches by id. The management
            // archive remains the complete, unscoped document.
            $pdf = app(ContractPdfService::class)->generate(
                $contract,
                $signer,
                scopeSignersToRecipient: true,
            );
        } finally {
            BrandRegistry::set($previousBrand);
        }

        return response()->streamDownload(function () use ($pdf): void {
            echo $pdf;
        }, 'Vertrag_'.$contract->id.'.pdf', [
            'Content-Type' => 'application/pdf',
            'Cache-Control' => 'no-store',
        ]);
    }

    /**
     * Whether the contract names a source whose document could be taken over
     * (#351). Presence only: no path, customer id or name reaches the signer.
     */
    private function identityDocumentOnFile(Contract $contract): bool
    {
        if (! (bool) $contract->identity_document_required) {
            return false;
        }

        $source = $contract->identityDocumentSource;

        return $source !== null
            && ($source->hasModelAgeProof() || $source->hasIdentityDocument());
    }

    /**
     * Public, token-scoped identity upload. Rejected documents are never
     * stored: no file, no database row — a deliberate privacy decision.
     */
    public function uploadIdentityDocument(Request $request, $personalToken)
    {
        $signer = ContractSigner::where('personal_token', $personalToken)->with('contract')->first();
        if (! $signer || ! $signer->contract) {
            return response()->json(['error' => 'Ungültiger persönlicher Link'], 404);
        }

        $deadlineError = $this->resignDeadlineError($signer->contract, $signer, Contract::databaseNow());
        if ($deadlineError !== null) {
            return response()->json(['error' => $deadlineError], 410);
        }

        $availabilityResponse = $this->availabilityResponse($signer->contract, $signer);
        if ($availabilityResponse !== null) {
            return $availabilityResponse;
        }

        if ($signer->status === 'signed') {
            return response()->json(['error' => 'Bereits unterschrieben'], 409);
        }

        if (! (bool) $signer->contract->identity_document_required) {
            return response()->json([
                'error' => 'Für diesen Vertrag ist kein Ausweisdokument erforderlich.',
                'reason' => 'not_required',
            ], 422);
        }

        $validationError = $this->identityUploadError($request);
        if ($validationError !== null) {
            return response()->json($validationError, 422);
        }

        /** @var UploadedFile $file */
        $file = $request->file('document');
        $bytes = file_get_contents($file->getRealPath() ?: $file->getPathname());
        if (! is_string($bytes) || $bytes === '') {
            return response()->json([
                'error' => 'Die Datei konnte nicht gelesen werden.',
                'reason' => 'mime',
            ], 422);
        }

        $mime = $this->detectedIdentityMime($file);
        if ($mime === null || ! isset(IdentityDocumentRules::MIME_TO_EXTENSION[$mime])) {
            return response()->json([
                'error' => 'Bitte laden Sie ein PNG-, JPEG-, WebP- oder PDF-Dokument hoch.',
                'reason' => 'mime',
            ], 422);
        }

        $checkedAt = now();
        $result = $this->identityVerification->verify(
            $this->identityOcr,
            $bytes,
            $mime,
            (string) $signer->name,
            $checkedAt,
        );

        if ($result['status'] !== 'verified') {
            return response()->json([
                'error' => $this->identityRejectionMessage($result['reason']),
                'reason' => $result['reason'],
            ], 422);
        }

        // A deadlock retry runs the closure again: every attempt writes its own
        // file and row. Only the file of the committed document may survive.
        $storedPaths = [];
        $gateResponse = null;

        try {
            $document = DB::transaction(function () use (
                $personalToken,
                $signer,
                $bytes,
                $mime,
                $checkedAt,
                $result,
                &$storedPaths,
                &$gateResponse,
            ): ?ContractIdentityDocument {
                $lockedContract = $this->lockContractAndTemplate($signer->contract_id);
                if ($lockedContract === null) {
                    throw new ContractUnavailableException('Ungültiger persönlicher Link');
                }

                $lockedSigner = ContractSigner::query()
                    ->whereKey($signer->getKey())
                    ->where('contract_id', $lockedContract->getKey())
                    ->where('personal_token', $personalToken)
                    ->lockForUpdate()
                    ->first();

                if ($lockedSigner === null) {
                    $gateResponse = ['error' => 'Ungültiger persönlicher Link', 'status' => 404];

                    return null;
                }

                if ($lockedSigner->status === 'signed') {
                    $gateResponse = ['error' => 'Bereits unterschrieben', 'status' => 409];

                    return null;
                }

                if (! (bool) $lockedContract->identity_document_required) {
                    throw new ContractUnavailableException('Dieser Vertrag nimmt keine Unterschriften mehr an');
                }

                $databaseNow = Contract::databaseNow();
                $deadlineError = $this->resignDeadlineError($lockedContract, $lockedSigner, $databaseNow);
                if ($deadlineError !== null) {
                    $gateResponse = ['error' => $deadlineError, 'status' => 410];

                    return null;
                }

                $ignorePeriodDeadlines = $this->signerInResignWindow($lockedContract, $lockedSigner, $databaseNow);
                if (! $ignorePeriodDeadlines && ! $lockedContract->isPubliclyAvailableAtDatabaseTime()) {
                    throw new ContractUnavailableException('Dieser Vertrag nimmt keine Unterschriften mehr an');
                }

                $document = ContractIdentityDocument::create([
                    'brand' => $this->brandId($lockedContract),
                    'contract_id' => $lockedContract->getKey(),
                    'contract_signer_id' => $lockedSigner->getKey(),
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
                ]);

                $brand = $this->brandId($lockedContract);
                $path = sprintf(
                    'contracts/%s/%s/identity/%s.%s',
                    $brand,
                    $lockedContract->getKey(),
                    $document->getKey(),
                    IdentityDocumentRules::MIME_TO_EXTENSION[$mime],
                );
                $storedPaths[] = $path;
                $document->storage_path = $path;
                $document->save();

                app(BoundFileEncryption::class)->store($path, $bytes, $brand, (string) $document->getKey());

                return $document;
            }, 3);
        } catch (ContractUnavailableException $exception) {
            $this->deleteStoredIdentityFiles($storedPaths);

            return response()->json(['error' => $exception->getMessage()], 410);
        } catch (Throwable) {
            $this->deleteStoredIdentityFiles($storedPaths);

            return response()->json([
                'error' => 'Das Ausweisdokument konnte nicht gespeichert werden.',
                'reason' => 'environment',
            ], 422);
        }

        // A rolled-back attempt leaves its bytes on disk while the committed
        // document has its own path; anything but that path is an orphan.
        $this->deleteStoredIdentityFiles(array_values(array_diff($storedPaths, [(string) $document?->storage_path])));

        if ($gateResponse !== null) {
            return response()->json([
                'error' => $gateResponse['error'],
            ], (int) $gateResponse['status']);
        }

        return response()->json([
            'document' => [
                'id' => $document?->getKey(),
                'status' => $document?->status,
                'checked_at' => $document?->checked_at?->toIso8601String(),
                'name_matches' => (bool) $document?->name_matches,
                'birthdate_valid' => (bool) $document?->birthdate_valid,
                'age_ok' => (bool) $document?->age_ok,
            ],
        ], 201);
    }

    public function pageExit($personalToken)
    {
        // Page exit is telemetry, not a signing or authorization operation.
        // A beacon can legitimately arrive after the contract was closed (or
        // after a successful signature), so signing deadlines/status are not
        // re-evaluated here. It is still valid only for a real personal token
        // with an associated contract; it never returns contract data or
        // mutates signer state.
        $signer = ContractSigner::query()
            ->where('personal_token', $personalToken)
            ->whereHas('contract')
            ->first();
        if (! $signer) {
            return response()->json(null, 404);
        }

        $this->contractAuditService->log($signer->contract_id, $signer->id, 'page_exit', request());

        return response()->json(null, 204);
    }

    public function sign(Request $request, $personalToken)
    {
        $signer = ContractSigner::where('personal_token', $personalToken)->with('contract')->first();
        if (! $signer || ! $signer->contract) {
            return response()->json(['error' => 'Ungültiger persönlicher Link'], 404);
        }

        $deadlineError = $this->resignDeadlineError($signer->contract, $signer, Contract::databaseNow());
        if ($deadlineError !== null) {
            return response()->json(['error' => $deadlineError], 410);
        }

        $availabilityResponse = $this->availabilityResponse($signer->contract, $signer);
        if ($availabilityResponse !== null) {
            return $availabilityResponse;
        }

        if ($signer->status === 'signed') {
            return response()->json(['error' => 'Bereits unterschrieben'], 409);
        }

        $validated = $request->validate([
            'accept_contract' => 'required|accepted',
            'content_version' => 'required|integer',
            'early_performance_requested' => 'sometimes|boolean',
            'early_performance_acknowledged' => 'sometimes|boolean',
        ]);

        // Two independent declarations (§ 18 Abs. 1 Z 1 FAGG). Neither is
        // inferred from the other and neither is required to sign: the
        // withdrawal right exists regardless.
        $earlyPerformanceRequested = $request->boolean('early_performance_requested');
        $earlyPerformanceAcknowledged = $request->boolean('early_performance_acknowledged');

        // #351: a takeover happens inside the sign lock and transaction, so a
        // rejected sign creates no PII copy and a concurrent sign cannot create
        // a second verified document. These paths are cleaned up in `finally`.
        $takenOverPaths = [];
        $takenOverDocumentIds = [];
        $committedTakeoverPath = null;

        try {
            $result = Cache::lock($this->signLockKey($personalToken), 30)->block(10, function () use ($request, $personalToken, $signer, $validated, $earlyPerformanceRequested, $earlyPerformanceAcknowledged, &$takenOverPaths, &$takenOverDocumentIds, &$committedTakeoverPath): array {
                return DB::transaction(function () use ($request, $personalToken, $signer, $validated, $earlyPerformanceRequested, $earlyPerformanceAcknowledged, &$takenOverPaths, &$takenOverDocumentIds, &$committedTakeoverPath): array {
                    $takenOver = null;
                    $lockedContract = $this->lockContractAndTemplate($signer->contract_id);

                    if ($lockedContract === null) {
                        return [
                            'status' => 404,
                            'error' => 'Ungültiger persönlicher Link',
                        ];
                    }

                    $lockedSigner = ContractSigner::query()
                        ->whereKey($signer->getKey())
                        ->where('personal_token', $personalToken)
                        ->lockForUpdate()
                        ->first();

                    if ($lockedSigner === null) {
                        return [
                            'status' => 404,
                            'error' => 'Ungültiger persönlicher Link',
                        ];
                    }

                    $databaseNow = Contract::databaseNow();
                    $deadlineError = $this->resignDeadlineError(
                        $lockedContract,
                        $lockedSigner,
                        $databaseNow,
                    );
                    if ($deadlineError !== null) {
                        return [
                            'status' => 410,
                            'error' => $deadlineError,
                        ];
                    }

                    $ignorePeriodDeadlines = $this->signerInResignWindow($lockedContract, $lockedSigner, $databaseNow);
                    $availabilityError = $lockedContract->publicAvailabilityError($databaseNow, $ignorePeriodDeadlines);
                    if ($availabilityError !== null || (! $ignorePeriodDeadlines && ! $lockedContract->isPubliclyAvailableAtDatabaseTime())) {
                        $availabilityError ??= $lockedContract->fresh()?->publicAvailabilityError($databaseNow, $ignorePeriodDeadlines)
                            ?? 'Dieser Vertrag nimmt keine Unterschriften mehr an';

                        return [
                            'status' => 410,
                            'error' => $availabilityError,
                        ];
                    }

                    if ($lockedSigner->status === 'signed') {
                        return [
                            'status' => 409,
                            'error' => 'Bereits unterschrieben',
                        ];
                    }

                    try {
                        $this->contractCloseService->calculateTotal($lockedContract);
                    } catch (InvalidArgumentException) {
                        return [
                            'status' => 422,
                            'error' => 'Der Vertragsbetrag ist ungültig.',
                        ];
                    }

                    if ((int) $lockedContract->content_version !== (int) $validated['content_version']) {
                        return [
                            'status' => 409,
                            'error' => 'Der Vertrag wurde geändert. Bitte laden Sie die Seite neu und lesen Sie die aktuelle Version.',
                        ];
                    }

                    // #351: the staff-chosen profile/customer document is
                    // checked again here, under the signer row lock, against
                    // this signer's name. The resulting row is a normal
                    // verified document; the gate below stays authoritative.
                    if ((bool) $lockedContract->identity_document_required) {
                        $lockedSigner->setRelation('contract', $lockedContract);
                        $takenOver = $this->identityTakeover->takeOver($lockedSigner, $lockedContract);
                        if ($takenOver !== null) {
                            $takenOverPaths[] = (string) $takenOver->storage_path;
                            $takenOverDocumentIds[] = (string) $takenOver->getKey();
                        }
                    }

                    // Server-authoritative gate. A disabled frontend button is
                    // UX only; this check runs inside the signature transaction.
                    if ((bool) $lockedContract->identity_document_required
                        && ! $this->identityVerification->hasValidDocument($lockedSigner)) {
                        return [
                            'status' => 422,
                            'error' => 'Ohne gültigen Ausweis ist keine Unterschrift möglich. Bitte laden Sie zuerst ein Ausweisdokument hoch.',
                        ];
                    }

                    // Austrian FAGG (#108): the instruction must be frozen and
                    // delivered before the signature is recorded. Signing never
                    // requires a declaration — the withdrawal right stands.
                    $classification = ContractLegalClassification::resolve(
                        $lockedContract->legal_classification,
                        (bool) $lockedContract->is_consumer_contract,
                    );
                    $hasWithdrawalRight = ContractLegalClassification::hasWithdrawalRight($classification);
                    $isConsumer = ContractLegalClassification::isConsumer($classification);

                    if ($hasWithdrawalRight) {
                        // Keep the frozen text available even if a client posts
                        // directly. Delivery is recorded by contractContent(),
                        // never by the signature itself.
                        $this->withdrawalInstruction->freeze($lockedContract);
                    }

                    $affected = ContractSigner::query()
                        ->whereKey($lockedSigner->getKey())
                        ->where('contract_id', $lockedContract->getKey())
                        ->where('personal_token', $personalToken)
                        // Staff-created parties are stored as `invited`
                        // (no mail was sent); following the personal link is
                        // what `joined` means, so both states may sign.
                        ->whereIn('status', ['joined', 'invited'])
                        ->whereHas('contract', function (Builder $query) use ($validated, $ignorePeriodDeadlines): void {
                            $query->where('content_version', (int) $validated['content_version']);
                            if ($ignorePeriodDeadlines) {
                                // The explicit re-sign window is the envelope for
                                // this signer (#345); the original signing period
                                // no longer gates the write.
                                $query->where('status', 'active');
                            } else {
                                $query->publiclyAvailableAtDatabaseTime();
                            }
                        })
                        ->update([
                            'status' => 'signed',
                            'signed_at' => DB::raw('CURRENT_TIMESTAMP'),
                            'updated_at' => DB::raw('CURRENT_TIMESTAMP'),
                        ]);

                    if ($affected !== 1) {
                        $freshSigner = ContractSigner::with('contract.template')->find($lockedSigner->getKey());
                        if ($freshSigner?->status === 'signed') {
                            return [
                                'status' => 409,
                                'error' => 'Bereits unterschrieben',
                            ];
                        }

                        $availabilityError = $freshSigner?->contract?->publicAvailabilityError(Contract::databaseNow());
                        if ($availabilityError !== null) {
                            return [
                                'status' => 410,
                                'error' => $availabilityError,
                            ];
                        }

                        return [
                            'status' => 409,
                            'error' => 'Der Vertrag wurde geändert. Bitte laden Sie die Seite neu und lesen Sie die aktuelle Version.',
                        ];
                    }

                    // A signature on a contract with a withdrawal right carries
                    // the declaration block even when neither declaration was
                    // given: the absence itself is evidence. A declaration text
                    // is stored only for a declaration that was actually given.
                    // The historical combined `text` key is never written for a
                    // new signature; legacy rows keep it.
                    $earlyPerformanceDetails = [
                        ContractAuditService::EARLY_PERFORMANCE_REQUESTED_KEY => $earlyPerformanceRequested,
                        ContractAuditService::EARLY_PERFORMANCE_ACKNOWLEDGED_KEY => $earlyPerformanceAcknowledged,
                        ContractAuditService::EARLY_PERFORMANCE_AT_KEY => Contract::databaseNow()->toIso8601String(),
                    ];

                    if ($earlyPerformanceRequested) {
                        $earlyPerformanceDetails[ContractAuditService::EARLY_PERFORMANCE_REQUEST_TEXT_KEY] = ContractAuditService::EARLY_PERFORMANCE_REQUEST_TEXT;
                    }

                    if ($earlyPerformanceAcknowledged) {
                        $earlyPerformanceDetails[ContractAuditService::EARLY_PERFORMANCE_ACKNOWLEDGEMENT_TEXT_KEY] = ContractAuditService::EARLY_PERFORMANCE_ACKNOWLEDGEMENT_TEXT;
                    }

                    $signedDetails = $hasWithdrawalRight
                        ? [ContractAuditService::EARLY_PERFORMANCE_DETAILS_KEY => $earlyPerformanceDetails]
                        : null;
                    $this->contractAuditService->log($lockedContract->getKey(), $lockedSigner->getKey(), 'signed', $request, $signedDetails);

                    if ($lockedContract->template_id !== null) {
                        $closeResult = $this->contractCloseService->close($lockedContract);
                        if (! in_array(
                            $closeResult['status'],
                            [ContractCloseService::RESULT_CLOSED, ContractCloseService::RESULT_ALREADY_CLOSED],
                            true,
                        )) {
                            // The signature update and automatic close share
                            // the outer transaction. Roll both back when the
                            // close claim loses a concurrent transition.
                            throw new ContractCloseConflictException;
                        }

                        $lockedContract = $closeResult['contract'];
                    } else {
                        // #509: a direct contract closes after the last
                        // signature so the close mail (every party with an
                        // address plus the billing recipient) goes out
                        // automatically. The guard is the same finality rule:
                        // a creator-only contract never closes here.
                        $lockedContract->load('signers');
                        if ($lockedContract->isFullySigned()) {
                            $closeResult = $this->contractCloseService->close($lockedContract);
                            if (! in_array(
                                $closeResult['status'],
                                [ContractCloseService::RESULT_CLOSED, ContractCloseService::RESULT_ALREADY_CLOSED],
                                true,
                            )) {
                                // Signature and automatic close share the outer
                                // transaction: roll both back on a lost claim.
                                throw new ContractCloseConflictException;
                            }

                            $lockedContract = $closeResult['contract'];
                        }
                    }

                    // Every consumer contract gets its signed contract on a
                    // durable medium, including consumer contracts without a
                    // withdrawal right (§ 18 Abs. 1 FAGG exclusions).
                    if ($isConsumer) {
                        $this->signatureConfirmation->queue($lockedContract, $lockedSigner);
                    }

                    $lockedContract->load('signers');

                    if ($takenOver !== null) {
                        $committedTakeoverPath = (string) $takenOver->storage_path;
                    }

                    return [
                        'status' => 200,
                        'error' => null,
                        'contract' => $lockedContract,
                        'signer' => $lockedSigner,
                    ];
                }, 3);
            });
        } catch (LockTimeoutException) {
            return response()->json([
                'error' => 'Die Unterschrift wird gerade verarbeitet. Bitte versuche es erneut.',
            ], 409);
        } catch (ContractCloseConflictException) {
            return $this->closeConflictResponse();
        } catch (ContractBillingRecipientException $exception) {
            // #510: an automatic close after the last signature can hit a
            // contract without a customer party and without a usable legacy
            // snapshot. The signature and every close side effect are rolled
            // back; the German message is the same as the management close.
            return response()->json([
                'error' => $exception->getMessage(),
            ], 422);
        } catch (InvalidArgumentException) {
            return response()->json([
                'error' => 'Der Vertragsbetrag ist ungültig.',
            ], 422);
        } finally {
            // Only the row and file of a successfully signed takeover survive.
            // A returned rejection commits the transaction, so the row has to
            // be removed explicitly; an exception rolls it back already.
            if ($committedTakeoverPath === null && $takenOverDocumentIds !== []) {
                ContractIdentityDocument::query()->whereIn('id', $takenOverDocumentIds)->delete();
            }

            $this->deleteStoredIdentityFiles(array_values(array_diff(
                $takenOverPaths,
                $committedTakeoverPath === null ? [] : [$committedTakeoverPath],
            )));
        }

        if (($result['status'] ?? 500) !== 200) {
            return response()->json([
                'error' => $result['error'] ?? 'Die Unterschrift konnte nicht verarbeitet werden.',
            ], (int) ($result['status'] ?? 500));
        }

        return response()->json(['success' => true, 'message' => 'Vertrag erfolgreich unterschrieben']);
    }

    /**
     * Entfernt geschriebene Ausweis-Dateien. Ein Deadlock-Retry kann mehrere
     * Versuche hinterlassen; nur die Datei des committeten Dokuments bleibt.
     *
     * @param  list<string>  $paths
     */
    private function deleteStoredIdentityFiles(array $paths): void
    {
        if ($paths === []) {
            return;
        }

        Storage::disk(BoundFileEncryption::DISK)->delete($paths);
    }

    private function brandId(Contract $contract): string
    {
        $brand = $contract->brand;

        return $brand instanceof Brand ? $brand->value : (string) $brand;
    }

    /**
     * Validate the upload before any OCR runs. The MIME type is detected from
     * the bytes with finfo, never from the client-supplied name or type.
     *
     * @return array{error: string, reason: string}|null
     */
    private function identityUploadError(Request $request): ?array
    {
        if (! $request->hasFile('document') || ! $request->file('document') instanceof UploadedFile
            || ! $request->file('document')->isValid()) {
            return [
                'error' => 'Bitte wählen Sie eine gültige Ausweisdatei aus.',
                'reason' => 'mime',
            ];
        }

        if ((int) $request->file('document')->getSize() > IdentityDocumentRules::MAX_BYTES) {
            return [
                'error' => 'Die Ausweisdatei darf höchstens 10 MB groß sein.',
                'reason' => 'too_large',
            ];
        }

        return null;
    }

    private function detectedIdentityMime(UploadedFile $file): ?string
    {
        $path = $file->getRealPath() ?: $file->getPathname();
        $detected = (new finfo(FILEINFO_MIME_TYPE))->file($path);

        return is_string($detected) && $detected !== '' ? $detected : null;
    }

    private function identityRejectionMessage(?string $reason): string
    {
        return match ($reason) {
            'mime' => 'Bitte laden Sie ein PNG-, JPEG-, WebP- oder PDF-Dokument hoch.',
            'too_large' => 'Die Ausweisdatei darf höchstens 10 MB groß sein.',
            'raster', 'environment' => 'Das Dokument konnte nicht gelesen werden. Bitte versuchen Sie es erneut.',
            'no_text' => 'Im Dokument wurde kein lesbarer Text gefunden.',
            'name_mismatch' => 'Der Name auf dem Ausweis entspricht nicht dem Unterzeichner.',
            'birthdate_invalid' => 'Auf dem Ausweis wurde kein gültiges Geburtsdatum erkannt.',
            'underage' => 'Das erkannte Geburtsdatum ergibt ein Alter unter 18 Jahren.',
            default => 'Das Ausweisdokument konnte nicht geprüft werden.',
        };
    }

    /**
     * @return array{created: bool, instance: ?Contract, signer: ?ContractSigner, error: ?string, status: int}
     */
    private function createStandardJoin(Contract $contract, Request $request, string $email): array
    {
        return Cache::lock(Contract::joinLockKey($contract->getKey(), $email), 30)->block(10, function () use ($contract, $request, $email): array {
            return DB::transaction(function () use ($contract, $request, $email): array {
                $lockedContract = Contract::query()
                    ->whereKey($contract->getKey())
                    ->lockForUpdate()
                    ->first();

                if ($lockedContract === null || $lockedContract->type !== 'contract') {
                    return [
                        'created' => false,
                        'instance' => null,
                        'signer' => null,
                        'error' => 'Vertrag nicht verfügbar',
                        'status' => 410,
                    ];
                }

                $availabilityError = $lockedContract->publicAvailabilityError(Contract::databaseNow());
                if ($availabilityError !== null || ! $lockedContract->isPubliclyAvailableAtDatabaseTime()) {
                    $availabilityError ??= $lockedContract->fresh()?->publicAvailabilityError(Contract::databaseNow())
                        ?? 'Vertrag nicht verfügbar';

                    return [
                        'created' => false,
                        'instance' => null,
                        'signer' => null,
                        'error' => $availabilityError,
                        'status' => 410,
                    ];
                }

                $validated = $this->validateJoinRequest($request);
                $email = Contract::normalizeSignerEmail($validated['email']);

                // The cache lock, locked contract row, canonical duplicate
                // SELECT and signer INSERT are one transaction. The V039
                // unique index is the final authority if another connection
                // wins the race after this check.
                $scopeKey = Contract::joinScopeKeyFor($lockedContract);
                $existingSigner = ContractSigner::query()
                    ->where('join_scope_key', $scopeKey)
                    ->where('normalized_email', $email)
                    ->orderBy('created_at')
                    ->orderBy('id')
                    ->lockForUpdate()
                    ->first();

                // Email knowledge must never reveal a previously issued
                // personal token. A retry fails closed until the original
                // personal link is used.
                if ($existingSigner !== null) {
                    return [
                        'created' => false,
                        'instance' => null,
                        'signer' => null,
                        'error' => 'Für diese E-Mail besteht bereits ein Vertrag.',
                        'status' => 409,
                    ];
                }

                // The final database-time predicate is deliberately adjacent
                // to the insert. The contract row remains locked, so a
                // concurrent close cannot commit between this check and the
                // signer write.
                if (! $lockedContract->isPubliclyAvailableAtDatabaseTime()) {
                    $availabilityError = $lockedContract->fresh()?->publicAvailabilityError(Contract::databaseNow())
                        ?? 'Vertrag nicht verfügbar';

                    return [
                        'created' => false,
                        'instance' => null,
                        'signer' => null,
                        'error' => $availabilityError,
                        'status' => 410,
                    ];
                }

                $personalToken = Str::random(64);
                $signer = ContractSigner::create([
                    'contract_id' => $lockedContract->getKey(),
                    'name' => $validated['name'],
                    'email' => $email,
                    'normalized_email' => $email,
                    'join_scope_key' => $scopeKey,
                    // Fixed party role (#508): every join party is a customer.
                    'roles' => [ContractSigner::CUSTOMER_ROLE],
                    'party_kind' => ContractSigner::PARTY_CUSTOMER,
                    'personal_token' => $personalToken,
                    'status' => 'joined',
                ]);

                // A model event or a real clock tick may cross the deadline
                // during the insert. Rechecking after the write makes the
                // surrounding transaction roll the signer back instead of
                // committing a post-deadline identity.
                if (! $lockedContract->isPubliclyAvailableAtDatabaseTime()) {
                    $availabilityError = $lockedContract->fresh()?->publicAvailabilityError(Contract::databaseNow())
                        ?? 'Vertrag nicht verfügbar';

                    throw new ContractUnavailableException($availabilityError);
                }

                return [
                    'created' => true,
                    'instance' => $lockedContract,
                    'signer' => $signer,
                    'error' => null,
                    'status' => 201,
                ];
            }, 3);
        });
    }

    /**
     * Lock a contract and its optional template in the canonical order used
     * by both public read and sign operations. A stale eager-loaded parent
     * must never be used for a deadline decision.
     */
    private function lockContractAndTemplate(string $contractId): ?Contract
    {
        $lockedContract = Contract::query()
            ->whereKey($contractId)
            ->lockForUpdate()
            ->first();

        if ($lockedContract === null) {
            return null;
        }

        if ($lockedContract->template_id !== null) {
            $lockedTemplate = Contract::query()
                ->whereKey($lockedContract->template_id)
                ->lockForUpdate()
                ->first();
            $lockedContract->setRelation('template', $lockedTemplate);
        }

        return $lockedContract;
    }

    /**
     * @return array<string, mixed>
     */
    private function validateJoinRequest(Request $request): array
    {
        $email = $request->input('email');
        if (is_string($email)) {
            // Laravel's e-mail validator deliberately rejects surrounding
            // whitespace. Join identity is explicitly whitespace-insensitive,
            // so trim before validation on both the initial and locked retry.
            $request->merge(['email' => trim($email)]);
        }

        return $request->validate([
            'name' => 'required|string|max:255',
            'email' => 'required|email|max:255',
            // Legacy role choice (#508): older join pages still send it, but
            // the portal assigns "Kunde" to every joining party.
            'roles' => 'sometimes|array',
        ]);
    }

    private function closeConflictResponse()
    {
        return response()->json([
            'error' => ContractCloseConflictException::RETRY_MESSAGE,
        ], 409);
    }

    private function signLockKey(string $personalToken): string
    {
        return 'contract-sign:'.hash('sha256', $personalToken);
    }

    /**
     * Fail-closed re-sign deadline check. A signer who already re-signed is
     * unaffected; a still-joined signer cannot read or sign after the deadline.
     * The message names the operational recovery (deadline restart by staff).
     */
    private function resignDeadlineError(Contract $contract, ContractSigner $signer, CarbonInterface $now): ?string
    {
        $deadline = $contract->resign_deadline_at;

        if ($deadline === null || $signer->status === 'signed' || $deadline->isAfter($now)) {
            return null;
        }

        // Only the signer whose document was invalidated is asked to re-upload.
        // A different, still-joined signer of the same contract keeps the normal
        // signing window and must not inherit this deadline (#345). A signer
        // reset by a contract edit falls back to the normal period once the
        // content window has passed; the window only extends, never locks.
        if (! $this->identityVerification->hasInvalidatedDocument($signer)) {
            return null;
        }

        return 'Die Frist für die erneute Unterschrift ist abgelaufen. Der Betrieb kann die Frist neu starten.';
    }

    /**
     * An unsigned signer may read, upload and sign inside the explicit
     * 48-hour window even when the contract's original signing period already
     * ended: the window is the authoritative envelope (#345). It is set by
     * identity invalidation and by content invalidation after an edit, so the
     * check must not depend on an invalidated identity document.
     */
    private function signerInResignWindow(Contract $contract, ContractSigner $signer, CarbonInterface $now): bool
    {
        return $contract->resign_deadline_at !== null
            && $contract->resign_deadline_at->isAfter($now)
            && $signer->status !== 'signed'
            && ($this->identityVerification->hasInvalidatedDocument($signer)
                || $signer->hasPendingContentResign());
    }

    private function availabilityResponse(Contract $contract, ?ContractSigner $signer = null): ?JsonResponse
    {
        $freshContract = $contract->fresh(['template']);
        $checkedContract = $freshContract ?? $contract;
        $databaseNow = Contract::databaseNow();
        $ignorePeriodDeadlines = $signer !== null
            && $this->signerInResignWindow($checkedContract, $signer, $databaseNow);
        $error = $checkedContract->publicAvailabilityError($databaseNow, $ignorePeriodDeadlines);

        if ($error === null && ! $ignorePeriodDeadlines && ! $checkedContract->isPubliclyAvailableAtDatabaseTime()) {
            $error = $checkedContract->publicAvailabilityError($databaseNow)
                ?? 'Dieser Vertrag nimmt keine Unterschriften mehr an';
        }

        if ($error === null) {
            return null;
        }

        return response()->json(['error' => $error], 410);
    }
}
