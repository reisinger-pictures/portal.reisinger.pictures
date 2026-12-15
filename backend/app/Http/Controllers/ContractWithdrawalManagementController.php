<?php

declare(strict_types=1);

namespace App\Http\Controllers;

use App\Http\Controllers\Concerns\EnforcesBrandIsolation;
use App\Models\ContractWithdrawalRequest;
use App\Services\AuthorizationService;
use App\Services\Contract\ContractWithdrawalConfirmationDispatcher;
use App\Services\Contract\WithdrawalPeriodService;
use App\Services\ContractAuditService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;

/**
 * Internal handling of incoming withdrawal requests.
 *
 * The withdrawal is already effective on receipt. These handlers only record
 * internal processing: no status gates the effect, and no automatic refund,
 * invoice cancellation, damage claim or image deletion is triggered.
 */
final class ContractWithdrawalManagementController extends Controller
{
    use EnforcesBrandIsolation;

    public function __construct(
        private AuthorizationService $authorizationService,
        private ContractAuditService $auditService,
        private ContractWithdrawalConfirmationDispatcher $confirmationDispatcher,
        private WithdrawalPeriodService $periodService,
    ) {}

    public function index(Request $request): JsonResponse
    {
        if ($denied = $this->denied($request)) {
            return $denied;
        }

        $query = ContractWithdrawalRequest::query()->with($this->summaryRelations());

        $user = $request->user('api');
        if (! $this->isCrossBrand($user)) {
            $query->where('brand', $this->brandValue($user));
        }

        $status = $request->query('status');
        if (is_string($status) && in_array($status, $this->statuses(), true)) {
            $query->where('status', $status);
        }

        $page = $query
            ->orderByDesc('received_at')
            ->orderByDesc('id')
            ->paginate(50)
            ->through(fn (ContractWithdrawalRequest $row): array => $this->serialize($row, includeStatement: false));

        return response()->json($page);
    }

    public function show(Request $request, string $id): JsonResponse
    {
        if ($denied = $this->denied($request)) {
            return $denied;
        }

        $row = ContractWithdrawalRequest::query()->with($this->summaryRelations())->findOrFail($id);

        if ($this->isBrandMismatch($request->user('api'), $row)) {
            return response()->json(['error' => 'Forbidden (Brand Isolation)'], 403);
        }

        return response()->json($this->serialize($row));
    }

    public function update(Request $request, string $id): JsonResponse
    {
        if ($denied = $this->denied($request)) {
            return $denied;
        }

        $row = ContractWithdrawalRequest::query()->with($this->summaryRelations())->findOrFail($id);

        if ($this->isBrandMismatch($request->user('api'), $row)) {
            return response()->json(['error' => 'Forbidden (Brand Isolation)'], 403);
        }

        $validated = $request->validate([
            'status' => 'required|in:received,in_review,settled',
            'internal_note' => 'nullable|string|max:2000',
        ]);

        $updated = DB::transaction(function () use ($request, $row, $validated): ContractWithdrawalRequest {
            $locked = ContractWithdrawalRequest::query()
                ->whereKey($row->getKey())
                ->lockForUpdate()
                ->firstOrFail();

            $oldStatus = $locked->status;
            $locked->status = $validated['status'];

            if ($locked->status === ContractWithdrawalRequest::STATUS_SETTLED) {
                if ($locked->settled_at === null) {
                    $locked->settled_at = now();
                }
            } else {
                $locked->settled_at = null;
            }

            if (array_key_exists('internal_note', $validated)) {
                $locked->internal_note = $validated['internal_note'];
            }

            $locked->save();

            $this->auditService->log(
                $locked->contract_id,
                $locked->contract_signer_id,
                'withdrawal_processed',
                $request,
                [
                    'withdrawal_request_id' => $locked->getKey(),
                    'event' => 'status',
                    'actor_id' => $request->user('api')?->getKey(),
                    'old_status' => $oldStatus,
                    'new_status' => $locked->status,
                    'internal_note' => $locked->internal_note,
                ],
            );

            return $locked;
        });

        $updated->setRelation('contract', $row->getRelation('contract'));
        $updated->setRelation('signer', $row->getRelation('signer'));

        return response()->json($this->serialize($updated));
    }

