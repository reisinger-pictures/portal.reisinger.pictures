<?php

declare(strict_types=1);

namespace Tests\Unit\Mcp;

use App\Services\Mcp\McpExecutionContext;
use PHPUnit\Framework\TestCase;
use RuntimeException;

/** D-140: the marker used by the central send gate must be strictly scoped. */
final class McpExecutionContextTest extends TestCase
{
    public function test_it_is_inactive_outside_and_active_inside_a_run(): void
    {
        $context = new McpExecutionContext;

        $this->assertFalse($context->isActive());
        $inside = $context->run(function () use ($context): bool {
            $this->assertTrue($context->isActive());

            return $context->isActive();
        });
        $this->assertTrue($inside);
        $this->assertFalse($context->isActive());
    }

    public function test_a_throwing_callback_resets_the_marker(): void
    {
        $context = new McpExecutionContext;

        try {
            $context->run(function (): void {
                throw new RuntimeException('Handler fehlgeschlagen');
            });
            $this->fail('Die Exception aus dem Callback muss weitergegeben werden.');
        } catch (RuntimeException $exception) {
            $this->assertSame('Handler fehlgeschlagen', $exception->getMessage());
        }

        $this->assertFalse($context->isActive());
    }

    public function test_nested_runs_keep_the_marker_active_until_the_outermost_one_ends(): void
    {
        $context = new McpExecutionContext;

        $context->run(function () use ($context): void {
            $this->assertTrue($context->isActive());

            $context->run(function () use ($context): void {
                $this->assertTrue($context->isActive());

                $this->assertTrue($context->run(fn (): bool => $context->isActive()));
            });

            $this->assertTrue($context->isActive());
        });

        $this->assertFalse($context->isActive());
    }
}
