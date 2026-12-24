<?php

declare(strict_types=1);

namespace Tests\Feature\Mcp;

use App\Services\Mcp\McpToolRegistry;
use Illuminate\Support\Facades\Route;
use PHPUnit\Framework\Attributes\DataProvider;
use ReflectionClass;
use RuntimeException;
use Tests\TestCase;

/**
 * #357 completeness: every `api/management/*` controller action is either
 * reachable through a registry tool or named in the exclusion map below with
 * its D-140/security reason. Alias routes to the same controller action count
 * as covered; tools must resolve to a real route, and the exclusion map may
 * only name real, currently uncovered actions.
 *
 * The map is the durable contract for "all user-accessible portal functions
 * except the named human actions": adding a management route without a tool
 * fails this test until the gap is implemented or an exclusion is justified.
 */
final class McpCatalogCompletenessTest extends TestCase
{
    /** @var array<string, string> controller action => reason */
    private const EXCLUSIONS = [
        'App\Http\Controllers\ActionDraftController@cancel' => 'D-140: Entwurf-Ausführung (Abbruch einer Aktion) bleibt Mensch-Aktion.',
        'App\Http\Controllers\ActionDraftController@complete' => 'D-140: Entwurf-Ausführung bleibt Mensch-Aktion.',
        'App\Http\Controllers\ContractController@close' => 'D-140: Vertragsabschluss versendet die Contract-Closed-Mail.',
        'App\Http\Controllers\ContractController@reopen' => 'D-140: interaktive Korrektur eines versehentlich vor Unterschrift geschlossenen Vertrags durch das Personal.',
        'App\Http\Controllers\ContractDownloadController@previewContractPdf' => 'D-140: die interaktive PDF-Vorschau im Management bleibt eine Mensch-Aktion; der Archiv-PDF-Bezug läuft über contract.download.',
        'App\Http\Controllers\ContractIdentityInvalidationController@invalidate' => 'D-140: die Ungültigerklärung versendet die Resign-Anfrage per Mail.',
        'App\Http\Controllers\ContractSignerController@resend' => 'D-140: erneuter Versand einer Einladungs-E-Mail; MCP versendet keine ausgehende Mail.',
        'App\Http\Controllers\ContractSignerCustomerController@save' => 'D-140: die dauerhafte Zuordnung eines geprüften Ausweisdokuments zu einem CRM-Kunden (inklusive Kundenanlage) bleibt Mensch-Aktion.',
        'App\Http\Controllers\ContractPreviewController@preview' => 'Die Vorschau ist eine schreibgeschützte Ansicht der Kundensignaturseite für den Admin-Browser und bleibt Mensch-Aktion.',
        'App\Http\Controllers\ContractWithdrawalManagementController@index' => 'Vertragswiderrufe sind interne Admin-Workflows und bleiben außerhalb von MCP.',
        'App\Http\Controllers\ContractWithdrawalManagementController@show' => 'Vertragswiderrufe sind interne Admin-Workflows und bleiben außerhalb von MCP.',
        'App\Http\Controllers\ContractWithdrawalManagementController@update' => 'Vertragswiderrufe sind interne Admin-Workflows und bleiben außerhalb von MCP.',
        'App\Http\Controllers\ContractWithdrawalManagementController@refund' => 'Erstattungen sind interne Admin-Aktionen und dürfen nicht über MCP ausgelöst werden.',
        'App\Http\Controllers\ContractWithdrawalManagementController@resendConfirmation' => 'Der Versand einer Widerrufsbestätigung bleibt eine interne Admin-Aktion.',
        'App\Http\Controllers\CustomerController@destroy' => 'D-140: endgültige Löschung.',
        'App\Http\Controllers\Ea\EaAssetController@destroy' => 'D-140: endgültige Löschung ohne Papierkorb.',
        'App\Http\Controllers\Ea\EaAssetGroupController@destroy' => 'D-140: endgültige Löschung ohne Papierkorb.',
        'App\Http\Controllers\Ea\EaClosingPreparationController@store' => 'D-140: die Nummernvergabe im Abschluss bleibt Mensch-Aktion (wie der Monatsabschluss).',
        'App\Http\Controllers\Ea\EaDocumentController@destroy' => 'D-140: endgültige Löschung samt Datei.',
        'App\Http\Controllers\Ea\EaDocumentIntakeController@takeover' => 'D-140: ea.document.manual_invoice_takeover bleibt Mensch-Aktion.',
        'App\Http\Controllers\Ea\EaDocumentPositionController@destroy' => 'D-140: endgültige Löschung.',
        'App\Http\Controllers\Ea\EaMonthController@close' => 'D-140: Monatsabschluss bleibt Mensch-Aktion.',
        'App\Http\Controllers\Ea\EaSignatureController@signAll' => 'D-140: sign-all bleibt Mensch-Aktion.',
        'App\Http\Controllers\Ea\EaSignatureController@signAllPreview' => 'D-140: sign-all (Vorschau) bleibt Mensch-Aktion.',
        'App\Http\Controllers\Ea\EaTravelController@destroy' => 'D-140: endgültige Löschung der Reise samt Buchungen.',
        'App\Http\Controllers\FtpController@process' => 'FTP-Zugangsdaten sind Secrets; die Registry verbietet ftp-Handler.',
        'App\Http\Controllers\FtpController@setTarget' => 'FTP-Ziel und -Zugang sind Secrets; die Registry verbietet ftp-Handler.',
        'App\Http\Controllers\FtpController@status' => 'FTP-Status enthält Zugangsdaten; die Registry verbietet ftp-Handler.',
        'App\Http\Controllers\FtpCredentialController@changePassword' => 'Passwortwechsel ist eine Mensch-Aktion und ein Secret.',
        'App\Http\Controllers\FtpCredentialController@resetPassword' => 'Passwort-Reset ist eine Mensch-Aktion und ein Secret.',
        'App\Http\Controllers\FtpsCertificateController@download' => 'Zertifikatsdatei ist ein Secret.',
        'App\Http\Controllers\GalleryController@destroyGallery' => 'D-140: endgültige Löschung inklusive Foto-Dateien.',
        'App\Http\Controllers\InviteController@destroy' => 'D-140: Einladungswiderruf.',
        'App\Http\Controllers\InviteController@sendEmail' => 'D-140: Einladungsversand.',
        'App\Http\Controllers\LicenseCatalogController@destroyModifier' => 'D-140: endgültige Löschung.',
        'App\Http\Controllers\LicenseCatalogController@destroyUseCase' => 'D-140: endgültige Löschung.',
        'App\Http\Controllers\MailController@sendCustom' => 'D-140: Versandpfad.',
        'App\Http\Controllers\MailController@sendTest' => 'D-140: Versandpfad.',
        'App\Http\Controllers\ModelInviteController@destroy' => 'D-140: endgültige Löschung der Registrierungseinladung.',
        'App\Http\Controllers\ModelInviteController@store' => 'D-140: das Anlegen versendet bei E-Mail-Angabe eine Einladungsmail.',
        'App\Http\Controllers\ModelManagementController@destroyModel' => 'Der DSGVO-Hard-Delete bleibt ausgeschlossen.',
        'App\Http\Controllers\ModelManagementController@destroyPhoto' => 'D-140: endgültige Löschung.',
        'App\Http\Controllers\MolliePaymentCheckController@check' => 'Zahlungsdiagnose gegen Mollie; Payment-Tools sind per Entscheidung ausgeschlossen.',
        'App\Http\Controllers\OrgController@destroy' => 'D-140: endgültige Löschung.',
        'App\Http\Controllers\OrgInviteController@invite' => 'D-140: Einladungsversand.',
        'App\Http\Controllers\PayoutController@adminIndex' => 'Payouts sind per Entscheidung ausgeschlossen.',
        'App\Http\Controllers\PayoutController@approveStatement' => 'Payouts sind per Entscheidung ausgeschlossen.',
        'App\Http\Controllers\PayoutController@calculate' => 'Payout-Berechnung ist eine Mensch-Aktion (#357-Entscheidung).',
        'App\Http\Controllers\PayoutController@markAsPaid' => 'Payouts sind per Entscheidung ausgeschlossen.',
        'App\Http\Controllers\QuoteController@sendQuote' => 'D-140: Angebotsversand.',
        'App\Http\Controllers\UserController@destroy' => 'D-140: endgültige Löschung inklusive FTP-Revoke.',
        'App\Http\Controllers\UserController@store' => 'D-140: das Anlegen versendet die Aktivierungsmail.',
        'App\Http\Controllers\VolumePresetController@destroy' => 'D-140: endgültige Löschung.',
    ];