    public function refund(Request $request, string $id): JsonResponse
    {
        if ($denied = $this->denied($request)) {
            return $denied;
        }

        $row = ContractWithdrawalRequest::query()->with($this->summaryRelations())->findOrFail($id);

        if ($this->isBrandMismatch($request->user('api'), $row)) {
            return response()->json(['error' => 'Forbidden (Brand Isolation)'], 403);
        }

        // Integer cents only — never a float or a formatted euro string.
        $validated = $request->validate([
            'amount_cents' => 'required|integer|min:0',
            'refunded_at' => 'required|date',
            'internal_note' => 'nullable|string|max:2000',
        ]);

        $updated = DB::transaction(function () use ($request, $row, $validated): ContractWithdrawalRequest {
            $locked = ContractWithdrawalRequest::query()
                ->whereKey($row->getKey())
                ->lockForUpdate()
                ->firstOrFail();

            $locked->refund_amount_cents = (int) $validated['amount_cents'];
            $locked->refunded_at = Carbon::parse($validated['refunded_at']);

            if (array_key_exists('internal_note', $validated)) {
                $locked->internal_note = $validated['internal_note'];
            }

            $locked->save();

            $this->auditService->log(
                $locked->contract_id,
                $locked->contract_signer_id,
                'withdrawal_processed',
                $request,
                [
                    'withdrawal_request_id' => $locked->getKey(),
                    'event' => 'refund',
                    'actor_id' => $request->user('api')?->getKey(),
                    'amount_cents' => $locked->refund_amount_cents,
                    'refunded_at' => $locked->refunded_at->toIso8601String(),
                ],
            );

            return $locked;
        });

        $updated->setRelation('contract', $row->getRelation('contract'));
        $updated->setRelation('signer', $row->getRelation('signer'));

        return response()->json($this->serialize($updated));
    }

    public function resendConfirmation(Request $request, string $id): JsonResponse
    {
        if ($denied = $this->denied($request)) {
            return $denied;
        }

        $row = ContractWithdrawalRequest::query()->findOrFail($id);

        if ($this->isBrandMismatch($request->user('api'), $row)) {
            return response()->json(['error' => 'Forbidden (Brand Isolation)'], 403);
        }

        if (! $this->confirmationDispatcher->queue($row, force: true)) {
            return response()->json([
                'error' => 'Die Bestätigung wurde bereits versendet oder wird gerade zugestellt. Bitte versuche es später erneut.',
            ], 409);
        }

        $this->auditService->log(
            $row->contract_id,
            $row->contract_signer_id,
            'withdrawal_processed',
            $request,
            [
                'withdrawal_request_id' => $row->getKey(),
                'event' => 'resend_confirmation',
                'actor_id' => $request->user('api')?->getKey(),
            ],
        );

        return response()->json(['success' => true]);
    }

    /**
     * The list/detail read model only needs the contract reference and the
     * signer's delivery window. Selecting just those columns keeps the
     * longText contract bodies (terms, frozen instructions) out of every page.
     *
     * @return array<int|string, mixed>
     */
    private function summaryRelations(): array
    {
        return [
            'contract:id,contract_number,legal_classification,is_consumer_contract',
            'signer:id,signed_at,withdrawal_instruction_delivered_at',
        ];
    }

    /**
     * @return array<string, mixed>
     */
    private function serialize(ContractWithdrawalRequest $row, bool $includeStatement = true): array
    {
        $contract = $row->contract;
        $signer = $row->signer;
        $window = ($contract !== null && $signer !== null)
            ? $this->periodService->window($contract, $signer)
            : null;

        $data = [
            'id' => $row->getKey(),
            'contract_id' => $row->contract_id,
            'contract_signer_id' => $row->contract_signer_id,
            'contract_number' => $contract?->contract_number,
            'contract_reference' => $row->contract_reference,
            'consumer_name' => $row->consumer_name,
            'consumer_email' => $row->consumer_email,
            'received_at' => $row->received_at?->toIso8601String(),
            'status' => $row->status,
            'ends_at_label' => $window === null ? null : $window['ends_at']->format('d.m.Y'),
            'channel' => $row->channel,
            'internal_note' => $row->internal_note,
            'confirmation_sent_at' => $row->confirmation_sent_at?->toIso8601String(),
            'confirmation_attempts' => (int) $row->confirmation_attempts,
            'refund_amount_cents' => $row->refund_amount_cents,
            'refunded_at' => $row->refunded_at?->toIso8601String(),
            'settled_at' => $row->settled_at?->toIso8601String(),
            'created_at' => $row->created_at?->toIso8601String(),
            'updated_at' => $row->updated_at?->toIso8601String(),
        ];

        if ($includeStatement) {
            $data['statement_text'] = $row->statement_text;
        }

        return $data;
    }

    /**
     * @return list<string>
     */
    private function statuses(): array
    {
        return [
            ContractWithdrawalRequest::STATUS_RECEIVED,
            ContractWithdrawalRequest::STATUS_IN_REVIEW,
            ContractWithdrawalRequest::STATUS_SETTLED,
        ];
    }

    private function denied(Request $request): ?JsonResponse
    {
        $user = $request->user('api');

        if ($user === null) {
            return response()->json(['error' => 'Unauthenticated'], 401);
        }

        if (! $this->authorizationService->isSuperAdmin($user)) {
            return response()->json(['error' => 'Zutritt verweigert. Keine ausreichenden Berechtigungen.'], 403);
        }

        return null;
    }
}
