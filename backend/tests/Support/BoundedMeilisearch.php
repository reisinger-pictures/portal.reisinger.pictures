<?php

namespace Tests\Support;

use DateTimeImmutable;
use DateTimeInterface;
use GuzzleHttp\Client as GuzzleClient;
use Illuminate\Support\Facades\Http;
use InvalidArgumentException;
use Psr\Http\Client\ClientInterface;
use Psr\Http\Message\RequestInterface;
use Psr\Http\Message\ResponseInterface;
use RuntimeException;
use Throwable;

final class BoundedMeilisearch implements ClientInterface
{
    private const DEFAULT_TIMEOUT_MS = 5000;

    private const TASK_PAGE_SIZE = 100;

    private ?int $deadlineNanoseconds = null;

    private ?string $operationName = null;

    /**
     * Run all Meilisearch work in one operation under one monotonic deadline.
     */
    public function withinBudget(int $timeoutMilliseconds, string $operation, callable $callback): mixed
    {
        if ($timeoutMilliseconds < 1) {
            throw new InvalidArgumentException('A Meilisearch budget must be at least one millisecond.');
        }

        $previousDeadline = $this->deadlineNanoseconds;
        $previousOperation = $this->operationName;
        $deadline = hrtime(true) + $timeoutMilliseconds * 1_000_000;

        if ($previousDeadline !== null) {
            $deadline = min($deadline, $previousDeadline);
        }

        $this->deadlineNanoseconds = $deadline;
        $this->operationName = $previousOperation ?? $operation;

        try {
            $result = $callback();
            $this->remainingSeconds();

            return $result;
        } finally {
            $this->deadlineNanoseconds = $previousDeadline;
            $this->operationName = $previousOperation;
        }
    }

    /**
     * Sync the configured Scout index settings using deadline-aware requests.
     */
    public function syncConfiguredIndexSettings(): void
    {
        if (config('scout.driver') !== 'meilisearch') {
            return;
        }

        $settingsByModel = (array) config('scout.meilisearch.index-settings', []);
        if ($settingsByModel === []) {
            return;
        }

        // Start slightly before the first settings request so a rounded
        // enqueuedAt timestamp cannot make an in-window task look older.
        $windowStart = (new DateTimeImmutable('now'))->modify('-1 second');
        $indexUids = [];

        foreach ($settingsByModel as $name => $settings) {
            if (! is_array($settings)) {
                $name = (string) $settings;
                $settings = [];
            }

            if (class_exists($name)) {
                $model = new $name;
                if (! method_exists($model, 'indexableAs')) {
                    throw new RuntimeException("Configured Scout model {$name} does not expose indexableAs().");
                }

                $indexUid = $model->indexableAs();
            } else {
                $prefix = (string) config('scout.prefix');
                $indexUid = str_starts_with($name, $prefix) ? $name : $prefix.$name;
            }

            $index = $this->request(
                'GET',
                '/indexes/'.rawurlencode($indexUid),
                operation: "index existence check for {$indexUid}",
                allowNotFound: true,
            );
            if ($index === null) {
                $createOperation = "index creation for {$indexUid}";
                $created = $this->request(
                    'POST',
                    '/indexes',
                    // Explicit primary key: inference is ambiguous for the
                    // configured models (Customer documents also carry `uid`,
                    // Photo documents `gallery_id` — both end in `id`), so a
                    // fresh index rejects the first batch whenever such a
                    // field is non-null (see #559).
                    body: ['uid' => $indexUid, 'primaryKey' => 'id'],
                    operation: $createOperation,
                );
                $this->waitForTask($this->taskUid($created, $createOperation), $createOperation);
            } elseif (($index['primaryKey'] ?? null) !== 'id') {
                // Index exists but its primary key was never set (e.g. it was
                // auto-created by a document batch before this sync ran).
                // Set it explicitly while the index is still empty here;
                // a mismatch on a populated index fails loudly in waitForTask.
                $updateOperation = "primary key update for {$indexUid}";
                $updated = $this->request(
                    'PATCH',
                    '/indexes/'.rawurlencode($indexUid),
                    body: ['primaryKey' => 'id'],
                    operation: $updateOperation,
                );
                $this->waitForTask($this->taskUid($updated, $updateOperation), $updateOperation);
            }

            $this->request(
                'PATCH',
                '/indexes/'.rawurlencode($indexUid).'/settings',
                body: $settings,
                operation: "settings update for index {$indexUid}",
            );
            $indexUids[] = $indexUid;
        }

        $this->waitForTasks(
            array_values(array_unique($indexUids)),
            $windowStart,
            (new DateTimeImmutable('now'))->modify('+1 second'),
            'Scout index settings',
        );
    }

