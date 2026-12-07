<?php

declare(strict_types=1);

namespace Tests\Feature\Mcp;

use App\Enums\UserRole;
use App\Models\McpAccessToken;
use App\Models\Role;
use App\Models\User;
use App\Services\Mcp\McpAccessTokenService;
use App\Services\Mcp\McpExecutionContext;
use App\Services\Mcp\McpToolDispatcher;
use App\Services\Mcp\OutboundSendBlockedException;
use Illuminate\Bus\Queueable;
use Illuminate\Contracts\Queue\ShouldQueue;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Mail\Mailable;
use Illuminate\Mail\Transport\ArrayTransport;
use Illuminate\Notifications\Messages\MailMessage;
use Illuminate\Notifications\Notification;
use Illuminate\Routing\Events\RouteMatched;
use Illuminate\Support\Facades\Event;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Notification as NotificationFacade;
use Illuminate\Support\Facades\Queue;
use Illuminate\Support\Facades\Route;
use Tests\TestCase;

/** D-140: the runtime gate covers mail, notifications and queued send jobs — only inside MCP. */
final class McpOutboundSendBlockTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        config()->set(['mail.default' => 'array', 'queue.default' => 'sync']);
    }

    private function arrayTransport(): ArrayTransport
    {
        $transport = app('mail.manager')->mailer()->getSymfonyTransport();
        self::assertInstanceOf(ArrayTransport::class, $transport);

        return $transport;
    }

    private function rawMail(): void
    {
        Mail::raw('Test', function ($message): void {
            $message->to('kunde@example.test')->subject('Test');
        });
    }

    public function test_mail_is_blocked_inside_the_context_but_works_outside_it(): void
    {
        $context = app(McpExecutionContext::class);
        $this->assertCount(0, $this->arrayTransport()->messages());

        try {
            $context->run(fn (): mixed => $this->rawMail());
            $this->fail('Mail::raw() muss im MCP-Kontext blockiert werden.');
        } catch (OutboundSendBlockedException $exception) {
            $this->assertSame('Über MCP wird keine Benachrichtigung versendet.', $exception->getMessage());
        }
        $this->assertCount(0, $this->arrayTransport()->messages());
        $this->assertFalse($context->isActive());

        $this->rawMail();
        $this->assertCount(1, $this->arrayTransport()->messages());
    }

    public function test_a_notification_is_blocked_inside_the_context(): void
    {
        $context = app(McpExecutionContext::class);

        try {
            $context->run(function (): void {
                NotificationFacade::route('mail', 'kunde@example.test')->notify(new McpBlockTestNotification);
            });
            $this->fail('Eine Notification muss im MCP-Kontext blockiert werden.');
        } catch (OutboundSendBlockedException $exception) {
            $this->assertSame('Über MCP wird keine Benachrichtigung versendet.', $exception->getMessage());
        }

        $this->assertCount(0, $this->arrayTransport()->messages());
        $this->assertFalse($context->isActive());
    }

    public function test_queued_mail_is_blocked_but_a_normal_job_remains_allowed(): void
    {
        $context = app(McpExecutionContext::class);

        try {
            $context->run(function (): void {
                Mail::to('kunde@example.test')->queue(new McpBlockTestMailable);
            });
            $this->fail('Ein SendQueuedMailable muss beim Queue-Push blockiert werden.');
        } catch (OutboundSendBlockedException $exception) {
            $this->assertSame('Über MCP wird keine Benachrichtigung versendet.', $exception->getMessage());
        }
        $this->assertCount(0, $this->arrayTransport()->messages());

        $ran = false;
        $context->run(function () use (&$ran): void {
            Queue::push(new McpBlockTestJob);
            $ran = true;
        });

        $this->assertTrue($ran);
        $this->assertFalse($context->isActive());
    }

    public function test_the_dispatcher_reports_a_blocked_send_as_a_structured_tool_error(): void
    {
        // The tool itself is read-only; this listener simulates a future tool
        // reaching a send path and proves the dispatcher does not mask it.
        Event::listen(RouteMatched::class, function (RouteMatched $event): void {
            if ($event->request->path() === 'api/notifications/preferences') {
                $this->rawMail();
            }
        });

        [$token] = $this->issueToken(['notification.read']);
        $result = app(McpToolDispatcher::class)->call($token, 'notification.preferences_get', []);

        $this->assertTrue($result['isError']);
        $this->assertSame('error', $result['structuredContent']['status']);
        $this->assertSame('Über MCP wird keine Benachrichtigung versendet.', $result['structuredContent']['error']);
        $this->assertCount(0, $this->arrayTransport()->messages());
        $this->assertFalse(app(McpExecutionContext::class)->isActive());
    }

    public function test_a_normal_http_request_still_sends_mail(): void
    {
        Route::get('/__mcp-safety-http-mail', function () {
            $this->rawMail();

            return response('ok');
        });

        $this->get('/__mcp-safety-http-mail')->assertOk();

        $this->assertCount(1, $this->arrayTransport()->messages());
        $this->assertFalse(app(McpExecutionContext::class)->isActive());
    }

    /** @param  list<string>  $scopes @return array{0: McpAccessToken, 1: string} */
    private function issueToken(array $scopes): array
    {
        $user = User::factory()->create(['brand' => 'rp']);
        $user->roles()->attach(Role::firstOrCreate(['name' => UserRole::SUPER_ADMIN->value]));

        return app(McpAccessTokenService::class)->issue('Testzugang', null, $scopes, $user);
    }
}

final class McpBlockTestJob implements ShouldQueue
{
    use Queueable;

    public function handle(): void
    {
        // A non-send job is not the portal's notification path.
    }
}

final class McpBlockTestNotification extends Notification
{
    public function via(object $notifiable): array
    {
        return ['mail'];
    }

    public function toMail(object $notifiable): MailMessage
    {
        return (new MailMessage)->line('Test');
    }
}

final class McpBlockTestMailable extends Mailable
{
    public function build(): self
    {
        return $this->html('<p>Test</p>');
    }
}
