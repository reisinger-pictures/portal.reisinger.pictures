<?php

declare(strict_types=1);

namespace Tests\Feature\Mcp;

use App\Enums\UserRole;
use App\Models\Role;
use App\Models\User;
use App\Services\Mcp\McpAccessTokenService;
use App\Services\Mcp\McpBruteForceGuard;
use App\Services\Mcp\McpToolRegistry;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Route;
use ReflectionClass;
use RuntimeException;
use Tests\Support\McpDenialScaffold;
use Tests\TestCase;

/**
 * #537 all-route parity gate (D-139/D-140, Web-MCP §8).
 *
 * Every functional `api/*` route (verb + normalized `{param}` URI) must either
 * resolve to at least one `McpToolRegistry::TOOLS` handler or appear in one of
 * the two narrow, explicitly named exclusion maps below:
 *
 * (a) NON_CAPABILITY — auth/bootstrap, public/license/health, self-service
 *     token API, signed file transport, MCP JSON-RPC transport itself, external
 *     webhooks, local/test fixtures and legacy aliases of already covered
 *     controller actions.
 * (b) HUMAN_ONLY — named forbidden side effects: send/publish/charge/payout,
 *     close-period, hard-delete, FTP/password and human-only admin workflows.
 *
 * A removed route or a newly covered exclusion fails the exclusion data
 * provider; an unmapped new route fails the main parity test. Tool names and
 * forbidden operations are additionally checked through real JSON-RPC calls.
 */
final class McpFullRouteParityTest extends TestCase
{
    use McpDenialScaffold;
    use RefreshDatabase;

