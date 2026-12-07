<?php

declare(strict_types=1);

namespace App\Services\Mcp;

use RuntimeException;

/** Default-deny result for an unknown tool or a tool outside the effective rights. */
final class McpToolNotAllowedException extends RuntimeException {}
