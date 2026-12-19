<?php

namespace App\Console\Commands;

use App\Enums\UserRole;
use App\Models\Role;
use App\Models\User;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\Log;

/**
 * Explicit, audited grant of the local `super_admin` role (issue #479, option b).
 *
 * Super-Admin is a local DB role: no IdP group or claim can create it
 * (D-78). This command only promotes an *existing* account, is
 * idempotent, and leaves a log line behind. It is the deliberate counterpart
 * to the automatic bootstrap in `admin:update`, not a replacement for it:
 * there is no break-glass password login under SSO (owner decision
 * 2026-12-18), so an IdP outage is a server-side recovery, not a login.
 */
class GrantSuperAdmin extends Command
{
    protected $signature = 'admin:grant-super-admin {email : E-mail address of an existing account}';

    protected $description = 'Grants the local super_admin role to an existing account (audited, idempotent)';

    public function handle(): int
    {
        $email = (string) $this->argument('email');
        if (trim($email) === '') {
            $this->error('An e-mail address is required.');

            return self::FAILURE;
        }

        $user = User::query()->matchingEmail($email)->first();
        if (! $user instanceof User) {
            // Deliberately no auto-creation: a typo must not mint an account,
            // and the role is only ever attached to an account someone made.
            $this->error('No existing account for that e-mail address.');

            return self::FAILURE;
        }

        $role = Role::query()->where('name', UserRole::SUPER_ADMIN->value)->first();
        if (! $role instanceof Role) {
            $this->error('The super_admin role is missing from the roles table.');

            return self::FAILURE;
        }

        $alreadyGranted = $user->roles()->whereKey($role->getKey())->exists();
        if (! $alreadyGranted) {
            $user->roles()->attach($role->getKey());
        }

        $user->load('roles');

        Log::info('admin.super_admin_granted', [
            'email_hash' => hash('sha256', $user->email),
            'user_id' => $user->getKey(),
            'changed' => ! $alreadyGranted,
            'source' => 'cli',
        ]);

        $this->info($alreadyGranted
            ? 'Account already has the super_admin role.'
            : 'super_admin role granted.');

        return self::SUCCESS;
    }
}
