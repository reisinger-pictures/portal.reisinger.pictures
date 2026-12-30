<?php

declare(strict_types=1);

namespace App\Services\Contract;

use App\Models\Contract;
use App\Models\ContractSigner;
use Illuminate\Database\Eloquent\Collection;

/**
 * Canonical contract-party block data. Live values come only from signer rows;
 * a closed contract uses its frozen `parties_snapshot`.
 */
final class ContractPartiesService
{
    /** @var list<string> */
    private const CUSTOMER_FIELDS = ['company', 'street', 'zip', 'city', 'country', 'uid'];

    /**
     * Return the frozen snapshot when present on a non-editable contract,
     * otherwise the current signer fields. The optional signer set is used only
     * for recipient-scoped PDFs.
     *
     * @param  Collection<int, ContractSigner>|null  $signers
     * @return list<array{signer_id: string, kind: string, name: string, company?: string, street?: string, zip?: string, city?: string, country?: string, uid?: string}>
     */
    public function forRendering(Contract $contract, ?Collection $signers = null): array
    {
        $snapshot = $contract->parties_snapshot;
        // Already-reactivated contracts may retain an old snapshot from before
        // the reopen path cleared it. Never use that snapshot for live views.
        $parties = ! in_array($contract->status, ['draft', 'active'], true) && is_array($snapshot)
            ? array_values(array_filter($snapshot, 'is_array'))
            : $this->live($contract, $signers);

        if ($signers === null) {
            return $parties;
        }

        $allowedIds = $signers->map(static fn (ContractSigner $signer): string => (string) $signer->getKey())
            ->flip();

        return array_values(array_filter(
            $parties,
            static fn (array $party): bool => isset($allowedIds[(string) ($party['signer_id'] ?? '')]),
        ));
    }

    /**
     * Payload-safe display data; internal signer IDs are not exposed.
     *
     * @return list<array{kind: string, name: string, company?: string, street?: string, zip?: string, city?: string, country?: string, uid?: string}>
     */
    public function forPayload(Contract $contract): array
    {
        return array_map(static function (array $party): array {
            unset($party['signer_id']);

            return $party;
        }, $this->forRendering($contract));
    }

    /**
     * Current parties, ordered with photographers first and customers in
     * signer creation order (created_at, then id). No CRM lookup occurs here.
     *
     * @param  Collection<int, ContractSigner>|null  $signers
     * @return list<array{signer_id: string, kind: string, name: string, company?: string, street?: string, zip?: string, city?: string, country?: string, uid?: string}>
     */
    public function live(Contract $contract, ?Collection $signers = null): array
    {
        $signers ??= $contract->signers()
            ->orderBy('created_at')
            ->orderBy('id')
            ->get();

        $ordered = $signers
            ->sortBy(static fn (ContractSigner $signer): string => ($signer->created_at?->format('Y-m-d H:i:s.u') ?? '')
                .'|'.$signer->getKey())
            ->values();
        $photographers = $ordered->filter(
            static fn (ContractSigner $signer): bool => $signer->partyKind() === ContractSigner::PARTY_PHOTOGRAPHER,
        );
        $customers = $ordered->filter(
            static fn (ContractSigner $signer): bool => $signer->partyKind() === ContractSigner::PARTY_CUSTOMER,
        );
        $parties = [];

        foreach ($photographers->concat($customers) as $signer) {
            $party = [
                'signer_id' => (string) $signer->getKey(),
                'kind' => $signer->partyKind(),
                'name' => (string) $signer->name,
            ];

            if ($signer->partyKind() === ContractSigner::PARTY_CUSTOMER) {
                foreach (self::CUSTOMER_FIELDS as $field) {
                    $value = $signer->getAttribute($field);
                    if (is_string($value) && trim($value) !== '') {
                        $party[$field] = $value;
                    }
                }
            }

            $parties[] = $party;
        }

        return $parties;
    }
}