    /** @var array<string, string> normalized verb+URI => D-139/D-140 non-capability reason */
    private const NON_CAPABILITY = [
        // Auth / bootstrap / identity
        'DELETE api/auth/tokens/{}' => 'Auth/Bootstrap: Lightroom-Plugin-API-Token-Verwaltung, kein Portal-Fachvorgang.',
        'GET api/auth/me' => 'Auth/Bootstrap: Identitätsabfrage der eigenen Sitzung.',
        'GET api/auth/magic/validate' => 'Auth/Bootstrap: Prüfung des Einmal-Anmeldelinks.',
        'GET api/auth/oidc/callback' => 'Auth/Bootstrap: OIDC-Callback der Browser-Anmeldung.',
        'GET api/auth/oidc/redirect' => 'Auth/Bootstrap: OIDC-Redirect der Browser-Anmeldung.',
        'GET api/auth/tokens' => 'Auth/Bootstrap: Lightroom-Plugin-API-Token-Liste, kein Portal-Fachvorgang.',
        'POST api/auth/logout' => 'Auth/Bootstrap: Sitzungsabmeldung (idempotent, kein MCP-Credential).',
        'POST api/auth/magic/consume' => 'Auth/Bootstrap: Einlösung des Einmal-Anmeldelinks.',
        'POST api/auth/tokens' => 'Auth/Bootstrap: Lightroom-Plugin-API-Token-Ausstellung, kein Portal-Fachvorgang.',
        'PUT api/auth/profile' => 'Auth/Bootstrap: Profilaktualisierung der eigenen Sitzungsidentität.',
        'GET api/me/models' => 'Auth/Bootstrap: eigene Model-Profilzuordnung der Sitzungsidentität.',
        'GET api/ping' => 'Health-Check ohne Fachfunktion.',
        'GET api/ai/status' => 'Bootstrap/Status der KI-Funktion, keine KI-Ausführung und kein Portal-Fachvorgang.',
        'GET api/payment-methods' => 'Checkout-Bootstrap: Zahlungsarten-Liste, löst keine Zahlung aus.',
        // Public / license / sitemap / media delivery
        'GET api/settings/license-catalog' => 'Öffentliche Lizenz-Preisliste (D-32/D-62) ohne Interna, kein MCP-Capability-Pfad.',
        'GET api/sitemap-galleries.xml' => 'Öffentliche Sitemap ohne Fachmutation.',
        'GET api/sitemap-images.xml' => 'Öffentliche Sitemap ohne Fachmutation.',
        'GET api/media/{}/{}' => 'Öffentliche Medienauslieferung der Bildderivate für das Frontend.',
        // Public token-credential flows (the invite/link token is the credential)
        'GET api/contracts/join/{}' => 'Öffentlicher Vertrags-Join-Check, das Join-Token ist selbst das Credential.',
        'GET api/contracts/sign/{}' => 'Öffentliche Vertragsinhaltsansicht, das persönliche Signatur-Token ist das Credential.',
        'GET api/contracts/sign/{}/download' => 'Öffentlicher Vertrags-PDF-Download mit persönlichem Signatur-Credential.',
        'GET api/contracts/withdraw/form.pdf' => 'Öffentliches Widerrufsformular über signierten Link ohne Portal-Login.',
        'GET api/contracts/withdraw/{}' => 'Öffentliche Widerrufsansicht über signierten Link ohne Portal-Login.',
        'GET api/invites/{}' => 'Öffentlicher Einladungs-Token-Check, das Einladungs-Token ist das Credential.',
        'GET api/model-profil/{}' => 'Öffentliches Model-Profil mit 24h-Link-Credential.',
        'GET api/model-profil/{}/photos/{}' => 'Öffentliches Model-Foto mit 24h-Link-Credential.',
        'GET api/model-registration/{}' => 'Öffentlicher Model-Registrierungs-Check mit Token-Credential.',
        'GET api/org-invites/{}' => 'Öffentlicher Org-Einladungs-Token-Check, das Token ist das Credential.',
        'GET api/public/model-contact-sheet/{}' => 'Öffentlicher Contact-Sheet-Export mit signiertem 7-Tage-Link-Credential.',
        'POST api/contracts/join/{}' => 'Öffentlicher Vertrags-Join mit Join-Token-Credential.',
        'POST api/contracts/sign/{}' => 'Öffentliche Signatur mit persönlichem Signatur-Token-Credential.',
        'POST api/contracts/sign/{}/party-data' => 'Erfassung/Übernahme eigener Vertragsparteienangaben mit persönlichem Signatur-Token-Credential.',
        'POST api/contracts/sign/{}/identity-document' => 'Öffentlicher Ausweis-Upload mit persönlichem Signatur-Token-Credential.',
        'POST api/contracts/sign/{}/page-exit' => 'Öffentlicher Seitenabgang-Hinweis mit Signatur-Token-Credential.',
        'POST api/contracts/withdraw/lookup' => 'Öffentliche unterschiedslose Widerrufs-Lookup ohne Portal-Login.',
        'POST api/contracts/withdraw/{}' => 'Öffentliche Widerrufseinreichung über signierten Link ohne Portal-Login.',
        'POST api/invites/redeem' => 'Öffentliche Einladungseinlösung mit Einladungs-Credential (Bootstrap).',
        'POST api/model-profil/{}' => 'Öffentliche Model-Profil-Aktualisierung mit Link-Credential.',
        'POST api/model-profil/{}/confirm' => 'Öffentliche Model-Profil-Bestätigung mit Link-Credential.',
        'POST api/model-profil/{}/transfer-manager' => 'Öffentliche Model-Manager-Übertragung mit Link-Credential.',
        'POST api/model-registration/{}' => 'Öffentliche Model-Registrierung mit Token-Credential (Bootstrap).',
        'POST api/org-invites/redeem' => 'Öffentliche Org-Einladungseinlösung mit Einladungs-Credential (Bootstrap).',
        // External provider webhooks
        'POST api/internal/ftp/upload-event' => 'Interner SFTPGo-Event-Webhook (FTP_EVENT_SECRET), keine Nutzer-Capability.',
        'POST api/webhooks/mollie' => 'Externer Mollie-Provider-Webhook (provider-fetched), keine Nutzer-Capability.',
        // Local/testing-only E2E fixtures (not registered in production)
        'DELETE api/test/cleanup-user/{}' => 'Nur local/testing: E2E-Fixture-Cleanup, in Produktion nicht registriert.',
        'POST api/test/ea/reset-month' => 'Nur local/testing: E2E-Monatsreset, in Produktion nicht registriert.',
        'POST api/test/ea/reset-year' => 'Nur local/testing: E2E-Jahresreset, in Produktion nicht registriert.',
        'POST api/test/ea/sign-document/{}' => 'Nur local/testing: E2E-Signaturfixture, in Produktion nicht registriert.',
        'POST api/test/flush-queue' => 'Nur local/testing: E2E-Queue-Flush, in Produktion nicht registriert.',
        'POST api/test/login' => 'Nur local/testing: E2E-Sitzungsfixture, in Produktion nicht registriert.',
        // Self-service token API (§7), signed file transport (§2), MCP transport (§2)
        'DELETE api/mcp/tokens/{}' => 'Self-Service-Token-API (§7): Widerruf, kein Registry-Tool-Handler.',
        'GET api/mcp/catalog' => 'Self-Service-Token-API (§7): live Rollenkatalog, kein Registry-Tool-Handler.',
        'GET api/mcp/files/download' => 'Einmalige signierte Datei-Transport-URL (§2), kein Registry-Tool-Handler.',
        'GET api/mcp/tokens' => 'Self-Service-Token-API (§7): eigene Tokens ohne Secret, kein Registry-Tool-Handler.',
        'POST api/mcp/files/upload' => 'Einmalige signierte Upload-URL (§2), kein Registry-Tool-Handler.',
        'POST api/mcp/tokens' => 'Self-Service-Token-API (§7): Browser-Session-Only-Ausstellung (D-139).',
        'POST api/mcp/tokens/{}/secret' => 'Self-Service-Token-API (§7): Browser-Session-Only-Offenlegung (D-139).',
        'POST api/mcp/{}' => 'MCP-JSON-RPC-Transport selbst (auth:mcp), kein Registry-Tool-Handler.',
        'PUT api/mcp/tokens/{}' => 'Self-Service-Token-API (§7): Browser-Session-Only-Scope-Änderung (D-139).',
        // Legacy aliases of canonical routes already covered by tools
        'DELETE api/management/photo-jobs/{}' => 'Legacy-Alias auf die kanonische Workflow-Board-Route (dort über Registry-Tool abgedeckt).',
        'DELETE api/management/projects/{}' => 'Legacy-Alias auf die kanonische Workflow-Board-Route (dort über Registry-Tool abgedeckt).',
        'GET api/management/photo-jobs' => 'Legacy-Alias auf die kanonische Workflow-Board-Route (dort über Registry-Tool abgedeckt).',
        'GET api/management/projects' => 'Legacy-Alias auf die kanonische Workflow-Board-Route (dort über Registry-Tool abgedeckt).',
        'PATCH api/management/photo-jobs/{}/move' => 'Legacy-Alias auf die kanonische Workflow-Board-Route (dort über Registry-Tool abgedeckt).',
        'PATCH api/management/projects/{}/move' => 'Legacy-Alias auf die kanonische Workflow-Board-Route (dort über Registry-Tool abgedeckt).',
        'POST api/management/photo-jobs' => 'Legacy-Alias auf die kanonische Workflow-Board-Route (dort über Registry-Tool abgedeckt).',
        'POST api/management/photo-jobs/{}/handoff' => 'Legacy-Alias auf die kanonische Workflow-Board-Route (dort über Registry-Tool abgedeckt).',
        'POST api/management/projects' => 'Legacy-Alias auf die kanonische Workflow-Board-Route (dort über Registry-Tool abgedeckt).',
        'POST api/management/projects/{}/handoff' => 'Legacy-Alias auf die kanonische Workflow-Board-Route (dort über Registry-Tool abgedeckt).',
        'PUT api/management/photo-jobs/{}' => 'Legacy-Alias auf die kanonische Workflow-Board-Route (dort über Registry-Tool abgedeckt).',
        'PUT api/management/projects/{}' => 'Legacy-Alias auf die kanonische Workflow-Board-Route (dort über Registry-Tool abgedeckt).',
        'POST api/management/ea/months' => 'Legacy-Alias auf /management/ea/month/create (dort über ea.period.write abgedeckt).',
        'POST api/management/ea/months/year' => 'Legacy-Alias auf /management/ea/month/create-year (dort über ea.period.write abgedeckt).',
    ];

