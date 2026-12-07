<?php

declare(strict_types=1);

namespace App\Services;

use App\Models\ActionDraft;
use App\Models\User;
use App\Support\BrandRegistry;
use App\Support\PersistedMoney;
use Illuminate\Support\Facades\Log;
use Illuminate\Validation\ValidationException;
use Symfony\Component\HtmlSanitizer\HtmlSanitizer;
use Symfony\Component\HttpKernel\Exception\ConflictHttpException;

/**
 * Lifecycle of a pre-filled business action, with no delivery path at all.
 *
 * create/update/preview/delete only: there is no send() method, no Mail facade
 * and no queue dispatch. A human executes the action in the domain UI reached
 * through the confirmation URL.
 */
final class ActionDraftService
{
    /** @var array<string, list<string>> */
    private const ALLOWED_KEYS = [
        ActionDraft::ACTION_QUOTE => [
            'order_id', 'subject', 'body', 'context', 'custom_price_cents', 'rights_text',
        ],
        ActionDraft::ACTION_INVITE => [
            'gallery_slug', 'org_id', 'model_email', 'subject', 'body', 'context',
            'name', 'can_edit_metadata', 'invite_type', 'delivery', 'email',
        ],
        ActionDraft::ACTION_GALLERY_MAIL => ['gallery_slug', 'gallery_id', 'subject', 'body', 'context'],
        ActionDraft::ACTION_COLLECTIVE_INVOICE => ['org_id', 'subject', 'body', 'context'],
        ActionDraft::ACTION_CONTRACT_CLOSE => ['contract_id', 'subject', 'body', 'context'],
    ];

    /** @var array<string, list<string>> */
    private const REQUIRED_KEYS = [
        ActionDraft::ACTION_QUOTE => ['order_id'],
        ActionDraft::ACTION_GALLERY_MAIL => ['subject', 'body'],
        ActionDraft::ACTION_COLLECTIVE_INVOICE => ['org_id'],
        ActionDraft::ACTION_CONTRACT_CLOSE => ['contract_id'],
    ];

    /** @var array<string, list<string>> */
    private const TARGET_KEYS = [
        ActionDraft::ACTION_QUOTE => ['order_id'],
        ActionDraft::ACTION_INVITE => ['gallery_slug', 'org_id', 'model_email'],
        ActionDraft::ACTION_GALLERY_MAIL => ['gallery_slug', 'gallery_id'],
        ActionDraft::ACTION_COLLECTIVE_INVOICE => ['org_id'],
        ActionDraft::ACTION_CONTRACT_CLOSE => ['contract_id'],
    ];

    /** @var array<string, string> */
    private const ACTION_LABELS = [
        ActionDraft::ACTION_QUOTE => 'Angebot',
        ActionDraft::ACTION_INVITE => 'Einladung',
        ActionDraft::ACTION_GALLERY_MAIL => 'Galerie-Mail',
        ActionDraft::ACTION_COLLECTIVE_INVOICE => 'Sammelrechnung',
        ActionDraft::ACTION_CONTRACT_CLOSE => 'Vertragsabschluss',
    ];

    private const DENIED_KEY = '/(secret|password|passwort|token|api[_-]?key|private[_-]?key|credential|file[_-]?bytes|base64|binary|attach(ment)?)/i';

    private const DENIED_VALUE = '/(base64,|data:[^;]*;base64|begin [a-z ]*private key)/i';

    private const MAX_TEXT = 2000;

    private const MAX_LIST_ITEMS = 50;

    private const MAX_PAYLOAD_BYTES = 20000;

    /** Whole cents only; a quote link up to 1.000.000,00 € is enough headroom. */
    private const MAX_QUOTE_PRICE_CENTS = 100_000_000;

