<?php

declare(strict_types=1);

namespace App\Http\Controllers;

use App\Mail\ContractWithdrawalLinkMail;
use App\Models\Contract;
use App\Models\ContractSigner;
use App\Models\ContractWithdrawalRequest;
use App\Services\Contract\ContractWithdrawalConfirmationDispatcher;
use App\Services\Contract\WithdrawalInstructionService;
use App\Services\Contract\WithdrawalLinkService;
use App\Services\Contract\WithdrawalPeriodService;
use App\Services\ContractAuditService;
use App\Support\BrandRegistry;
use App\Support\ContractLegalClassification;
use Barryvdh\DomPDF\Facade\Pdf;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Response;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Str;

/**
 * Public electronic withdrawal (§ 13a FAGG).
 *
 * No login, no registration, no reason, no fee. The lookup never reveals
 * whether a contract matched: every request receives the same 202 response and
 * a match only manifests as a mail to the address on file. The mailed, signed
 * link binds exactly one signer; the declaration is recorded as soon as it is
 * submitted, never rejected for being close to the deadline.
 */
final class ContractWithdrawalController extends Controller
{
    private const LINK_DAYS = 7;

    public function __construct(
        private WithdrawalInstructionService $instructionService,
        private WithdrawalPeriodService $periodService,
        private WithdrawalLinkService $linkService,
        private ContractWithdrawalConfirmationDispatcher $confirmationDispatcher,
        private ContractAuditService $auditService,
    ) {}

    public function lookup(Request $request): JsonResponse
    {
        $validated = $request->validate([
            'contract_reference' => 'required|string|max:255',
            'email' => 'required|email|max:255',
        ]);

        $brand = BrandRegistry::currentOrDefault();
        $reference = trim((string) $validated['contract_reference']);
        $email = Str::lower(trim((string) $validated['email']));

        $contract = $this->findContract($brand->value, $reference);

        if ($contract !== null) {
            $signer = $this->findSigner($contract, $email);

            if ($signer !== null) {
                $cooldownKey = 'withdrawal-link:'.$brand->value.':'.$signer->getKey();
                if (Cache::add($cooldownKey, true, now()->addMinutes(15))) {
                    $expiresAt = now()->addDays(self::LINK_DAYS);

                    Mail::to((string) $signer->email)->queue(new ContractWithdrawalLinkMail(
                        (string) $signer->email,
                        $this->linkService->url($contract, $signer, $expiresAt),
                        $expiresAt,
                        (string) ($contract->contract_number ?? $contract->getKey()),
                    ));
                }
            }
        }

        // Deliberately identical for every input: no enumeration.
        return response()->json(['success' => true], 202);
    }

    public function show(Request $request, string $contract): JsonResponse
    {
        $resolved = $this->linkService->resolve($request, $contract);

        if ($resolved === null) {
            abort(404);
        }

        $model = $resolved['contract'];
        $signer = $resolved['signer'];

        $window = $this->periodService->window($model, $signer);
        [$instructionText, $modelFormText] = $this->frozenOrRenderedText($model);

        return response()->json([
            'contract_number' => $model->contract_number ?? $model->getKey(),
            'concluded_at' => ($signer->signed_at ?? $model->created_at)?->toIso8601String(),
            // One declaration ends the contract as a whole (#476, option 2).
            // The form shows this without exposing who declared it.
            'contract_withdrawn_at' => $model->withdrawalReceivedAt()?->toIso8601String(),
            'signer' => [
                'name' => $signer->name,
                'email' => $signer->email,
            ],
            'withdrawal_instruction_version' => $model->withdrawal_instruction_version,
            'withdrawal_instruction_text' => $instructionText,
            'withdrawal_model_form_text' => $modelFormText,
            'period' => $window === null ? null : [
                'starts_at' => $window['starts_at']->toIso8601String(),
                'ends_at' => $window['ends_at']->toIso8601String(),
                'ends_at_label' => $window['ends_at']->format('d.m.Y'),
            ],
            'function_url' => $this->instructionService->functionUrl(
                BrandRegistry::configForBrand(BrandRegistry::resolveFromContract($model)->value)
                    ?? BrandRegistry::configOrDefault(),
            ),
        ]);
    }