    /** @var array<string, string> normalized verb+URI => D-140/security forbidden-side-effect reason */
    private const HUMAN_ONLY = [
        // Hard deletes (only soft deletes with restore are allowed through MCP)
        'DELETE api/management/customers/{}' => 'D-140: endgültige Löschung.',
        'DELETE api/management/ea/asset-groups/{}' => 'D-140: endgültige Löschung ohne Papierkorb.',
        'DELETE api/management/ea/assets/{}' => 'D-140: endgültige Löschung ohne Papierkorb.',
        'DELETE api/management/ea/documents/positions/{}' => 'D-140: endgültige Löschung.',
        'DELETE api/management/ea/documents/{}' => 'D-140: endgültige Löschung samt Datei.',
        'DELETE api/management/ea/travel/{}' => 'D-140: endgültige Löschung der Reise samt Buchungen.',
        'DELETE api/management/galleries/{}' => 'D-140: endgültige Löschung inklusive Foto-Dateien.',
        'DELETE api/management/invites/{}' => 'D-140: Einladungswiderruf.',
        'DELETE api/management/model-invites/{}' => 'D-140: endgültige Löschung der Registrierungseinladung.',
        'DELETE api/management/models/{}' => 'DSGVO-Hard-Delete eines Model-Profils bleibt ausgeschlossen.',
        'DELETE api/management/models/{}/photos/{}' => 'D-140: endgültige Löschung.',
        'DELETE api/management/orgs/{}' => 'D-140: endgültige Löschung.',
        'DELETE api/management/settings/license-modifiers/{}' => 'D-140: endgültige Löschung.',
        'DELETE api/management/settings/license-use-cases/{}' => 'D-140: endgültige Löschung.',
        'DELETE api/management/settings/volume-presets/{}' => 'D-140: endgültige Löschung.',
        'DELETE api/management/users/{}' => 'D-140: endgültige Löschung inklusive FTP-Revoke.',
        'DELETE api/photos/{}' => 'D-140: endgültige Foto-Löschung.',
        'POST api/management/users' => 'D-140: das Anlegen versendet die Aktivierungsmail.',
        // Send / publish / draft execution / close period
        'GET api/management/contracts/{}/preview' => 'D-140: interaktive Vorschau der Kundensignaturseite für den Admin-Browser.',
        'GET api/management/contracts/{}/preview-pdf' => 'D-140: interaktive Archiv-PDF-Vorschau im Management; Bezugs-PDF läuft über contract.download.',
        'GET api/management/ea/signatures/sign-all' => 'D-140: sign-all (Vorschau) bleibt Mensch-Aktion.',
        'POST api/galleries/{}/finish-rating' => 'D-140: Versand der Bewertungsabschluss-Mail.',
        'POST api/management/action-drafts/{}/cancel' => 'D-140: Entwurf-Abbruch bleibt Mensch-Aktion.',
        'POST api/management/action-drafts/{}/complete' => 'D-140: Entwurf-Ausführung bleibt Mensch-Aktion.',
        'POST api/management/contracts/{}/close' => 'D-140: Vertragsabschluss versendet Contract-Closed-Mail.',
        'POST api/management/contracts/{}/reopen' => 'D-140: interaktive Korrektur eines versehentlich geschlossenen Vertrags durch das Personal.',
        'POST api/management/contracts/{}/signers/{}/customer' => 'D-140: dauerhafte CRM-Kundenanlage/-Zuordnung geprüfter Ausweise bleibt Mensch-Aktion.',
        'POST api/management/contracts/{}/signers/{}/identity/invalidate' => 'D-140: Ungültigerklärung versendet die Resign-Anfrage per Mail.',
        'POST api/management/contracts/{}/signers/{}/resend' => 'D-140: erneuter Versand einer Einladungs-E-Mail.',
        'POST api/management/ea/closing-preparation' => 'D-140: Nummernvergabe im Abschluss bleibt Mensch-Aktion (wie der Monatsabschluss).',
        'POST api/management/ea/documents/intake/manual-invoice' => 'D-140: ea.document.manual_invoice_takeover bleibt Mensch-Aktion.',
        'POST api/management/ea/month/close' => 'D-140: Monatsabschluss bleibt Mensch-Aktion.',
        'POST api/management/ea/signatures/sign-all' => 'D-140: sign-all bleibt Mensch-Aktion.',
        'POST api/management/galleries/{}/invites/send' => 'D-140: Einladungsversand.',
        'POST api/management/galleries/{}/send-custom-email' => 'D-140: Versandpfad.',
        'POST api/management/model-invites' => 'D-140: Anlegen versendet bei E-Mail-Angabe eine Einladungsmail.',
        'POST api/management/orders/{}/send-quote' => 'D-140: Angebotsversand.',
        'POST api/management/orgs/{}/invites' => 'D-140: Einladungsversand.',
        'POST api/management/settings/test-email' => 'D-140: Test-Mail-Versand.',
        // Charge / payout / refund / payment diagnostics
        'GET api/management/contract-withdrawals' => 'Vertragswiderrufe sind interne Admin-Workflows und bleiben außerhalb von MCP.',
        'GET api/management/contract-withdrawals/{}' => 'Vertragswiderrufe sind interne Admin-Workflows und bleiben außerhalb von MCP.',
        'GET api/management/payouts' => 'Payouts sind per Entscheidung ausgeschlossen (§5).',
        'GET api/payouts/my-statements' => 'Payout-Auswertung ist per Entscheidung ausgeschlossen (§5).',
        'PATCH api/management/contract-withdrawals/{}' => 'Vertragswiderrufe sind interne Admin-Workflows und bleiben außerhalb von MCP.',
        'POST api/management/contract-withdrawals/{}/refund' => 'Erstattungen dürfen nicht über MCP ausgelöst werden.',
        'POST api/management/contract-withdrawals/{}/resend-confirmation' => 'Der Versand einer Widerrufsbestätigung bleibt eine interne Admin-Aktion.',
        'POST api/management/payouts/calculate' => 'Payout-Berechnung ist eine Mensch-Aktion (#357-Entscheidung).',
        'POST api/management/payouts/{}/approve' => 'Payout-Freigabe ist per Entscheidung ausgeschlossen (§5).',
        'POST api/management/payouts/{}/pay' => 'Payout-Auszahlung ist per Entscheidung ausgeschlossen (§5).',
        'POST api/management/settings/mollie-check' => 'Zahlungsdiagnose gegen Mollie; Payment-Tools sind per Entscheidung ausgeschlossen.',
        'POST api/orders/checkout' => 'D-140: Checkout/Zahlung (charge) bleibt Mensch-Aktion.',
        // FTP / password / secrets / external AI provider
        'GET api/management/ftp/certificate' => 'FTPS-Zertifikatsdatei ist ein Secret.',
        'GET api/management/ftp/status' => 'FTP-Status enthält Zugangsdaten; die Registry verbietet ftp-Handler.',
        'POST api/ai/generate-metadata' => 'KI-Generierung über externen Provider (Kosten/Kundendaten) ist keine MCP-Capability.',
        'POST api/ai/generate-metadata-text' => 'KI-Generierung über externen Provider (Kosten/Kundendaten) ist keine MCP-Capability.',
        'POST api/management/ftp/change-password' => 'Passwort-Änderung ist Mensch-Aktion und ein Secret.',
        'POST api/management/ftp/process' => 'FTP-Import verarbeitet Zugangsdaten; die Registry verbietet ftp-Handler.',
        'POST api/management/ftp/reset-password' => 'Passwort-Reset ist Mensch-Aktion und ein Secret.',
        'POST api/management/ftp/target' => 'FTP-Ziel und -Zugang sind Secrets; die Registry verbietet ftp-Handler.',
    ];