    /** German preview labels; unknown keys fall back to their raw name. */
    private const PREVIEW_LABELS = [
        'order_id' => 'Auftrag',
        'subject' => 'Betreff',
        'body' => 'Text',
        'custom_price_cents' => 'Angebotspreis',
        'rights_text' => 'Nutzungsrechte',
        'gallery_slug' => 'Galerie',
        'gallery_id' => 'Galerie',
        'org_id' => 'Organisation',
        'contract_id' => 'Vertrag',
        'model_email' => 'E-Mail',
        'context' => 'Kontext',
        'name' => 'Name',
        'can_edit_metadata' => 'Metadaten bearbeiten',
        'invite_type' => 'Einladungstyp',
        'delivery' => 'Zustellung',
        'email' => 'E-Mail',
    ];

    /** @var array<string, string|null> */
    private array $actorLabels = [];

    public function __construct(
        private readonly HtmlSanitizer $htmlSanitizer,
    ) {}

    /**
     * @param  array<string, mixed>  $data
     */
    public function create(array $data, User $actor): ActionDraft
    {
        $action = (string) ($data['action'] ?? '');
        $payload = $this->validatedPayload($action, $data['payload'] ?? null);

        $draft = new ActionDraft([
            'brand' => BrandRegistry::currentId(),
            'action' => $action,
            'payload' => $payload,
            'status' => ActionDraft::STATUS_DRAFT,
            'summary' => $this->summaryText($action, $payload, $data['summary'] ?? null),
            'created_by' => (string) $actor->getKey(),
        ]);
        $draft->save();

        Log::info('action_draft.created', [
            'draft_id' => (string) $draft->getKey(),
            'created_by' => (string) $actor->getKey(),
            'brand' => BrandRegistry::normalizeId($draft->brand),
            'action' => $action,
        ]);

        return $draft;
    }

    /**
     * Only a draft may change. `action` and `status` are never writable here:
     * the action is fixed at creation and execution stays a human domain action.
     *
     * @param  array<string, mixed>  $data
     */
    public function update(ActionDraft $draft, array $data): ActionDraft
    {
        if (! $draft->isDraft()) {
            throw new ConflictHttpException('Nur Entwürfe können bearbeitet werden.');
        }
        if (array_key_exists('action', $data) && (string) $data['action'] !== $draft->action) {
            throw ValidationException::withMessages([
                'action' => 'Die Aktion eines Entwurfs kann nicht geändert werden.',
            ]);
        }
        if (array_key_exists('status', $data)) {
            throw ValidationException::withMessages([
                'status' => 'Der Status eines Entwurfs kann hier nicht geändert werden.',
            ]);
        }

        $changes = [];
        if (array_key_exists('payload', $data)) {
            $changes['payload'] = $this->validatedPayload($draft->action, $data['payload']);
        }
        if (array_key_exists('summary', $data)) {
            $changes['summary'] = $this->summaryText($draft->action, $this->payloadOf($draft), $data['summary']);
        }

        $draft->update($changes);

        return $draft->refresh();
    }

    /**
     * Render-only view: no persistence, no queueing, no delivery.
     *
     * @return array{action: string, summary: string, payload_preview: string}
     */
    public function preview(ActionDraft $draft): array
    {
        $payload = $this->payloadOf($draft);

        return [
            'action' => $draft->action,
            'summary' => (string) ($draft->summary ?? ''),
            'payload_preview' => $this->payloadPreview($payload),
        ];
    }

    public function delete(ActionDraft $draft, User $actor): void
    {
        if (! $draft->isDraft()) {
            throw new ConflictHttpException('Nur Entwürfe können gelöscht werden.');
        }

        $draft->deleteBy($actor);
    }

