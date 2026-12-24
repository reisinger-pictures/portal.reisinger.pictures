<?php

namespace App\Services;

use App\Exceptions\ContractBillingRecipientException;
use App\Exceptions\ContractCloseConflictException;
use App\Models\Contract;
use App\Models\ContractSigner;
use App\Models\Customer;
use App\Models\InvoiceSequence;
use App\Models\InvoiceSnapshot;
use App\Models\Order;
use App\Models\User;
use App\Services\Ea\EaInvoiceTakeoverData;
use App\Services\Ea\EaInvoiceTakeoverService;
use App\Support\BrandRegistry;
use App\Support\EmailNormalizer;
use Illuminate\Contracts\Cache\LockTimeoutException;
use Illuminate\Database\DeadlockException;
use Illuminate\Http\Exceptions\HttpResponseException;
use Illuminate\Support\Facades\DB;
use Throwable;

class ContractCloseService
{
    /**
     * The documented billing fields. `billing_details` is merged into the
     * invoice snapshot JSON, which also carries reserved operational keys
     * (org attribution, mail dispatch claims, payout revenue); anything
     * outside this list is never a recipient field and is dropped.
     *
     * @var list<string>
     */
    private const BILLING_FIELDS = [
        'name', 'company', 'street', 'zip', 'city', 'country', 'email', 'uid', 'birthdate',
    ];

    public const RESULT_CLOSED = 'closed';

    public const RESULT_ALREADY_CLOSED = 'already_closed';

    public const RESULT_NOT_ACTIVE = 'not_active';

    public const RESULT_WITHDRAWN = 'withdrawn';

    public const RESULT_CONFLICT = 'conflict';

    public function __construct(
        private ContractPricingService $contractPricingService,
        private ContractClosedMailDispatcher $closedMailDispatcher,
    ) {}

    /**
     * Return the canonical snapshot used by the public response, PDF, and
     * invoice serializer. Legacy mixed placement is normalized for reads.
     *
     * @return array{items: list<array<string, mixed>>, discounts: list<array<string, mixed>>, lines: list<array<string, mixed>>}
     */
    public function normalizedSnapshot(Contract $contract): array
    {
        return $this->contractPricingService->normalizeSnapshot(
            $contract->items,
            $contract->discounts,
        );
    }

    /**
     * Calculate the authoritative contract total in integer cents.
     */
    public function calculateTotal(Contract $contract): int
    {
        $snapshot = $this->normalizedSnapshot($contract);

        return $this->contractPricingService->preflightSnapshot($snapshot)['total'];
    }

