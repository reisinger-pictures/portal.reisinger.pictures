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
    | Secret reveal budget (D-139)
    |--------------------------------------------------------------------------
    |
    | Reveals are per user AND token, keyed by ids — never by the secret or
    | the URL. The limit bounds how often one owner can re-copy one credential;
    | every reveal is additionally written to `mcp_token_reveals`.
    |
    */
    'reveal_max_attempts' => max(1, (int) env('MCP_REVEAL_MAX_ATTEMPTS', 10)),
    'reveal_decay_seconds' => max(1, (int) env('MCP_REVEAL_DECAY_SECONDS', 60)),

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

    /*
    |--------------------------------------------------------------------------
    | Manual document response cap (D-139)
    |--------------------------------------------------------------------------
    |
    | Hard ceiling for a single PDF returned by the manual invoice/offer tools.
    | A larger render becomes a tool error; no partial bytes are embedded.
    |
    */
    'document_max_bytes' => max(1, (int) env('MCP_DOCUMENT_MAX_BYTES', 2 * 1024 * 1024)),

    /*
    |--------------------------------------------------------------------------
    | Binary file transport (wave 5)
    |--------------------------------------------------------------------------
    |
    | A binary result up to `file_base64_max_bytes` is embedded as an MCP
    | resource blob. A larger result is never buffered: the tool call returns a
    | short-lived, one-time signed URL that streams the same portal route with
    | the token owner pinned. Uploads use the same mechanism in reverse.
    |
    */
    'file_base64_max_bytes' => max(1, (int) env('MCP_FILE_BASE64_MAX_BYTES', 10 * 1024 * 1024)),
    'file_upload_max_bytes' => max(1, (int) env('MCP_FILE_UPLOAD_MAX_BYTES', 50 * 1024 * 1024)),
    'file_url_ttl_seconds' => max(30, (int) env('MCP_FILE_URL_TTL_SECONDS', 600)),

    /*
    |--------------------------------------------------------------------------
    | Endpoint upload limits mirrored from the portal validations (#399/R12)
    |--------------------------------------------------------------------------
    |
    | Per-tool ceilings keyed by MCP tool name. The dispatcher fails fast
    | against these before minting a one-time upload URL or invoking the
    | handler inline, instead of transporting bytes the portal endpoint
    | would reject. Each value mirrors the portal validation named in its
    | line comment; the portal validation stays authoritative for the
    | actual bytes. Upload tools without an entry are transport-only and
    | bounded solely by `file_upload_max_bytes` above.
    |
    */
    'endpoint_upload_max_bytes' => [
        // EaEntryController import: mimes:csv,txt|max:2048
        'ea.entry.import' => 2 * 1024 * 1024,
        // ImageController upload: mimes:jpeg,jpg|max:20480
        'photo.upload' => 20 * 1024 * 1024,
        // CustomerController identity document: IdentityDocumentRules::MAX_KILOBYTES (10240)
        'customer.identity_document_upload' => 10 * 1024 * 1024,
        // EaDocumentController::persistDocument (store + storeWithOcr): max:10240
        'ea.document.create' => 10 * 1024 * 1024,
        'ea.document.create_with_ocr' => 10 * 1024 * 1024,
        // EaDocumentIntakeController classify: max:10240
        'ea.document.intake_classify' => 10 * 1024 * 1024,
        // EaDocumentController::assertSignedPdf: SIGNED_MAX_KILOBYTES (10240)
        'ea.document.signed_upload' => 10 * 1024 * 1024,
        'ea.document.monthly_signed_upload' => 10 * 1024 * 1024,
        // QuoteController extract-offer: mimes:pdf|max:10240
        'invoice.extract_offer' => 10 * 1024 * 1024,
    ],

    /** Default lookback for the super-admin usage report. */
    'usage_days_default' => 30,
    'usage_days_max' => 365,
];