    /** @var list<string> keys in NON_CAPABILITY that are legacy aliases of covered actions */
    private const LEGACY_ALIASES = [
        'DELETE api/management/photo-jobs/{}',
        'DELETE api/management/projects/{}',
        'GET api/management/photo-jobs',
        'GET api/management/projects',
        'PATCH api/management/photo-jobs/{}/move',
        'PATCH api/management/projects/{}/move',
        'POST api/management/photo-jobs',
        'POST api/management/photo-jobs/{}/handoff',
        'POST api/management/projects',
        'POST api/management/projects/{}/handoff',
        'PUT api/management/photo-jobs/{}',
        'PUT api/management/projects/{}',
        'POST api/management/ea/months',
        'POST api/management/ea/months/year',
    ];

    protected function setUp(): void
    {
        parent::setUp();
        config()->set(['scout.driver' => 'collection', 'mail.default' => 'array']);
        app(McpBruteForceGuard::class)->clear('127.0.0.1');
    }

    public function test_every_functional_api_route_maps_to_a_tool_or_a_named_exclusion(): void
    {
        $routes = $this->functionalRouteKeys();
        $handlers = $this->toolHandlerKeys();
        $exclusions = array_merge(self::NON_CAPABILITY, self::HUMAN_ONLY);

        $uncovered = [];
        foreach ($routes as $key => $_action) {
            if (isset($handlers[$key]) || isset($exclusions[$key])) {
                continue;
            }
            $uncovered[] = $key.' ('.$routes[$key].')';
        }
        sort($uncovered);

        $this->assertSame([], $uncovered, "Unklassifizierte api/*-Routen:\n".implode("\n", $uncovered));
        $this->assertGreaterThan(200, count($handlers));
        $this->assertGreaterThan(count($handlers), count($routes));
    }