    /**
     * Close a contract and perform all accounting/mail side effects in one
     * transaction. The contract row is the durable close claim: only the
     * active -> closed conditional transition may create the order, invoice,
     * or transactional queue rows for closure mail. `invoiced_at` is the
     * per-contract idempotency marker across reopen cycles: a priced contract
     * creates its one invoice only when that marker is still null. A failed
     * recipient enqueue rolls the whole transition back; a retry can safely
     * perform it again.
     *
     * @return array{status: 'closed'|'already_closed'|'not_active'|'withdrawn'|'conflict', contract: Contract}
     */
    public function close(Contract $contract): array
    {
        try {
            return DB::transaction(function () use ($contract): array {
                $lockedContract = Contract::query()
                    ->whereKey($contract->getKey())
                    ->lockForUpdate()
                    ->firstOrFail();

                if ($lockedContract->status === 'closed') {
                    $lockedContract->load('signers');

                    return [
                        'status' => self::RESULT_ALREADY_CLOSED,
                        'contract' => $lockedContract,
                    ];
                }

                if ($lockedContract->status !== 'active') {
                    $lockedContract->load('signers');

                    return [
                        'status' => self::RESULT_NOT_ACTIVE,
                        'contract' => $lockedContract,
                    ];
                }

                // A withdrawal ends the contract as a whole (#476, option 2).
                // Closing it would claim full performance and could create an
                // invoice after the consumer already withdrew.
                if ($lockedContract->isWithdrawn()) {
                    $lockedContract->load('signers');

                    return [
                        'status' => self::RESULT_WITHDRAWN,
                        'contract' => $lockedContract,
                    ];
                }

                // Preflight the locked snapshot before changing lifecycle state.
                // Any pricing failure therefore leaves the contract active and
                // creates no accounting or mail side effect.
                $snapshot = $this->normalizedSnapshot($lockedContract);
                $processed = $this->contractPricingService->preflightSnapshot($snapshot);
                $totalGross = $processed['total'];

                // #510: the invoice recipient is a customer party, never the
                // photographer. Legacy contracts may still bill from their
                // snapshot; a contract with neither is refused here, before
                // any order, invoice, mail or billing write.
                $billingDetails = $this->resolveBillingDetails($lockedContract);

                // invoiced_at is the durable per-contract marker across reopen
                // cycles: at most one order/invoice may ever be created, even
                // when the same contract is closed more than once. The marker
                // is set in the same conditional UPDATE as the lifecycle claim.
                $createInvoice = $totalGross > 0 && $lockedContract->invoiced_at === null;
                $closedAt = now();
                $closeUpdate = [
                    'status' => 'closed',
                    'updated_at' => $closedAt,
                ];
                if ($createInvoice) {
                    $closeUpdate['invoiced_at'] = $closedAt;
                }

                $affected = Contract::query()
                    ->whereKey($lockedContract->getKey())
                    ->where('status', 'active')
                    ->update($closeUpdate);

                if ($affected !== 1) {
                    $current = Contract::query()
                        ->whereKey($lockedContract->getKey())
                        ->first();

                    if ($current?->status === 'closed') {
                        $current->load('signers');

                        return [
                            'status' => self::RESULT_ALREADY_CLOSED,
                            'contract' => $current,
                        ];
                    }

                    $current?->load('signers');

                    return [
                        'status' => self::RESULT_CONFLICT,
                        'contract' => $current ?? $lockedContract,
                    ];
                }

                // The conditional update is the lifecycle claim. Keep the
                // in-memory model aligned for the queued mailable and response.
                $lockedContract->status = 'closed';
                $lockedContract->updated_at = $closedAt;
                if ($createInvoice) {
                    $lockedContract->invoiced_at = $closedAt;
                }

                // #510: `billing_details` remains the legacy/invoice snapshot.
                // New contracts write the derived recipient at close so invoice
                // and PDF stay stable; an existing snapshot is never overwritten.
                if ($this->isEmptyBillingDetails($lockedContract->billing_details)) {
                    $lockedContract->billing_details = $billingDetails;
                    $lockedContract->save();
                }

                // The documented auto-invoicing trigger is `total_gross > 0`
                // alone. A priced contract must never close without a
                // receivable, so the billing-recipient preconditions are not
                // allowed to silently skip the accounting rows: a missing
                // recipient yields an order/invoice without a customer e-mail
                // rather than no order at all.
                if ($createInvoice) {
                    $this->createInvoice($lockedContract, $billingDetails, $processed, $totalGross);
                }

                $this->queueClosedMail($lockedContract, $billingDetails);
                $lockedContract->load('signers');

                return [
                    'status' => self::RESULT_CLOSED,
                    'contract' => $lockedContract,
                ];
            }, 3);
        } catch (HttpResponseException $exception) {
            // InvoiceSequence uses a 503 HttpResponseException for a lock
            // conflict. Expose the same generic, retryable contract response
            // instead of leaking an accounting implementation detail.
            if ($exception->getResponse()->getStatusCode() >= 500) {
                throw new ContractCloseConflictException;
            }

            throw $exception;
        } catch (Throwable $exception) {
            if ($this->isRetryableDatabaseConflict($exception)) {
                throw new ContractCloseConflictException;
            }

            throw $exception;
        }
    }

