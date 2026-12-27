<?php

namespace App\Support;

use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

final class BearerRouteCachePolicy
{
    private const CACHE_CONTROL_HEADER = 'Cache-Control';

    private const CACHE_CONTROL_VALUE = 'private, no-store';

    /** @var list<string> */
    private const RESERVED_MCP_SECRET_SEGMENTS = ['catalog', 'tokens', 'files'];

    private function __construct() {}

    /**
     * Apply the cache policy to credential-bearing contract, MCP, and
     * management-contract requests. Path matching also covers early errors and
     * method mismatches before Laravel has a named route.
     */
    public static function apply(Response $response, Request $request): Response
    {
        $path = $request->getPathInfo();
        $isContractBearerPath = preg_match(
            '~^/api/contracts/(?:join/[^/]+|sign/[^/]+(?:/(?:download|identity-document|page-exit|party-data))?)$~D',
            $path,
        ) === 1;
        $isSignedWithdrawalPath = preg_match(
            '~^/api/contracts/withdraw/(?!(?:lookup|form\.pdf)$)[^/]+$~D',
            $path,
        ) === 1;
        $isMcpBearerPath = $path === '/api/mcp'
            || preg_match('~^/api/mcp/'.self::mcpSecretRouteConstraint().'$~D', $path) === 1;
        $isMcpFileTransferPath = in_array($path, [
            '/api/mcp/files/download',
            '/api/mcp/files/upload',
        ], true);
        $isManagementContractPath = $path === '/api/management/contracts'
            || str_starts_with($path, '/api/management/contracts/');
        $isNamedBearerRoute = in_array($request->route()?->getName(), [
            'api.contracts.join.check',
            'api.contracts.join.join',
            'api.contracts.sign.content',
            'api.contracts.sign.sign',
            'api.contracts.sign.party-data',
            'api.contracts.sign.download',
            'api.contracts.sign.identity-document',
            'api.contracts.sign.page-exit',
            'api.withdrawal.form.show',
            'api.withdrawal.form.submit',
            'api.mcp.rpc',
            'api.mcp.files.download',
            'api.mcp.files.upload',
            'api.management.contracts.index',
            'api.management.contracts.show',
            'api.management.contracts.update',
            'api.management.contracts.store',
            'api.management.contracts.open',
            'api.management.contracts.reopen',
            'api.management.contracts.signers.store',
            'api.management.contracts.signers.self',
            'api.management.contracts.signers.link',
            'api.management.contracts.draft.append',
            'api.management.contracts.draft.patch',
            'api.management.contracts.close',
            'api.management.contracts.instances',
        ], true);

        if ($isContractBearerPath || $isSignedWithdrawalPath || $isMcpBearerPath || $isMcpFileTransferPath
            || $isManagementContractPath || $isNamedBearerRoute) {
            return self::applyHeader($response);
        }

        return $response;
    }

    /**
     * Set the shared private/no-store directive on responses protected by
     * route middleware or another explicit credential boundary.
     */
    public static function applyHeader(Response $response): Response
    {
        $response->headers->set(self::CACHE_CONTROL_HEADER, self::CACHE_CONTROL_VALUE);

        return $response;
    }

    /**
     * Return the Laravel route constraint for the optional MCP secret segment.
     * Keep its reserved names in one place so route matching and early error
     * classification cannot drift apart.
     */
    public static function mcpSecretRouteConstraint(): string
    {
        $reservedSegments = array_map(
            static fn (string $segment): string => preg_quote($segment, '~'),
            self::RESERVED_MCP_SECRET_SEGMENTS,
        );

        return '(?!(?:'.implode('|', $reservedSegments).')\z)[^/]+';
    }
}
