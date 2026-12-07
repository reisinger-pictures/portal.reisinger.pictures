<?php

declare(strict_types=1);

namespace Tests\Unit\Mcp;

use App\Services\Mcp\McpDocumentRenderService;
use App\Services\Mcp\McpInvalidParamsException;
use Symfony\Component\HttpFoundation\ResponseHeaderBag;
use Symfony\Component\HttpFoundation\StreamedResponse;
use Tests\TestCase;

/** Binary capture invariants for the embedded MCP document resource. */
final class McpBinaryResultTest extends TestCase
{
    public function test_capture_returns_the_pdf_bytes_without_printing_them(): void
    {
        $response = $this->pdfResponse('%PDF-1.4 minimum payload', 'R-1.pdf');
        $service = new McpDocumentRenderService;

        ob_start();
        $captured = $service->capture($response);
        $printed = ob_get_clean();

        $this->assertSame('', $printed);
        $this->assertArrayNotHasKey('tool_error', $captured);
        $this->assertSame('%PDF-1.4 minimum payload', $captured['bytes']);
        $this->assertSame('R-1.pdf', $captured['filename']);
        $this->assertSame('application/pdf', $captured['mime_type']);
        $this->assertSame(strlen('%PDF-1.4 minimum payload'), $captured['size_bytes']);
    }

    public function test_capture_prefers_the_rfc5987_filename(): void
    {
        $response = new StreamedResponse(static function (): void {
            echo '%PDF-1.4';
        });
        $response->headers = new ResponseHeaderBag([
            'Content-Disposition' => "attachment; filename=\"fallback.pdf\"; filename*=UTF-8''Angebot-2026-04-14.pdf",
            'Content-Type' => 'application/pdf',
        ]);

        $this->assertSame(
            'Angebot-2026-04-14.pdf',
            (new McpDocumentRenderService)->capture($response)['filename'],
        );
    }

    public function test_capture_enforces_the_hard_cap_without_partial_bytes(): void
    {
        config()->set('mcp.document_max_bytes', 8);
        $response = $this->pdfResponse(str_repeat('x', 4096), 'R-2.pdf');

        ob_start();
        $captured = (new McpDocumentRenderService)->capture($response);
        $printed = ob_get_clean();

        $this->assertSame('', $printed);
        $this->assertArrayHasKey('tool_error', $captured);
        $this->assertArrayNotHasKey('bytes', $captured);
        $this->assertStringContainsString('maximale Größe von 8 Bytes', $captured['tool_error']);
    }

    public function test_items_validation_accepts_cent_prices_and_rejects_bad_shapes(): void
    {
        $service = new McpDocumentRenderService;
        $valid = [[
            'type' => 'item', 'description' => 'Beratung', 'price' => 5000,
            'qty' => 2, 'quantity_scale' => 100, 'notes' => 'keine',
        ]];
        $service->validateItems($valid);

        foreach ([
            [],
            [['type' => 'item', 'description' => 'A', 'price' => 5000, 'qty' => 0]],
            [['type' => 'item', 'description' => 'A', 'price' => 50.5, 'qty' => 1]],
            [['type' => 'unknown', 'description' => 'A', 'price' => 5000, 'qty' => 1]],
            [['type' => 'item', 'description' => 'A', 'price' => 5000, 'qty' => 1, 'quantity_scale' => 10]],
        ] as $invalid) {
            try {
                $service->validateItems($invalid);
                $this->fail('Ungültige items wurden akzeptiert.');
            } catch (McpInvalidParamsException) {
                $this->addToAssertionCount(1);
            }
        }
    }

    private function pdfResponse(string $bytes, string $filename): StreamedResponse
    {
        $response = new StreamedResponse(static function () use ($bytes): void {
            echo $bytes;
        });
        $response->headers = new ResponseHeaderBag([
            'Content-Disposition' => 'attachment; filename="'.$filename.'"',
            'Content-Type' => 'application/pdf',
        ]);

        return $response;
    }
}
