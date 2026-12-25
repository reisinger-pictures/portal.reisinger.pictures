<?php

declare(strict_types=1);

namespace Tests\Feature\Mcp;

use App\Services\Mcp\McpToolRegistry;
use ReflectionClass;
use RuntimeException;
use Tests\TestCase;

/**
 * #537 bidirectional CLI ↔ MCP catalog parity (Web-MCP §8, #535).
 *
 * `cli/portal-mcp/catalog.json` and `catalog.blood` are generated from
 * `McpToolRegistry::TOOLS`; this gate compares every field of every declared
 * tool in both directions, so a missing, orphan or undeclared tool/schema drift
 * fails. The command surface is checked against `docs/cli/portal-mcp.md` and
 * `cli/portal-mcp/main.blood`, including the browser-session-only
 * administration boundary and the #536 setup-page commands.
 */
final class McpCliCatalogParityTest extends TestCase
{
    private const COMMANDS = ['login', 'logout', 'status', 'tools', 'call', 'setup'];

    private const FLAGS = ['--version', '--help', '--url', '--secret-stdin', '--secret', '--force', '--config', '--arg', '--json'];

    public function test_cli_catalog_matches_the_registry_in_both_directions_with_full_field_equality(): void
    {
        $expected = $this->registryCatalog();
        $actual = $this->cliCatalog();

        $this->assertSame(count($expected), count($actual), 'CLI-Katalog und Registry haben unterschiedliche Tool-Anzahl.');
        $this->assertSame($expected, $actual, 'CLI-Katalog weicht von McpToolRegistry::TOOLS ab.');

        $names = array_column($actual, 'name');
        $sorted = $names;
        sort($sorted, SORT_STRING);
        $this->assertSame($sorted, $names, 'CLI-Katalog ist nicht nach Tool-Namen sortiert.');
        $this->assertSame($names, array_values(array_unique($names)), 'Doppelte Tool-Namen im CLI-Katalog.');
    }

    /**
     * `call <tool>` validates against `find_entry(tool)` in the embedded
     * `CATALOG_JSON`. Every declared tool must therefore be callable through
     * `portal-mcp call <tool>`, and no undeclared tool can be reached.
     */
    public function test_call_covers_every_declared_tool(): void
    {
        $expected = $this->registryCatalog();
        $byName = [];
        foreach ($this->cliCatalog() as $entry) {
            $byName[$entry['name']] = $entry;
        }

        foreach ($expected as $tool) {
            $name = $tool['name'];
            $this->assertArrayHasKey($name, $byName, $name.' fehlt im CLI-Katalog für `portal-mcp call <tool>`.');
            $this->assertSame($tool, $byName[$name], $name.' weicht im CLI-Katalog ab.');
        }
        $this->assertSame(array_column($expected, 'name'), array_keys($byName));

        $main = $this->mainBlood();
        $this->assertStringContainsString('find_entry(tool)', $main);
        $this->assertStringContainsString('validate_call_args(entry, args)', $main);
        $this->assertStringContainsString('build_call_body(tool, args)', $main);
    }

    public function test_blood_manifest_matches_the_checked_in_json_catalog(): void
    {
        $json = $this->cliCatalogJson();
        $blood = $this->cliBlood('catalog.blood');

        $start = strpos($blood, 'pub const CATALOG_JSON: str = r#"');
        $end = strpos($blood, '"#', $start === false ? 0 : $start);
        $this->assertNotFalse($start, 'CATALOG_JSON fehlt in catalog.blood.');
        $this->assertNotFalse($end, 'CATALOG_JSON ist nicht terminiert.');

        $embedded = substr($blood, $start + strlen('pub const CATALOG_JSON: str = r#"'), $end - $start - strlen('pub const CATALOG_JSON: str = r#"'));
        $this->assertSame($json, $embedded, 'catalog.blood und catalog.json sind auseinandergelaufen.');
        $this->assertStringContainsString(
            'std.json.decode<Vec<CatalogEntry>>(CATALOG_JSON)?',
            $this->cliBlood('catalog_ops.blood'),
            'call <tool> validiert nicht gegen das eingebettete Manifest.',
        );
    }

    public function test_cli_command_contract_matches_documentation_and_dispatch(): void
    {
        $main = $this->mainBlood();
        $docs = $this->docs();

        foreach (self::COMMANDS as $command) {
            $this->assertStringContainsString('portal-mcp '.$command.' ', $main, $command.' fehlt in der CLI-Usage.');
            $this->assertStringContainsString('"'.$command.'" => cmd_'.$command.'(rest)?', $main, $command.' fehlt im Dispatch.');
            $this->assertMatchesRegularExpression(
                '/^portal-mcp '.preg_quote($command, '/').'(?: |$)/m',
                $docs,
                $command.' fehlt in docs/cli/portal-mcp.md.',
            );
        }

        foreach (self::FLAGS as $flag) {
            $this->assertStringContainsString($flag, $main, $flag.' fehlt in main.blood.');
            $this->assertStringContainsString($flag, $docs, $flag.' fehlt in docs/cli/portal-mcp.md.');
        }

        // Bidirectional command surface: no undocumented CLI-only command.
        preg_match_all('/^\s*"([a-z-]+)" => cmd_[a-z_]+\(rest\)\?/m', $main, $arms);
        $this->assertSame(self::COMMANDS, $arms[1], 'main.blood deklariert einen undokumentierten Zusatzbefehl.');

        preg_match_all('/^portal-mcp ([a-z][a-z-]*)(?: |$)/m', $docs, $docCommands);
        $uniqueDocCommands = array_values(array_unique($docCommands[1]));
        sort($uniqueDocCommands, SORT_STRING);
        $expectedCommands = self::COMMANDS;
        sort($expectedCommands, SORT_STRING);
        $this->assertSame($expectedCommands, $uniqueDocCommands, 'Doku und Dispatch haben unterschiedliche Befehle.');

        $this->assertStringContainsString('EXIT_OK', $main);
        $this->assertStringContainsString('usage_err', $main);
    }

