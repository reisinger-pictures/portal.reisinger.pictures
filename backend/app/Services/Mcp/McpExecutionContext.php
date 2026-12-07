<?php

declare(strict_types=1);

namespace App\Services\Mcp;

use Closure;

/**
 * Marks an in-process MCP tool call (D-140).
 *
 * A singleton so the dispatcher that opens the scope and the event listeners
 * that enforce the send gate see the same counter. Nesting is supported and the
 * counter always unwinds, including when a handler throws.
 */
final class McpExecutionContext
{
    private int $depth = 0;

    public function isActive(): bool
    {
        return $this->depth > 0;
    }

    public function run(Closure $callback): mixed
    {
        $this->depth++;

        try {
            return $callback();
        } finally {
            $this->depth--;
        }
    }
}
