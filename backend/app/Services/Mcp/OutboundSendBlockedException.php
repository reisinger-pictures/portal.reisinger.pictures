<?php

declare(strict_types=1);

namespace App\Services\Mcp;

use RuntimeException;

/** Raised by the central send gate while an MCP tool call is in progress (D-140). */
final class OutboundSendBlockedException extends RuntimeException
{
    public function __construct()
    {
        parent::__construct('Über MCP wird keine Benachrichtigung versendet.');
    }
}
