<?php

namespace App\Console\Commands;

use App\Models\ExternalIdentity;
use App\Models\User;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\Log;

/**
 * Server-side recovery from an IdP outage (issue #479).
 *
 * SSO is the only interactive web login, so an admin locked out by a broken or
 * unreachable IdP is recovered on the server, never through a break-glass
 * password (owner decision 2026-12-18). The documented path used to be raw
 * Tinker/SQL; this command makes it explicit, printable and audited:
 *
 * - It only touches `external_identities` (the SSO link), never the user, the
 *   roles or a session. `super_admin` stays a local role.
 * - Afterwards the person can re-run the SSO login and link again from an
 *   already authenticated browser session (magic link), or an admin links the
 *   new identity deliberately.
 * - Idempotent: an account without a link is reported, not treated as error.
 */
class UnlinkOidcIdentity extends Command
{
    protected $signature = 'admin:unlink-oidc
        {email : E-mail address of an existing account}
        {--issuer= : Only remove identities of this exact issuer}
        {--force : Run without the confirmation prompt (non-interactive servers)}';

    protected $description = 'Removes SSO identity links of an existing account as an audited recovery action';

    public function handle(): int
    {
        $email = trim((string) $this->argument('email'));
        if ($email === '') {
            $this->error('An e-mail address is required.');

            return self::FAILURE;
        }

        $user = User::query()->matchingEmail($email)->first();
        if (! $user instanceof User) {
            $this->error('No existing account for that e-mail address.');

            return self::FAILURE;
        }

        $query = ExternalIdentity::query()->where('user_id', $user->getKey());
        $issuer = $this->option('issuer');
        if (is_string($issuer) && $issuer !== '') {
            $query->where('issuer', $issuer);
        }

        $identities = $query->get();
        if ($identities->isEmpty()) {
            $this->info('No matching SSO identity link on that account; nothing to do.');

            return self::SUCCESS;
        }

        $this->table(['Issuer', 'Subject (hash)', 'Linked at'], $identities->map(
            fn (ExternalIdentity $identity): array => [
                $identity->issuer,
                hash('sha256', $identity->subject),
                $identity->linked_at?->toIso8601String() ?? '-',
            ],
        )->all());

        if (! $this->option('force')
            && (! $this->input->isInteractive()
                || ! $this->confirm('Remove these SSO identity links? The account keeps its roles and sessions.'))) {
            $this->warn('Aborted. Nothing was changed.');

            return self::FAILURE;
        }

        $issuers = $identities->pluck('issuer')->unique()->values()->all();
        ExternalIdentity::query()->whereKey($identities->modelKeys())->delete();

        Log::warning('admin.oidc_identity_unlinked', [
            'email_hash' => hash('sha256', $user->email),
            'user_id' => $user->getKey(),
            'issuers' => $issuers,
            'count' => $identities->count(),
            'source' => 'cli',
        ]);

        $this->info(sprintf('%d SSO identity link(s) removed. The account and its roles stay; re-link with the next SSO login.', $identities->count()));

        return self::SUCCESS;
    }
}
