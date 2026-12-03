#!/usr/bin/env php
<?php

declare(strict_types=1);

/**
 * Test double for `pdftotext -layout <input.pdf> <output.txt>` (Issue #311).
 *
 * Used through `config('ea.pdf_text_binary')` to prove the primary Process
 * path is wired with the expected arguments. It writes a fixed German text to
 * the output file; it is never used by production, CI or E2E runs.
 */
$arguments = array_slice($argv, 1);
$output = end($arguments);

if (count($arguments) < 3 || $arguments[0] !== '-layout'
    || @file_put_contents((string) $output, "Zeitraum: 11/2026\n") === false) {
    fwrite(STDERR, "usage: pdftotext-stub.php -layout <input.pdf> <output.txt>\n");
    exit(1);
}
