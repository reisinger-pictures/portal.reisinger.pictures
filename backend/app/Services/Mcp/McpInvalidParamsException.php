<?php

declare(strict_types=1);

namespace App\Services\Mcp;

use RuntimeException;

/** Invalid tool arguments; mapped to JSON-RPC -32602. */
final class McpInvalidParamsException extends RuntimeException {}