    public function submit(Request $request, string $contract): JsonResponse
    {
        $request->merge([
            'confirmed' => $request->input('confirm', $request->input('confirmed')),
        ]);
        $validated = $request->validate([
            'name' => 'required|string|max:255',
            'email' => 'required|email|max:255',
            'confirmed' => 'required|accepted',
        ]);

        $resolved = $this->linkService->resolve($request, $contract);

        if ($resolved === null) {
            abort(404);
        }

        $model = $resolved['contract'];
        $signer = $resolved['signer'];
        $email = Str::lower(trim((string) $validated['email']));

        // The link is bound to this address. A changed address is not proof of
        // identity and must not be recorded as this signer's declaration.
        if ($email !== Str::lower(trim((string) $signer->email))) {
            return response()->json([
                'error' => 'Bitte verwenden Sie die E-Mail-Adresse, an die der Bestätigungslink gesendet wurde.',
            ], 422);
        }

        $brand = BrandRegistry::normalizeId($model->brand);

        $existing = ContractWithdrawalRequest::query()
            ->where('brand', $brand)
            ->where('contract_id', $model->getKey())
            ->where('contract_signer_id', $signer->getKey())
            ->first();

        if ($existing !== null) {
            // Idempotent repeat: no PII. If dispatch or delivery failed, the
            // released reservation permits this request to queue the receipt.
            $this->confirmationDispatcher->queue($existing);

            return response()->json(['success' => true, 'already_submitted' => true], 200);
        }

        $receivedAt = Contract::databaseNow();
        $reference = (string) ($model->contract_number ?? $model->getKey());

        $statement = implode("\n", [
            'Widerrufserklärung',
            'Vertragsreferenz: '.$reference,
            'Verbraucher: '.$validated['name'].' ('.$email.')',
            'Hiermit widerrufe ich den zwischen mir und dem Betrieb geschlossenen Vertrag über die Erbringung von Dienstleistungen vollständig.',
            'Widerrufsbelehrung: '.((string) ($model->withdrawal_instruction_version ?? WithdrawalInstructionService::VERSION)),
            'Erklärt am: '.$receivedAt->timezone('Europe/Vienna')->format('d.m.Y, H:i'),
        ]);

        try {
            $withdrawalRequest = DB::transaction(function () use (
                $brand,
                $model,
                $signer,
                $validated,
                $email,
                $reference,
                $statement,
                $receivedAt,
                $request,
            ): ContractWithdrawalRequest {
                // Same lock order as signing (contract first): a withdrawal and
                // a concurrent signature serialize, so a signature can never
                // slip in after the declaration was accepted (#476).
                $lockedContract = Contract::query()
                    ->whereKey($model->getKey())
                    ->lockForUpdate()
                    ->firstOrFail();

                $row = ContractWithdrawalRequest::create([
                    'brand' => $brand,
                    'contract_id' => $lockedContract->getKey(),
                    'contract_signer_id' => $signer->getKey(),
                    'channel' => ContractWithdrawalRequest::CHANNEL_ELECTRONIC,
                    'consumer_name' => (string) $validated['name'],
                    'consumer_email' => $email,
                    'contract_reference' => $reference,
                    'statement_text' => $statement,
                    'status' => ContractWithdrawalRequest::STATUS_RECEIVED,
                    'received_at' => $receivedAt,
                    'ip_address' => $request->ip(),
                    'user_agent' => $request->userAgent(),
                ]);

                $this->auditService->log(
                    $lockedContract->getKey(),
                    $signer->getKey(),
                    'withdrawal_requested',
                    $request,
                    [
                        'withdrawal_request_id' => $row->getKey(),
                        'channel' => $row->channel,
                        'received_at' => $receivedAt->toIso8601String(),
                        // One declaration ends the contract as a whole (#476).
                        'scope' => 'contract',
                    ],
                );

                return $row;
            });
        } catch (UniqueConstraintViolationException) {
            $existing = ContractWithdrawalRequest::query()
                ->where('brand', $brand)
                ->where('contract_id', $model->getKey())
                ->where('contract_signer_id', $signer->getKey())
                ->first();

            if ($existing !== null) {
                $this->confirmationDispatcher->queue($existing);
            }

            return response()->json(['success' => true, 'already_submitted' => true], 200);
        }

        $this->confirmationDispatcher->queue($withdrawalRequest);

        return response()->json($this->serialize($withdrawalRequest), 201);
    }