    public function test_exclusions_are_current_and_not_covered_by_a_tool(): void
    {
        $routes = $this->functionalRouteKeys();
        $handlers = $this->toolHandlerKeys();
        $stale = [];

        foreach (['non-capability' => self::NON_CAPABILITY, 'human-only' => self::HUMAN_ONLY] as $class => $map) {
            foreach ($map as $key => $reason) {
                if (trim($reason) === '') {
                    $stale[] = $class.': '.$key.' hat keinen Ausschlussgrund.';
                }
                if (! isset($routes[$key])) {
                    $stale[] = $class.': '.$key.' ist keine aktive api/*-Route mehr.';
                }
                if (isset($handlers[$key])) {
                    $stale[] = $class.': '.$key.' ist durch '.$handlers[$key].' abgedeckt und muss aus der Ausschlussliste fallen.';
                }
            }
        }
        sort($stale);

        $this->assertSame([], $stale, "Veraltete Ausschlüsse:\n".implode("\n", $stale));
    }

    public function test_exclusion_classes_are_disjoint_and_legacy_aliases_point_to_covered_actions(): void
    {
        $overlap = array_intersect_key(self::NON_CAPABILITY, self::HUMAN_ONLY);
        $this->assertSame([], $overlap, 'Eine Route ist in beiden Ausschlussklassen eingetragen.');

        $routes = $this->functionalRouteKeys();
        $actions = $this->functionalRouteActions();
        $enabledActionKeys = [];
        foreach ($this->toolHandlerKeys() as $key => $_tool) {
            if (isset($actions[$key])) {
                $enabledActionKeys[$actions[$key]] = true;
            }
        }

        foreach (self::LEGACY_ALIASES as $alias) {
            $this->assertArrayHasKey($alias, self::NON_CAPABILITY, $alias.' muss als Legacy-Alias benannt sein.');
            $this->assertArrayHasKey($alias, $routes, $alias.' ist keine aktive Route mehr.');
            $this->assertArrayHasKey(
                $actions[$alias],
                $enabledActionKeys,
                $alias.' hat keine durch ein Tool abgedeckte Controller-Aktion.',
            );
        }
    }

