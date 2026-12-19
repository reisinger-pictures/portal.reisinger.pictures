<?php

return [
    // Only the identity of the bootstrap admin. There is no password: web
    // login is SSO-only and the bootstrap account is never a login credential.
    'email' => env('ADMIN_EMAIL'),
];