    /**
     * Add documents through the bounded transport and return their task uid.
     *
     * @param  list<array<string, mixed>>  $documents
     */
    public function addDocuments(string $indexUid, array $documents): int|string
    {
        $payload = $this->request(
            'POST',
            '/indexes/'.rawurlencode($indexUid).'/documents',
            body: $documents,
            operation: "document indexing for index {$indexUid}",
        );

        return $this->taskUid($payload, "document indexing for index {$indexUid}");
    }

    /**
     * Wait for all tasks in a fixed index-and-time window.
     *
     * @param  list<string>  $indexUids
     */
    public function waitForTasks(
        array $indexUids,
        DateTimeInterface $windowStart,
        DateTimeInterface $windowEnd,
        string $operation,
    ): void {
        if ($indexUids === []) {
            return;
        }

        $start = DateTimeImmutable::createFromInterface($windowStart);
        $end = DateTimeImmutable::createFromInterface($windowEnd);

        // Meilisearch `/tasks` paginates by descending task-uid cursor
        // (`from`), not by offset: `from=0` lists nothing current, which
        // would silently skip every pending task. List by pending status
        // instead and re-list after each wait round, so tasks enqueued
        // just before the wait are picked up on the next round. The local
        // window check keeps adjacent operations out of this wait set.
        while (true) {
            $pendingUids = [];

            foreach ($this->taskResults([
                'indexUids' => implode(',', $indexUids),
                'statuses' => 'enqueued,processing',
                'limit' => self::TASK_PAGE_SIZE,
            ], $operation) as $task) {
                $taskTime = $this->taskEnqueuedAt($task, $operation);

                if ($taskTime < $start || $taskTime > $end) {
                    continue;
                }

                $pendingUids[] = $task['uid'];
            }

            if ($pendingUids === []) {
                break;
            }

            foreach (array_values(array_unique($pendingUids)) as $uid) {
                $this->waitForTask($uid, $operation);
            }

            $this->remainingSeconds();
        }

        // A task that failed before the first listing must fail this
        // operation loudly instead of letting the following search or
        // assertion report a misleading empty result.
        foreach ($this->taskResults([
            'indexUids' => implode(',', $indexUids),
            // Task timestamps can have millisecond precision. Expand the
            // API query slightly, then enforce the exact bounds locally.
            'afterEnqueuedAt' => $start->modify('-1 second')->format(DateTimeInterface::RFC3339_EXTENDED),
            'beforeEnqueuedAt' => $end->modify('+1 second')->format(DateTimeInterface::RFC3339_EXTENDED),
            'limit' => 1000,
        ], $operation) as $task) {
            $taskTime = $this->taskEnqueuedAt($task, $operation);

            if ($taskTime < $start || $taskTime > $end) {
                continue;
            }

            $status = $task['status'] ?? null;
            if ($status === 'failed' || $status === 'canceled') {
                throw new RuntimeException(
                    "Meilisearch {$operation} task {$task['uid']} ended with status {$status}"
                    .$this->taskFailureDetails($task).'.',
                );
            }
        }

        $this->remainingSeconds();
    }

    /**
     * List tasks through the bounded transport and return validated rows.
     *
     * @param  array<string, mixed>  $query
     * @return list<array<string, mixed>>
     */
    private function taskResults(array $query, string $operation): array
    {
        $page = $this->request(
            'GET',
            '/tasks',
            query: $query,
            operation: "{$operation} task listing",
        );
        $tasks = $page['results'] ?? null;
        if (! is_array($tasks)) {
            throw new RuntimeException("Meilisearch {$operation} task listing returned no results array.");
        }

        foreach ($tasks as $task) {
            if (! is_array($task) || (! is_int($task['uid'] ?? null) && ! is_string($task['uid'] ?? null))) {
                throw new RuntimeException("Meilisearch {$operation} task listing returned a task without a valid uid.");
            }
        }

        return array_values($tasks);
    }

    /**
     * @param  array<string, mixed>  $task
     */
    private function taskEnqueuedAt(array $task, string $operation): DateTimeImmutable
    {
        $enqueuedAt = $task['enqueuedAt'] ?? null;
        if (! is_string($enqueuedAt)) {
            throw new RuntimeException("Meilisearch {$operation} task {$task['uid']} has no enqueuedAt timestamp.");
        }

        try {
            return new DateTimeImmutable($enqueuedAt);
        } catch (Throwable $exception) {
            throw new RuntimeException(
                "Meilisearch {$operation} task {$task['uid']} has an invalid enqueuedAt timestamp.",
                previous: $exception,
            );
        }
    }