    /** @return array<string, array{0: string, 1: string}> */
    public static function exclusionCases(): array
    {
        $cases = [];
        foreach (self::EXCLUSIONS as $action => $reason) {
            $cases[$action] = [$action, $reason];
        }

        return $cases;
    }

    public function test_every_management_action_is_covered_or_named_as_excluded(): void
    {
        $handlers = $this->toolHandlerKeys();
        $uncovered = [];

        foreach ($this->managementActions() as $action => $keys) {
            if (array_intersect($keys, array_keys($handlers)) !== []) {
                continue;
            }
            if (isset(self::EXCLUSIONS[$action])) {
                continue;
            }
            $uncovered[] = $action.' ('.implode(', ', $keys).')';
        }

        sort($uncovered);
        $this->assertSame([], $uncovered, "Unklassifizierte Management-Aktionen:\n".implode("\n", $uncovered));
    }

    #[DataProvider('exclusionCases')]
    public function test_each_exclusion_names_a_real_uncovered_action(string $action, string $reason): void
    {
        $this->assertNotSame('', trim($reason), $action.' hat keinen Grund.');

        $actions = $this->managementActions();
        $this->assertArrayHasKey($action, $actions, $action.' existiert nicht mehr als Management-Route.');
        $this->assertSame(
            [],
            array_intersect($actions[$action], array_keys($this->toolHandlerKeys())),
            $action.' ist inzwischen durch ein Tool abgedeckt und muss aus der Ausschlussliste fallen.',
        );
    }