    /**
     * Record that a human performed the action in the domain UI.
     *
     * Bookkeeping only: no message is queued and the portal cannot verify the
     * claim. Actions whose execution notifies a customer close as `sent`; a
     * contract close activates an artifact without a message, so it closes as
     * `published`. Both are human-only transitions; no MCP tool reaches them.
     */
    public function complete(ActionDraft $draft, User $actor): ActionDraft
    {
        if (! $draft->isDraft()) {
            throw new ConflictHttpException('Nur Entwürfe können als ausgeführt markiert werden.');
        }

        $status = $draft->action === ActionDraft::ACTION_CONTRACT_CLOSE
            ? ActionDraft::STATUS_PUBLISHED
            : ActionDraft::STATUS_SENT;

        // Conditional write: two concurrent confirmations must not both
        // succeed. Without the guard the later update would overwrite the
        // first one's status silently.
        $changed = $draft->newQuery()
            ->whereKey($draft->getKey())
            ->where('status', ActionDraft::STATUS_DRAFT)
            ->update([
                'status' => $status,
                'sent_by' => (string) $actor->getKey(),
                'sent_at' => now(),
            ]);
        if ($changed === 0) {
            throw new ConflictHttpException('Nur Entwürfe können als ausgeführt markiert werden.');
        }

        Log::info('action_draft.completed', [
            'draft_id' => (string) $draft->getKey(),
            'completed_by' => (string) $actor->getKey(),
            'brand' => BrandRegistry::normalizeId($draft->brand),
            'action' => $draft->action,
            'status' => $status,
        ]);

        return $draft->refresh();
    }

    /** A human drops a draft without executing it; nothing is sent either way. */
    public function cancel(ActionDraft $draft, User $actor): ActionDraft
    {
        if (! $draft->isDraft()) {
            throw new ConflictHttpException('Nur Entwürfe können abgebrochen werden.');
        }

        $changed = $draft->newQuery()
            ->whereKey($draft->getKey())
            ->where('status', ActionDraft::STATUS_DRAFT)
            ->update(['status' => ActionDraft::STATUS_CANCELLED]);
        if ($changed === 0) {
            throw new ConflictHttpException('Nur Entwürfe können abgebrochen werden.');
        }

        Log::info('action_draft.cancelled', [
            'draft_id' => (string) $draft->getKey(),
            'cancelled_by' => (string) $actor->getKey(),
            'brand' => BrandRegistry::normalizeId($draft->brand),
            'action' => $draft->action,
        ]);

        return $draft->refresh();
    }

    /**
     * @return array<string, mixed>
     */
    public function summary(ActionDraft $draft): array
    {
        $payload = $this->payloadOf($draft);
        $excerpt = $this->targetValue($draft->action, $payload);

        return [
            'id' => (string) $draft->getKey(),
            'action' => $draft->action,
            'status' => $draft->status,
            'summary' => (string) ($draft->summary ?? ''),
            'payload_excerpt' => $excerpt === '' ? null : mb_substr($excerpt, 0, 120),
            'created_at' => $draft->created_at?->toISOString(),
            'created_by' => $draft->created_by === null ? null : (string) $draft->created_by,
            'created_by_label' => $this->actorLabel($draft->created_by === null ? null : (string) $draft->created_by),
            'sent_at' => $draft->sent_at?->toISOString(),
        ];
    }

    /**
     * @return array<string, mixed>
     */
    public function full(ActionDraft $draft): array
    {
        return array_merge($this->summary($draft), [
            'payload' => $this->payloadOf($draft),
            'sent_by' => $draft->sent_by === null ? null : (string) $draft->sent_by,
        ]);
    }