    public function test_every_tool_handler_resolves_to_a_functional_api_route(): void
    {
        $routes = $this->functionalRouteKeys();
        $missing = [];
        foreach ($this->toolHandlerKeys() as $key => $tool) {
            if (! isset($routes[$key])) {
                $missing[] = $tool.' => '.$key;
            }
        }
        sort($missing);

        $this->assertSame([], $missing, "Tools ohne Route:\n".implode("\n", $missing));
    }

    public function test_forbidden_operations_are_absent_from_the_catalog_and_denied_on_direct_credentialed_call(): void
    {
        $owner = User::factory()->create(['brand' => 'rp']);
        $owner->roles()->attach(Role::firstOrCreate(['name' => UserRole::SUPER_ADMIN->value]));
        [$token, $secret] = app(McpAccessTokenService::class)->issue('Parity-Zugang', null, ['search.read'], $owner);

        // Forced stale scopes must not reveal a forbidden operation.
        $forbidden = [
            'ea.month.close',
            'ea.signatures.sign_all',
            'contract.close',
            'orders.send_quote',
            'gallery.send_custom_email',
            'action.draft.complete',
            'payout.pay',
            'orders.checkout',
            'ftp.reset_password',
            'ftp.change_password',
            'settings.test_email',
            'customer.hard_delete',
            'model.hard_delete',
            'ai.generate_metadata',
        ];
        $token->forceFill(['scopes' => $forbidden])->save();

        $names = array_column($this->postJson('/api/mcp/'.$secret, [
            'jsonrpc' => '2.0', 'id' => 1, 'method' => 'tools/list',
        ])->assertOk()->json('result.tools'), 'name');

        foreach ($forbidden as $index => $tool) {
            $this->assertNotContains($tool, $names, $tool.' wurde im Katalog angeboten.');
            $this->assertNull(app(McpToolRegistry::class)->resolve($tool), $tool.' ist in der Registry registriert.');
            $this->assertToolCallIsDenied($secret, $tool, [], $index + 2);
        }

        // No handler URI reaches a forbidden side-effect path.
        $forbiddenUris = [
            '/send', '/send-quote', '/invites/send', '/send-custom-email',
            '/month/close', '/sign-all', '/action-drafts/{id}/complete',
            '/action-drafts/{id}/cancel', '/contracts/{id}/close',
            '/checkout', '/payouts', '/ftp/', '/test-email', '/mollie-check',
            '/closing-preparation', '/intake/manual-invoice',
        ];
        foreach ($this->toolDefinitions() as $definition) {
            $uri = (string) $definition['handler']['uri'];
            foreach ($forbiddenUris as $needle) {
                $this->assertStringNotContainsString($needle, $uri, $definition['name'].' erreicht '.$needle);
            }
            if ($definition['handler']['verb'] === 'DELETE') {
                $nonDestructiveDetach = [
                    'ea.asset.document_detach', 'ea.asset_group.unassign', 'model.access_link_revoke',
                ];
                $this->assertTrue(
                    (bool) $definition['annotations']['destructiveHint']
                        || in_array($definition['name'], $nonDestructiveDetach, true),
                    $definition['name'].' ist weder Soft-Delete noch eine benannte Trenn-/Widerruf-Operation.',
                );
            }
        }
    }