    /**
     * Public, anonymous model form as PDF. The form never echoes contract
     * data or prefill parameters: doing so would be an anonymous existence
     * oracle beyond that of the deliberately neutral lookup.
     */
    public function form(): Response
    {
        $brand = BrandRegistry::currentOrDefault();
        $config = BrandRegistry::configForBrand($brand->value) ?? BrandRegistry::configOrDefault();
        $data = $this->instructionService->traderData($config);

        $pdf = Pdf::loadView('pdf.withdrawal_form', [
            'trader' => $data,
            'primaryColor' => $config->primaryColor,
            'secondaryColor' => $config->secondaryColor,
        ])->output();

        return response($pdf, 200, [
            'Content-Type' => 'application/pdf',
            'Content-Disposition' => 'inline; filename="Widerrufsformular.pdf"',
        ]);
    }

    private function findContract(string $brand, string $reference): ?Contract
    {
        if ($reference === '') {
            return null;
        }

        // The instruction fallback only needs the classification/identity
        // metadata; avoid hydrating the longText bodies while finding a match.
        $query = Contract::query()
            ->select([
                'id',
                'brand',
                'type',
                'contract_number',
                'legal_classification',
                'is_consumer_contract',
            ])
            ->where('brand', $brand)
            ->where('type', 'contract');

        if (Str::isUuid($reference)) {
            $query->where(function ($query) use ($reference): void {
                $query->whereKey($reference)->orWhere('contract_number', $reference);
            });
        } else {
            $query->where('contract_number', $reference);
        }

        return $query->get()->first(
            static fn (Contract $candidate): bool => ContractLegalClassification::hasWithdrawalRight(
                ContractLegalClassification::resolve(
                    $candidate->legal_classification,
                    (bool) $candidate->is_consumer_contract,
                ),
            ),
        );
    }

    /**
     * Only a signed signer whose stored address matches exactly can receive a
     * link. The billing address is never used as a signer identity.
     */
    private function findSigner(Contract $contract, string $email): ?ContractSigner
    {
        return $contract->signers()->get()->first(
            static fn (ContractSigner $signer): bool => $signer->signed_at !== null
                && Str::lower(trim((string) $signer->email)) === $email,
        );
    }

    /**
     * Frozen text wins. A legacy consumer contract that never received an
     * instruction still has a withdrawal right (§ 12 Abs. 1 FAGG extends it),
     * so the form renders the current text without rewriting the stored row.
     *
     * @return array{0: string, 1: string}
     */
    private function frozenOrRenderedText(Contract $model): array
    {
        if ($model->withdrawal_instruction_text !== null) {
            return [
                (string) $model->withdrawal_instruction_text,
                (string) $model->withdrawal_model_form_text,
            ];
        }

        $config = BrandRegistry::configForBrand(BrandRegistry::resolveFromContract($model)->value)
            ?? BrandRegistry::configOrDefault();

        return [
            $this->instructionService->renderInstruction($config),
            $this->instructionService->renderModelForm($config),
        ];
    }

    /**
     * First-submission receipt. A repeat never reaches this method: it returns
     * a success flag without PII and without a second mail.
     *
     * @return array<string, mixed>
     */
    private function serialize(ContractWithdrawalRequest $withdrawalRequest): array
    {
        return [
            'id' => $withdrawalRequest->getKey(),
            'status' => $withdrawalRequest->status,
            'received_at' => $withdrawalRequest->received_at?->toIso8601String(),
            'contract_reference' => $withdrawalRequest->contract_reference,
            'consumer_name' => $withdrawalRequest->consumer_name,
            'consumer_email' => $withdrawalRequest->consumer_email,
            'channel' => $withdrawalRequest->channel,
            'statement_text' => $withdrawalRequest->statement_text,
        ];
    }
}