    /**
     * @return array<string, mixed>
     */
    private function validatedPayload(string $action, mixed $payload): array
    {
        if (! array_key_exists($action, self::ALLOWED_KEYS)) {
            throw ValidationException::withMessages([
                'action' => 'Unbekannte Aktion. Zulässig: '.implode(', ', ActionDraft::ACTIONS).'.',
            ]);
        }
        if (! is_array($payload) || array_is_list($payload) && $payload !== []) {
            throw ValidationException::withMessages([
                'payload' => 'Der Payload muss ein Objekt mit den Feldern der Aktion sein.',
            ]);
        }

        $unknown = array_diff(array_keys($payload), self::ALLOWED_KEYS[$action]);
        if ($unknown !== []) {
            throw ValidationException::withMessages([
                'payload' => 'Unbekannte Payload-Felder: '.implode(', ', array_map('strval', $unknown)).'.',
            ]);
        }

        // Text leaves are bounded while cleaning. Rights text is different: an
        // overlong value must be rejected with a field error rather than
        // silently truncated, so the human sees that the draft was not stored.
        if ($action === ActionDraft::ACTION_QUOTE
            && array_key_exists('rights_text', $payload)
            && is_string($payload['rights_text'])
            && mb_strlen($payload['rights_text']) > self::MAX_TEXT) {
            throw ValidationException::withMessages([
                'payload.rights_text' => 'Die Nutzungsrechte dürfen höchstens '.self::MAX_TEXT.' Zeichen lang sein.',
            ]);
        }

        $clean = $this->cleanPayload($payload);

        $missing = [];
        foreach (self::REQUIRED_KEYS[$action] ?? [] as $key) {
            if (! array_key_exists($key, $clean) || $clean[$key] === '' || $clean[$key] === null) {
                $missing['payload.'.$key] = 'Für diese Aktion ist '.$key.' erforderlich.';
            }
        }
        if ($action === ActionDraft::ACTION_INVITE && $this->targetValue($action, $clean) === '') {
            $missing['payload'] = 'Für eine Einladung ist gallery_slug, org_id oder model_email erforderlich.';
        }
        if ($action === ActionDraft::ACTION_GALLERY_MAIL && $this->targetValue($action, $clean) === '') {
            $missing['payload'] = 'Für eine Galerie-Mail ist gallery_slug oder gallery_id erforderlich.';
        }
        if ($missing !== []) {
            throw ValidationException::withMessages($missing);
        }
        if ($action === ActionDraft::ACTION_INVITE) {
            $this->validateInvitePayload($clean);
        }
        if ($action === ActionDraft::ACTION_QUOTE) {
            $this->validateQuotePayload($clean);
        }

        $encoded = json_encode($clean);
        if ($encoded === false || strlen($encoded) > self::MAX_PAYLOAD_BYTES) {
            throw ValidationException::withMessages([
                'payload' => 'Der Payload ist zu gross.',
            ]);
        }

        return $clean;
    }

    /**
     * Invite prefills carry human-facing person data and rights. They are only
     * stored for the UI: no field here triggers a send or grants a permission.
     *
     * @param  array<string, mixed>  $payload
     */
    private function validateInvitePayload(array $payload): void
    {
        $errors = [];

        if (array_key_exists('name', $payload)
            && (! is_string($payload['name']) || mb_strlen($payload['name']) > 255)) {
            $errors['payload.name'] = 'Der Name darf höchstens 255 Zeichen lang sein.';
        }
        if (array_key_exists('can_edit_metadata', $payload) && ! is_bool($payload['can_edit_metadata'])) {
            $errors['payload.can_edit_metadata'] = 'Metadaten-Rechte müssen wahr oder falsch sein.';
        }
        if (array_key_exists('invite_type', $payload)) {
            $type = $payload['invite_type'];
            if (! is_string($type) || ! in_array($type, ['gallery', 'org', 'model'], true)) {
                $errors['payload.invite_type'] = 'Zulässig sind gallery, org und model.';
            } else {
                $targetKey = match ($type) {
                    'gallery' => 'gallery_slug',
                    'org' => 'org_id',
                    'model' => 'model_email',
                };
                $targetValue = trim((string) ($payload[$targetKey] ?? ''));
                $competing = array_diff(['gallery_slug', 'org_id', 'model_email'], [$targetKey]);
                $conflicting = array_filter(
                    $competing,
                    static fn (string $key): bool => trim((string) ($payload[$key] ?? '')) !== '',
                );
                if ($targetValue === '' || $conflicting !== []) {
                    // A declared type names exactly one target. Never keep a
                    // competing target: the confirmation link would otherwise
                    // open a different UI than the one the draft describes.
                    $errors['payload.invite_type'] = 'Der Einladungstyp passt nicht zum angegebenen Ziel. Bitte gib genau ein passendes Ziel an.';
                }
            }
        }
        if (array_key_exists('delivery', $payload)
            && (! is_string($payload['delivery']) || ! in_array($payload['delivery'], ['copy_link', 'email'], true))) {
            $errors['payload.delivery'] = 'Zulässig sind copy_link und email.';
        }
        if (array_key_exists('email', $payload)) {
            $email = $payload['email'];
            if ($email !== null && $email !== ''
                && (! is_string($email) || filter_var(trim($email), FILTER_VALIDATE_EMAIL) === false)) {
                $errors['payload.email'] = 'Bitte eine gültige E-Mail-Adresse angeben.';
            }
        }

        if ($errors !== []) {
            throw ValidationException::withMessages($errors);
        }
    }

