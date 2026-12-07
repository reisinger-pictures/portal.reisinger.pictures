<?php

declare(strict_types=1);

namespace App\Providers;

use App\Services\Mcp\McpExecutionContext;
use App\Services\Mcp\OutboundSendBlockedException;
use Illuminate\Mail\Events\MessageSending;
use Illuminate\Mail\SendQueuedMailable;
use Illuminate\Notifications\Events\NotificationSending;
use Illuminate\Notifications\SendQueuedNotifications;
use Illuminate\Queue\Events\JobQueueing;
use Illuminate\Support\Facades\Event;
use Illuminate\Support\ServiceProvider;

/**
 * D-140: one runtime gate for every outbound notification path.
 *
 * The catalogue review keeps notification tools out of the tool map; this
 * listener additionally binds a *future* tool that reaches a send path. It is
 * scoped to an active MCP call, so all other portal mail stays unchanged.
 */
final class McpSafetyServiceProvider extends ServiceProvider
{
    public function register(): void
    {
        $this->app->singleton(McpExecutionContext::class);
    }

    public function boot(): void
    {
        // Synchronous mail and real-time notifications: the event is the last
        // point before the message reaches a channel.
        Event::listen(MessageSending::class, function (): void {
            $this->assertNoOutboundSend();
        });
        Event::listen(NotificationSending::class, function (): void {
            $this->assertNoOutboundSend();
        });

        // A queued mailable/notification has not sent anything yet when it is
        // pushed; stop it at the queue boundary instead of inside a worker
        // where the MCP marker no longer exists.
        Event::listen(JobQueueing::class, function (JobQueueing $event): void {
            if (! $event->job instanceof SendQueuedMailable
                && ! $event->job instanceof SendQueuedNotifications) {
                return;
            }

            $this->assertNoOutboundSend();
        });
    }

    private function assertNoOutboundSend(): void
    {
        if ($this->app->make(McpExecutionContext::class)->isActive()) {
            throw new OutboundSendBlockedException;
        }
    }
}