    /**
     * @param  array<string, mixed>  $billingDetails
     * @param  array<string, mixed>  $processed
     */
    private function createInvoice(
        Contract $contract,
        array $billingDetails,
        array $processed,
        int $totalGross,
    ): void {
        $brand = $contract->brand ?? BrandRegistry::currentOrDefault();
        $userId = $this->resolveBillingUserId(
            $billingDetails['email'] ?? null,
            $contract->brand ?? BrandRegistry::currentIdOrNull(),
            $contract,
        );

        $order = Order::create([
            'user_id' => $userId,
            'status' => 'invoice_created',
            'total_amount' => $totalGross,
            'is_quote_request' => false,
            'brand' => $brand,
        ]);

        $invoiceNumber = InvoiceSequence::getNextInvoiceNumber('P-');

        $snapshot = InvoiceSnapshot::create([
            'invoice_number' => $invoiceNumber,
            'order_id' => $order->id,
            'brand' => $brand,
            'customer_details' => array_merge(
                $billingDetails,
                [
                    // The existing JSON snapshot carries the contract identity;
                    // no new order/invoice column or migration is required.
                    InvoiceSnapshot::CONTRACT_ID_KEY => (string) $contract->getKey(),
                    // Invoices consume one ordered line array. Keep the
                    // separate key as well for consumers that need to
                    // inspect the canonical contract partition.
                    'items' => $processed['items'],
                    'discounts' => array_values(array_filter(
                        $processed['items'],
                        static fn (array $line): bool => $line['type'] !== ContractPricingService::ITEM_TYPE,
                    )),
                    'terms' => $contract->terms_html ?? '',
                ],
            ),
            'total_net' => $totalGross,
            'total_gross' => $totalGross,
            'tax_rate' => null,
        ]);

        // A priced contract close is an automatic invoice send. The takeover
        // shares the close transaction and the invoice-number key, so a retry
        // of an already-closed contract cannot create a second booking.
        app(EaInvoiceTakeoverService::class)->takeover(
            EaInvoiceTakeoverData::fromInvoiceSnapshot($snapshot, EaInvoiceTakeoverData::SOURCE_CONTRACT_INVOICE)
        );
    }

    /**
     * @param  array<string, mixed>  $billingDetails
     */
    private function queueClosedMail(Contract $contract, array $billingDetails): void
    {
        $signers = $contract->signers()->get(['email', 'delivery']);
        // Link-only parties never receive the final PDF by mail, even when a
        // CRM address is stored. Their personal link remains the credential
        // for downloading the recipient-scoped PDF in the portal.
        $recipients = $signers
            ->filter(fn (ContractSigner $signer): bool => $signer->shouldReceiveMail())
            ->pluck('email')
            ->unique()
            ->all();

        $linkOnlyEmails = $signers
            ->filter(fn (ContractSigner $signer): bool => $signer->hasEmailAddress() && ! $signer->shouldReceiveMail())
            ->map(fn (ContractSigner $signer): string => mb_strtolower(trim((string) $signer->email)))
            ->all();

        // The billing e-mail is normally the customer signer's address. Never
        // route around a link-only party's delivery choice via that field; an
        // independent accounting address outside the signer set is unaffected.
        if (! empty($billingDetails['email'])
            && ! in_array(mb_strtolower(trim((string) $billingDetails['email'])), $linkOnlyEmails, true)) {
            $recipients[] = $billingDetails['email'];
        }

        $recipients = array_values(array_unique(array_filter($recipients)));

        // The production database queue writes rows before commit so a process
        // crash cannot lose the only dispatch callback after closure/accounting
        // has committed. Its after_commit=false setting keeps each insert in
        // this transaction; partial recipient failure rolls all inserts and the
        // close/accounting transition back together. Local sync mail is deferred
        // until commit by the dispatcher.
        $this->closedMailDispatcher->queueRecipients($contract, $recipients);
    }

