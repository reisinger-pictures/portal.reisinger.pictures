<?php

return [
    'rp' => [
        'name' => 'Reisinger Pictures',
        'theme' => 'rp',
        'portal_name' => 'Reisinger Foto Portal',
        'impressum_url' => 'https://reisinger.pictures/impressum/',
        'logo_path' => '/brands/rp/android-chrome-192x192.png',
        'logo_email_path' => '/brands/rp/logo-email-64.png',
        'logo_email_path_2x' => '/brands/rp/logo-email-128.png',
        'hostnames' => [
            'portal.reisinger.pictures',
            'rp.localhost',
            'reisinger.pictures',
        ],
        'features' => [
            'coupons' => true,
            'orgs' => true,
            'volume_licensing' => false,
            // SSO/OIDC login button (issues #478/#479). On by default because
            // the owner decided SSO for customers and staff alike; the
            // deployment master switch `OIDC_ENABLED` still has to be on, so
            // nothing is offered before OIDC is configured.
            'sso_oidc' => (bool) env('SSO_OIDC_ENABLED', true),
        ],
        'is_active' => true,
        'frontend_url' => 'https://portal.reisinger.pictures',
        'from_address' => 'florian@reisinger.pictures',
        'from_name' => 'Reisinger Foto Portal',
        'accounting_email' => 'accounting@reisinger.pictures',
        'primary_color' => '#1E5631',
        'secondary_color' => '#A4B494',
    ],
];