    /**
     * Quote prefills carry the human's price and rights text into the order UI.
     * The price is stored as whole cents only: no float and no decimal string
     * may enter a persisted money value. Neither field sends anything.
     *
     * @param  array<string, mixed>  $payload
     */
    private function validateQuotePayload(array $payload): void
    {
        $errors = [];

        if (array_key_exists('custom_price_cents', $payload)) {
            $price = $payload['custom_price_cents'];
            if (! is_int($price) || $price < 1 || $price > self::MAX_QUOTE_PRICE_CENTS) {
                $errors['payload.custom_price_cents'] = 'Bitte einen Angebotspreis zwischen '
                    .PersistedMoney::formatEuroCents(1).' und '
                    .PersistedMoney::formatEuroCents(self::MAX_QUOTE_PRICE_CENTS)
                    .' als ganze Cent-Zahl angeben.';
            }
        }
        if (array_key_exists('rights_text', $payload)) {
            $rights = $payload['rights_text'];
            if ($rights !== null && (! is_string($rights) || mb_strlen($rights) > self::MAX_TEXT)) {
                $errors['payload.rights_text'] = 'Die Nutzungsrechte müssen Text sein und dürfen höchstens '
                    .self::MAX_TEXT.' Zeichen lang sein.';
            }
        }

        if ($errors !== []) {
            throw ValidationException::withMessages($errors);
        }
    }

    /**
     * @param  array<mixed>  $payload
     * @return array<string, mixed>
     */
    private function cleanPayload(array $payload): array
    {
        $clean = [];
        foreach ($payload as $key => $value) {
            $name = (string) $key;
            if (preg_match(self::DENIED_KEY, $name) === 1) {
                continue;
            }
            if ($name === 'can_edit_metadata' && in_array($value, [0, 1, '0', '1'], true)) {
                $value = (bool) $value;
            }
            if (is_array($value)) {
                $value = $name === 'context' ? $this->cleanMap($value) : $this->cleanList($value);
            }
            if (is_string($value)) {
                if (preg_match(self::DENIED_VALUE, $value) === 1) {
                    continue;
                }
                $value = mb_substr($value, 0, self::MAX_TEXT);
                if ($name === 'subject') {
                    // A subject is plain header text: no markup and no newline
                    // injection. Only the body is HTML and uses the sanitizer.
                    $value = trim((string) preg_replace('/[\r\n]+/u', ' ', strip_tags($value)));
                } elseif ($name === 'body' || $name === 'rights_text') {
                    // Both are rendered by a WYSIWYG in the quote UI; keep only
                    // the same allow-list of tags as for the message body.
                    $value = $this->htmlSanitizer->sanitize($value);
                }
            }
            if (! is_scalar($value) && ! is_array($value) && $value !== null) {
                continue;
            }
            $clean[$name] = $value;
        }

        return $clean;
    }

    /**
     * Structured metadata keeps its keys, but credentials and file bytes are
     * dropped recursively and text leaves are bounded.
     *
     * @param  array<mixed>  $values
     * @return array<mixed>
     */
    private function cleanMap(array $values): array
    {
        $clean = [];
        foreach ($values as $key => $value) {
            $name = (string) $key;
            if (preg_match(self::DENIED_KEY, $name) === 1) {
                continue;
            }
            if (is_array($value)) {
                $clean[$name] = $this->cleanMap($value);

                continue;
            }
            if (is_string($value)) {
                if (preg_match(self::DENIED_VALUE, $value) === 1) {
                    continue;
                }
                $clean[$name] = mb_substr($value, 0, self::MAX_TEXT);

                continue;
            }
            if (is_scalar($value) || $value === null) {
                $clean[$name] = $value;
            }
        }

        return $clean;
    }

