<?php

declare(strict_types=1);

namespace App\Http\Controllers;

use App\Services\Mcp\McpFileTransferService;
use App\Services\Mcp\McpTokenException;
use App\Services\Mcp\McpToolDispatcher;
use App\Services\Mcp\McpToolNotAllowedException;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\UploadedFile;
use Symfony\Component\HttpFoundation\Response;

/**
 * One-time signed links for binary MCP results (wave 5).
 *
 * The link itself is the credential: it is signature-protected, short-lived and
 * consumed exactly once. Raw MCP secrets never appear in the URL; the signed
 * payload names the token, tool and arguments, and every use re-checks the
 * token, brand and live capability before the portal route runs.
 */
final class McpFileTransferController extends Controller
{
    public function __construct(
        private readonly McpFileTransferService $transfers,
        private readonly McpToolDispatcher $dispatcher,
    ) {}

    public function download(Request $request): Response|JsonResponse
    {
        try {
            $transfer = $this->transfers->consume($request, false);
            $response = $this->dispatcher->dispatchTransfer(
                $transfer['user'],
                $transfer['tool'],
                $transfer['arguments'],
            );
        } catch (McpTokenException|McpToolNotAllowedException $exception) {
            return response()->json(['error' => $exception->getMessage()], 410);
        }

        $status = $response->getStatusCode();
        if ($status >= 400) {
            return response()->json(['error' => 'Die Datei ist nicht verfügbar.'], $status);
        }

        return $response;
    }

    public function upload(Request $request): JsonResponse
    {
        try {
            $transfer = $this->transfers->consume($request, true);
        } catch (McpTokenException|McpToolNotAllowedException $exception) {
            return response()->json(['error' => $exception->getMessage()], 410);
        }

        $file = $request->file($transfer['field']);
        if (! $file instanceof UploadedFile || ! $file->isValid()) {
            return response()->json(['error' => 'Es wurde keine gültige Datei übertragen.'], 422);
        }

        if ($file->getSize() > $this->transfers->maxUploadBytes()) {
            return response()->json(['error' => 'Die Datei überschreitet die maximale Größe.'], 422);
        }

        $files = [$transfer['field'] => $file];

        try {
            $response = $this->dispatcher->dispatchTransfer(
                $transfer['user'],
                $transfer['tool'],
                $transfer['arguments'],
                $files,
            );
        } catch (McpToolNotAllowedException $exception) {
            return response()->json(['error' => $exception->getMessage()], 403);
        }

        $status = $response->getStatusCode();
        $content = $response->getContent();
        $decoded = is_string($content) && $content !== '' ? json_decode($content, true) : null;

        if ($status >= 400) {
            return response()->json(
                is_array($decoded) ? $decoded : ['error' => 'Die Datei konnte nicht verarbeitet werden.'],
                $status,
            );
        }

        return response()->json(
            is_array($decoded) ? $decoded : ['success' => true],
            $status >= 200 && $status < 300 ? 200 : $status,
        );
    }
}