    private function isRetryableDatabaseConflict(Throwable $exception): bool
    {
        $message = strtolower($exception->getMessage());

        return $exception instanceof LockTimeoutException
            || $exception instanceof DeadlockException
            || str_contains($message, 'deadlock')
            || str_contains($message, 'lock wait timeout')
            || str_contains($message, 'database is locked')
            || str_contains($message, 'database table is locked')
            || str_contains($message, 'try restarting transaction');
    }

    /**
     * The recipient used for the invoice and the close mail (#510).
     *
     * A customer party always wins; its name/e-mail come from the signer and
     * the address from the linked CRM customer. A legacy contract without a
     * customer party stays billable from its snapshot, unless that snapshot
     * addresses the photographer. Everything else is refused before any write.
     *
     * @return array<string, mixed>
     */
    private function resolveBillingDetails(Contract $contract): array
    {
        $legacy = $this->sanitizeBillingDetails(
            is_array($contract->billing_details) ? $contract->billing_details : [],
        );
        $recipient = $contract->billingRecipientSigner();

        if ($recipient === null) {
            if ($this->isEmptyBillingDetails($legacy) || $this->legacyBillingAddressesPhotographer($contract, $legacy)) {
                throw new ContractBillingRecipientException;
            }

            return $legacy;
        }

        $details = $this->sanitizeBillingDetails($this->deriveBillingDetails($contract, $recipient, $legacy));

        // A customer party without any recipient identity (no name, no
        // e-mail) would produce an anonymous invoice. Fail closed instead.
        if (! isset($details['name']) && ! isset($details['email'])) {
            throw new ContractBillingRecipientException;
        }

        return $details;
    }

    /**
     * Derive the invoice identity from the chosen customer party. The legacy
     * address is only reused when it belongs to the same e-mail; a snapshot of
     * another person must never be merged into this recipient.
     *
     * @param  array<string, mixed>  $legacy
     * @return array<string, mixed>
     */
    private function deriveBillingDetails(Contract $contract, ContractSigner $recipient, array $legacy): array
    {
        $customer = $this->linkedCustomerOfBrand($contract, $recipient);
        $legacyEmail = $this->normalizedEmail($legacy['email'] ?? null);
        $recipientEmail = $this->normalizedEmail($recipient->getAttribute('email'));
        $sameRecipientLegacy = $legacyEmail !== null && $recipientEmail !== null && $legacyEmail === $recipientEmail;

        $details = [];
        $name = trim((string) $recipient->name);
        if ($name !== '') {
            $details['name'] = $name;
        }
        if ($recipientEmail !== null) {
            $details['email'] = trim((string) $recipient->email);
        }

        foreach (['company', 'street', 'zip', 'city', 'country', 'uid'] as $field) {
            $value = $customer?->getAttribute($field);
            if (($value === null || $value === '') && $sameRecipientLegacy) {
                $value = $legacy[$field] ?? null;
            }
            if ($value !== null && $value !== '') {
                $details[$field] = $value;
            }
        }

        // The birthdate is personal display data of the same recipient only.
        if ($sameRecipientLegacy && ! empty($legacy['birthdate'])) {
            $details['birthdate'] = $legacy['birthdate'];
        }

        return $details;
    }

    /**
     * The CRM customer behind a party, but only when it belongs to the same
     * brand as the contract (defence in depth against a stale/foreign link).
     */
    private function linkedCustomerOfBrand(Contract $contract, ContractSigner $recipient): ?Customer
    {
        $customer = $recipient->customer;
        if (! $customer instanceof Customer) {
            return null;
        }

        $contractBrand = BrandRegistry::normalizeId($contract->brand) ?? BrandRegistry::currentIdOrNull();

        return $contractBrand !== null && BrandRegistry::normalizeId($customer->brand) === $contractBrand
            ? $customer
            : null;
    }