    /**
     * @param  array<mixed>  $values
     * @return array<mixed>
     */
    private function cleanList(array $values): array
    {
        $clean = [];
        foreach (array_slice($values, 0, self::MAX_LIST_ITEMS) as $key => $value) {
            if (preg_match(self::DENIED_KEY, (string) $key) === 1) {
                continue;
            }
            if (is_array($value)) {
                $clean[] = $this->cleanList($value);

                continue;
            }
            if (is_string($value)) {
                if (preg_match(self::DENIED_VALUE, $value) === 1) {
                    continue;
                }
                $clean[] = mb_substr($value, 0, self::MAX_TEXT);
            }
        }

        return $clean;
    }

    private function summaryText(string $action, array $payload, mixed $override): string
    {
        if (is_string($override) && trim($override) !== '') {
            return mb_substr(trim(strip_tags($override)), 0, 255);
        }

        $target = $this->targetValue($action, $payload);
        $label = self::ACTION_LABELS[$action] ?? $action;

        if ($action === ActionDraft::ACTION_QUOTE) {
            // The order alone does not tell two quote drafts apart; the stored
            // cents are the distinguishing detail. Format only here at the
            // display boundary, exactly as payloadPreview() does.
            $cents = $payload['custom_price_cents'] ?? null;
            if (is_int($cents)) {
                $price = PersistedMoney::formatEuroCents($cents);
                $target = $target === '' ? $price : $target.' · '.$price;
            }
        }

        return mb_substr($target === '' ? $label : $label.' · '.$target, 0, 255);
    }

    /**
     * Names the one target a draft points at (for a quote: its order id). A
     * quote's price is a distinguishing detail rather than a second target:
     * summaryText() appends it as euro text, while this stays the single target
     * used by validation and the payload excerpt.
     *
     * @param  array<string, mixed>  $payload
     */
    private function targetValue(string $action, array $payload): string
    {
        foreach (self::TARGET_KEYS[$action] ?? [] as $key) {
            $value = $payload[$key] ?? null;
            if (is_scalar($value) && trim((string) $value) !== '') {
                return trim((string) $value);
            }
        }

        return '';
    }

    /**
     * Human-readable preview: only tags the frontend allow-list keeps
     * (`p`, `strong`, …). A `body` value is already sanitized HTML and is
     * rendered as such; every other value is escaped text.
     *
     * @param  array<string, mixed>  $payload
     */
    private function payloadPreview(array $payload): string
    {
        $html = '';
        foreach ($payload as $key => $value) {
            $label = self::PREVIEW_LABELS[$key] ?? (string) $key;
            if (($key === 'body' || $key === 'rights_text') && is_string($value)) {
                $html .= '<p><strong>'.e($label).'</strong></p>'.$this->htmlSanitizer->sanitize($value);

                continue;
            }
            if ($key === 'custom_price_cents' && is_int($value)) {
                // Cents stay internal; the review surface shows euro text.
                $html .= '<p><strong>'.e($label).':</strong> '.e(PersistedMoney::formatEuroCents($value)).'</p>';

                continue;
            }
            $html .= '<p><strong>'.e($label).':</strong> '.e($this->stringify($value)).'</p>';
        }

        return $html;
    }

    /** Display name of an actor; falls back to the e-mail, never to a raw UUID. */
    private function actorLabel(?string $userId): ?string
    {
        if ($userId === null || $userId === '') {
            return null;
        }
        if (! array_key_exists($userId, $this->actorLabels)) {
            $user = User::query()->select(['name', 'email'])->find($userId);
            $name = $user === null ? '' : trim((string) $user->name);
            $this->actorLabels[$userId] = $user === null
                ? null
                : ($name !== '' ? $name : (string) $user->email);
        }

        return $this->actorLabels[$userId];
    }

    private function stringify(mixed $value): string
    {
        if (is_array($value)) {
            return implode(', ', array_map(fn (mixed $item): string => $this->stringify($item), $value));
        }
        if (is_bool($value)) {
            return $value ? 'ja' : 'nein';
        }

        return $value === null ? '' : (string) $value;
    }

    /**
     * @return array<string, mixed>
     */
    private function payloadOf(ActionDraft $draft): array
    {
        return is_array($draft->payload) ? $draft->payload : [];
    }
}