    public function test_runtime_cli_has_no_token_admin_command_and_no_database_shortcut(): void
    {
        $main = $this->mainBlood();
        $docs = $this->docs();

        foreach (['tokens', 'reveal', 'create-token', 'admin', 'manage-tokens'] as $forbidden) {
            $this->assertDoesNotMatchRegularExpression(
                '/"'.preg_quote($forbidden, '/').'" => cmd_/',
                $main,
                'Laufzeit-CLI darf keinen Token-Admin-Befehl anbieten: '.$forbidden,
            );
        }

        $this->assertStringNotContainsString('/api/mcp/tokens', $main, 'CLI darf die Token-Verwaltungs-API nicht direkt aufrufen.');
        $this->assertStringNotContainsString('/api/management/', $main, 'CLI darf keine Management-Route direkt aufrufen.');
        $this->assertStringNotContainsString('/api/auth/', $main, 'CLI darf keine Auth-Route direkt aufrufen.');
        $this->assertStringContainsString('/mcp?setup=1', $main, 'CLI verweist auf die Browser-Setup-Seite.');

        foreach (['DB::', 'Eloquent', 'sqlite', 'pgsql', 'PDO', 'database'] as $shortcut) {
            $this->assertStringNotContainsString($shortcut, $main, 'CLI darf keinen DB-Kurzweg enthalten: '.$shortcut);
        }

        $this->assertStringContainsString('rpc_call(cfg, build_list_body())', $main, 'status/tools müssen über JSON-RPC laufen.');
        $this->assertStringContainsString('rpc_call(cfg, build_call_body(tool, args))', $main, 'call muss über JSON-RPC laufen.');
        $this->assertStringContainsString('Browser-session-only', $docs, 'Admin-Grenze fehlt in der CLI-Doku.');
    }

    public function test_setup_page_commands_match_the_cli_contract(): void
    {
        $path = $this->repoRoot().'/frontend/src/logic/mcpSetup.ts';
        if (! is_file($path)) {
            // #536 is merged shortly after this branch; the gate activates as
            // soon as the setup page exists on the tested branch.
            $this->markTestSkipped('frontend/src/logic/mcpSetup.ts (#536) ist auf diesem Branch noch nicht vorhanden.');
        }

        $source = (string) file_get_contents($path);
        $this->assertStringContainsString('MCP_SETUP_PATH = \'/mcp?setup=1\'', $source);
        $this->assertStringContainsString('portal-mcp login --url ', $source, 'Setup-Seite muss den CLI-Login-Befehl ausgeben.');
        $this->assertStringContainsString('--secret-stdin', $source, 'Setup-Seite muss den bevorzugten Stdin-Flag ausgeben.');
        $this->assertStringContainsString('const shellQuote', $source, 'Setup-Seite muss die URL shell-quoten.');
        $this->assertStringNotContainsString('/api/mcp/tokens', $source, 'Setup-Seite darf keine CLI-Token-Admin-Kommandos erzeugen.');

        $main = $this->mainBlood();
        $this->assertStringContainsString('"login" => cmd_login(rest)?', $main);
        $this->assertStringContainsString('"secret-stdin"', $main);
        $this->assertStringContainsString('"url"', $main);
        $this->assertStringContainsString('/mcp?setup=1', $main);
    }

    /** @return list<array{name: string, permission: string, required: list<string>, properties: array<string, string>}> */
    private function cliCatalog(): array
    {
        $decoded = json_decode($this->cliCatalogJson(), true, 512, JSON_THROW_ON_ERROR);
        $this->assertIsArray($decoded);

        return $decoded;
    }

    private function cliCatalogJson(): string
    {
        $path = $this->repoRoot().'/cli/portal-mcp/catalog.json';
        $this->assertFileExists($path);

        return (string) file_get_contents($path);
    }

    private function mainBlood(): string
    {
        return $this->cliBlood('main.blood');
    }

    private function cliBlood(string $filename): string
    {
        $path = $this->repoRoot().'/cli/portal-mcp/'.$filename;
        $this->assertFileExists($path);

        return (string) file_get_contents($path);
    }

    private function docs(): string
    {
        $path = $this->repoRoot().'/docs/cli/portal-mcp.md';
        $this->assertFileExists($path);

        return (string) file_get_contents($path);
    }

    private function repoRoot(): string
    {
        return dirname(base_path(), 1);
    }

    /** @return list<array{name: string, permission: string, required: list<string>, properties: array<string, string>}> */
    private function registryCatalog(): array
    {
        $tools = (new ReflectionClass(McpToolRegistry::class))->getConstant('TOOLS');
        if (! is_array($tools)) {
            throw new RuntimeException('McpToolRegistry::TOOLS is not an array.');
        }

        $entries = [];
        foreach ($tools as $permission => $group) {
            foreach ($group as $tool) {
                $properties = $tool['schema'];
                ksort($properties, SORT_STRING);
                $entries[] = [
                    'name' => (string) $tool['name'],
                    'permission' => (string) $permission,
                    'required' => array_values($tool['required']),
                    'properties' => $properties,
                ];
            }
        }
        usort($entries, static fn (array $a, array $b): int => strcmp($a['name'], $b['name']));

        return $entries;
    }
}
