<?php

declare(strict_types=1);

namespace App\Services\Mcp;

use RuntimeException;

/** A token is revoked, expired, brand-bound to another context or has no live owner. */
final class McpTokenException extends RuntimeException {}
