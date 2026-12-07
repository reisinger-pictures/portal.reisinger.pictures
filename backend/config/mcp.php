<?php

declare(strict_types=1);

return [
    /*
    |--------------------------------------------------------------------------
    | MCP request budgets (D-139)
    |--------------------------------------------------------------------------
    |
    | Per-token and global limits are deliberately separate: a single leaked
    | credential must not be able to flood the portal even when other tokens
    | stay quiet. Both are keyed by hashes or by the trusted host brand/IP —
    | never by the raw secret and never by a client-supplied header value.
    |
    */
    'throttle_per_token' => max(1, (int) env('MCP_THROTTLE_PER_TOKEN', 120)),
    'throttle_global' => max(1, (int) env('MCP_THROTTLE_GLOBAL', 600)),

    /*
    |--------------------------------------------------------------------------
    | Invalid-credential block (D-38 atomic counter pattern)
    |--------------------------------------------------------------------------
    |
    | Ten wrong guesses from one source IP in five minutes block that source
    | for fifteen minutes. Failed guesses never revoke or delete a token and
    | never reveal whether the presented secret existed.
    |
    */
    'brute_force_max_failures' => max(1, (int) env('MCP_BRUTE_FORCE_MAX_FAILURES', 10)),
    'brute_force_window_seconds' => max(1, (int) env('MCP_BRUTE_FORCE_WINDOW_SECONDS', 300)),
    'brute_force_block_seconds' => max(1, (int) env('MCP_BRUTE_FORCE_BLOCK_SECONDS', 900)),

    /** Default lookback for the super-admin usage report. */
    'usage_days_default' => 30,
    'usage_days_max' => 365,
];