    /** @return array<string, string> normalized verb+URI => controller action */
    private function functionalRouteActions(): array
    {
        $actions = [];
        foreach (Route::getRoutes() as $route) {
            $uri = $route->uri();
            if (! str_starts_with($uri, 'api/')) {
                continue;
            }
            foreach ($route->methods() as $method) {
                if ($method === 'HEAD' || $method === 'OPTIONS') {
                    continue;
                }
                $actions[$this->key($method, $uri)] = $route->getActionName();
            }
        }

        return $actions;
    }

    /** @return array<string, string> normalized verb+URI => controller action */
    private function functionalRouteKeys(): array
    {
        return $this->functionalRouteActions();
    }

    /** @return array<string, string> normalized verb+URI => tool name */
    private function toolHandlerKeys(): array
    {
        $keys = [];
        foreach ($this->toolDefinitions() as $definition) {
            $handler = $definition['handler'];
            $keys[$this->key((string) $handler['verb'], (string) $handler['uri'])] = (string) $definition['name'];
        }

        return $keys;
    }

    /** @return list<array<string, mixed>> */
    private function toolDefinitions(): array
    {
        $tools = (new ReflectionClass(McpToolRegistry::class))->getConstant('TOOLS');
        if (! is_array($tools)) {
            throw new RuntimeException('McpToolRegistry::TOOLS is not an array.');
        }

        $definitions = [];
        foreach ($tools as $group) {
            foreach ($group as $definition) {
                $definitions[] = $definition;
            }
        }

        return $definitions;
    }

    private function key(string $verb, string $uri): string
    {
        $normalized = preg_replace('/\{[^}]+\}/', '{}', $uri);
        $normalized = str_contains($normalized, '?') ? strstr($normalized, '?', true) : $normalized;

        return $verb.' '.trim((string) $normalized, '/');
    }
}