    public function test_every_tool_handler_resolves_to_an_existing_route(): void
    {
        $routes = [];
        foreach (Route::getRoutes() as $route) {
            $uri = $route->uri();
            if (! str_starts_with($uri, 'api/')) {
                continue;
            }
            foreach ($route->methods() as $method) {
                if ($method === 'HEAD' || $method === 'OPTIONS') {
                    continue;
                }
                $routes[$this->key($method, $uri)] = true;
            }
        }

        $missing = [];
        foreach ($this->toolHandlerKeys() as $key => $tool) {
            if (! isset($routes[$key])) {
                $missing[] = $tool.' => '.$key;
            }
        }
        sort($missing);

        $this->assertSame([], $missing, "Tools ohne Route:\n".implode("\n", $missing));
    }

    public function test_tool_names_are_unique(): void
    {
        $seen = [];
        foreach ($this->toolDefinitions() as $definition) {
            $name = (string) $definition['name'];
            $this->assertArrayNotHasKey($name, $seen, 'Doppelter Tool-Name: '.$name);
            $seen[$name] = true;
        }
    }

    /** @return array<string, list<string>> action => normalized verb+uri keys */
    private function managementActions(): array
    {
        $actions = [];
        foreach (Route::getRoutes() as $route) {
            $uri = $route->uri();
            if (! str_starts_with($uri, 'api/management/')) {
                continue;
            }
            foreach ($route->methods() as $method) {
                if ($method === 'HEAD' || $method === 'OPTIONS') {
                    continue;
                }
                $actions[$route->getActionName()][] = $this->key($method, $uri);
            }
        }

        return $actions;
    }

    /** @return array<string, string> normalized verb+uri => tool name */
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
