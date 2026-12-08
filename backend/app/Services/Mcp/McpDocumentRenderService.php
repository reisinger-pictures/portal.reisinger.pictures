<?php

declare(strict_types=1);

namespace App\Services\Mcp;

use App\Services\ContractPricingService;
use Symfony\Component\HttpFoundation\Response;

/**
 * Shared helpers for manual PDF documents exposed through MCP (D-139).
 *
 * The PDF itself is still rendered by `InvoiceController::generateManualInvoice`
 * — the dispatcher invokes that route with the token owner pinned and captures
 * its streamed response here. Nothing is persisted and no mail is sent. Only
 * the resulting bytes, a safe filename and the byte count leave this service;
 * customer data is never copied into logs or audit entries.
 */
final class McpDocumentRenderService
{
    /** @var list<string> */
    private const ITEM_TYPES = ['item', 'discount_fixed', 'discount_percent'];

    /**
     * Explicit shape check before the controller route is dispatched. The real
     * FormRequest stays authoritative; this only rejects values that cannot be
     * a valid manual-document item and gives MCP clients a precise error.
     */
    public function validateItems(mixed $items): void
    {
        if (! is_array($items) || $items === [] || ! array_is_list($items)) {
            throw new McpInvalidParamsException('items muss eine nicht leere Liste sein.');
        }

        foreach ($items as $index => $item) {
            if (! is_array($item)) {
                throw new McpInvalidParamsException('Ungültiges Element in items: '.$index);
            }
            if (! isset($item['type'], $item['description'], $item['price'], $item['qty'])
                || ! is_string($item['type'])
                || ! in_array($item['type'], self::ITEM_TYPES, true)) {
                throw new McpInvalidParamsException('Ungültiger Typ in items: '.$index);
            }
            if (! is_string($item['description']) || trim($item['description']) === '') {
                throw new McpInvalidParamsException('Ungültige Beschreibung in items: '.$index);
            }
            if (array_key_exists('notes', $item) && ! is_string($item['notes'])) {
                throw new McpInvalidParamsException('Ungültige Notiz in items: '.$index);
            }
            // Money is whole cents: a float or decimal string must never enter
            // the manual-document path through the MCP argument decoder.
            if (! is_int($item['price']) || $item['price'] < 0 || $item['price'] > ContractPricingService::MAX_SAFE_INTEGER) {
                throw new McpInvalidParamsException('Ungültiger Preis in items: '.$index);
            }
            if (! is_numeric($item['qty']) || (float) $item['qty'] < 0.01
                || (float) $item['qty'] > (float) ContractPricingService::MAX_SAFE_INTEGER) {
                throw new McpInvalidParamsException('Ungültige Menge in items: '.$index);
            }
            if (array_key_exists('quantity_scale', $item)
                && (! is_int($item['quantity_scale']) || $item['quantity_scale'] !== ContractPricingService::MANUAL_QUANTITY_SCALE)) {
                throw new McpInvalidParamsException('Ungültiger quantity_scale in items: '.$index);
            }
        }
    }

    /**
     * Capture the controller's streamed response and enforce the configured
     * hard size cap while collecting. An oversized document returns a tool
     * error marker instead of bytes, unless the caller explicitly allows the
     * oversized marker (wave 5 file transport, which mints a signed URL).
     *
     * @return array<string, mixed>
     */
    public function capture(Response $response, bool $allowOversized = false, ?int $limitOverride = null): array
    {
        $limit = $limitOverride ?? max(1, (int) config('mcp.document_max_bytes', 2 * 1024 * 1024));
        $buffer = '';
        $oversized = false;

        // The collector discards output from PHP's buffer: the PDF is returned
        // only as the MCP resource blob, never printed into the HTTP response.
        $collector = static function (string $chunk) use (&$buffer, &$oversized, $limit): string {
            if ($oversized || strlen($buffer) + strlen($chunk) > $limit) {
                $oversized = true;
                $buffer = '';

                return '';
            }
            $buffer .= $chunk;

            return '';
        };

        ob_start($collector, 8192);
        try {
            $response->sendContent();
        } finally {
            ob_end_clean();
        }

        if ($oversized) {
            return $allowOversized
                ? ['oversized' => true]
                : ['tool_error' => 'Das Dokument überschreitet die maximale Größe von '.$limit.' Bytes.'];
        }

        return [
            'bytes' => $buffer,
            'filename' => $this->filename($response),
            'mime_type' => $this->mimeType($response),
            'size_bytes' => strlen($buffer),
        ];
    }

    /** Use the declared content type, falling back to PDF for the old tools. */
    private function mimeType(Response $response): string
    {
        $contentType = (string) $response->headers->get('Content-Type', 'application/pdf');

        return trim(explode(';', $contentType)[0]) ?: 'application/pdf';
    }

    /** Prefer the RFC 5987 filename, then the plain Content-Disposition one. */
    private function filename(Response $response): string
    {
        $disposition = (string) $response->headers->get('Content-Disposition', '');
        $filename = 'document.pdf';

        if (preg_match("/filename\\*=UTF-8''([^;]+)/i", $disposition, $matches) === 1) {
            $filename = rawurldecode(trim($matches[1], "\"' "));
        } elseif (preg_match('/filename="?([^";]+)"?/i', $disposition, $matches) === 1) {
            $filename = trim($matches[1]);
        }

        $filename = basename(str_replace('\\', '/', $filename));

        return $filename === '' ? 'document.pdf' : $filename;
    }
}
