<?php

namespace App\Console\Commands;

use App\Enums\UserRole;
use App\Models\Role;
use App\Models\User;
use Illuminate\Console\Command;

class AdminUpdate extends Command
{
    protected $signature = 'admin:update';

    protected $description = 'Creates or synchronizes the bootstrap admin from the configured identity';

    public function handle(): int
    {
        $email = config('admin.email');

        if (! is_string($email) || trim($email) === '') {
            $this->error('ADMIN_EMAIL must be configured.');

            return self::FAILURE;
        }

        // The bootstrap admin is an ordinary account with every role. It is
        // never given a password: web login is SSO-only, so a stored password
        // would be a dead credential that only looks like a usable login. An
        // old hash from the former password login is cleared here.
        $admin = User::query()->matchingEmail($email)->first() ?? new User(['email' => $email]);
        if (! $admin->exists) {
            $admin->name = 'Admin';
        }
        $admin->password = null;
        $admin->save();

        $roles = collect(UserRole::cases())
            ->map(static fn (UserRole $role): string => $role->value)
            ->all();
        $admin->roles()->syncWithoutDetaching(Role::whereIn('name', $roles)->pluck('id'));

        $this->info('Admin user created or roles synchronized successfully.');

        return self::SUCCESS;
    }
}
