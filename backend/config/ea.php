<?php

declare(strict_types=1);

return [
    /*
    |--------------------------------------------------------------------------
    | EA PDF text extraction
    |--------------------------------------------------------------------------
    |
    | The signed monthly upload is checked against the current monthly report
    | by extracting text with poppler's `pdftotext -layout` (present in the CI,
    | E2E and production images). Both sides require successful extraction;
    | the pure-PHP fallback in EaPdfTextService is only for non-binding text
    | hints (period detection), never for a signed monthly upload. A missing
    | binary makes the authoritative comparison fail closed. Install poppler
    | on developer hosts that exercise signed monthly uploads.
    |
    */

    'pdf_text_binary' => env('EA_PDFTOTEXT_BINARY', 'pdftotext'),
];
