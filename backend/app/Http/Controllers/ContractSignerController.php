<?php

namespace App\Http\Controllers;

use App\Http\Controllers\Concerns\EnforcesBrandIsolation;
use App\Http\Requests\StoreContractSignerRequest;
use App\Mail\ContractSignerInvitationMail;
use App\Models\Contract;
use App\Models\ContractSigner;
use App\Models\Customer;
use App\Models\User;
use App\Services\Contract\ContractPartyService;
use App\Services\Mcp\McpExecutionContext;
use App\Services\Mcp\OutboundSendBlockedException;
use App\Support\BrandRegistry;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Str;

/**
 * Staff-side signer management. A signer is created from a CRM customer, from
 * the authenticated staff user, or read back as a personal link. The direct-add
 * endpoint can deliver the invitation by e-mail in the portal; inside an MCP
 * call it only records the chosen delivery channel (D-140).
 */
class ContractSignerController extends Controller
{
    use EnforcesBrandIsolation;

    public function __construct(private readonly ContractPartyService $parties) {}

    public function store(StoreContractSignerRequest $request, $id): JsonResponse
    {
        $contract = $this->brandedContract($request, $id);
        $validated = $request->validated();

        $customer = Customer::query()
            ->where('brand', BrandRegistry::normalizeId($contract->brand) ?? BrandRegistry::currentOrDefault()->value)
            ->whereKey($validated['customer_id'])
            ->firstOrFail();

        // The request address wins; the CRM address is only the prefill. An
        // explicit `delivery` wins over the default: address exists → e-mail,
        // no address → link only (the personal link is always the credential).
        $requestEmail = isset($validated['email']) ? trim((string) $validated['email']) : '';
        $email = $requestEmail !== '' ? $requestEmail : trim((string) $customer->email);
        $delivery = $validated['delivery'] ?? ($email !== '' ? ContractSigner::DELIVERY_EMAIL : ContractSigner::DELIVERY_LINK);

        if ($delivery === ContractSigner::DELIVERY_EMAIL && $email === '') {
            return response()->json([
                'error' => 'Für die E-Mail-Zustellung ist eine E-Mail-Adresse erforderlich.',
            ], 422);
        }

        // D-140: an MCP call never sends a notification. The chosen channel is
        // persisted so the human can still deliver it in the portal later.
        $isMcpCall = app(McpExecutionContext::class)->isActive();

        try {
            // Creation and the queue push share one transaction: a blocked or
            // failed enqueue rolls the signer back instead of leaving a party
            // whose promised invitation was never queued.
            $result = DB::transaction(function () use ($contract, $customer, $email, $delivery, $isMcpCall): array {
                $result = $this->parties->addSigner(
                    $contract,
                    (string) $customer->name,
                    $email,
                    delivery: $delivery,
                    customerId: (string) $customer->getKey(),
                );

                $mailSent = false;
                $createdContract = $result['contract'] ?? null;
                // A draft contract's personal link answers 410 until it is
                // opened, so an immediate invitation mail would promise a dead
                // link. The delivery choice is stored; the mail waits for the
                // active contract.
                $signer = $result['signer'] ?? null;
                if (($result['status'] ?? 500) === 201
                    && $createdContract instanceof Contract
                    && $signer instanceof ContractSigner
                    && $signer->shouldReceiveMail()
                    && ! $isMcpCall
                    && $createdContract->status === 'active') {
                    Mail::to($email)->queue(new ContractSignerInvitationMail($createdContract, $signer));
                    $mailSent = true;
                }

                return $result + ['delivery' => $delivery, 'mail_sent' => $mailSent];
            });
        } catch (OutboundSendBlockedException $exception) {
            // Defensive: the MCP branch above never reaches the queue. If a
            // future caller does, the transaction has rolled back the signer.
            return response()->json(['error' => $exception->getMessage()], 422);
        }

        return $this->respond($result);
    }

    /**
     * Add the authenticated staff user as a signer. Since #508 the role is
     * fixed: the studio party always carries "Fotograf". The self-add action
     * stores link-only delivery; automatic creator parties remain e-mail
     * delivery. No invitation is queued at add time.
     */
    public function storeSelf(Request $request, $id): JsonResponse
    {
        $contract = $this->brandedContract($request, $id);
        $user = $request->user('api');

        if (! $user instanceof User) {
            return response()->json(['error' => 'Nicht angemeldet.'], 401);
        }

        $existing = $this->parties->findExistingStudioSigner($contract, $user);
        $result = $existing === null
            ? $this->parties->addStudioSigner(
                $contract,
                $user,
                delivery: ContractSigner::DELIVERY_LINK,
            )
            : [
                'status' => 201,
                'error' => null,
                'signer' => $existing,
                'contract' => $contract,
            ];

        // A concurrent self-add may win after the pre-check. Treat that
        // duplicate as the same idempotent request, but preserve other
        // duplicate-party errors.
        if (($result['status'] ?? 500) !== 201) {
            $existing = $this->parties->findExistingStudioSigner($contract, $user);
            if ($existing !== null) {
                $result = [
                    'status' => 201,
                    'error' => null,
                    'signer' => $existing,
                    'contract' => $contract,
                ];
            }
        }

        /** @var ContractSigner|null $signer */
        $signer = $result['signer'] ?? null;

        return $this->respond($result + [
            'delivery' => $signer?->effectiveDelivery() ?? ContractSigner::DELIVERY_LINK,
            'mail_sent' => false,
        ]);
    }