    /**
     * Whether a legacy snapshot identifies the photographer as recipient.
     * An e-mail is the stronger identity: when present it decides alone, so a
     * shared name cannot block billing. Without an address the name decides.
     *
     * @param  array<string, mixed>  $billingDetails
     */
    private function legacyBillingAddressesPhotographer(Contract $contract, array $billingDetails): bool
    {
        // A blank address is absent, not a present-but-empty identity: without
        // this the name rule below would never run for `{name: ..., email: ''}`.
        $billingEmail = $this->normalizedEmail($billingDetails['email'] ?? null);
        $billingName = is_string($billingDetails['name'] ?? null)
            ? mb_strtolower(trim($billingDetails['name']), 'UTF-8')
            : null;

        $photographers = $contract->signers()->get()->filter(
            static fn (ContractSigner $signer): bool => $signer->partyKind() === ContractSigner::PARTY_PHOTOGRAPHER,
        );

        foreach ($photographers as $photographer) {
            if ($billingEmail !== null) {
                if ($photographer->hasEmailAddress()
                    && EmailNormalizer::normalize((string) $photographer->email) === $billingEmail) {
                    return true;
                }

                continue;
            }

            if ($billingName !== null
                && $billingName !== ''
                && $billingName === mb_strtolower(trim((string) $photographer->name), 'UTF-8')) {
                return true;
            }
        }

        return false;
    }

    /**
     * Null, an empty array and an all-empty editor object are the same: no
     * recipient data has ever been entered.
     */
    private function isEmptyBillingDetails(mixed $value): bool
    {
        if (is_string($value)) {
            $value = json_decode($value, true);
        }

        if (! is_array($value)) {
            return true;
        }

        foreach ($value as $entry) {
            if ($entry !== null && $entry !== '') {
                return false;
            }
        }

        return true;
    }

    /**
     * Resolve the portal account that owns the invoice order.
     *
     * Known limitation: a contract carries no reliable creator account id.
     * Only the address of a party that derives as photographer can be
     * excluded; a legacy creator row without a studio role derives as a
     * customer, and a photographer party without an address cannot be
     * matched, so such an account may still be resolved here. Ordinary users
     * are never excluded just because they hold a photographer role in some
     * other contract.
     */
    private function resolveBillingUserId(mixed $email, mixed $brand, Contract $contract): ?string
    {
        $email = is_string($email) ? trim($email) : '';
        $brandId = BrandRegistry::normalizeId($brand);

        if ($email === '' || $brandId === null) {
            return null;
        }

        $normalizedEmail = EmailNormalizer::normalize($email);

        // #510 hardening: the photographer is never the invoice recipient, so
        // their account is never resolved as the order owner either.
        $photographerEmails = $contract->signers()->get()
            ->filter(static fn (ContractSigner $signer): bool => $signer->partyKind() === ContractSigner::PARTY_PHOTOGRAPHER
                && $signer->hasEmailAddress())
            ->map(static fn (ContractSigner $signer): string => EmailNormalizer::normalize((string) $signer->email));

        if ($photographerEmails->contains($normalizedEmail)) {
            return null;
        }

        return User::query()
            ->matchingEmail($email)
            ->where('brand', $brandId)
            ->value('id');
    }

    /**
     * Trimmed, lower-cased address or null when the value is missing or blank.
     * A blank string is the same as no address for identity decisions.
     */
    private function normalizedEmail(mixed $value): ?string
    {
        if (! is_string($value)) {
            return null;
        }

        $email = EmailNormalizer::normalize($value);

        return $email !== '' ? $email : null;
    }

    /**
     * Keep only the documented billing fields as non-empty strings.
     *
     * @param  array<string, mixed>  $details
     * @return array<string, mixed>
     */
    private function sanitizeBillingDetails(array $details): array
    {
        $clean = [];

        foreach (self::BILLING_FIELDS as $field) {
            $value = $details[$field] ?? null;
            if (is_int($value) || is_float($value)) {
                $value = (string) $value;
            }
            if (! is_string($value)) {
                continue;
            }

            $value = trim($value);
            if ($value !== '') {
                $clean[$field] = $value;
            }
        }

        return $clean;
    }
}