    /**
     * Send Meilisearch SDK requests with the current operation's remaining
     * wall-clock budget. No SDK call is allowed outside an explicit budget.
     */
    public function sendRequest(RequestInterface $request): ResponseInterface
    {
        $remainingSeconds = $this->remainingSeconds();
        $requestTimeout = $remainingSeconds * 0.9;
        $client = new GuzzleClient([
            'connect_timeout' => min(0.25, $requestTimeout),
            'timeout' => $requestTimeout,
        ]);
        $response = $client->sendRequest($request);
        $this->remainingSeconds();

        return $response;
    }

    /**
     * @param  array<string, mixed>  $query
     * @param  array<mixed>|null  $body
     * @return array<string, mixed>|null
     */
    private function request(
        string $method,
        string $path,
        array $query = [],
        ?array $body = null,
        string $operation = 'request',
        bool $allowNotFound = false,
    ): ?array {
        $host = rtrim((string) config('scout.meilisearch.host'), '/');
        if ($host === '') {
            throw new RuntimeException("MEILISEARCH_HOST is empty during {$operation}.");
        }

        $request = Http::acceptJson();
        $key = config('scout.meilisearch.key');
        if (is_string($key) && $key !== '') {
            $request = $request->withToken($key);
        }

        $remainingSeconds = $this->remainingSeconds();
        $requestTimeout = $remainingSeconds * 0.9;
        $request = $request
            ->connectTimeout(min(0.25, $requestTimeout))
            ->timeout($requestTimeout);
        $options = ['query' => $query];
        if ($body !== null) {
            $options['json'] = $body;
        }

        try {
            $response = $request->send($method, $host.$path, $options);
        } catch (Throwable $exception) {
            throw new RuntimeException(
                sprintf('Meilisearch %s request failed: %s', $operation, $exception->getMessage()),
                previous: $exception,
            );
        }

        $this->remainingSeconds();
        if ($allowNotFound && $response->status() === 404) {
            return null;
        }

        if (! $response->successful()) {
            throw new RuntimeException(sprintf(
                'Meilisearch %s request returned HTTP %d.',
                $operation,
                $response->status(),
            ));
        }

        $payload = $response->json();
        if (! is_array($payload)) {
            throw new RuntimeException("Meilisearch {$operation} request returned invalid JSON.");
        }

        return $payload;
    }

    private function waitForTask(int|string $uid, string $operation): void
    {
        $path = '/tasks/'.rawurlencode((string) $uid);

        while (true) {
            $task = $this->request('GET', $path, operation: "{$operation} task {$uid}");
            $status = $task['status'] ?? null;

            if ($status === 'succeeded') {
                return;
            }

            if ($status === 'failed' || $status === 'canceled') {
                throw new RuntimeException(
                    "Meilisearch {$operation} task {$uid} ended with status {$status}"
                    .$this->taskFailureDetails($task).'.',
                );
            }

            if ($status !== 'enqueued' && $status !== 'processing') {
                throw new RuntimeException(sprintf(
                    'Meilisearch %s task %s returned unexpected status %s.',
                    $operation,
                    $uid,
                    var_export($status, true),
                ));
            }

            $remainingSeconds = $this->remainingSeconds();
            usleep(min(50_000, max(1, (int) floor($remainingSeconds * 1_000_000))));
            $this->remainingSeconds();
        }
    }

    /**
     * Format optional task error details for failure diagnostics.
     *
     * @param  array<string, mixed>  $task
     */
    private function taskFailureDetails(array $task): string
    {
        $error = $task['error'] ?? null;
        if (! is_array($error)) {
            return '';
        }

        $details = [];
        foreach (['code', 'message'] as $key) {
            $value = $error[$key] ?? null;
            if (is_string($value) && trim($value) !== '') {
                $details[] = "{$key}: ".trim($value);
            }
        }

        return $details === [] ? '' : ' ('.implode(', ', $details).')';
    }

    /**
     * @param  array<string, mixed>  $payload
     */
    private function taskUid(array $payload, string $operation): int|string
    {
        $uid = $payload['taskUid'] ?? $payload['uid'] ?? null;
        if (! is_int($uid) && ! is_string($uid)) {
            throw new RuntimeException("Meilisearch {$operation} response had no valid task uid.");
        }

        return $uid;
    }

    private function remainingSeconds(): float
    {
        if ($this->deadlineNanoseconds === null) {
            throw new RuntimeException('Meilisearch HTTP requests require an active operation budget.');
        }

        $remainingSeconds = ($this->deadlineNanoseconds - hrtime(true)) / 1_000_000_000;
        if ($remainingSeconds <= 0) {
            $operation = $this->operationName ?? 'operation';
            throw new RuntimeException(
                sprintf('Timed out after %d ms during Meilisearch %s.', self::DEFAULT_TIMEOUT_MS, $operation),
            );
        }

        return $remainingSeconds;
    }
}