    /**
     * Return the personal signing link of one signer. This is a credential
     * disclosure and therefore restricted to the super-admin management group;
     * the link is never logged or written to an audit row.
     */
    public function link(Request $request, $id, $signer_id): JsonResponse
    {
        $contract = $this->brandedContract($request, $id);

        if (! is_string($signer_id) || ! Str::isUuid($signer_id)) {
            abort(404);
        }

        $signer = ContractSigner::query()
            ->where('contract_id', $contract->getKey())
            ->whereKey($signer_id)
            ->firstOrFail();

        return response()->json([
            'success' => true,
            'signer_id' => $signer->getKey(),
            'sign_link' => $this->parties->link($contract, $signer),
        ]);
    }

    /**
     * #531: resend the personal invitation e-mail to an existing, not yet
     * signed party of an active contract. Link-only parties never receive
     * mail; their personal link is read through `link()` instead.
     */
    public function resend(Request $request, $id, $signer_id): JsonResponse
    {
        $contract = $this->brandedContract($request, $id);

        if (! is_string($signer_id) || ! Str::isUuid($signer_id)) {
            abort(404);
        }

        if (app(McpExecutionContext::class)->isActive()) {
            return response()->json(['error' => 'Der Versand von E-Mails über MCP ist nicht erlaubt.'], 422);
        }

        // The lifecycle checks and the mail queue must see the same locked
        // contract state: a concurrent close(), withdrawal or expired signing
        // period must not queue an invitation whose sign link is already 410.
        $result = DB::transaction(function () use ($request, $contract, $signer_id): array {
            $locked = Contract::query()->whereKey($contract->getKey())->lockForUpdate()->firstOrFail();

            if ($this->isBrandMismatch($request->user('api'), $locked)) {
                return ['status' => 403, 'error' => 'Forbidden (Brand Isolation)'];
            }

            if ($locked->status !== 'active') {
                return ['status' => 422, 'error' => 'Einladungen können nur für aktive Verträge versendet werden.'];
            }

            // `publicAvailabilityError()` covers whole-contract FAGG withdrawal
            // and the effective signing deadlines; the database-time check
            // catches a deadline crossed while this transaction was waiting.
            $availabilityError = $locked->publicAvailabilityError();
            if ($availabilityError !== null || ! $locked->isPubliclyAvailableAtDatabaseTime()) {
                return [
                    'status' => 422,
                    'error' => $availabilityError ?? 'Dieser Vertrag nimmt keine Unterschriften mehr an',
                ];
            }

            /** @var ContractSigner|null $signer */
            $signer = ContractSigner::query()
                ->where('contract_id', $locked->getKey())
                ->whereKey($signer_id)
                ->lockForUpdate()
                ->first();

            if ($signer === null) {
                return ['status' => 404, 'error' => 'Unterzeichner nicht gefunden.'];
            }

            if ($signer->status === 'signed') {
                return ['status' => 422, 'error' => 'Diese Partei hat bereits unterschrieben.'];
            }

            if (! $signer->shouldReceiveMail()) {
                return ['status' => 422, 'error' => 'Diese Partei erhält keine E-Mail; bitte den persönlichen Link kopieren.'];
            }

            Mail::to((string) $signer->email)->queue(new ContractSignerInvitationMail($locked, $signer));

            return ['status' => 200];
        });

        if ($result['status'] !== 200) {
            return response()->json(['error' => $result['error']], (int) $result['status']);
        }

        return response()->json(['success' => true]);
    }

    private function brandedContract(Request $request, $id): Contract
    {
        // A non-UUID id would reach the uuid column and turn into a database
        // error on PostgreSQL; the resource simply does not exist.
        if (! is_string($id) || ! Str::isUuid($id)) {
            abort(404);
        }

        $contract = Contract::findOrFail($id);

        if ($this->isBrandMismatch($request->user('api'), $contract)) {
            abort(response()->json(['error' => 'Forbidden (Brand Isolation)'], 403));
        }

        return $contract;
    }

    /**
     * @param  array{status: int, error: ?string, signer?: ContractSigner, contract?: Contract, delivery?: string, mail_sent?: bool}  $result
     */
    private function respond(array $result): JsonResponse
    {
        if (($result['status'] ?? 500) !== 201) {
            return response()->json([
                'error' => $result['error'] ?? 'Der Unterzeichner konnte nicht angelegt werden.',
            ], (int) ($result['status'] ?? 500));
        }

        /** @var ContractSigner $signer */
        $signer = $result['signer'];
        /** @var Contract $contract */
        $contract = $result['contract'];

        return response()->json([
            'success' => true,
            'signer' => [
                'id' => $signer->getKey(),
                'contract_id' => $signer->contract_id,
                'name' => $signer->name,
                'email' => $signer->email,
                'delivery' => $signer->effectiveDelivery(),
                'roles' => $signer->roles,
                'status' => $signer->status,
                'created_at' => $signer->created_at?->toIso8601String(),
            ],
            'delivery' => $result['delivery'] ?? $signer->effectiveDelivery(),
            'mail_sent' => (bool) ($result['mail_sent'] ?? false),
            'sign_link' => $this->parties->link($contract, $signer),
        ], 201);
    }
}
