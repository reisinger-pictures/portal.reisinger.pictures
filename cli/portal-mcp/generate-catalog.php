#!/usr/bin/env php
<?php

declare(strict_types=1);

/**
 * Regenerates catalog.json and catalog.blood from the canonical PHP registry.
 *
 * Usage: php cli/portal-mcp/generate-catalog.php [output-directory]
 *
 * Without an argument both files are written next to this script. With an
 * output directory both files are written there, so CI can regenerate into a
 * temporary location and diff against the committed files.
 */
$scriptDir = __DIR__;
$outDir = $argc > 1 ? rtrim($argv[1], DIRECTORY_SEPARATOR) : $scriptDir;
if ($outDir === '') {
    $outDir = $argc > 1 ? DIRECTORY_SEPARATOR : $scriptDir;
}
if (!is_dir($outDir)) {
    fwrite(STDERR, "generate-catalog.php: output directory does not exist: {$outDir}\n");
    exit(2);
}

$registry = dirname(__DIR__, 2) . '/backend/app/Services/Mcp/McpToolRegistry.php';
if (!is_file($registry)) {
    fwrite(STDERR, "generate-catalog.php: registry not found: {$registry}\n");
    exit(2);
}
require_once $registry;

/** @var array<string, list<array{name: string, schema: array<string, string>, required: list<string>}>> $tools */
$tools = (new ReflectionClass(App\Services\Mcp\McpToolRegistry::class))->getConstant('TOOLS');
if (!is_array($tools)) {
    fwrite(STDERR, "generate-catalog.php: McpToolRegistry::TOOLS is not an array\n");
    exit(2);
}

$entries = [];
foreach ($tools as $permission => $group) {
    foreach ($group as $tool) {
        $properties = $tool['schema'];
        ksort($properties, SORT_STRING);
        $entries[] = [
            'name' => $tool['name'],
            'permission' => $permission,
            'required' => array_values($tool['required']),
            'properties' => (object) $properties,
        ];
    }
}
usort($entries, static fn (array $a, array $b): int => strcmp($a['name'], $b['name']));

$json = json_encode($entries, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR) . "\n";
$blood = "/// Generated from `catalog.json` (McpToolRegistry::TOOLS); do not edit by hand.\n"
    . "/// Kept as a compile-time constant so the released single-file binary validates\n"
    . "/// tool names and argument keys without reading external files.\n"
    . "namespace portal_mcp\n\n"
    . "pub const CATALOG_JSON: str = r#\"{$json}\"#\n";

file_put_contents($outDir . '/catalog.json', $json, LOCK_EX);
file_put_contents($outDir . '/catalog.blood', $blood, LOCK_EX);

printf("generated %d tools / %d permissions -> %s\n", count($entries), count($tools), $outDir);
