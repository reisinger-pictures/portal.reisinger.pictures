<?php

namespace App\Console\Commands;

use App\Models\Contract;
use App\Models\User;
use App\Services\Contract\ContractPartyService;
use Illuminate\Console\Command;
use Illuminate\Support\Str;

/**
 * One-off, idempotent backfill of the studio party on existing contracts.
 *
 * Contracts created before the implicit creator signer have no photographer
 * party. This command adds one explicitly chosen user as that party, without
 * guessing from contract data. It never sends mail and never prints the
 * personal signing link (the link is a credential; read it from the management
 * UI or the `contract.signer.link` MCP tool).
 */
class ContractBackfillCreatorSigner extends Command
{
    protected $signature = 'contracts:backfill-creator-signer
        {contract : Contract UUID or contract number}
        {email : E-mail address of an existing account}
        {--dry-run : Only print what would change}';

    protected $description = 'Adds the studio party (photographer signer) to an existing contract, idempotently';

    public function handle(ContractPartyService $parties): int
    {
        $reference = trim((string) $this->argument('contract'));
        $email = trim((string) $this->argument('email'));
        $dryRun = (bool) $this->option('dry-run');

        // On PostgreSQL a non-UUID string in the uuid primary-key comparison
        // is a database error, so a contract number must never reach `id`.
        $query = Contract::query();
        if (Str::isUuid($reference)) {
            $query->where('id', $reference);
        } else {
            $query->where('contract_number', $reference);
        }

        $contracts = $query->get();

        if ($contracts->count() > 1) {
            $this->error('That contract number exists in more than one brand; pass the contract UUID instead.');

            return self::FAILURE;
        }

        $contract = $contracts->first();

        if (! $contract instanceof Contract) {
            $this->error('No contract for that id or contract number.');

            return self::FAILURE;
        }

        if ($contract->type !== 'contract') {
            $this->error('Templates cannot carry signers; the scope exists per instance.');

            return self::FAILURE;
        }

        $user = User::query()->matchingEmail($email)->first();
        if (! $user instanceof User) {
            $this->error('No existing account for that e-mail address.');

            return self::FAILURE;
        }

        $existing = $parties->findExistingSigner($contract, (string) $user->email);
        if ($existing !== null) {
            $this->info("Already a party of this contract (signer {$existing->getKey()}, status {$existing->status}). Nothing to do.");

            return self::SUCCESS;
        }

        $rejection = $parties->signerAddRejection($contract);
        if ($rejection !== null) {
            $this->error($rejection['error']);

            return self::FAILURE;
        }

        $plan = $parties->studioRolePlan($contract);
        $this->line(sprintf(
            'Contract %s (%s, %s): add %s <%s> as signer with role "%s"%s.',
            $contract->contract_number ?? $contract->getKey(),
            $contract->status,
            $contract->brand->value,
            (string) $user->name,
            (string) $user->email,
            $plan['role'],
            $plan['changes_roles'] ? ' and append that role to available_roles' : '',
        ));

        if ($dryRun) {
            $this->info('Dry run: nothing written.');

            return self::SUCCESS;
        }

        $result = $parties->addStudioSigner($contract, $user);

        if (($result['status'] ?? 500) !== 201) {
            $this->error($result['error'] ?? 'The signer could not be created.');

            return self::FAILURE;
        }

        $this->info("Signer {$result['signer']->getKey()} created. Read the personal link in the management UI or via contract.signer.link.");

        return self::SUCCESS;
    }
}
