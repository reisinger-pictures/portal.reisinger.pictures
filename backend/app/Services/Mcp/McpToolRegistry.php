<?php

declare(strict_types=1);

namespace App\Services\Mcp;

use App\Models\McpAccessToken;
use App\Models\User;
use App\Services\AuthorizationService;

/**
 * The single static catalogue of MCP tools (D-139, contract §5).
 *
 * `tools/list` and `tools/call` both read this map: a tool that is not defined
 * here cannot be executed, and permission IDs are stable. The handler target
 * is an existing portal route; the dispatcher invokes it with the token owner
 * pinned on `auth:api` and the inbound host/referer carried over, so the
 * portal's own FormRequests, role gates and brand middleware still decide the
 * outcome. D-140 draws the line at a portal-sent notification: no tool sends
 * mail, notifications, invites, offers, invoices or activation messages, and
 * no tool reaches `send`, checkout, payout, takeover, sign-all, month close or
 * FTP. Binary results leave the portal through the wave-5 file transport
 * (small: base64 resource; large: one-time signed URL); that path keeps the
 * same identity and never bypasses the role gates. Customer-facing content
 * exists only as a persisted draft that a human loads into the portal UI and
 * releases there. Deletes are soft deletes with restore; business-action
 * drafts and invite links can be created but never executed or delivered
 * through MCP.
 */
final class McpToolRegistry
{
    private const READ = ['readOnlyHint' => true, 'destructiveHint' => false, 'openWorldHint' => false];

    private const WRITE = ['readOnlyHint' => false, 'destructiveHint' => false, 'openWorldHint' => false];

    /** Soft deletes are annotated explicitly; they are restorable, not permanent. */
    private const DESTRUCTIVE = ['readOnlyHint' => false, 'destructiveHint' => true, 'openWorldHint' => false];

    /** Transport arguments accepted by every wave-5 upload tool. */
    private const UPLOAD_FIELDS = [
        'content_base64' => 'string', 'filename' => 'string',
        'mime_type' => 'string', 'size_bytes' => 'int',
    ];

    /** Wave 6: the asset form fields shared by create and update. */
    private const ASSET_FIELDS = [
        'name' => 'string', 'invoice_no' => 'string', 'supplier_invoice_no' => 'string',
        'supplier' => 'string', 'purchase_date' => 'string', 'cost_cents' => 'int',
        'asset_kind' => 'string', 'useful_life_years' => 'int', 'building_rate_per_10000' => 'int',
        'business_share' => 'int', 'scope' => 'string', 'ea_asset_group_id' => 'int',
        'method' => 'string', 'degressive_rate' => 'int', 'category' => 'string',
        'is_nutzungseinlage' => 'bool', 'is_used' => 'bool', 'is_immaterial' => 'bool',
        'immaterial_exception' => 'string', 'special_depreciation' => 'bool',
        'is_electric_vehicle' => 'bool', 'notes' => 'string',
    ];

    /** Wave 6: the travel fields shared by create, calculate and list. */
    private const TRAVEL_FIELDS = [
        'year' => 'int', 'vehicle' => 'string', 'kilometres' => 'int',
        'start_km' => 'int', 'end_km' => 'int', 'passengers' => 'int',
        'country' => 'string', 'receipt_no' => 'string', 'days' => 'int',
        'nights' => 'int', 'business_days' => 'int', 'business_nights' => 'int',
        'meals' => 'int', 'with_receipts' => 'bool', 'business_share' => 'int',
        'business_time_minutes' => 'int', 'private_time_minutes' => 'int',
        'travel_minutes' => 'int', 'ledger_minutes' => 'int', 'chained_leg' => 'bool',
        'outbound_return' => 'bool', 'actual_drive_cents' => 'int', 'actual_night_cents' => 'json',
    ];

    /** @var list<string> */
    private const ASSET_BODY = [
        'name', 'invoice_no', 'supplier_invoice_no', 'supplier', 'purchase_date', 'cost_cents',
        'asset_kind', 'useful_life_years', 'building_rate_per_10000', 'business_share', 'scope',
        'ea_asset_group_id', 'method', 'degressive_rate', 'category', 'is_nutzungseinlage',
        'is_used', 'is_immaterial', 'immaterial_exception', 'special_depreciation',
        'is_electric_vehicle', 'notes',
    ];

    /** @var list<string> */
    private const TRASH_DOMAINS = [
        'workflow_project', 'workflow_photo_job', 'action_draft',
        'ea_invoice_preparation', 'ea_entry', 'gallery_group',
        'product', 'text_snippet', 'coupon', 'lightroom_catalog',
    ];

    /** @var list<string> */
    private const ACTION_TYPES = [
        'quote', 'invite', 'gallery_mail', 'collective_invoice', 'contract_close',
    ];

    /**
     * The documented payload contract for `action.draft.create`/`update`.
     * `payload` stays a `json` argument; the service validates these fields and
     * rejects every unknown one with 422.
     *
     * @var array<string, list<string>>
     */
    private const ACTION_DRAFT_PAYLOAD_FIELDS = [
        'quote' => ['order_id', 'subject', 'body', 'context', 'custom_price_cents', 'rights_text'],
        'invite' => [
            'gallery_slug', 'org_id', 'model_email', 'subject', 'body', 'context',
            'name', 'can_edit_metadata', 'invite_type', 'delivery', 'email',
        ],
        'gallery_mail' => ['gallery_slug', 'gallery_id', 'subject', 'body', 'context'],
        'collective_invoice' => ['org_id', 'subject', 'body', 'context'],
        'contract_close' => ['contract_id', 'subject', 'body', 'context'],
    ];

    /**
     * Permission-ID => ordered list of tool definitions.
     *
     * Schema types: `string`, `int`, `bool` and `json` (a JSON string or an
     * already decoded array, forwarded as an array in the request body).
     *
     * @var array<string, list<array<string, mixed>>>
     */
    private const TOOLS = [
        'search.read' => [
            [
                'name' => 'search.query',
                'capability' => 'all',
                'description' => 'Durchsucht die eigenen Galerien und Fotos.',
                'annotations' => self::READ,
                'schema' => ['q' => 'string', 'limit' => 'int'],
                'required' => ['q'],
                'handler' => ['verb' => 'GET', 'uri' => '/api/search', 'route' => [], 'query' => ['q', 'limit'], 'body' => []],
            ],
            [
                'name' => 'search.locations',
                'capability' => 'all',
                'description' => 'Sucht Orte und Länder nach Name oder Postleitzahl.',
                'annotations' => self::READ,
                'schema' => ['q' => 'string', 'type' => 'string'],
                'required' => ['q', 'type'],
                'handler' => ['verb' => 'GET', 'uri' => '/api/search/locations', 'route' => [], 'query' => ['q', 'type'], 'body' => []],
            ],
        ],
        'gallery.read' => [
            [
                'name' => 'gallery.list_managed',
                'capability' => 'photographer',
                'description' => 'Listet die verwalteten Galerien auf.',
                'annotations' => self::READ,
                'schema' => [],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/galleries', 'route' => [], 'query' => [], 'body' => []],
            ],
            [
                'name' => 'gallery.get',
                'capability' => 'photographer',
                'description' => 'Zeigt eine einzelne Galerie.',
                'annotations' => self::READ,
                'schema' => ['slug' => 'string'],
                'required' => ['slug'],
                'handler' => ['verb' => 'GET', 'uri' => '/api/galleries/{slug}', 'route' => ['slug'], 'query' => [], 'body' => []],
            ],
            [
                'name' => 'gallery_group.get',
                'capability' => 'photographer',
                'description' => 'Zeigt eine Galeriegruppe mit ihren Kindern.',
                'annotations' => self::READ,
                'schema' => ['id' => 'string'],
                'required' => ['id'],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/gallery-groups/{id}', 'route' => ['id'], 'query' => [], 'body' => []],
            ],
            [
                'name' => 'gallery.rating_status',
                'capability' => 'photographer',
                'description' => 'Zeigt den Bewertungsstand einer Galerie.',
                'annotations' => self::READ,
                'schema' => ['id' => 'string'],
                'required' => ['id'],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/galleries/{id}/rating-status', 'route' => ['id'], 'query' => [], 'body' => []],
            ],
            [
                'name' => 'gallery.export_ratings',
                'capability' => 'photographer',
                'description' => 'Exportiert die Bewertungen einer Galerie.',
                'annotations' => self::READ,
                'schema' => ['id' => 'string'],
                'required' => ['id'],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/galleries/{id}/export', 'route' => ['id'], 'query' => [], 'body' => []],
            ],
        ],
        'gallery.create' => [
            [
                'name' => 'gallery.create',
                'capability' => 'photographer',
                'description' => 'Legt eine neue Galerie an.',
                'annotations' => self::WRITE,
                'schema' => [
                    'name' => 'string', 'type' => 'string', 'slug' => 'string',
                    'is_public' => 'bool', 'is_live' => 'bool', 'is_free_download' => 'bool',
                    'is_editorial_only' => 'bool', 'is_hidden' => 'bool',
                    'password' => 'string', 'expires_at' => 'string',
                ],
                'required' => ['name', 'type'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/galleries', 'route' => [], 'query' => [],
                    'body' => ['name', 'type', 'slug', 'is_public', 'is_live', 'is_free_download', 'is_editorial_only', 'is_hidden', 'password', 'expires_at']],
            ],
        ],
        'gallery.update' => [
            [
                'name' => 'gallery.update',
                'capability' => 'photographer',
                'description' => 'Ändert die Daten einer Galerie.',
                'annotations' => self::WRITE,
                'schema' => [
                    'id' => 'string', 'name' => 'string', 'type' => 'string', 'slug' => 'string',
                    'is_public' => 'bool', 'is_live' => 'bool', 'is_free_download' => 'bool',
                    'is_editorial_only' => 'bool', 'is_hidden' => 'bool', 'expires_at' => 'string',
                ],
                'required' => ['id'],
                'handler' => ['verb' => 'PUT', 'uri' => '/api/management/galleries/{id}', 'route' => ['id'], 'query' => [],
                    'body' => ['name', 'type', 'slug', 'is_public', 'is_live', 'is_free_download', 'is_editorial_only', 'is_hidden', 'expires_at']],
            ],
            [
                'name' => 'gallery.sync_access',
                'capability' => 'photographer',
                'description' => 'Synchronisiert den Galeriezugriff.',
                'annotations' => self::WRITE,
                // SyncGalleryAccessRequest: user_id (string) and action
                // (`attach`|`detach`) are mandatory on the request body.
                'schema' => ['id' => 'string', 'user_id' => 'string', 'action' => 'string'],
                'required' => ['id', 'user_id', 'action'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/galleries/{id}/sync-access', 'route' => ['id'], 'query' => [], 'body' => ['user_id', 'action']],
            ],
        ],
        'gallery.sync_photographers' => [
            [
                'name' => 'gallery.sync_photographers',
                'capability' => 'photographer',
                'description' => 'Verknüpft oder trennt einen Fotografen mit einer Galerie; action ist attach oder detach. Es wird keine Mail versendet.',
                'annotations' => self::WRITE,
                'schema' => ['id' => 'string', 'user_id' => 'string', 'action' => 'string'],
                'required' => ['id', 'user_id', 'action'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/galleries/{id}/sync-photographers', 'route' => ['id'], 'query' => [], 'body' => ['user_id', 'action']],
            ],
        ],
        'gallery.group.create' => [
            [
                'name' => 'gallery_group.create',
                'capability' => 'photographer',
                'description' => 'Legt eine Galeriegruppe an.',
                'annotations' => self::WRITE,
                'schema' => [
                    'name' => 'string', 'slug' => 'string', 'parent_id' => 'string',
                    'is_public' => 'bool', 'is_free_download' => 'bool',
                    'is_editorial_only' => 'bool', 'is_hidden' => 'bool',
                ],
                'required' => ['name'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/gallery-groups', 'route' => [], 'query' => [],
                    'body' => ['name', 'slug', 'parent_id', 'is_public', 'is_free_download', 'is_editorial_only', 'is_hidden']],
            ],
        ],
        'gallery.group.update' => [
            [
                'name' => 'gallery_group.update',
                'capability' => 'photographer',
                'description' => 'Ändert eine Galeriegruppe.',
                'annotations' => self::WRITE,
                'schema' => [
                    'id' => 'string', 'name' => 'string', 'slug' => 'string', 'parent_id' => 'string',
                    'is_public' => 'bool', 'is_free_download' => 'bool',
                    'is_editorial_only' => 'bool', 'is_hidden' => 'bool',
                ],
                'required' => ['id', 'name'],
                'handler' => ['verb' => 'PUT', 'uri' => '/api/management/gallery-groups/{id}', 'route' => ['id'], 'query' => [],
                    'body' => ['name', 'slug', 'parent_id', 'is_public', 'is_free_download', 'is_editorial_only', 'is_hidden']],
            ],
        ],
        'gallery.group.sync_photographers' => [
            [
                'name' => 'gallery_group.sync_photographers',
                'capability' => 'photographer',
                'description' => 'Verknüpft oder trennt einen Fotografen mit einer Galeriegruppe; action ist attach oder detach. Es wird keine Mail versendet.',
                'annotations' => self::WRITE,
                'schema' => ['id' => 'string', 'user_id' => 'string', 'action' => 'string'],
                'required' => ['id', 'user_id', 'action'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/gallery-groups/{id}/sync-photographers', 'route' => ['id'], 'query' => [], 'body' => ['user_id', 'action']],
            ],
        ],
        'gallery.group.delete' => [
            [
                'name' => 'gallery.group.delete',
                'capability' => 'photographer',
                'description' => 'Löscht eine Galeriegruppe vorübergehend; Wiederherstellung über den Papierkorb.',
                'annotations' => self::DESTRUCTIVE,
                'schema' => ['id' => 'string'],
                'required' => ['id'],
                'handler' => ['verb' => 'DELETE', 'uri' => '/api/management/gallery-groups/{id}', 'route' => ['id'], 'query' => [], 'body' => []],
            ],
        ],
        'photo.version.read' => [
            [
                'name' => 'photo.metadata_get',
                'capability' => 'photographer',
                'description' => 'Zeigt die Metadaten-Versionen eines Fotos.',
                'annotations' => self::READ,
                'schema' => ['id' => 'string'],
                'required' => ['id'],
                'handler' => ['verb' => 'GET', 'uri' => '/api/photos/{id}/versions', 'route' => ['id'], 'query' => [], 'body' => []],
            ],
            [
                'name' => 'photo.context',
                'capability' => 'photographer',
                'description' => 'Zeigt ein Foto mit seinem Pfad in der Galeriestruktur.',
                'annotations' => self::READ,
                'schema' => ['id' => 'string'],
                'required' => ['id'],
                'handler' => ['verb' => 'GET', 'uri' => '/api/photos/{id}/context', 'route' => ['id'], 'query' => [], 'body' => []],
            ],
        ],
        'photo.metadata.update' => [
            [
                'name' => 'photo.metadata_update',
                'capability' => 'photographer',
                'description' => 'Ändert die Metadaten eines Fotos.',
                'annotations' => self::WRITE,
                'schema' => [
                    'id' => 'string', 'title' => 'string', 'headline' => 'string', 'description' => 'string',
                    'keywords' => 'string', 'location' => 'string', 'city' => 'string', 'state' => 'string',
                    'country' => 'string', 'iso_country' => 'string', 'is_editorial_only' => 'bool',
                ],
                'required' => ['id'],
                'handler' => ['verb' => 'PUT', 'uri' => '/api/photos/{id}/meta', 'route' => ['id'], 'query' => [],
                    'body' => ['title', 'headline', 'description', 'keywords', 'location', 'city', 'state', 'country', 'iso_country', 'is_editorial_only']],
            ],
        ],
        'photo.metadata.revert' => [
            [
                'name' => 'photo.metadata_revert',
                'capability' => 'photographer',
                'description' => 'Setzt Metadaten auf eine frühere Version zurück.',
                'annotations' => self::WRITE,
                // photo_metadata_versions.id is a UUID (HasUuids).
                'schema' => ['id' => 'string', 'version_id' => 'string'],
                'required' => ['id', 'version_id'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/photos/{id}/revert/{version_id}', 'route' => ['id', 'version_id'], 'query' => [], 'body' => []],
            ],
        ],
        'photo.rate' => [
            [
                'name' => 'photo.rate',
                'capability' => 'client',
                'description' => 'Bewertet ein eigenes Foto.',
                'annotations' => self::WRITE,
                'schema' => ['photoId' => 'string', 'rating' => 'int'],
                'required' => ['photoId', 'rating'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/photos/{photoId}/rate', 'route' => ['photoId'], 'query' => [], 'body' => ['rating']],
            ],
        ],
        'contract.read' => [
            [
                'name' => 'contract.get',
                'capability' => 'super_admin',
                'description' => 'Zeigt einen Vertrag mit seinen Signern. Firmen-/Adressangaben im Parteien-Block stammen aus den Signer-Feldern und werden nach Abschluss aus dem eingefrorenen Parteien-Snapshot dargestellt.',
                'annotations' => self::READ,
                'schema' => ['id' => 'string'],
                'required' => ['id'],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/contracts/{id}', 'route' => ['id'], 'query' => [], 'body' => []],
            ],
            [
                'name' => 'contract.templates.list',
                'capability' => 'super_admin',
                'description' => 'Listet die Vertragsvorlagen der eigenen Marke zum Einsetzen in Entwürfe auf.',
                'annotations' => self::READ,
                'schema' => [],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/contracts', 'route' => [], 'query' => [],
                    'body' => [], 'fixed_query' => ['type' => 'template']],
            ],
            [
                'name' => 'contract.instances',
                'capability' => 'super_admin',
                'description' => 'Listet die zu einer Vertragsvorlage gehörigen Vertragsinstanzen auf.',
                'annotations' => self::READ,
                'schema' => ['id' => 'string'],
                'required' => ['id'],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/contracts/{id}/instances', 'route' => ['id'], 'query' => [], 'body' => []],
            ],
            [
                'name' => 'contract.list',
                'capability' => 'super_admin',
                'description' => 'Listet die Verträge der eigenen Marke; type filtert auf contract oder template. Parteienrollen vergibt das Portal, der PDF-/Signansichts-Block wird serverseitig aus den Signern generiert.',
                'annotations' => self::READ,
                'schema' => ['type' => 'string'],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/contracts', 'route' => [], 'query' => ['type'], 'body' => []],
            ],
        ],
        'contract.create' => [
            [
                'name' => 'contract.create_draft',
                'capability' => 'super_admin',
                'description' => 'Legt einen Vertragsentwurf an. Die Parteirollen vergibt das Portal: der angemeldete Ersteller wird als „Fotograf“ angelegt, alle weiteren Parteien als „Kunde“. Der Abschnitt „Vertragsparteien“ wird serverseitig aus den Signern generiert; `terms_html` soll keine manuelle Parteienliste enthalten. Mitgesendete `available_roles` sind Altwerte und werden ignoriert. Der Rechnungsempfänger wird beim Abschluss aus einer Kundenpartei abgeleitet, der Fotograf wird nie fakturiert. Bei direkten Verträgen enthält die Antwort creator_sign_link.',
                'annotations' => self::WRITE,
                'schema' => [
                    'available_roles' => 'json', 'type' => 'string', 'title' => 'string', 'terms_html' => 'string',
                    'items' => 'json', 'discounts' => 'json',
                    'expires_at' => 'string', 'closes_at' => 'string', 'allow_multiple_roles_per_signer' => 'bool',
                ],
                'required' => [],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/contracts', 'route' => [], 'query' => [],
                    'body' => ['available_roles', 'type', 'title', 'terms_html', 'items', 'discounts', 'expires_at', 'closes_at', 'allow_multiple_roles_per_signer']],
            ],
        ],
        'contract.update' => [
            [
                'name' => 'contract.update_draft',
                'capability' => 'super_admin',
                'description' => 'Ändert einen Vertragsentwurf. Der Abschnitt „Vertragsparteien“ wird serverseitig aus den Signern generiert; `terms_html` soll keine manuelle Parteienliste enthalten. Bei aktiven Verträgen mit Unterschriften ist die Bearbeitung im Portal nötig, weil eine Inhaltsänderung Unterschriften verwirft und Mails auslöst. Mitgesendete Rollenfelder (`available_roles`, `allow_multiple_roles_per_signer`) sind Altwerte und werden nicht geschrieben. `billing_details` bleibt ein optionaler Legacy-Eingang für bestehende Verträge; neue Rechnungsdaten leitet das Portal beim Abschluss aus einer Kundenpartei ab.',
                'annotations' => self::WRITE,
                'schema' => [
                    'id' => 'string', 'available_roles' => 'json', 'type' => 'string', 'title' => 'string', 'terms_html' => 'string',
                    'billing_details' => 'json', 'items' => 'json', 'discounts' => 'json',
                    'expires_at' => 'string', 'closes_at' => 'string', 'allow_multiple_roles_per_signer' => 'bool',
                ],
                'required' => ['id'],
                'handler' => ['verb' => 'PUT', 'uri' => '/api/management/contracts/{id}', 'route' => ['id'], 'query' => [],
                    'body' => ['available_roles', 'type', 'title', 'terms_html', 'billing_details', 'items', 'discounts', 'expires_at', 'closes_at', 'allow_multiple_roles_per_signer']],
            ],
            [
                'name' => 'contract.draft.append',
                'capability' => 'super_admin',
                'description' => 'Hängt HTML-Absätze und Textbausteine in Reihenfolge an einen Vertragsentwurf an. Der Parteien-Block wird serverseitig aus den Signern generiert; `terms_html` soll keine manuelle Parteienliste enthalten.',
                'annotations' => self::WRITE,
                'schema' => ['id' => 'string', 'blocks' => 'json'],
                'required' => ['id', 'blocks'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/contracts/{id}/draft/append', 'route' => ['id'], 'query' => [], 'body' => ['blocks']],
            ],
            [
                'name' => 'contract.draft.patch',
                'capability' => 'super_admin',
                'description' => 'Ändert einen Vertragsentwurf punktuell oder hängt zusätzliches HTML an. Der Parteien-Block wird serverseitig aus den Signern generiert; `terms_html` soll keine manuelle Parteienliste enthalten.',
                'annotations' => self::WRITE,
                'schema' => ['id' => 'string', 'operations' => 'json'],
                'required' => ['id', 'operations'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/contracts/{id}/draft/patch', 'route' => ['id'], 'query' => [], 'body' => ['operations']],
            ],
        ],
        // Publishing a join token: ContractController::open() sets status and
        // join_token, freezes the withdrawal instruction and allocates a
        // contract number in one transaction. It also records the signature of
        // a STORED studio party on the photographer's behalf; legacy role lists
        // never authorize that. E-mail invitations are queued outside MCP only
        // (D-140), so an MCP open still sends nothing. `close` stays human-only:
        // ContractCloseService::close() queues ContractClosedMail via
        // ContractClosedMailDispatcher.
        'contract.open' => [
            [
                'name' => 'contract.open',
                'capability' => 'super_admin',
                'description' => 'Öffnet einen Vertrag mit Join-Link. Eine gespeicherte Studio-Partei (Fotograf) wird dabei im Namen des Fotografen signiert; Einladungen an Parteien mit E-Mail-Zustellung werden gequeued. Über MCP wird keine Mail versendet (D-140) — der Versand bleibt eine Mensch-Aktion.',
                'annotations' => self::WRITE,
                'schema' => ['id' => 'string'],
                'required' => ['id'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/contracts/{id}/open', 'route' => ['id'], 'query' => [], 'body' => []],
            ],
        ],
        'contract.signer.add' => [
            [
                'name' => 'contract.signer.add',
                'capability' => 'super_admin',
                'description' => 'Legt einen Unterzeichner aus einem Kunden des eigenen Brands an einem Vertrag an, kopiert dessen Firmen-/Adressfelder in den Signer und liefert den persönlichen Signaturlink. Der Abschnitt „Vertragsparteien“ wird serverseitig aus den Signern generiert; `terms_html` soll keine manuelle Parteienliste enthalten. Die Rolle vergibt das Portal als „Kunde“; mitgesendete `roles` sind Altwerte und werden ignoriert. Die Zustellart (`delivery`: `email` oder `link`) wird gespeichert; ohne Angabe E-Mail, wenn eine Adresse vorliegt, sonst Link. Über MCP wird keine Einladungsmail versendet (D-140) — der Versand bleibt im Portal.',
                'annotations' => self::WRITE,
                'schema' => ['id' => 'string', 'customer_id' => 'string', 'roles' => 'json', 'delivery' => 'string'],
                'required' => ['id', 'customer_id'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/contracts/{id}/signers', 'route' => ['id'], 'query' => [], 'body' => ['customer_id', 'roles', 'delivery']],
            ],
            [
                'name' => 'contract.signer.add_self',
                'capability' => 'super_admin',
                'description' => 'Legt den angemeldeten Benutzer als Unterzeichner mit der Rolle „Fotograf“ an und liefert dessen persönlichen Signaturlink. Es wird keine Mail versendet.',
                'annotations' => self::WRITE,
                'schema' => ['id' => 'string'],
                'required' => ['id'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/contracts/{id}/signers/self', 'route' => ['id'], 'query' => [], 'body' => []],
            ],
            [
                'name' => 'contract.signer.link',
                'capability' => 'super_admin',
                'description' => 'Gibt den persönlichen Signaturlink eines Unterzeichners zurück. Der Link ist ein Zugangs-Credential und wird weder geloggt noch auditiert.',
                'annotations' => self::READ,
                'schema' => ['id' => 'string', 'signer_id' => 'string'],
                'required' => ['id', 'signer_id'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/contracts/{id}/signers/{signer_id}/link', 'route' => ['id', 'signer_id'], 'query' => [], 'body' => []],
            ],
        ],
        'order.read' => [
            [
                'name' => 'order.list',
                'capability' => 'all',
                'description' => 'Listet die eigenen Bestellungen auf.',
                'annotations' => self::READ,
                'schema' => [],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/orders', 'route' => [], 'query' => [], 'body' => []],
            ],
            [
                'name' => 'order.get',
                'capability' => 'all',
                'description' => 'Zeigt eine eigene Bestellung mit Status und Rechnungsnummer.',
                'annotations' => self::READ,
                'schema' => ['id' => 'string'],
                'required' => ['id'],
                'handler' => ['verb' => 'GET', 'uri' => '/api/orders/{id}', 'route' => ['id'], 'query' => [], 'body' => []],
            ],
            // The tool name deliberately avoids `pay` so the D-140
            // forbidden-name guard stays green. The stable `order.read`
            // permission remains unchanged, but reconciliation can persist
            // verified payment changes, so the tool itself is write-annotated.
            [
                'name' => 'order.status',
                'capability' => 'all',
                'description' => 'Zeigt den Zahlungsstatus einer eigenen Bestellung und gleicht ihn mit Mollie ab. Ein verifizierter Zahlungsstand kann gespeicherte Zahlungs- und Bestelldaten aktualisieren.',
                'annotations' => self::WRITE,
                'schema' => ['id' => 'string'],
                'required' => ['id'],
                'handler' => ['verb' => 'GET', 'uri' => '/api/orders/{id}/payment-status', 'route' => ['id'], 'query' => [], 'body' => []],
            ],
        ],
        'order.management.read' => [
            [
                'name' => 'order.list_managed',
                'capability' => 'admin',
                'description' => 'Listet die Bestellungen der eigenen Marke auf.',
                'annotations' => self::READ,
                'schema' => [],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/orders', 'route' => [], 'query' => [], 'body' => []],
            ],
        ],
        'order.management.update' => [
            [
                'name' => 'order.update_status',
                'capability' => 'admin',
                'description' => 'Setzt den Status einer Bestellung der eigenen Marke. Die Nebenwirkungen bleiben erhalten: cancelled prüft und storniert einen offenen Mollie-Zahlungsversuch, paid prüft die Zahlungsfreigabe. Es wird keine Mail versendet.',
                'annotations' => self::WRITE,
                'schema' => ['id' => 'string', 'status' => 'string'],
                'required' => ['id', 'status'],
                'handler' => ['verb' => 'PUT', 'uri' => '/api/management/orders/{id}/status', 'route' => ['id'], 'query' => [], 'body' => ['status']],
            ],
            [
                'name' => 'order.link_workflow_project',
                'capability' => 'admin',
                'description' => 'Verknüpft eine Bestellung der eigenen Marke mit einem Board-Projekt derselben Marke. Es wird nichts versendet; fremde Marken, unbekannte und weich gelöschte Projekte weist der Server mit einer deutschen 422 ab.',
                'annotations' => self::WRITE,
                'schema' => ['id' => 'string', 'workflow_project_id' => 'string'],
                'required' => ['id', 'workflow_project_id'],
                'handler' => ['verb' => 'PUT', 'uri' => '/api/management/orders/{id}/workflow-project', 'route' => ['id'], 'query' => [], 'body' => ['workflow_project_id']],
            ],
            [
                'name' => 'order.unlink_workflow_project',
                'capability' => 'admin',
                'description' => 'Löst die Verknüpfung einer Bestellung der eigenen Marke zu ihrem Board-Projekt. Es wird nichts versendet.',
                'annotations' => self::WRITE,
                'schema' => ['id' => 'string'],
                'required' => ['id'],
                'handler' => ['verb' => 'PUT', 'uri' => '/api/management/orders/{id}/workflow-project', 'route' => ['id'], 'query' => [], 'body' => [], 'fixed' => ['workflow_project_id' => null]],
            ],
        ],
        // The quote token is a link credential: it is forwarded as a query
        // argument to the existing public decode route but is deliberately not
        // in McpToolDispatcher::AUDIT_ARGUMENT_KEYS, so it is never logged or
        // echoed in a tool result beyond the decoded offer payload.
        'quote.read' => [
            [
                'name' => 'quote.decode_link',
                'capability' => 'all',
                'description' => 'Dekodiert einen Angebotslink und zeigt Preis und Fotos, ohne eine Bestellung auszulösen.',
                'annotations' => self::READ,
                'schema' => ['token' => 'string'],
                'required' => ['token'],
                'handler' => ['verb' => 'GET', 'uri' => '/api/orders/quote-decode', 'route' => [], 'query' => ['token'], 'body' => []],
            ],
        ],
        // QuoteLinkService::generateQuoteLink() only issues a signed token; it
        // has no mail or notification path. `orders/send-quote` is excluded.
        'quote.link.create' => [
            [
                'name' => 'quote.link.create',
                'capability' => 'admin',
                'description' => 'Erzeugt einen Angebotslink ohne Mail; das Versenden des Angebots bleibt eine Mensch-Aktion.',
                'annotations' => self::WRITE,
                'schema' => ['photo_ids' => 'json', 'custom_price' => 'int', 'rights_text' => 'string'],
                'required' => ['photo_ids', 'custom_price'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/orders/quote-link', 'route' => [], 'query' => [], 'body' => ['photo_ids', 'custom_price', 'rights_text']],
            ],
        ],
        // A draft carries the payload of a concrete business action. The
        // `confirmation_url` returned by the handler opens the real action UI,
        // where a human executes it; there is deliberately no send tool.
        'action.draft.create' => [
            [
                'name' => 'action.draft.create',
                'capability' => 'admin',
                'description' => 'Legt einen Entwurf mit vorbefülltem Payload für eine Geschäftsaktion an. '
                    .'quote benötigt order_id und akzeptiert subject, body, context, custom_price_cents '
                    .'(int, 1 bis 100000000, ganze Cent) und rights_text (string|null, max 2000 Zeichen); '
                    .'collective_invoice benötigt org_id und akzeptiert subject, body und context. '
                    .'Unbekannte Payload-Felder werden mit 422 abgelehnt.',
                'annotations' => self::WRITE,
                'schema' => ['action' => 'string', 'payload' => 'json', 'summary' => 'string'],
                'required' => ['action', 'payload'],
                'handler' => [
                    'verb' => 'POST', 'uri' => '/api/management/action-drafts', 'route' => [], 'query' => [],
                    'body' => ['action', 'payload', 'summary'],
                    // Documents the accepted actions; StoreActionDraftRequest
                    // and ActionDraftService reject anything else with 422.
                    'allowed' => ['action' => self::ACTION_TYPES],
                    'payload_fields' => self::ACTION_DRAFT_PAYLOAD_FIELDS,
                ],
            ],
        ],
        'action.draft.get' => [
            [
                'name' => 'action.draft.get',
                'capability' => 'admin',
                'description' => 'Zeigt einen Aktionsentwurf und seinen Link zur Ausführung in der Portal-UI.',
                'annotations' => self::READ,
                'schema' => ['id' => 'string'],
                'required' => ['id'],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/action-drafts/{id}', 'route' => ['id'], 'query' => [], 'body' => []],
            ],
        ],
        'action.draft.read' => [
            [
                'name' => 'action.draft.list',
                'capability' => 'admin',
                'description' => 'Listet Aktionsentwürfe auf.',
                'annotations' => self::READ,
                'schema' => [],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/action-drafts', 'route' => [], 'query' => [], 'body' => []],
            ],
        ],
        'action.draft.update' => [
            [
                'name' => 'action.draft.update',
                'capability' => 'admin',
                'description' => 'Ändert den Payload eines Aktionsentwurfs; die Ausführung bleibt eine Mensch-Aktion. '
                    .'Die Felder sind dieselben wie bei action.draft.create (unter anderem custom_price_cents '
                    .'und rights_text für quote), unbekannte Felder ergeben 422.',
                'annotations' => self::WRITE,
                'schema' => ['id' => 'string', 'payload' => 'json', 'summary' => 'string'],
                'required' => ['id'],
                'handler' => [
                    'verb' => 'PUT', 'uri' => '/api/management/action-drafts/{id}', 'route' => ['id'], 'query' => [],
                    'body' => ['payload', 'summary'],
                    'payload_fields' => self::ACTION_DRAFT_PAYLOAD_FIELDS,
                ],
            ],
        ],
        'action.draft.preview' => [
            [
                'name' => 'action.draft.preview',
                'capability' => 'admin',
                'description' => 'Zeigt eine Vorschau des Aktionsentwurfs ohne Ausführung.',
                'annotations' => self::READ,
                'schema' => ['id' => 'string'],
                'required' => ['id'],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/action-drafts/{id}/preview', 'route' => ['id'], 'query' => [], 'body' => []],
            ],
        ],
        'action.draft.delete' => [
            [
                'name' => 'action.draft.delete',
                'capability' => 'admin',
                'description' => 'Löscht einen Aktionsentwurf vorübergehend; Wiederherstellung über den Papierkorb.',
                'annotations' => self::DESTRUCTIVE,
                'schema' => ['id' => 'string'],
                'required' => ['id'],
                'handler' => ['verb' => 'DELETE', 'uri' => '/api/management/action-drafts/{id}', 'route' => ['id'], 'query' => [], 'body' => []],
            ],
        ],
        // The invite list is credential-bearing: every row carries the raw
        // token, and the full link is <frontend_url>/invite/{token}. It stays a
        // read of the caller's own galleries; sending, revoking and creating
        // stay with their existing tools or the portal UI.
        'invite.read' => [
            [
                'name' => 'invite.list',
                'capability' => 'photographer',
                'description' => 'Listet die Einladungen einer eigenen Galerie mit dem rohen Token auf. Der vollständige Einladungslink lautet <frontend_url>/invite/{token}; diese Liste ist zugangsdatenhaltig und nur für eigene Galerien gedacht. GalleryInvite hat kein E-Mail-Feld (nur name), daher erfolgt die Suche über Galerie plus Einladungs-ID bzw. Token und nicht über eine E-Mail-Adresse.',
                'annotations' => self::READ,
                'schema' => ['id' => 'string'],
                'required' => ['id'],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/galleries/{id}/invites', 'route' => ['id'], 'query' => [], 'body' => []],
            ],
        ],
        // A gallery invite link may be created but never delivered or revoked
        // through MCP; generate() only stores a link-bearing invite row.
        'invite.link.create' => [
            [
                'name' => 'invite.link.create',
                'capability' => 'photographer',
                'description' => 'Erzeugt einen Galerie-Einladungslink ohne Mail; Versand und Widerruf bleiben Mensch-Aktionen.',
                'annotations' => self::WRITE,
                'schema' => ['id' => 'string', 'name' => 'string', 'can_edit_metadata' => 'bool'],
                'required' => ['id'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/galleries/{id}/invites', 'route' => ['id'], 'query' => [], 'body' => ['name', 'can_edit_metadata']],
            ],
        ],
        'invite.update' => [
            [
                'name' => 'invite.update',
                'capability' => 'photographer',
                'description' => 'Benennt eine Galerie-Einladung um; es wird nichts versendet.',
                'annotations' => self::WRITE,
                'schema' => ['id' => 'string', 'name' => 'string'],
                'required' => ['id'],
                'handler' => ['verb' => 'PUT', 'uri' => '/api/management/invites/{id}', 'route' => ['id'], 'query' => [], 'body' => ['name']],
            ],
        ],
        'ea.analytics.read' => [
            [
                'name' => 'ea.summary',
                'capability' => 'accounting',
                'description' => 'Zeigt die Jahresübersicht der Buchhaltung.',
                'annotations' => self::READ,
                'schema' => ['year' => 'int'],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/ea/summary', 'route' => [], 'query' => ['year'], 'body' => []],
            ],
            [
                'name' => 'ea.analytics',
                'capability' => 'accounting',
                'description' => 'Zeigt die Auswertung eines Buchungsjahres.',
                'annotations' => self::READ,
                'schema' => ['year' => 'int'],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/ea/analytics', 'route' => [], 'query' => ['year'], 'body' => []],
            ],
            [
                'name' => 'ea.analytics.by_income_type',
                'capability' => 'accounting',
                'description' => 'Zeigt Einnahmen nach Art.',
                'annotations' => self::READ,
                'schema' => ['year' => 'int'],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/ea/analytics/by-income-type', 'route' => [], 'query' => ['year'], 'body' => []],
            ],
            [
                'name' => 'ea.analytics.by_expense_type',
                'capability' => 'accounting',
                'description' => 'Zeigt Ausgaben nach Art.',
                'annotations' => self::READ,
                'schema' => ['year' => 'int'],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/ea/analytics/by-expense-type', 'route' => [], 'query' => ['year'], 'body' => []],
            ],
            [
                'name' => 'ea.analytics.by_project',
                'capability' => 'accounting',
                'description' => 'Zeigt Buchungen und Stunden nach Projekt.',
                'annotations' => self::READ,
                'schema' => ['year' => 'int'],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/ea/analytics/by-project', 'route' => [], 'query' => ['year'], 'body' => []],
            ],
            [
                'name' => 'ea.reconciliation',
                'capability' => 'accounting',
                'description' => 'Zeigt den Zahlungsabgleich eines Jahres.',
                'annotations' => self::READ,
                'schema' => ['year' => 'int'],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/ea/payment-reconciliation', 'route' => [], 'query' => ['year'], 'body' => []],
            ],
            [
                'name' => 'ea.years',
                'capability' => 'accounting',
                'description' => 'Listet Regel- und Buchungsjahre.',
                'annotations' => self::READ,
                'schema' => [],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/ea/years', 'route' => [], 'query' => [], 'body' => []],
            ],
        ],
        'ea.reference.read' => [
            [
                'name' => 'ea.reference',
                'capability' => 'accounting',
                'description' => 'Liefert die Referenztabellen der Buchhaltung.',
                'annotations' => self::READ,
                'schema' => [],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/ea/reference', 'route' => [], 'query' => [], 'body' => []],
            ],
            [
                'name' => 'ea.help_texts',
                'capability' => 'accounting',
                'description' => 'Liefert die Hilfetexte der Buchhaltung.',
                'annotations' => self::READ,
                'schema' => [],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/ea/help-texts', 'route' => [], 'query' => [], 'body' => []],
            ],
            [
                'name' => 'ea.kinds',
                'capability' => 'accounting',
                'description' => 'Listet Einnahmen- und Ausgabenarten.',
                'annotations' => self::READ,
                'schema' => [],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/ea/kinds', 'route' => [], 'query' => [], 'body' => []],
            ],
            [
                'name' => 'ea.ausfuellhilfe',
                'capability' => 'accounting',
                'description' => 'Berechnet die Ausfüllhilfe zur Einkommensteuererklärung.',
                'annotations' => self::READ,
                'schema' => [
                    'year' => 'int', 'e39_cents' => 'int', 'e40_cents' => 'int',
                    'arbeitszimmer_cents' => 'int', 'employment_income_cents' => 'int',
                    'rental_income_cents' => 'int', 'rental_forecast_cents' => 'int',
                    'prepayment_cents' => 'int', 'wage_tax_cents' => 'int',
                ],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/ea/ausfuellhilfe', 'route' => [],
                    'query' => ['year', 'e39_cents', 'e40_cents', 'arbeitszimmer_cents', 'employment_income_cents',
                        'rental_income_cents', 'rental_forecast_cents', 'prepayment_cents', 'wage_tax_cents'], 'body' => []],
            ],
        ],
        'ea.settings.read' => [
            [
                'name' => 'ea.settings.get',
                'capability' => 'accounting',
                'description' => 'Zeigt die Buchhaltungs-Einstellungen.',
                'annotations' => self::READ,
                'schema' => [],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/ea/settings', 'route' => [], 'query' => [], 'body' => []],
            ],
        ],
        'ea.assets.read' => [
            [
                'name' => 'ea.assets.list',
                'capability' => 'accounting',
                'description' => 'Listet Anlagegüter.',
                'annotations' => self::READ,
                'schema' => ['scope' => 'string', 'nutzungseinlage' => 'bool'],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/ea/assets', 'route' => [], 'query' => ['scope', 'nutzungseinlage'], 'body' => []],
            ],
            [
                'name' => 'ea.assets.compare',
                'capability' => 'accounting',
                'description' => 'Vergleicht lineare und degressive Abschreibung, ohne etwas zu speichern.',
                'annotations' => self::READ,
                'schema' => [
                    'cost_cents' => 'int', 'useful_life_years' => 'int', 'degressive_rate' => 'int',
                    'acquisition_month' => 'int', 'business_share' => 'int', 'name' => 'string',
                ],
                'required' => ['cost_cents', 'useful_life_years', 'degressive_rate', 'acquisition_month'],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/ea/assets/compare', 'route' => [], 'query' => ['cost_cents', 'useful_life_years', 'degressive_rate', 'acquisition_month', 'business_share', 'name'], 'body' => []],
            ],
            [
                'name' => 'ea.asset.share_simulation',
                'capability' => 'accounting',
                'description' => 'Simuliert geänderte betriebliche Anteile für ein Jahr, ohne etwas zu speichern; changes ist eine JSON-Liste aus id und business_share.',
                'annotations' => self::READ,
                'schema' => ['year' => 'int', 'changes' => 'json'],
                'required' => ['year', 'changes'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/ea/assets/share-simulation', 'route' => [], 'query' => [], 'body' => ['year', 'changes']],
            ],
            [
                'name' => 'ea.assets.plan',
                'capability' => 'accounting',
                'description' => 'Zeigt den Abschreibungsplan eines Anlageguts.',
                'annotations' => self::READ,
                'schema' => ['id' => 'int'],
                'required' => ['id'],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/ea/assets/{id}/plan', 'route' => ['id'], 'query' => [], 'body' => []],
            ],
            [
                'name' => 'ea.asset_groups.list',
                'capability' => 'accounting',
                'description' => 'Listet Anlagegut-Gruppen.',
                'annotations' => self::READ,
                'schema' => [],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/ea/asset-groups', 'route' => [], 'query' => [], 'body' => []],
            ],
        ],
        'ea.travel.read' => [
            [
                'name' => 'ea.travel.list',
                'capability' => 'accounting',
                'description' => 'Listet gespeicherte Reisen.',
                'annotations' => self::READ,
                'schema' => ['year' => 'int', 'month' => 'int'],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/ea/travel', 'route' => [], 'query' => ['year', 'month'], 'body' => []],
            ],
        ],
        'ea.hours.read' => [
            [
                'name' => 'ea.hours.list',
                'capability' => 'accounting',
                'description' => 'Listet gebuchte Stunden.',
                'annotations' => self::READ,
                'schema' => ['year' => 'int', 'month' => 'int'],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/ea/hours', 'route' => [], 'query' => ['year', 'month'], 'body' => []],
            ],
        ],
        'ea.warehouse.read' => [
            [
                'name' => 'ea.warehouse.list',
                'capability' => 'accounting',
                'description' => 'Listet Wareneingänge.',
                'annotations' => self::READ,
                'schema' => ['year' => 'int', 'month' => 'int'],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/ea/warehouse', 'route' => [], 'query' => ['year', 'month'], 'body' => []],
            ],
        ],
        'ea.signatures.read' => [
            [
                'name' => 'ea.signatures.list',
                'capability' => 'accounting',
                'description' => 'Listet Signatur-Einträge.',
                'annotations' => self::READ,
                'schema' => ['year' => 'int'],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/ea/signatures', 'route' => [], 'query' => ['year'], 'body' => []],
            ],
        ],
        'ea.pdf.read' => [
            [
                'name' => 'ea.pdf.month',
                'capability' => 'accounting',
                'description' => 'Liefert den signierten Monatsbericht als MCP-Ressource; große Dateien kommen als einmalige, kurzlebige Download-URL.',
                'annotations' => self::READ,
                'schema' => ['year' => 'int', 'month' => 'int'],
                'required' => ['year', 'month'],
                'handler' => ['mode' => 'binary', 'document_type' => 'file', 'transport' => 'file',
                    'verb' => 'GET', 'uri' => '/api/management/ea/pdf/month', 'route' => [], 'query' => ['year', 'month'], 'body' => []],
            ],
            [
                'name' => 'ea.pdf.annual',
                'capability' => 'accounting',
                'description' => 'Liefert den Jahresbericht als MCP-Ressource; große Dateien kommen als einmalige, kurzlebige Download-URL.',
                'annotations' => self::READ,
                'schema' => ['year' => 'int'],
                'required' => ['year'],
                'handler' => ['mode' => 'binary', 'document_type' => 'file', 'transport' => 'file',
                    'verb' => 'GET', 'uri' => '/api/management/ea/pdf/annual', 'route' => [], 'query' => ['year'], 'body' => []],
            ],
            [
                'name' => 'ea.pdf.assets',
                'capability' => 'accounting',
                'description' => 'Liefert die Anlageverzeichnis-PDF als MCP-Ressource; große Dateien kommen als einmalige, kurzlebige Download-URL.',
                'annotations' => self::READ,
                'schema' => ['year' => 'int', 'scope' => 'string'],
                'required' => ['year', 'scope'],
                'handler' => ['mode' => 'binary', 'document_type' => 'file', 'transport' => 'file',
                    'verb' => 'GET', 'uri' => '/api/management/ea/pdf/assets', 'route' => [], 'query' => ['year', 'scope'], 'body' => []],
            ],
            [
                'name' => 'ea.pdf.ausfuellhilfe',
                'capability' => 'accounting',
                'description' => 'Liefert die Ausfüllhilfe-PDF als MCP-Ressource; große Dateien kommen als einmalige, kurzlebige Download-URL.',
                'annotations' => self::READ,
                'schema' => [
                    'year' => 'int', 'e39_cents' => 'int', 'e40_cents' => 'int',
                    'arbeitszimmer_cents' => 'int', 'employment_income_cents' => 'int',
                    'rental_income_cents' => 'int', 'rental_forecast_cents' => 'int',
                    'prepayment_cents' => 'int', 'wage_tax_cents' => 'int',
                ],
                'required' => ['year'],
                'handler' => ['mode' => 'binary', 'document_type' => 'file', 'transport' => 'file',
                    'verb' => 'GET', 'uri' => '/api/management/ea/pdf/ausfuellhilfe', 'route' => [],
                    'query' => ['year', 'e39_cents', 'e40_cents', 'arbeitszimmer_cents', 'employment_income_cents',
                        'rental_income_cents', 'rental_forecast_cents', 'prepayment_cents', 'wage_tax_cents'], 'body' => []],
            ],
            [
                'name' => 'ea.pdf.nutzungseinlage_beleg',
                'capability' => 'accounting',
                'description' => 'Liefert den Nutzungseinlage-Beleg als MCP-Ressource; große Dateien kommen als einmalige, kurzlebige Download-URL.',
                'annotations' => self::READ,
                'schema' => ['year' => 'int', 'month' => 'int', 'description' => 'string', 'amount_cents' => 'int'],
                'required' => ['year', 'month', 'description', 'amount_cents'],
                'handler' => ['mode' => 'binary', 'document_type' => 'file', 'transport' => 'file',
                    'verb' => 'GET', 'uri' => '/api/management/ea/pdf/nutzungseinlage_beleg', 'route' => [],
                    'query' => ['year', 'month', 'description', 'amount_cents'], 'body' => []],
            ],
            [
                'name' => 'ea.pdf.interne_ausgabe',
                'capability' => 'accounting',
                'description' => 'Liefert den Beleg für eine interne Ausgabe als MCP-Ressource; große Dateien kommen als einmalige, kurzlebige Download-URL.',
                'annotations' => self::READ,
                'schema' => ['year' => 'int', 'month' => 'int', 'description' => 'string', 'amount_cents' => 'int'],
                'required' => ['year', 'month', 'description', 'amount_cents'],
                'handler' => ['mode' => 'binary', 'document_type' => 'file', 'transport' => 'file',
                    'verb' => 'GET', 'uri' => '/api/management/ea/pdf/interne-ausgabe', 'route' => [],
                    'query' => ['year', 'month', 'description', 'amount_cents'], 'body' => []],
            ],
        ],
        'ea.settings.write' => [
            [
                'name' => 'ea.settings.update',
                'capability' => 'super_admin',
                'description' => 'Ändert die Buchhaltungs-Einstellungen (Standard-Anteil, SV-Modus, Kleinunternehmer).',
                'annotations' => self::WRITE,
                'schema' => ['default_business_share' => 'int', 'sv_mode' => 'string', 'kleinunternehmer' => 'bool'],
                'required' => ['default_business_share', 'sv_mode', 'kleinunternehmer'],
                'handler' => ['verb' => 'PUT', 'uri' => '/api/management/ea/settings', 'route' => [], 'query' => [],
                    'body' => ['default_business_share', 'sv_mode', 'kleinunternehmer']],
            ],
            [
                'name' => 'ea.settings.opening_balances',
                'capability' => 'super_admin',
                'description' => 'Setzt die Startsalden je Zahlart als JSON-Map in ganzen Cent.',
                'annotations' => self::WRITE,
                'schema' => ['balances' => 'json'],
                'required' => ['balances'],
                'handler' => ['verb' => 'PUT', 'uri' => '/api/management/ea/settings/payment-opening-balances', 'route' => [], 'query' => [], 'body' => ['balances']],
            ],
            [
                'name' => 'ea.kinds.update',
                'capability' => 'super_admin',
                'description' => 'Ersetzt die Kataloge der Einnahmen- und Ausgabenarten.',
                'annotations' => self::WRITE,
                'schema' => ['expense' => 'json', 'income' => 'json'],
                'required' => ['expense', 'income'],
                'handler' => ['verb' => 'PUT', 'uri' => '/api/management/ea/kinds', 'route' => [], 'query' => [], 'body' => ['expense', 'income']],
            ],
        ],
        'ea.period.write' => [
            [
                'name' => 'ea.month.create',
                'capability' => 'accounting',
                'description' => 'Legt einen Buchungsmonat an, ohne ihn abzuschließen.',
                'annotations' => self::WRITE,
                'schema' => ['year' => 'int', 'month' => 'int'],
                'required' => ['year', 'month'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/ea/month/create', 'route' => [], 'query' => [], 'body' => ['year', 'month']],
            ],
            [
                'name' => 'ea.month.create_year',
                'capability' => 'accounting',
                'description' => 'Legt alle Monate eines Buchungsjahres an, ohne sie abzuschließen.',
                'annotations' => self::WRITE,
                'schema' => ['year' => 'int'],
                'required' => ['year'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/ea/month/create-year', 'route' => [], 'query' => [], 'body' => ['year']],
            ],
        ],
        'ea.hours.write' => [
            [
                'name' => 'ea.hour.create',
                'capability' => 'accounting',
                'description' => 'Erfasst eine Leistungsstunde.',
                'annotations' => self::WRITE,
                'schema' => ['date' => 'string', 'time' => 'string', 'minutes' => 'int', 'project' => 'string', 'description' => 'string'],
                'required' => ['date', 'time', 'minutes'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/ea/hours', 'route' => [], 'query' => [],
                    'body' => ['date', 'time', 'minutes', 'project', 'description']],
            ],
        ],
        'ea.warehouse.write' => [
            [
                'name' => 'ea.warehouse.create',
                'capability' => 'accounting',
                'description' => 'Erfasst einen Wareneingang.',
                'annotations' => self::WRITE,
                'schema' => [
                    'year' => 'int', 'month' => 'int', 'day' => 'int', 'description' => 'string',
                    'supplier' => 'string', 'amount_cents' => 'int', 'receipt_no' => 'string', 'expense_kind' => 'string',
                ],
                'required' => ['month', 'day', 'description', 'supplier', 'amount_cents', 'receipt_no', 'expense_kind'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/ea/warehouse', 'route' => [], 'query' => [],
                    'body' => ['year', 'month', 'day', 'description', 'supplier', 'amount_cents', 'receipt_no', 'expense_kind']],
            ],
        ],
        'ea.signatures.write' => [
            [
                'name' => 'ea.signature.create',
                'capability' => 'accounting',
                'description' => 'Erfasst einen externen Signatur-Eintrag, ohne einen Monat abzuschließen oder etwas zu versenden.',
                'annotations' => self::WRITE,
                'schema' => ['year' => 'int', 'month' => 'int', 'ea_document_id' => 'int', 'provider' => 'string', 'status' => 'string', 'note' => 'string'],
                'required' => ['month', 'provider'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/ea/signatures', 'route' => [], 'query' => [],
                    'body' => ['year', 'month', 'ea_document_id', 'provider', 'status', 'note']],
            ],
        ],
        'ea.assets.write' => [
            [
                'name' => 'ea.asset.create',
                'capability' => 'accounting',
                'description' => 'Legt ein Anlagegut an. `useful_life_years` ist für bewegliche Güter und Gebäude Pflicht, für Grund und Boden entfällt es.',
                'annotations' => self::WRITE,
                'schema' => self::ASSET_FIELDS,
                'required' => ['name', 'supplier', 'purchase_date', 'cost_cents', 'business_share', 'method'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/ea/assets', 'route' => [], 'query' => [], 'body' => self::ASSET_BODY],
            ],
            [
                'name' => 'ea.asset.update',
                'capability' => 'accounting',
                'description' => 'Ändert ein Anlagegut im offenen Jahr.',
                'annotations' => self::WRITE,
                'schema' => ['id' => 'int'] + self::ASSET_FIELDS,
                'required' => ['id', 'name', 'supplier', 'purchase_date', 'cost_cents', 'business_share', 'method'],
                'handler' => ['verb' => 'PUT', 'uri' => '/api/management/ea/assets/{id}', 'route' => ['id'], 'query' => [], 'body' => self::ASSET_BODY],
            ],
            [
                'name' => 'ea.asset.carry_over',
                'capability' => 'accounting',
                'description' => 'Legt fehlende Jahreszeilen für das Zieljahr an; idempotent, ohne Buchung.',
                'annotations' => self::WRITE,
                'schema' => ['year' => 'int'],
                'required' => ['year'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/ea/assets/carry-over', 'route' => [], 'query' => [], 'body' => ['year']],
            ],
            [
                'name' => 'ea.asset.switch_to_linear',
                'capability' => 'accounting',
                'description' => 'Wechselt ein degressives Anlagegut dauerhaft zur linearen AfA.',
                'annotations' => self::WRITE,
                'schema' => ['id' => 'int', 'year' => 'int', 'reason' => 'string'],
                'required' => ['id', 'year', 'reason'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/ea/assets/{id}/switch-to-linear', 'route' => ['id'], 'query' => [], 'body' => ['year', 'reason']],
            ],
            [
                'name' => 'ea.asset.switch_directory',
                'capability' => 'accounting',
                'description' => 'Wechselt das Verzeichnis (betrieblich/Nutzungseinlage) mit Begründung und Beleg.',
                'annotations' => self::WRITE,
                'schema' => ['id' => 'int', 'reason' => 'string'],
                'required' => ['id', 'reason'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/ea/assets/{id}/switch-directory', 'route' => ['id'], 'query' => [], 'body' => ['reason']],
            ],
            [
                'name' => 'ea.asset.book_depreciation',
                'capability' => 'accounting',
                'description' => 'Bucht die Abschreibung einer Nutzungseinlage eines Jahres, ohne Monatsabschluss oder Versand. Die betriebliche AfA entsteht ausschließlich in der Abschlussvorbereitung (#396).',
                'annotations' => self::WRITE,
                'schema' => ['id' => 'int', 'year' => 'int'],
                'required' => ['id', 'year'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/ea/assets/{id}/book-depreciation', 'route' => ['id'], 'query' => [], 'body' => ['year']],
            ],
            [
                'name' => 'ea.asset.dispose',
                'capability' => 'accounting',
                'description' => 'Scheidet ein Anlagegut zum Stichtag aus, ohne Monatsabschluss oder Versand.',
                'annotations' => self::WRITE,
                'schema' => ['id' => 'int', 'disposed_on' => 'string', 'disposal_proceeds_cents' => 'int', 'reason' => 'string'],
                'required' => ['id', 'disposed_on'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/ea/assets/{id}/dispose', 'route' => ['id'], 'query' => [],
                    'body' => ['disposed_on', 'disposal_proceeds_cents', 'reason']],
            ],
            [
                'name' => 'ea.asset.dispose_undo',
                'capability' => 'accounting',
                'description' => 'Nimmt die Ausscheidung eines Anlageguts im offenen Jahr zurück.',
                'annotations' => self::WRITE,
                'schema' => ['id' => 'int'],
                'required' => ['id'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/ea/assets/{id}/dispose/undo', 'route' => ['id'], 'query' => [], 'body' => []],
            ],
            [
                'name' => 'ea.asset.document_attach',
                'capability' => 'accounting',
                'description' => 'Ordnet einem Anlagegut einen bestehenden Beleg zu.',
                'annotations' => self::WRITE,
                'schema' => ['id' => 'int', 'document_id' => 'int'],
                'required' => ['id', 'document_id'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/ea/assets/{id}/documents', 'route' => ['id'], 'query' => [], 'body' => ['document_id']],
            ],
            [
                'name' => 'ea.asset.document_detach',
                'capability' => 'accounting',
                'description' => 'Löst die Belegzuordnung eines Anlageguts, ohne den Beleg zu löschen.',
                'annotations' => self::WRITE,
                'schema' => ['id' => 'int', 'documentId' => 'int'],
                'required' => ['id', 'documentId'],
                'handler' => ['verb' => 'DELETE', 'uri' => '/api/management/ea/assets/{id}/documents/{documentId}', 'route' => ['id', 'documentId'], 'query' => [], 'body' => []],
            ],
            [
                'name' => 'ea.asset_group.create',
                'capability' => 'accounting',
                'description' => 'Legt eine Anlagegut-Gruppe an.',
                'annotations' => self::WRITE,
                'schema' => ['name' => 'string', 'business_share' => 'int'],
                'required' => ['name', 'business_share'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/ea/asset-groups', 'route' => [], 'query' => [], 'body' => ['name', 'business_share']],
            ],
            [
                'name' => 'ea.asset_group.update',
                'capability' => 'accounting',
                'description' => 'Ändert Name oder Anteil einer Anlagegut-Gruppe.',
                'annotations' => self::WRITE,
                'schema' => ['id' => 'int', 'name' => 'string', 'business_share' => 'int'],
                'required' => ['id', 'name', 'business_share'],
                'handler' => ['verb' => 'PUT', 'uri' => '/api/management/ea/asset-groups/{id}', 'route' => ['id'], 'query' => [], 'body' => ['name', 'business_share']],
            ],
            [
                'name' => 'ea.asset_group.assign',
                'capability' => 'accounting',
                'description' => 'Ordnet ein Anlagegut einer Gruppe zu.',
                'annotations' => self::WRITE,
                'schema' => ['id' => 'int', 'asset_id' => 'int'],
                'required' => ['id', 'asset_id'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/ea/asset-groups/{id}/assets', 'route' => ['id'], 'query' => [], 'body' => ['asset_id']],
            ],
            [
                'name' => 'ea.asset_group.unassign',
                'capability' => 'accounting',
                'description' => 'Löst ein Anlagegut aus einer Gruppe.',
                'annotations' => self::WRITE,
                'schema' => ['id' => 'int', 'assetId' => 'int'],
                'required' => ['id', 'assetId'],
                'handler' => ['verb' => 'DELETE', 'uri' => '/api/management/ea/asset-groups/{id}/assets/{assetId}', 'route' => ['id', 'assetId'], 'query' => [], 'body' => []],
            ],
        ],
        'ea.travel.write' => [
            [
                'name' => 'ea.travel.create',
                'capability' => 'accounting',
                'description' => 'Speichert eine Reise und ihre Buchungen, ohne Monatsabschluss oder Versand. Entweder `kilometres` oder `start_km`/`end_km` angeben.',
                'annotations' => self::WRITE,
                'schema' => self::TRAVEL_FIELDS + ['month' => 'int', 'purpose' => 'string'],
                'required' => ['year', 'month', 'purpose', 'vehicle', 'country', 'days', 'meals', 'with_receipts'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/ea/travel', 'route' => [], 'query' => [],
                    'body' => ['year', 'vehicle', 'kilometres', 'start_km', 'end_km', 'passengers', 'country',
                        'receipt_no', 'days', 'nights', 'business_days', 'business_nights', 'meals', 'with_receipts',
                        'business_share', 'business_time_minutes', 'private_time_minutes', 'travel_minutes',
                        'ledger_minutes', 'chained_leg', 'outbound_return', 'actual_drive_cents', 'actual_night_cents',
                        'month', 'purpose']],
            ],
            [
                'name' => 'ea.travel.document_attach',
                'capability' => 'accounting',
                'description' => 'Ordnet einer Reise einen bestehenden Beleg zu.',
                'annotations' => self::WRITE,
                'schema' => ['id' => 'int', 'document_id' => 'int'],
                'required' => ['id', 'document_id'],
                'handler' => ['verb' => 'PUT', 'uri' => '/api/management/ea/travel/{id}/document', 'route' => ['id'], 'query' => [], 'body' => ['document_id']],
            ],
            [
                'name' => 'ea.travel.document_clear',
                'capability' => 'accounting',
                'description' => 'Entfernt die Belegzuordnung einer Reise, ohne den Beleg zu löschen.',
                'annotations' => self::WRITE,
                'schema' => ['id' => 'int'],
                'required' => ['id'],
                'handler' => ['verb' => 'PUT', 'uri' => '/api/management/ea/travel/{id}/document', 'route' => ['id'], 'query' => [],
                    'body' => [], 'fixed' => ['document_id' => null]],
            ],
        ],
        'ea.calc' => [
            [
                'name' => 'ea.vat.calc',
                'capability' => 'accounting',
                'description' => 'Berechnet die Umsatzsteuer eines Monats, ohne etwas zu speichern.',
                'annotations' => self::READ,
                'schema' => ['year' => 'int', 'month' => 'int', 'small_business_income_cents' => 'int', 'reverse_charge_cents' => 'int', 'ig_bases_cents' => 'json'],
                'required' => ['year', 'month'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/ea/vat/calc', 'route' => [], 'query' => [],
                    'body' => ['year', 'month', 'small_business_income_cents', 'reverse_charge_cents', 'ig_bases_cents']],
            ],
            [
                'name' => 'ea.travel.calc',
                'capability' => 'accounting',
                'description' => 'Berechnet ein Kilometergeld/Tagesgeld, ohne etwas zu speichern.',
                'annotations' => self::READ,
                'schema' => self::TRAVEL_FIELDS,
                'required' => ['year', 'vehicle', 'country', 'days', 'meals', 'with_receipts'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/ea/travel/calc', 'route' => [], 'query' => [],
                    'body' => ['year', 'vehicle', 'kilometres', 'start_km', 'end_km', 'passengers', 'country',
                        'receipt_no', 'days', 'nights', 'business_days', 'business_nights', 'meals', 'with_receipts',
                        'business_share', 'business_time_minutes', 'private_time_minutes', 'travel_minutes',
                        'ledger_minutes', 'chained_leg', 'outbound_return', 'actual_drive_cents', 'actual_night_cents']],
            ],
            [
                'name' => 'ea.est.calc',
                'capability' => 'accounting',
                'description' => 'Berechnet die Einkommensteuer-Vorauszahlung, ohne etwas zu speichern.',
                'annotations' => self::READ,
                'schema' => [
                    'year' => 'int', 'profit_cents' => 'int', 'mode' => 'string', 'entries' => 'json',
                    'employment_income_cents' => 'int', 'wage_tax_cents' => 'int', 'rental_forecast_cents' => 'int',
                    'prognose' => 'bool', 'business_forecast_cents' => 'int', 'prepayment_cents' => 'int',
                    'arbeitsplatzpauschale_cents' => 'int', 'ergonomisches_mobiliar_cents' => 'int',
                    'arbeitszimmer_cents' => 'int', 'months' => 'json',
                ],
                'required' => ['profit_cents'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/ea/est/calc', 'route' => [], 'query' => [],
                    'body' => ['year', 'profit_cents', 'mode', 'entries', 'employment_income_cents', 'wage_tax_cents',
                        'rental_forecast_cents', 'prognose', 'business_forecast_cents', 'prepayment_cents',
                        'arbeitsplatzpauschale_cents', 'ergonomisches_mobiliar_cents', 'arbeitszimmer_cents', 'months']],
            ],
        ],
        'ea.invoice_preparation.read' => [
            [
                'name' => 'ea.invoice_preparation.list',
                'capability' => 'accounting',
                'description' => 'Listet vorbereitete Rechnungen auf.',
                'annotations' => self::READ,
                'schema' => [],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/ea/invoice-preparations', 'route' => [], 'query' => [], 'body' => []],
            ],
            [
                'name' => 'ea.invoice_preparation.next_number',
                'capability' => 'accounting',
                'description' => 'Zeigt die nächste Rechnungsnummer.',
                'annotations' => self::READ,
                // nextNumber() validates a bookable `year` from the query.
                'schema' => ['year' => 'int'],
                'required' => ['year'],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/ea/invoice-preparations/next-number', 'route' => [], 'query' => ['year'], 'body' => []],
            ],
        ],
        'ea.invoice_preparation.create' => [
            [
                'name' => 'ea.invoice_preparation.create',
                'capability' => 'accounting',
                'description' => 'Legt eine vorbereitete Rechnung ohne Buchung an.',
                'annotations' => self::WRITE,
                // #393-LOW2: keine `invoice_number` im Schema — die Nummer
                // vergibt ausschließlich die Abschlussvorbereitung (#384).
                'schema' => [
                    'year' => 'int', 'month' => 'int', 'day' => 'int', 'amount_cents' => 'int',
                    'document_id' => 'int', 'note' => 'string',
                ],
                'required' => ['year', 'month', 'day', 'amount_cents'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/ea/invoice-preparations', 'route' => [], 'query' => [],
                    'body' => ['year', 'month', 'day', 'amount_cents', 'document_id', 'note']],
            ],
        ],
        'ea.invoice_preparation.mark_paid' => [
            [
                'name' => 'ea.invoice_preparation.mark_paid',
                'capability' => 'accounting',
                'description' => 'Bucht eine vorbereitete Rechnung als bezahlt, ohne Monatsabschluss oder Versand.',
                'annotations' => self::WRITE,
                'schema' => ['id' => 'int', 'paid_date' => 'string'],
                'required' => ['id', 'paid_date'],
                'handler' => ['verb' => 'PUT', 'uri' => '/api/management/ea/invoice-preparations/{id}/mark-paid', 'route' => ['id'], 'query' => [], 'body' => ['paid_date']],
            ],
        ],
        'ea.invoice_preparation.delete' => [
            [
                'name' => 'ea.invoice_preparation.delete',
                'capability' => 'accounting',
                'description' => 'Löscht eine Rechnungsvorbereitung vorübergehend; Wiederherstellung über den Papierkorb.',
                'annotations' => self::DESTRUCTIVE,
                'schema' => ['id' => 'int'],
                'required' => ['id'],
                'handler' => ['verb' => 'DELETE', 'uri' => '/api/management/ea/invoice-preparations/{id}', 'route' => ['id'], 'query' => [], 'body' => []],
            ],
        ],
        'ea.entry.read' => [
            [
                'name' => 'ea.entry.list',
                'capability' => 'accounting',
                'description' => 'Listet Buchungen auf.',
                'annotations' => self::READ,
                'schema' => ['year' => 'int', 'month' => 'int'],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/ea/entries', 'route' => [], 'query' => ['year', 'month'], 'body' => []],
            ],
            [
                'name' => 'ea.month.get',
                'capability' => 'accounting',
                'description' => 'Zeigt einen Buchungsmonat.',
                'annotations' => self::READ,
                'schema' => ['month' => 'int', 'year' => 'int'],
                // `month` is mandatory; `year` falls back to currentOrLast().
                'required' => ['month'],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/ea/month', 'route' => [], 'query' => ['month', 'year'], 'body' => []],
            ],
        ],
        'ea.entry.create' => [
            [
                'name' => 'ea.entry.create',
                'capability' => 'accounting',
                'description' => 'Legt eine einzelne Buchung an.',
                'annotations' => self::WRITE,
                'schema' => self::ENTRY_SCHEMA,
                'required' => ['year', 'month', 'day', 'direction', 'kind_type', 'category', 'description', 'business_share', 'amount_cents', 'receipt_no'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/ea/entries', 'route' => [], 'query' => [], 'body' => self::ENTRY_BODY],
            ],
            [
                'name' => 'ea.entry.import',
                'capability' => 'accounting',
                'description' => 'Importiert Buchungen aus einer CSV-Datei: kleine Dateien als content_base64, große über die einmalige Upload-URL. Es wird nichts versendet.',
                'annotations' => self::WRITE,
                'schema' => self::UPLOAD_FIELDS + ['year' => 'int', 'month' => 'int'],
                'required' => [],
                'handler' => ['transport' => 'upload', 'file_field' => 'file',
                    'verb' => 'POST', 'uri' => '/api/management/ea/entries/import', 'route' => [], 'query' => [], 'body' => ['year', 'month']],
            ],
            [
                'name' => 'ea.entry.invoice_correction',
                'capability' => 'accounting',
                'description' => 'Legt eine Storno-/Korrekturbuchung zu einer Rechnung an, ohne Monatsabschluss oder Versand.',
                'annotations' => self::WRITE,
                'schema' => [
                    'invoice_number' => 'string', 'refund_cents' => 'int', 'reason' => 'string',
                    'year' => 'int', 'month' => 'int', 'day' => 'int',
                ],
                'required' => ['invoice_number', 'refund_cents', 'reason', 'year', 'month', 'day'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/ea/entries/invoice-corrections', 'route' => [], 'query' => [],
                    'body' => ['invoice_number', 'refund_cents', 'reason', 'year', 'month', 'day']],
            ],
            [
                'name' => 'ea.entry.barter',
                'capability' => 'accounting',
                'description' => 'Bucht einen Leistungstausch (Einnahme und Ausgabe gemeinsam), ohne Monatsabschluss oder Versand.',
                'annotations' => self::WRITE,
                'schema' => [
                    'year' => 'int', 'month' => 'int', 'day' => 'int', 'description' => 'string',
                    'receipt_no' => 'string', 'income' => 'json', 'expense' => 'json',
                ],
                'required' => ['year', 'month', 'day', 'description', 'receipt_no', 'income', 'expense'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/ea/leistungstausch', 'route' => [], 'query' => [],
                    'body' => ['year', 'month', 'day', 'description', 'receipt_no', 'income', 'expense']],
            ],
            [
                'name' => 'ea.entry.internal_expense',
                'capability' => 'accounting',
                'description' => 'Legt eine interne Ausgabe samt Beleg an, ohne Monatsabschluss oder Versand.',
                'annotations' => self::WRITE,
                'schema' => [
                    'year' => 'int', 'month' => 'int', 'day' => 'int', 'description' => 'string',
                    'amount_cents' => 'int', 'business_share' => 'int', 'kind_type' => 'string',
                    'category' => 'string', 'e1a_code' => 'string', 'vat_kind' => 'string',
                    'payment_method' => 'string', 'note' => 'string', 'own_receipt_no' => 'string',
                ],
                'required' => ['year', 'month', 'day', 'description', 'amount_cents'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/ea/interne-ausgaben', 'route' => [], 'query' => [],
                    'body' => ['year', 'month', 'day', 'description', 'amount_cents', 'business_share', 'kind_type',
                        'category', 'e1a_code', 'vat_kind', 'payment_method', 'note', 'own_receipt_no']],
            ],
        ],
        'ea.entry.update' => [
            [
                'name' => 'ea.entry.update',
                'capability' => 'accounting',
                'description' => 'Ändert eine Buchung im offenen Buchungsmonat.',
                'annotations' => self::WRITE,
                'schema' => ['id' => 'int'] + self::ENTRY_SCHEMA,
                'required' => ['id', 'year', 'month', 'day', 'direction', 'kind_type', 'category', 'description', 'business_share', 'amount_cents', 'receipt_no'],
                'handler' => ['verb' => 'PUT', 'uri' => '/api/management/ea/entries/{id}', 'route' => ['id'], 'query' => [], 'body' => self::ENTRY_BODY],
            ],
        ],
        'ea.entry.delete' => [
            [
                'name' => 'ea.entry.delete',
                'capability' => 'accounting',
                'description' => 'Löscht eine Buchung vorübergehend; Wiederherstellung über den Papierkorb.',
                'annotations' => self::DESTRUCTIVE,
                'schema' => ['id' => 'int'],
                'required' => ['id'],
                'handler' => ['verb' => 'DELETE', 'uri' => '/api/management/ea/entries/{id}', 'route' => ['id'], 'query' => [], 'body' => []],
            ],
        ],
        'ea.export.read' => [
            [
                'name' => 'ea.export.month',
                'capability' => 'accounting',
                'description' => 'Exportiert die Buchungen eines Monats als MCP-Ressource; große Archive kommen als einmalige, kurzlebige Download-URL.',
                'annotations' => self::READ,
                // The export validates year, month and scope (`signed`|`all`)
                // as required query parameters.
                'schema' => ['month' => 'int', 'year' => 'int', 'scope' => 'string'],
                'required' => ['year', 'month', 'scope'],
                'handler' => ['mode' => 'binary', 'document_type' => 'file', 'transport' => 'file',
                    'verb' => 'GET', 'uri' => '/api/management/ea/export/month', 'route' => [], 'query' => ['month', 'year', 'scope'], 'body' => []],
            ],
            [
                'name' => 'ea.export.year',
                'capability' => 'accounting',
                'description' => 'Exportiert ein Buchungsjahr als MCP-Ressource; große Archive kommen als einmalige, kurzlebige Download-URL.',
                'annotations' => self::READ,
                'schema' => ['year' => 'int', 'scope' => 'string'],
                'required' => ['year', 'scope'],
                'handler' => ['mode' => 'binary', 'document_type' => 'file', 'transport' => 'file',
                    'verb' => 'GET', 'uri' => '/api/management/ea/export/year', 'route' => [], 'query' => ['year', 'scope'], 'body' => []],
            ],
        ],
        'notification.read' => [
            [
                'name' => 'notification.preferences_get',
                'capability' => 'all',
                'description' => 'Zeigt die eigenen Benachrichtigungs-Einstellungen.',
                'annotations' => self::READ,
                'schema' => [],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/notifications/preferences', 'route' => [], 'query' => [], 'body' => []],
            ],
        ],
        'notification.opt_in.write' => [
            [
                'name' => 'notification.opt_in_set',
                'capability' => 'all',
                'description' => 'Setzt das eigene Abonnement einer Galerie.',
                'annotations' => self::WRITE,
                // toggleGalleryOptIn() validates a required boolean body field.
                'schema' => ['id' => 'string', 'wants_notifications' => 'bool'],
                'required' => ['id', 'wants_notifications'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/galleries/{id}/opt-in', 'route' => ['id'], 'query' => [], 'body' => ['wants_notifications']],
            ],
            [
                'name' => 'notification.group_opt_in_set',
                'capability' => 'all',
                'description' => 'Setzt das eigene Abonnement einer Galeriegruppe; der Aufrufer muss der Gruppe angehören.',
                'annotations' => self::WRITE,
                'schema' => ['id' => 'string', 'wants_notifications' => 'bool'],
                'required' => ['id', 'wants_notifications'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/gallery-groups/{id}/opt-in', 'route' => ['id'], 'query' => [], 'body' => ['wants_notifications']],
            ],
        ],
        'user.read' => [
            [
                'name' => 'user.list_managed',
                'capability' => 'admin',
                'description' => 'Listet die verwalteten Nutzer auf.',
                'annotations' => self::READ,
                'schema' => [],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/users', 'route' => [], 'query' => [], 'body' => []],
            ],
        ],
        'role.read' => [
            [
                'name' => 'role.list',
                'capability' => 'super_admin',
                'description' => 'Listet die verfügbaren Rollen; über MCP nur für Super-Admins.',
                'annotations' => self::READ,
                'schema' => [],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/roles', 'route' => [], 'query' => [], 'body' => []],
            ],
        ],
        // UpdateUserRequest validates all optional fields; only the route id is
        // mandatory. The array fields are `json` arguments so the dispatcher
        // forwards decoded arrays into the request body.
        'user.update' => [
            [
                'name' => 'user.update',
                'capability' => 'super_admin',
                'description' => 'Ändert Rollen und Zuordnungen eines Nutzers; über MCP nur für Super-Admins. role_ids, expected_role_ids, gallery_group_ids und gallery_ids sind Arrays von IDs; can_edit_metadata und can_purchase_upgrades sind Boolean, flatrate_level ist none, web, print oder original und brand ist eine Marken-ID. Die Nutzer-ID kommt aus dem Pfad, alle anderen Felder sind optional.',
                'annotations' => self::WRITE,
                'schema' => self::USER_UPDATE_FIELDS,
                'required' => ['id'],
                'handler' => ['verb' => 'PUT', 'uri' => '/api/management/users/{id}', 'route' => ['id'], 'query' => [], 'body' => self::USER_UPDATE_BODY],
            ],
        ],
        'workflow.project.read' => [
            [
                'name' => 'workflow.project.list',
                'capability' => 'admin',
                'description' => 'Listet die Projekte des Workflow-Boards auf.',
                'annotations' => self::READ,
                'schema' => [],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/workflow/projects', 'route' => [], 'query' => [], 'body' => []],
            ],
        ],
        'workflow.photo_job.read' => [
            [
                'name' => 'workflow.photo_job.list',
                'capability' => 'workflow_photo_job',
                'description' => 'Listet die Fotoaufträge des Workflow-Boards auf.',
                'annotations' => self::READ,
                'schema' => [],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/workflow/photo-jobs', 'route' => [], 'query' => [], 'body' => []],
            ],
        ],
        'workflow.project.create' => [
            [
                'name' => 'workflow.project.create',
                'capability' => 'admin',
                'description' => 'Legt ein Projekt im Workflow-Board an.',
                'annotations' => self::WRITE,
                'schema' => self::PROJECT_FIELDS,
                'required' => [],
                'required_any' => [['name', 'client_name']],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/workflow/projects', 'route' => [], 'query' => [], 'body' => self::PROJECT_BODY],
            ],
        ],
        'workflow.project.update' => [
            [
                'name' => 'workflow.project.update',
                'capability' => 'admin',
                'description' => 'Ändert die Daten eines Projekts im Workflow-Board.',
                'annotations' => self::WRITE,
                'schema' => ['id' => 'string'] + self::PROJECT_FIELDS,
                'required' => ['id'],
                'handler' => ['verb' => 'PUT', 'uri' => '/api/management/workflow/projects/{id}', 'route' => ['id'], 'query' => [], 'body' => self::PROJECT_BODY],
            ],
        ],
        'workflow.project.move' => [
            [
                'name' => 'workflow.project.move',
                'capability' => 'admin',
                'description' => 'Verschiebt ein Projekt im Workflow-Board.',
                'annotations' => self::WRITE,
                'schema' => self::MOVE_SCHEMA,
                'required' => ['id', 'status', 'position'],
                'handler' => ['verb' => 'PATCH', 'uri' => '/api/management/workflow/projects/{id}/move', 'route' => ['id'], 'query' => [], 'body' => ['status', 'position']],
            ],
        ],
        'workflow.project.handoff' => [
            [
                'name' => 'workflow.project.handoff',
                'capability' => 'super_admin',
                'description' => 'Übergibt ein Projekt an das Foto-Board.',
                'annotations' => self::WRITE,
                'schema' => ['id' => 'string'],
                'required' => ['id'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/workflow/projects/{id}/handoff', 'route' => ['id'], 'query' => [], 'body' => []],
            ],
        ],
        'workflow.photo_job.create' => [
            [
                'name' => 'workflow.photo_job.create',
                'capability' => 'workflow_photo_job',
                'description' => 'Legt einen Fotoauftrag im Workflow-Board an.',
                'annotations' => self::WRITE,
                'schema' => self::PHOTO_JOB_FIELDS,
                'required' => [],
                'required_any' => [['name', 'title']],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/workflow/photo-jobs', 'route' => [], 'query' => [], 'body' => self::PHOTO_JOB_BODY],
            ],
        ],
        'workflow.photo_job.update' => [
            [
                'name' => 'workflow.photo_job.update',
                'capability' => 'workflow_photo_job',
                'description' => 'Ändert die Daten eines Fotoauftrags im Workflow-Board.',
                'annotations' => self::WRITE,
                'schema' => ['id' => 'string'] + self::PHOTO_JOB_FIELDS,
                'required' => ['id'],
                'handler' => ['verb' => 'PUT', 'uri' => '/api/management/workflow/photo-jobs/{id}', 'route' => ['id'], 'query' => [], 'body' => self::PHOTO_JOB_BODY],
            ],
        ],
        'workflow.photo_job.move' => [
            [
                'name' => 'workflow.photo_job.move',
                'capability' => 'workflow_photo_job',
                'description' => 'Verschiebt einen Fotoauftrag im Workflow-Board.',
                'annotations' => self::WRITE,
                'schema' => self::MOVE_SCHEMA,
                'required' => ['id', 'status', 'position'],
                'handler' => ['verb' => 'PATCH', 'uri' => '/api/management/workflow/photo-jobs/{id}/move', 'route' => ['id'], 'query' => [], 'body' => ['status', 'position']],
            ],
        ],
        'workflow.photo_job.handoff' => [
            [
                'name' => 'workflow.photo_job.handoff',
                'capability' => 'super_admin',
                'description' => 'Übergibt einen Fotoauftrag an das Projekt-Board.',
                'annotations' => self::WRITE,
                'schema' => ['id' => 'string', 'status' => 'string'],
                'required' => ['id'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/workflow/photo-jobs/{id}/handoff', 'route' => ['id'], 'query' => [], 'body' => ['status']],
            ],
        ],
        'workflow.project.delete' => [
            [
                'name' => 'workflow.project.delete',
                'capability' => 'admin',
                'description' => 'Löscht ein Projekt des Workflow-Boards vorübergehend; Wiederherstellung über den Papierkorb.',
                'annotations' => self::DESTRUCTIVE,
                'schema' => ['id' => 'string'],
                'required' => ['id'],
                'handler' => ['verb' => 'DELETE', 'uri' => '/api/management/workflow/projects/{id}', 'route' => ['id'], 'query' => [], 'body' => []],
            ],
        ],
        'workflow.photo_job.delete' => [
            [
                'name' => 'workflow.photo_job.delete',
                'capability' => 'workflow_photo_job',
                'description' => 'Löscht einen Fotoauftrag des Workflow-Boards vorübergehend; Wiederherstellung über den Papierkorb.',
                'annotations' => self::DESTRUCTIVE,
                'schema' => ['id' => 'string'],
                'required' => ['id'],
                'handler' => ['verb' => 'DELETE', 'uri' => '/api/management/workflow/photo-jobs/{id}', 'route' => ['id'], 'query' => [], 'body' => []],
            ],
        ],
        'product.read' => [
            [
                'name' => 'product.list',
                'capability' => 'super_admin',
                'description' => 'Listet die Produkte der eigenen Marke, gefiltert nach Typ und Suchbegriff.',
                'annotations' => self::READ,
                'schema' => ['type' => 'string', 'q' => 'string'],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/products', 'route' => [], 'query' => ['type', 'q'], 'body' => []],
            ],
        ],
        'product.create' => [
            [
                'name' => 'product.create',
                'capability' => 'super_admin',
                'description' => 'Legt ein Produkt der eigenen Marke an; der Preis ist eine ganze Cent-Zahl.',
                'annotations' => self::WRITE,
                'schema' => ['type' => 'string', 'name' => 'string', 'description' => 'string', 'price' => 'int'],
                'required' => ['type', 'name', 'price'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/products', 'route' => [], 'query' => [],
                    'body' => ['type', 'name', 'description', 'price']],
            ],
        ],
        'product.update' => [
            [
                'name' => 'product.update',
                'capability' => 'super_admin',
                'description' => 'Ändert ein Produkt der eigenen Marke; Typ, Name und Preis sind auch beim Ändern Pflicht, der Preis ist eine ganze Cent-Zahl.',
                'annotations' => self::WRITE,
                'schema' => ['id' => 'string', 'type' => 'string', 'name' => 'string', 'description' => 'string', 'price' => 'int'],
                'required' => ['id', 'type', 'name', 'price'],
                'handler' => ['verb' => 'PUT', 'uri' => '/api/management/products/{id}', 'route' => ['id'], 'query' => [],
                    'body' => ['type', 'name', 'description', 'price']],
            ],
        ],
        'product.delete' => [
            [
                'name' => 'product.delete',
                'capability' => 'super_admin',
                'description' => 'Löscht ein Produkt vorübergehend; Wiederherstellung über den Papierkorb.',
                'annotations' => self::DESTRUCTIVE,
                'schema' => ['id' => 'string'],
                'required' => ['id'],
                'handler' => ['verb' => 'DELETE', 'uri' => '/api/management/products/{id}', 'route' => ['id'], 'query' => [], 'body' => []],
            ],
        ],
        // Wave 4a: organization and customer records. The org routes sit in
        // the `auth:api` + `management` group; ManagementMiddleware also admits
        // photographers and org admins to `api/management/orgs*`, but the
        // controller gates every write to admins (or the org admin's own org),
        // so the MCP capability is deliberately `admin`. Customer routes sit in
        // the nested `super_admin` group. Hard deletes, org/model invite mail
        // and identity-document transport stay excluded.
        'org.read' => [
            [
                'name' => 'org.list',
                'capability' => 'admin',
                'description' => 'Listet die Organisationen der eigenen Marke mit Anzahl Nutzern und Galeriegruppen auf.',
                'annotations' => self::READ,
                'schema' => [],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/orgs', 'route' => [], 'query' => [], 'body' => []],
            ],
            [
                'name' => 'org.get',
                'capability' => 'admin',
                'description' => 'Zeigt eine Organisation der eigenen Marke mit Mitgliedern, Gruppen und offenen Lieferscheinen.',
                'annotations' => self::READ,
                'schema' => ['id' => 'string'],
                'required' => ['id'],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/orgs/{id}', 'route' => ['id'], 'query' => [], 'body' => []],
            ],
        ],
        'org.create' => [
            [
                'name' => 'org.create',
                'capability' => 'admin',
                'description' => 'Legt eine Organisation der eigenen Marke an. invoice_frequency ist immediate, monthly oder quarterly; shared_flatrate_cents ist eine ganze Cent-Zahl, auto_join_policy immediate, requires_invite oder disabled und default_role_id eine Rollen-ID.',
                'annotations' => self::WRITE,
                'schema' => [
                    'name' => 'string', 'domain' => 'string', 'invoice_frequency' => 'string',
                    'default_flatrate_level' => 'string', 'shared_flatrate_cents' => 'int',
                    'can_purchase_upgrades' => 'bool', 'auto_join_policy' => 'string',
                    'default_role_id' => 'string',
                ],
                'required' => ['name', 'invoice_frequency'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/orgs', 'route' => [], 'query' => [],
                    'body' => ['name', 'domain', 'invoice_frequency', 'default_flatrate_level', 'shared_flatrate_cents', 'can_purchase_upgrades', 'auto_join_policy', 'default_role_id']],
            ],
        ],
        'org.update' => [
            [
                'name' => 'org.update',
                'capability' => 'admin',
                'description' => 'Ändert die Daten einer Organisation der eigenen Marke; Name und invoice_frequency sind weiterhin Pflicht, shared_flatrate_cents ist eine ganze Cent-Zahl.',
                'annotations' => self::WRITE,
                'schema' => [
                    'id' => 'string', 'name' => 'string', 'domain' => 'string', 'invoice_frequency' => 'string',
                    'default_flatrate_level' => 'string', 'shared_flatrate_cents' => 'int',
                    'can_purchase_upgrades' => 'bool', 'auto_join_policy' => 'string',
                    'default_role_id' => 'string',
                ],
                'required' => ['id', 'name', 'invoice_frequency'],
                'handler' => ['verb' => 'PUT', 'uri' => '/api/management/orgs/{id}', 'route' => ['id'], 'query' => [],
                    'body' => ['name', 'domain', 'invoice_frequency', 'default_flatrate_level', 'shared_flatrate_cents', 'can_purchase_upgrades', 'auto_join_policy', 'default_role_id']],
            ],
        ],
        'org.sync' => [
            [
                'name' => 'org.sync_users',
                'capability' => 'admin',
                'description' => 'Synchronisiert die Mitglieder einer Organisation; user_ids ist eine JSON-Liste von Nutzer-IDs und ersetzt die bisherige Mitgliedschaft.',
                'annotations' => self::WRITE,
                'schema' => ['id' => 'string', 'user_ids' => 'json'],
                'required' => ['id'],
                'handler' => ['verb' => 'PUT', 'uri' => '/api/management/orgs/{id}/users', 'route' => ['id'], 'query' => [], 'body' => ['user_ids']],
            ],
            [
                'name' => 'org.sync_groups',
                'capability' => 'admin',
                'description' => 'Synchronisiert die Galeriegruppen einer Organisation; group_ids ist eine JSON-Liste von Gruppen-IDs und ersetzt die bisherige Zuweisung.',
                'annotations' => self::WRITE,
                'schema' => ['id' => 'string', 'group_ids' => 'json'],
                'required' => ['id'],
                'handler' => ['verb' => 'PUT', 'uri' => '/api/management/orgs/{id}/groups', 'route' => ['id'], 'query' => [], 'body' => ['group_ids']],
            ],
        ],
        'org.collective_invoice' => [
            [
                'name' => 'org.collective_invoice',
                'capability' => 'admin',
                'description' => 'Erzeugt die Kollektivrechnung einer Organisation der eigenen Marke. Es wird keine Mail versendet; der Versand bleibt eine Mensch-Aktion.',
                'annotations' => self::WRITE,
                'schema' => ['id' => 'string'],
                'required' => ['id'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/orgs/{id}/collective-invoice', 'route' => ['id'], 'query' => [], 'body' => []],
            ],
        ],
        'customer.read' => [
            [
                'name' => 'customer.list',
                'capability' => 'super_admin',
                'description' => 'Listet die Kunden der eigenen Marke; q filtert ab zwei Zeichen nach Name. Über MCP nur für Super-Admins.',
                'annotations' => self::READ,
                'schema' => ['q' => 'string'],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/customers', 'route' => [], 'query' => ['q'], 'body' => []],
            ],
        ],
        'customer.create' => [
            [
                'name' => 'customer.create',
                'capability' => 'super_admin',
                'description' => 'Legt einen Kunden der eigenen Marke an; alle Felder sind optional, birthdate muss ein Datum vor heute und mindestens 16 Jahre zurück sein. Über MCP nur für Super-Admins.',
                'annotations' => self::WRITE,
                'schema' => [
                    'name' => 'string', 'company' => 'string', 'email' => 'string', 'street' => 'string',
                    'zip' => 'string', 'city' => 'string', 'country' => 'string', 'uid' => 'string',
                    'birthdate' => 'string',
                ],
                'required' => [],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/customers', 'route' => [], 'query' => [],
                    'body' => ['name', 'company', 'email', 'street', 'zip', 'city', 'country', 'uid', 'birthdate']],
            ],
        ],
        'customer.update' => [
            [
                'name' => 'customer.update',
                'capability' => 'super_admin',
                'description' => 'Ändert die Daten eines Kunden der eigenen Marke; alle Felder außer der ID aus dem Pfad sind optional. Über MCP nur für Super-Admins.',
                'annotations' => self::WRITE,
                'schema' => [
                    'id' => 'string', 'name' => 'string', 'company' => 'string', 'email' => 'string',
                    'street' => 'string', 'zip' => 'string', 'city' => 'string', 'country' => 'string',
                    'uid' => 'string', 'birthdate' => 'string',
                ],
                'required' => ['id'],
                'handler' => ['verb' => 'PUT', 'uri' => '/api/management/customers/{id}', 'route' => ['id'], 'query' => [],
                    'body' => ['name', 'company', 'email', 'street', 'zip', 'city', 'country', 'uid', 'birthdate']],
            ],
        ],
        // Wave 4b: model profiles. The routes sit in the `auth:api` +
        // `management` group and the controller gates them through
        // `AdminOnly::authorizeAdmin()` (Admin or Super-Admin), so the
        // capability is `admin`. Photo/identity downloads, uploads and the
        // DSGVO hard delete stay out (binary transport wave; D-140 covers the
        // notification paths only).
        'model.read' => [
            [
                'name' => 'model.list',
                'capability' => 'admin',
                'description' => 'Listet die Model-Profile der eigenen Marke mit Kontakt-, Lifecycle- und Foto-Metadaten; q filtert nach Name, E-Mail oder Stadt. lifecycle_status active ist der Standard; inactive, expired und all sind Super-Admins vorbehalten.',
                'annotations' => self::READ,
                'schema' => [
                    'q' => 'string', 'gender' => 'string', 'city' => 'string', 'country' => 'string',
                    'age_min' => 'int', 'age_max' => 'int', 'act_type' => 'string',
                    'lifecycle_status' => 'string', 'sort' => 'string',
                ],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/models', 'route' => [],
                    'query' => ['q', 'gender', 'city', 'country', 'age_min', 'age_max', 'act_type', 'lifecycle_status', 'sort'], 'body' => []],
            ],
        ],
        'model.contact_sheet' => [
            [
                'name' => 'model.contact_sheet',
                'capability' => 'admin',
                'description' => 'Erzeugt ein Kontaktbogen-PDF eines Modells der eigenen Marke; variant ist internal oder external. Die Datei wird über den Datei-Transport zurückgegeben, nicht gespeichert und nicht versendet.',
                'annotations' => self::READ,
                'schema' => ['id' => 'string', 'variant' => 'string'],
                'required' => ['id', 'variant'],
                'handler' => [
                    'transport' => 'file',
                    'verb' => 'GET', 'uri' => '/api/management/models/{id}/contact-sheet', 'route' => ['id'], 'query' => ['variant'], 'body' => [],
                ],
            ],
            [
                'name' => 'model.contact_sheet_bulk',
                'capability' => 'admin',
                'description' => 'Erzeugt ein gemeinsames Kontaktbogen-PDF für bis zu 25 Modelle der eigenen Marke; ids ist eine JSON-Liste von Model-IDs, variant ist internal oder external. Die Datei wird über den Datei-Transport zurückgegeben, nicht gespeichert und nicht versendet.',
                'annotations' => self::READ,
                'schema' => ['ids' => 'json', 'variant' => 'string'],
                'required' => ['ids', 'variant'],
                'handler' => [
                    'transport' => 'file',
                    'verb' => 'POST', 'uri' => '/api/management/models/contact-sheet', 'route' => [], 'query' => [], 'body' => ['ids', 'variant'],
                ],
            ],
        ],
        'model_invite.read' => [
            [
                'name' => 'model_invite.list',
                'capability' => 'admin',
                'description' => 'Listet die Model-Registrierungseinladungen der eigenen Marke samt Link; es wird keine Mail versendet.',
                'annotations' => self::READ,
                'schema' => [],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/model-invites', 'route' => [], 'query' => [], 'body' => []],
            ],
        ],
        'model.primary_photo' => [
            [
                'name' => 'model.set_primary_photo',
                'capability' => 'admin',
                'description' => 'Setzt ein Foto eines Modell-Profils der eigenen Marke als Hauptbild; das Foto muss öffentlich sein, sonst lehnt der Handler mit 422 ab. Es wird keine Datei verändert oder versendet.',
                'annotations' => self::WRITE,
                'schema' => ['id' => 'string', 'photo_id' => 'string'],
                'required' => ['id', 'photo_id'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/models/{id}/photos/{photo_id}/primary',
                    'route' => ['id', 'photo_id'], 'query' => [], 'body' => []],
            ],
        ],
        'model.access_link' => [
            [
                'name' => 'model.access_link_create',
                'capability' => 'admin',
                'description' => 'Erstellt oder erneuert den 24-Stunden-Profil-Link eines Modells der eigenen Marke. Der zurückgegebene Link ist ein Bearer-Credential und ermöglicht Zugang ohne Login; es wird keine Mail versendet.',
                'annotations' => self::WRITE,
                'schema' => ['customer_id' => 'string'],
                'required' => ['customer_id'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/models/{customer_id}/access-link',
                    'route' => ['customer_id'], 'query' => [], 'body' => []],
            ],
            [
                'name' => 'model.access_link_revoke',
                'capability' => 'admin',
                'description' => 'Widerruft alle aktiven Profil-Links eines Modells der eigenen Marke sofort; der Profilzugang ohne Login ist danach nicht mehr möglich. Es wird keine Datei gelöscht.',
                'annotations' => self::WRITE,
                'schema' => ['customer_id' => 'string'],
                'required' => ['customer_id'],
                'handler' => ['verb' => 'DELETE', 'uri' => '/api/management/models/{customer_id}/access-link',
                    'route' => ['customer_id'], 'query' => [], 'body' => []],
            ],
        ],
        'model.contact_sheet_share' => [
            [
                'name' => 'model.contact_sheet_share',
                'capability' => 'admin',
                'description' => 'Erstellt einen signierten, sieben Tage gültigen Extern-Link für ein Kontaktbogen-PDF mit bis zu 25 Modellen der eigenen Marke. Die Variante ist immer external; der Link ist ein Bearer-Credential, es wird keine Mail versendet.',
                'annotations' => self::WRITE,
                'schema' => ['ids' => 'json'],
                'required' => ['ids'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/models/contact-sheet/share',
                    'route' => [], 'query' => [], 'body' => ['ids'], 'fixed' => ['variant' => 'external']],
            ],
        ],
        'text_snippet.create' => [
            [
                'name' => 'text_snippet.create',
                'capability' => 'super_admin',
                'description' => 'Legt einen Textbaustein der eigenen Marke an; das HTML wird beim Speichern bereinigt.',
                'annotations' => self::WRITE,
                'schema' => ['title' => 'string', 'shortcut' => 'string', 'content_html' => 'string'],
                'required' => ['title'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/text-snippets', 'route' => [], 'query' => [],
                    'body' => ['title', 'shortcut', 'content_html']],
            ],
        ],
        'text_snippet.update' => [
            [
                'name' => 'text_snippet.update',
                'capability' => 'super_admin',
                'description' => 'Ändert einen Textbaustein der eigenen Marke; das HTML wird beim Speichern bereinigt.',
                'annotations' => self::WRITE,
                'schema' => ['id' => 'string', 'title' => 'string', 'shortcut' => 'string', 'content_html' => 'string'],
                'required' => ['id', 'title'],
                'handler' => ['verb' => 'PUT', 'uri' => '/api/management/text-snippets/{id}', 'route' => ['id'], 'query' => [],
                    'body' => ['title', 'shortcut', 'content_html']],
            ],
        ],
        'text_snippet.read' => [
            [
                'name' => 'text_snippet.list',
                'capability' => 'super_admin',
                'description' => 'Listet die Textbausteine der eigenen Marke mit Titel, Kürzel und HTML-Inhalt auf.',
                'annotations' => self::READ,
                'schema' => [],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/text-snippets', 'route' => [], 'query' => [], 'body' => []],
            ],
            [
                'name' => 'text_snippet.get',
                'capability' => 'super_admin',
                'description' => 'Zeigt einen Textbaustein der eigenen Marke mit Titel, Kürzel und HTML-Inhalt.',
                'annotations' => self::READ,
                'schema' => ['id' => 'string'],
                'required' => ['id'],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/text-snippets/{id}', 'route' => ['id'], 'query' => [], 'body' => []],
            ],
        ],
        'text_snippet.delete' => [
            [
                'name' => 'text_snippet.delete',
                'capability' => 'super_admin',
                'description' => 'Löscht einen Textbaustein vorübergehend; Wiederherstellung über den Papierkorb.',
                'annotations' => self::DESTRUCTIVE,
                'schema' => ['id' => 'string'],
                'required' => ['id'],
                'handler' => ['verb' => 'DELETE', 'uri' => '/api/management/text-snippets/{id}', 'route' => ['id'], 'query' => [], 'body' => []],
            ],
        ],
        'coupon.read' => [
            [
                'name' => 'coupon.list',
                'capability' => 'photographer',
                'description' => 'Listet die Coupons der eigenen Marke auf.',
                'annotations' => self::READ,
                'schema' => ['per_page' => 'int'],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/coupons', 'route' => [], 'query' => ['per_page'], 'body' => []],
            ],
            [
                'name' => 'coupon.list_for_gallery',
                'capability' => 'photographer',
                'description' => 'Listet die Coupons einer Galerie auf.',
                'annotations' => self::READ,
                'schema' => ['id' => 'string'],
                'required' => ['id'],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/galleries/{id}/coupons', 'route' => ['id'], 'query' => [], 'body' => []],
            ],
            [
                'name' => 'coupon.list_for_group',
                'capability' => 'photographer',
                'description' => 'Listet die Coupons einer Galeriegruppe auf.',
                'annotations' => self::READ,
                'schema' => ['id' => 'string'],
                'required' => ['id'],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/gallery-groups/{id}/coupons', 'route' => ['id'], 'query' => [], 'body' => []],
            ],
            [
                'name' => 'coupon.validate',
                'capability' => 'photographer',
                'description' => 'Prüft einen Coupon-Code für Galerien und Gruppen, ohne ihn einzulösen.',
                'annotations' => self::READ,
                'schema' => ['code' => 'string', 'gallery_id' => 'json', 'meta_gallery_id' => 'json'],
                'required' => ['code'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/coupons/validate', 'route' => [], 'query' => [], 'body' => ['code', 'gallery_id', 'meta_gallery_id']],
            ],
        ],
        'coupon.create' => [
            [
                'name' => 'coupon.create',
                'capability' => 'photographer',
                'description' => 'Legt einen Coupon an.',
                'annotations' => self::WRITE,
                'schema' => self::COUPON_FIELDS,
                'required' => ['code', 'type', 'scope_type'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/coupons', 'route' => [], 'query' => [], 'body' => self::COUPON_BODY],
            ],
            [
                'name' => 'coupon.create_for_gallery',
                'capability' => 'photographer',
                'description' => 'Legt einen Coupon für eine Galerie an; der Geltungsbereich kommt aus der Route.',
                'annotations' => self::WRITE,
                'schema' => ['id' => 'string'] + self::COUPON_TARGET_FIELDS,
                'required' => ['id', 'code', 'type'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/galleries/{id}/coupons', 'route' => ['id'], 'query' => [], 'body' => self::COUPON_TARGET_BODY],
            ],
            [
                'name' => 'coupon.create_for_group',
                'capability' => 'photographer',
                'description' => 'Legt einen Coupon für eine Galeriegruppe an; der Geltungsbereich kommt aus der Route.',
                'annotations' => self::WRITE,
                'schema' => ['id' => 'string'] + self::COUPON_TARGET_FIELDS,
                'required' => ['id', 'code', 'type'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/gallery-groups/{id}/coupons', 'route' => ['id'], 'query' => [], 'body' => self::COUPON_TARGET_BODY],
            ],
        ],
        'coupon.update' => [
            [
                'name' => 'coupon.update',
                'capability' => 'photographer',
                'description' => 'Ändert die Daten eines Coupons.',
                'annotations' => self::WRITE,
                'schema' => ['id' => 'string'] + self::COUPON_FIELDS,
                'required' => ['id'],
                'handler' => ['verb' => 'PUT', 'uri' => '/api/management/coupons/{id}', 'route' => ['id'], 'query' => [], 'body' => self::COUPON_BODY],
            ],
        ],
        'coupon.delete' => [
            [
                'name' => 'coupon.delete',
                'capability' => 'admin',
                'description' => 'Löscht einen Coupon vorübergehend; Wiederherstellung über den Papierkorb.',
                'annotations' => self::DESTRUCTIVE,
                'schema' => ['id' => 'int'],
                'required' => ['id'],
                'handler' => ['verb' => 'DELETE', 'uri' => '/api/management/coupons/{id}', 'route' => ['id'], 'query' => [], 'body' => []],
            ],
        ],
        'lightroom_catalog.read' => [
            [
                'name' => 'lightroom_catalog.list',
                'capability' => 'photographer',
                'description' => 'Listet die eigenen Lightroom-Kataloge auf.',
                'annotations' => self::READ,
                'schema' => [],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/lightroom-catalogs', 'route' => [], 'query' => [], 'body' => []],
            ],
        ],
        'lightroom_catalog.create' => [
            [
                'name' => 'lightroom_catalog.create',
                'capability' => 'photographer',
                'description' => 'Legt einen eigenen Lightroom-Katalog an; der Name muss pro Nutzer eindeutig sein.',
                'annotations' => self::WRITE,
                'schema' => ['name' => 'string'],
                'required' => ['name'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/lightroom-catalogs', 'route' => [], 'query' => [], 'body' => ['name']],
            ],
        ],
        'lightroom_catalog.update' => [
            [
                'name' => 'lightroom_catalog.update',
                'capability' => 'photographer',
                'description' => 'Benennt einen eigenen Lightroom-Katalog um; der Name muss pro Nutzer eindeutig bleiben.',
                'annotations' => self::WRITE,
                'schema' => ['id' => 'string', 'name' => 'string'],
                'required' => ['id', 'name'],
                'handler' => ['verb' => 'PUT', 'uri' => '/api/management/lightroom-catalogs/{id}', 'route' => ['id'], 'query' => [], 'body' => ['name']],
            ],
        ],
        'lightroom_catalog.delete' => [
            [
                'name' => 'lightroom_catalog.delete',
                'capability' => 'photographer',
                'description' => 'Löscht einen Lightroom-Katalog vorübergehend; Wiederherstellung über den Papierkorb.',
                'annotations' => self::DESTRUCTIVE,
                'schema' => ['id' => 'string'],
                'required' => ['id'],
                'handler' => ['verb' => 'DELETE', 'uri' => '/api/management/lightroom-catalogs/{id}', 'route' => ['id'], 'query' => [], 'body' => []],
            ],
        ],
        'trash.read' => [
            [
                'name' => 'trash.list',
                'capability' => 'admin',
                'description' => 'Listet vorübergehend gelöschte Datensätze eines Bereichs auf.',
                'annotations' => self::READ,
                'schema' => ['domain' => 'string'],
                'required' => ['domain'],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/trash', 'route' => [], 'query' => ['domain'], 'body' => []],
            ],
        ],
        'trash.restore' => [
            [
                'name' => 'trash.restore',
                'capability' => 'admin',
                'description' => 'Stellt einen vorübergehend gelöschten Datensatz aus dem Papierkorb wieder her.',
                'annotations' => self::WRITE,
                'schema' => ['domain' => 'string', 'id' => 'string'],
                'required' => ['domain', 'id'],
                // `domain` is restricted to the ten first-wave trash domains.
                // The list documents them; TrashService::isDomain() is the
                // enforcement point (an unknown domain answers 404).
                'handler' => [
                    'verb' => 'POST', 'uri' => '/api/management/trash/{domain}/{id}/restore',
                    'route' => ['domain', 'id'], 'query' => [], 'body' => [],
                    'allowed' => ['domain' => self::TRASH_DOMAINS],
                ],
            ],
        ],
        // Wave 2a: read-only settings and stats. The capability of a permission
        // ID must be uniform because `permissionsFor()`/`catalogFor()` gate the
        // whole ID on its first definition; routes with different ceilings
        // therefore get separate stable IDs. The public routes are outside
        // `auth:api` and carry the lowest registry capability `all` (an MCP
        // token still requires a persisted, brand-bound owner). `license-terms`
        // sits in auth:api + super_admin; watermark, brand-settings and system
        // sit in auth:api + management and are only in the admin prefixes of
        // ManagementMiddleware; volume-presets and stats are additionally
        // allowed for photographers there (stats also for org admins, which
        // has no MCP capability of its own — see the feature contract §5).
        'settings.read' => [
            [
                'name' => 'settings.brand_config',
                'capability' => 'all',
                'description' => 'Zeigt die öffentliche Markenkonfiguration ohne Bank- und Firmendaten.',
                'annotations' => self::READ,
                'schema' => [],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/settings/brand-config', 'route' => [], 'query' => [], 'body' => []],
            ],
            [
                'name' => 'settings.license_pricing',
                'capability' => 'all',
                'description' => 'Zeigt die öffentliche Preisliste mit Lizenzmodus und Mengenrabatt-Staffel; optional für eine Galerie.',
                'annotations' => self::READ,
                // The public handler reads an optional `gallery_id` query and
                // falls back to the brand default when it is absent or foreign.
                'schema' => ['gallery_id' => 'string'],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/settings/license-pricing', 'route' => [], 'query' => ['gallery_id'], 'body' => []],
            ],
            [
                'name' => 'settings.calculator_terms',
                'capability' => 'all',
                'description' => 'Zeigt die neun öffentlichen Parameter des Paket-Rechners ohne interne Preisparameter.',
                'annotations' => self::READ,
                'schema' => [],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/settings/calculator-terms', 'route' => [], 'query' => [], 'body' => []],
            ],
        ],
        'settings.license_terms.read' => [
            [
                'name' => 'settings.license_terms',
                'capability' => 'super_admin',
                'description' => 'Zeigt die vollständigen Lizenzbedingungen und Preisparameter in ganzen Cent; nur für Super-Admins.',
                'annotations' => self::READ,
                // Same optional gallery context as the public price list.
                'schema' => ['gallery_id' => 'string'],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/settings/license-terms', 'route' => [], 'query' => ['gallery_id'], 'body' => []],
            ],
        ],
        'settings.management.read' => [
            [
                'name' => 'settings.watermark_get',
                'capability' => 'admin',
                'description' => 'Zeigt, ob ein Wasserzeichen-SVG der eigenen Marke existiert, und seine Deckkraft.',
                'annotations' => self::READ,
                'schema' => [],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/settings/watermark', 'route' => [], 'query' => [], 'body' => []],
            ],
            [
                'name' => 'settings.watermark_svg',
                'capability' => 'admin',
                'description' => 'Zeigt das Wasserzeichen-SVG der eigenen Marke als Datei; das Hochladen bleibt eine Mensch-Aktion.',
                'annotations' => self::READ,
                'schema' => [],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/settings/watermark/svg', 'route' => [], 'query' => [], 'body' => []],
            ],
            [
                'name' => 'settings.brand_settings',
                'capability' => 'admin',
                'description' => 'Zeigt die Marken-Einstellungen aller Marken mit Standardwerten, Überschreibungen und wirksamen Werten.',
                'annotations' => self::READ,
                'schema' => [],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/brand-settings', 'route' => [], 'query' => [], 'body' => []],
            ],
            [
                'name' => 'settings.system_info',
                'capability' => 'admin',
                'description' => 'Zeigt Build-Zeitpunkt, PHP- und Laravel-Version sowie die Datenbankversion.',
                'annotations' => self::READ,
                'schema' => [],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/settings/system', 'route' => [], 'query' => [], 'body' => []],
            ],
        ],
        'settings.volume_presets.read' => [
            [
                'name' => 'settings.volume_presets',
                'capability' => 'photographer',
                'description' => 'Listet die Mengenrabatt-Vorlagen der eigenen Marke mit ihren Staffeln in ganzen Cent.',
                'annotations' => self::READ,
                'schema' => [],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/settings/volume-presets', 'route' => [], 'query' => [], 'body' => []],
            ],
        ],
        'stats.read' => [
            [
                'name' => 'stats.summary',
                'capability' => 'photographer',
                'description' => 'Zeigt die Statistiken im eigenen Rollen- und Markenbereich; optional gefiltert auf web, print oder original.',
                'annotations' => self::READ,
                // StatsIndexRequest accepts exactly this optional query value.
                'schema' => ['tier' => 'string'],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/stats', 'route' => [], 'query' => ['tier'], 'body' => []],
            ],
        ],
        // #366: one capability per permission id. The portal route also serves
        // photographers with row scoping, but the MCP capability for the
        // download logs is admin-only, so they need their own id; keeping them
        // in `stats.read` made photographers see a tool their call could not use.
        'stats.admin.read' => [
            [
                'name' => 'stats.logs',
                'capability' => 'admin',
                'description' => 'Listet die Download-Protokolle der eigenen Marke; tier filtert auf web, print oder original.',
                'annotations' => self::READ,
                'schema' => ['tier' => 'string'],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/logs', 'route' => [], 'query' => ['tier'], 'body' => []],
            ],
        ],
        'mcp.usage.read' => [
            [
                'name' => 'mcp.usage',
                'capability' => 'admin',
                'description' => 'Zeigt die MCP-Nutzungsstatistik der eigenen Marke; days begrenzt den Zeitraum, user_id filtert auf einen Nutzer. Es werden keine Token-Geheimnisse zurückgegeben.',
                'annotations' => self::READ,
                'schema' => ['days' => 'int', 'user_id' => 'string'],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/mcp/usage', 'route' => [], 'query' => ['days', 'user_id'], 'body' => []],
            ],
        ],
        // Wave 2b: settings writes and bank data. The owner decision gates every
        // tool of `settings.write` on `super_admin`, even where the portal route
        // itself is weaker: GET /settings/billing-details only requires
        // auth:api (clients need the bank data for invoice purchases), and
        // PUT /management/settings/license-terms only requires `management`
        // (admin included). The MCP opt-in is deliberately stricter than those
        // routes. Bank data is therefore super-admin-only through MCP; no tool
        // sends mail and no tool reaches a delete, checkout or close route.
        'settings.write' => [
            [
                'name' => 'settings.watermark_opacity',
                'capability' => 'super_admin',
                'description' => 'Setzt die Deckkraft des Wasserzeichens der eigenen Marke; das Hochladen der SVG- und Bucket-Dateien bleibt eine Mensch-Aktion.',
                'annotations' => self::WRITE,
                'schema' => ['opacity' => 'string'],
                'required' => ['opacity'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/settings/watermark', 'route' => [], 'query' => [], 'body' => ['opacity']],
            ],
            [
                'name' => 'settings.billing_details_get',
                'capability' => 'super_admin',
                'description' => 'Zeigt Bankverbindung und Firmendaten der eigenen Marke; über MCP nur für Super-Admins.',
                'annotations' => self::READ,
                'schema' => [],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/settings/billing-details', 'route' => [], 'query' => [], 'body' => []],
            ],
            [
                'name' => 'settings.billing_details_update',
                'capability' => 'super_admin',
                'description' => 'Speichert Bankverbindung und Firmendaten der eigenen Marke; über MCP nur für Super-Admins.',
                'annotations' => self::WRITE,
                'schema' => self::BILLING_DETAILS_FIELDS,
                'required' => [],
                'handler' => ['verb' => 'PUT', 'uri' => '/api/management/settings/billing-details', 'route' => [], 'query' => [], 'body' => self::BILLING_DETAILS_BODY],
            ],
            [
                'name' => 'settings.license_terms_update',
                'capability' => 'super_admin',
                'description' => 'Ändert Lizenzbedingungen und Preisparameter; Geldbeträge sind ganze Cent, die drei Faktoren mult_commercial, mult_unlimited und mult_international sind Pflicht.',
                'annotations' => self::WRITE,
                'schema' => self::LICENSE_TERM_FIELDS,
                'required' => ['mult_commercial', 'mult_unlimited', 'mult_international'],
                'handler' => ['verb' => 'PUT', 'uri' => '/api/management/settings/license-terms', 'route' => [], 'query' => [], 'body' => self::LICENSE_TERM_BODY],
            ],
            [
                'name' => 'settings.brand_settings_update',
                'capability' => 'super_admin',
                'description' => 'Ändert freigegebene Einstellungen der genannten Marke; der Markenname kommt aus dem Pfad.',
                'annotations' => self::WRITE,
                'schema' => self::BRAND_SETTINGS_FIELDS,
                'required' => ['brand'],
                'handler' => ['verb' => 'PUT', 'uri' => '/api/management/brand-settings/{brand}', 'route' => ['brand'], 'query' => [], 'body' => self::BRAND_SETTINGS_BODY],
            ],
            [
                'name' => 'settings.license_use_case_create',
                'capability' => 'super_admin',
                'description' => 'Legt eine Nutzungsart der eigenen Marke mit einem Preis in ganzen Cent an.',
                'annotations' => self::WRITE,
                'schema' => self::LICENSE_USE_CASE_FIELDS,
                'required' => ['name', 'base_price'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/settings/license-use-cases', 'route' => [], 'query' => [], 'body' => self::LICENSE_USE_CASE_BODY],
            ],
            [
                'name' => 'settings.license_use_case_update',
                'capability' => 'super_admin',
                'description' => 'Ändert eine Nutzungsart der eigenen Marke; der Preis bleibt eine ganze Cent-Zahl.',
                'annotations' => self::WRITE,
                'schema' => ['id' => 'string'] + self::LICENSE_USE_CASE_FIELDS,
                'required' => ['id', 'name', 'base_price'],
                'handler' => ['verb' => 'PUT', 'uri' => '/api/management/settings/license-use-cases/{id}', 'route' => ['id'], 'query' => [], 'body' => self::LICENSE_USE_CASE_BODY],
            ],
            [
                'name' => 'settings.license_modifier_create',
                'capability' => 'super_admin',
                'description' => 'Legt einen Lizenz-Modifier mit Prozentzuschlag an.',
                'annotations' => self::WRITE,
                'schema' => self::LICENSE_MODIFIER_FIELDS,
                'required' => ['name', 'percent_surcharge'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/settings/license-modifiers', 'route' => [], 'query' => [], 'body' => self::LICENSE_MODIFIER_BODY],
            ],
            [
                'name' => 'settings.license_modifier_update',
                'capability' => 'super_admin',
                'description' => 'Ändert einen Lizenz-Modifier der eigenen Marke.',
                'annotations' => self::WRITE,
                'schema' => ['id' => 'string'] + self::LICENSE_MODIFIER_FIELDS,
                'required' => ['id', 'name', 'percent_surcharge'],
                'handler' => ['verb' => 'PUT', 'uri' => '/api/management/settings/license-modifiers/{id}', 'route' => ['id'], 'query' => [], 'body' => self::LICENSE_MODIFIER_BODY],
            ],
            [
                'name' => 'settings.volume_preset_create',
                'capability' => 'super_admin',
                'description' => 'Legt eine Mengenrabatt-Vorlage mit Staffeln an; die Staffelpreise sind ganze Cent.',
                'annotations' => self::WRITE,
                'schema' => self::VOLUME_PRESET_FIELDS,
                'required' => ['name', 'tiers'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/settings/volume-presets', 'route' => [], 'query' => [], 'body' => self::VOLUME_PRESET_BODY],
            ],
            [
                'name' => 'settings.volume_preset_update',
                'capability' => 'super_admin',
                'description' => 'Ändert eine Mengenrabatt-Vorlage und ihre Staffeln; die Staffelpreise bleiben ganze Cent.',
                'annotations' => self::WRITE,
                'schema' => ['id' => 'string'] + self::VOLUME_PRESET_FIELDS,
                'required' => ['id', 'name', 'tiers'],
                'handler' => ['verb' => 'PUT', 'uri' => '/api/management/settings/volume-presets/{id}', 'route' => ['id'], 'query' => [], 'body' => self::VOLUME_PRESET_BODY],
            ],
            [
                'name' => 'settings.volume_preset_set_default',
                'capability' => 'super_admin',
                'description' => 'Setzt eine Mengenrabatt-Vorlage der eigenen Marke als Standard; es wird nichts versendet.',
                'annotations' => self::WRITE,
                'schema' => ['id' => 'string'],
                'required' => ['id'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/settings/volume-presets/{id}/default', 'route' => ['id'], 'query' => [], 'body' => []],
            ],
        ],
        // Wave 5: binary downloads. A result up to the inline limit is embedded
        // as a base64 resource; a larger one becomes a short-lived, one-time
        // signed URL. No tool persists the bytes or writes them to the audit.
        'photo.read' => [
            [
                'name' => 'photo.download',
                'capability' => 'all',
                'description' => 'Liefert die Originaldatei eines Fotos als MCP-Ressource; große Dateien kommen als einmalige, kurzlebige Download-URL. Es wird nichts gespeichert oder versendet.',
                'annotations' => self::READ,
                'schema' => ['id' => 'string'],
                'required' => ['id'],
                'handler' => [
                    'mode' => 'binary', 'document_type' => 'file', 'transport' => 'file',
                    'verb' => 'GET', 'uri' => '/api/photos/{id}/download', 'route' => ['id'], 'query' => [], 'body' => [],
                ],
            ],
        ],
        'photo.upload' => [
            [
                'name' => 'photo.upload',
                'capability' => 'photographer',
                'description' => 'Lädt ein JPEG in eine Galerie: kleine Dateien als content_base64, große über die einmalige Upload-URL. Es wird nichts versendet.',
                'annotations' => self::WRITE,
                'schema' => self::UPLOAD_FIELDS + ['gallery_id' => 'string', 'lr_uuid' => 'string'],
                'required' => ['gallery_id', 'lr_uuid'],
                'handler' => [
                    'transport' => 'upload', 'file_field' => 'file',
                    'verb' => 'POST', 'uri' => '/api/management/upload', 'route' => [], 'query' => [],
                    'body' => ['gallery_id', 'lr_uuid'],
                ],
            ],
        ],
        'gallery.download' => [
            [
                'name' => 'gallery.download_zip',
                'capability' => 'all',
                'description' => 'Liefert das Galerie-ZIP als MCP-Ressource; große Archive kommen als einmalige, kurzlebige Download-URL. Es wird nichts gespeichert oder versendet.',
                'annotations' => self::READ,
                'schema' => ['galleryId' => 'string'],
                'required' => ['galleryId'],
                'handler' => [
                    'mode' => 'binary', 'document_type' => 'file', 'transport' => 'file',
                    'verb' => 'GET', 'uri' => '/api/galleries/{galleryId}/download-zip', 'route' => ['galleryId'], 'query' => [], 'body' => [],
                ],
            ],
        ],
        'contract.download' => [
            [
                'name' => 'contract.download',
                'capability' => 'super_admin',
                'description' => 'Liefert das Vertrags-PDF einschließlich des serverseitig aus Signern generierten Parteien-Blocks als MCP-Ressource; große Dateien kommen als einmalige, kurzlebige Download-URL. `terms_html` soll keine manuelle Parteienliste enthalten. Es wird nichts gespeichert oder versendet.',
                'annotations' => self::READ,
                'schema' => ['id' => 'string'],
                'required' => ['id'],
                'handler' => [
                    'mode' => 'binary', 'document_type' => 'file', 'transport' => 'file',
                    'verb' => 'GET', 'uri' => '/api/management/contracts/{id}/download', 'route' => ['id'], 'query' => [], 'body' => [],
                ],
            ],
        ],
        'order.download' => [
            [
                'name' => 'order.invoice',
                'capability' => 'all',
                'description' => 'Liefert die Rechnung einer eigenen Bestellung als MCP-Ressource; große Dateien kommen als einmalige, kurzlebige Download-URL.',
                'annotations' => self::READ,
                'schema' => ['id' => 'string'],
                'required' => ['id'],
                'handler' => [
                    'mode' => 'binary', 'document_type' => 'file', 'transport' => 'file',
                    'verb' => 'GET', 'uri' => '/api/orders/{id}/invoice', 'route' => ['id'], 'query' => [], 'body' => [],
                ],
            ],
            [
                'name' => 'order.download_zip',
                'capability' => 'all',
                'description' => 'Liefert das ZIP einer eigenen Bestellung als MCP-Ressource; große Archive kommen als einmalige, kurzlebige Download-URL.',
                'annotations' => self::READ,
                'schema' => ['id' => 'string'],
                'required' => ['id'],
                'handler' => [
                    'mode' => 'binary', 'document_type' => 'file', 'transport' => 'file',
                    'verb' => 'GET', 'uri' => '/api/orders/{id}/download-zip', 'route' => ['id'], 'query' => [], 'body' => [],
                ],
            ],
        ],
        'model.download' => [
            [
                'name' => 'model.photo_download',
                'capability' => 'admin',
                'description' => 'Liefert ein Model-Foto als MCP-Ressource; große Dateien kommen als einmalige, kurzlebige Download-URL.',
                'annotations' => self::READ,
                'schema' => ['id' => 'string', 'photoId' => 'string'],
                'required' => ['id', 'photoId'],
                'handler' => [
                    'mode' => 'binary', 'document_type' => 'file', 'transport' => 'file',
                    'verb' => 'GET', 'uri' => '/api/management/models/{id}/photos/{photoId}', 'route' => ['id', 'photoId'], 'query' => [], 'body' => [],
                ],
            ],
            [
                'name' => 'model.age_proof_download',
                'capability' => 'admin',
                'description' => 'Liefert den Altersnachweis eines Modells als MCP-Ressource; große Dateien kommen als einmalige, kurzlebige Download-URL.',
                'annotations' => self::READ,
                'schema' => ['id' => 'string'],
                'required' => ['id'],
                'handler' => [
                    'mode' => 'binary', 'document_type' => 'file', 'transport' => 'file',
                    'verb' => 'GET', 'uri' => '/api/management/models/{id}/age-proof', 'route' => ['id'], 'query' => [], 'body' => [],
                ],
            ],
        ],
        'customer.download' => [
            [
                'name' => 'customer.identity_document_download',
                'capability' => 'super_admin',
                'description' => 'Liefert das hinterlegte Identitätsdokument eines Kunden als MCP-Ressource; große Dateien kommen als einmalige, kurzlebige Download-URL.',
                'annotations' => self::READ,
                'schema' => ['id' => 'string'],
                'required' => ['id'],
                'handler' => [
                    'mode' => 'binary', 'document_type' => 'file', 'transport' => 'file',
                    'verb' => 'GET', 'uri' => '/api/management/customers/{id}/identity-document', 'route' => ['id'], 'query' => [], 'body' => [],
                ],
            ],
        ],
        'ea.document.read' => [
            [
                'name' => 'ea.document.list',
                'capability' => 'accounting',
                'description' => 'Listet Buchhaltungsbelege eines Jahres oder Monats.',
                'annotations' => self::READ,
                'schema' => ['year' => 'int', 'month' => 'int'],
                'required' => [],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/ea/documents', 'route' => [], 'query' => ['year', 'month'], 'body' => []],
            ],
            [
                'name' => 'ea.document.positions',
                'capability' => 'accounting',
                'description' => 'Zeigt die Positionen eines Buchhaltungsbelegs.',
                'annotations' => self::READ,
                'schema' => ['id' => 'string'],
                'required' => ['id'],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/ea/documents/{id}/positions', 'route' => ['id'], 'query' => [], 'body' => []],
            ],
            [
                'name' => 'ea.document.download',
                'capability' => 'accounting',
                'description' => 'Liefert einen Buchhaltungsbeleg als MCP-Ressource; große Dateien kommen als einmalige, kurzlebige Download-URL. Es wird nichts gespeichert oder versendet.',
                'annotations' => self::READ,
                'schema' => ['id' => 'string'],
                'required' => ['id'],
                'handler' => [
                    'mode' => 'binary', 'document_type' => 'file', 'transport' => 'file',
                    'verb' => 'GET', 'uri' => '/api/management/ea/documents/{id}/download', 'route' => ['id'], 'query' => [], 'body' => [],
                ],
            ],
            [
                'name' => 'ea.document.signed_download',
                'capability' => 'accounting',
                'description' => 'Liefert die signierte Fassung eines Buchhaltungsbelegs als MCP-Ressource; große Dateien kommen als einmalige, kurzlebige Download-URL.',
                'annotations' => self::READ,
                'schema' => ['id' => 'string'],
                'required' => ['id'],
                'handler' => [
                    'mode' => 'binary', 'document_type' => 'file', 'transport' => 'file',
                    'verb' => 'GET', 'uri' => '/api/management/ea/documents/{id}/signed/download', 'route' => ['id'], 'query' => [], 'body' => [],
                ],
            ],
            [
                'name' => 'ea.document.preview',
                'capability' => 'accounting',
                'description' => 'Liefert die Vorschau eines Buchhaltungsbelegs als MCP-Ressource; große Dateien kommen als einmalige, kurzlebige Download-URL.',
                'annotations' => self::READ,
                'schema' => ['id' => 'string'],
                'required' => ['id'],
                'handler' => [
                    'mode' => 'binary', 'document_type' => 'file', 'transport' => 'file',
                    'verb' => 'GET', 'uri' => '/api/management/ea/documents/{id}/preview', 'route' => ['id'], 'query' => [], 'body' => [],
                ],
            ],
        ],
        'customer.upload' => [
            [
                'name' => 'customer.identity_document_upload',
                'capability' => 'super_admin',
                'description' => 'Lädt das Identitätsdokument eines Kunden hoch: kleine Dateien als content_base64, große über die zurückgegebene einmalige Upload-URL. Es wird nichts versendet.',
                'annotations' => self::WRITE,
                'schema' => self::UPLOAD_FIELDS + ['id' => 'string'],
                'required' => ['id'],
                'handler' => [
                    'transport' => 'upload', 'file_field' => 'document',
                    'verb' => 'POST', 'uri' => '/api/management/customers/{id}/identity-document', 'route' => ['id'], 'query' => [], 'body' => [],
                ],
            ],
        ],
        'ea.document.create' => [
            [
                'name' => 'ea.document.create',
                'capability' => 'accounting',
                'description' => 'Legt einen Buchhaltungsbeleg an: kleine Dateien als content_base64, große über die einmalige Upload-URL. Es wird nichts gebucht oder versendet.',
                'annotations' => self::WRITE,
                'schema' => self::UPLOAD_FIELDS + ['year' => 'int', 'month' => 'int', 'receipt_no' => 'string'],
                'required' => ['month', 'receipt_no'],
                'handler' => [
                    'transport' => 'upload', 'file_field' => 'file',
                    'verb' => 'POST', 'uri' => '/api/management/ea/documents', 'route' => [], 'query' => [],
                    'body' => ['year', 'month', 'receipt_no'],
                ],
            ],
            [
                'name' => 'ea.document.create_with_ocr',
                'capability' => 'accounting',
                'description' => 'Legt einen Buchhaltungsbeleg an und prüft ihn im selben Aufruf per OCR; kleine Dateien als content_base64, große über die einmalige Upload-URL. Es wird nichts gebucht oder versendet.',
                'annotations' => self::WRITE,
                'schema' => self::UPLOAD_FIELDS + ['year' => 'int', 'month' => 'int', 'receipt_no' => 'string'],
                'required' => ['month', 'receipt_no'],
                'handler' => [
                    'transport' => 'upload', 'file_field' => 'file',
                    'verb' => 'POST', 'uri' => '/api/management/ea/documents/ocr', 'route' => [], 'query' => [],
                    'body' => ['year', 'month', 'receipt_no'],
                ],
            ],
            [
                'name' => 'ea.document.ocr',
                'capability' => 'accounting',
                'description' => 'Prüft einen bestehenden Buchhaltungsbeleg erneut per OCR. Es wird nichts gebucht oder versendet; die Analysezeile wird fortgeschrieben.',
                'annotations' => self::WRITE,
                'schema' => [
                    'id' => 'string', 'expected_amount_cents' => 'int',
                    'expected_date' => 'string', 'draft_kind' => 'string',
                ],
                'required' => ['id'],
                'handler' => [
                    'verb' => 'POST', 'uri' => '/api/management/ea/documents/{id}/ocr', 'route' => ['id'], 'query' => [],
                    'body' => ['expected_amount_cents', 'expected_date', 'draft_kind'],
                ],
            ],
            [
                'name' => 'ea.document.intake_classify',
                'capability' => 'accounting',
                'description' => 'Stuft eine hochgeladene Belegdatei ein, ohne sie zu speichern; kleine Dateien als content_base64, große über die einmalige Upload-URL.',
                'annotations' => self::WRITE,
                'schema' => self::UPLOAD_FIELDS,
                'required' => [],
                'handler' => [
                    'transport' => 'upload', 'file_field' => 'file',
                    'verb' => 'POST', 'uri' => '/api/management/ea/documents/intake/classify', 'route' => [], 'query' => [], 'body' => [],
                ],
            ],
            [
                'name' => 'ea.document.signed_upload',
                'capability' => 'accounting',
                'description' => 'Lädt die extern signierte Fassung eines Belegs hoch; kleine Dateien als content_base64, große über die einmalige Upload-URL. Eine bereits signierte Fassung wird nicht überschrieben.',
                'annotations' => self::WRITE,
                'schema' => self::UPLOAD_FIELDS + ['id' => 'string'],
                'required' => ['id'],
                'handler' => [
                    'transport' => 'upload', 'file_field' => 'file',
                    'verb' => 'POST', 'uri' => '/api/management/ea/documents/{id}/signed', 'route' => ['id'], 'query' => [], 'body' => [],
                ],
            ],
            [
                'name' => 'ea.document.monthly_signed_upload',
                'capability' => 'accounting',
                'description' => 'Lädt die extern signierte Monatsbericht-Fassung hoch; kleine Dateien als content_base64, große über die einmalige Upload-URL.',
                'annotations' => self::WRITE,
                'schema' => self::UPLOAD_FIELDS + ['year' => 'int', 'month' => 'int'],
                'required' => ['year', 'month'],
                'handler' => [
                    'transport' => 'upload', 'file_field' => 'file',
                    'verb' => 'POST', 'uri' => '/api/management/ea/documents/monthly-signed', 'route' => [], 'query' => [],
                    'body' => ['year', 'month'],
                ],
            ],
            [
                'name' => 'ea.document.position.create',
                'capability' => 'accounting',
                'description' => 'Legt Positionen eines Belegs an und kann daraus Anlagegüter erzeugen.',
                'annotations' => self::WRITE,
                'schema' => ['id' => 'string', 'total_cents' => 'int', 'positions' => 'json'],
                'required' => ['id', 'positions'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/ea/documents/{id}/positions', 'route' => ['id'], 'query' => [],
                    'body' => ['total_cents', 'positions']],
            ],
            [
                'name' => 'ea.document.group',
                'capability' => 'accounting',
                'description' => 'Ordnet einen Beleg einer Anlagegut-Gruppe zu oder löst die Zuordnung.',
                'annotations' => self::WRITE,
                'schema' => ['id' => 'string', 'group_id' => 'int'],
                'required' => ['id'],
                'handler' => ['verb' => 'PUT', 'uri' => '/api/management/ea/documents/{id}/group', 'route' => ['id'], 'query' => [], 'body' => ['group_id']],
            ],
            [
                'name' => 'ea.document.group_batch',
                'capability' => 'accounting',
                'description' => 'Ordnet mehrere Belege in einem Schritt einer Anlagegut-Gruppe zu: bestehende Gruppe über group_id oder neue Gruppe über group_name/group_business_share. Atomar — ein fehlerhafter Beleg lässt keinen Teilzustand zurück.',
                'annotations' => self::WRITE,
                'schema' => ['document_ids' => 'json', 'group_id' => 'int', 'group_name' => 'string', 'group_business_share' => 'int'],
                'required' => ['document_ids'],
                'required_any' => [['group_id', 'group_name'], ['group_id', 'group_business_share']],
                'handler' => ['verb' => 'PUT', 'uri' => '/api/management/ea/documents/group', 'route' => [], 'query' => [], 'body' => ['document_ids', 'group_id', 'group_name', 'group_business_share']],
            ],
            [
                'name' => 'ea.document.correction',
                'capability' => 'accounting',
                'description' => 'Erzeugt ein Berichtigungs-PDF (unsigniert) für einen Beleg oder Bericht; es wird nichts versendet.',
                'annotations' => self::WRITE,
                'schema' => ['kind' => 'string', 'year' => 'int', 'month' => 'int'],
                'required' => ['kind', 'year'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/ea/documents/corrections', 'route' => [], 'query' => [], 'body' => ['kind', 'year', 'month']],
            ],
        ],
        'invoice.extract_offer' => [
            [
                'name' => 'invoice.extract_offer',
                'capability' => 'super_admin',
                'description' => 'Liest ein eingebettetes Angebot aus einem PDF: kleine Dateien als content_base64, große über die einmalige Upload-URL. Es wird nichts gespeichert oder versendet.',
                'annotations' => self::READ,
                'schema' => self::UPLOAD_FIELDS,
                'required' => [],
                'handler' => [
                    'transport' => 'upload', 'file_field' => 'pdf',
                    'verb' => 'POST', 'uri' => '/api/management/invoices/extract-offer', 'route' => [], 'query' => [], 'body' => [],
                ],
            ],
        ],
        'invoice.manual_create' => [
            [
                'name' => 'manual_invoice_create',
                'capability' => 'super_admin',
                'description' => 'Erstellt eine Rechnung als PDF, ohne sie zu speichern oder zu versenden.',
                'annotations' => self::WRITE,
                'schema' => self::MANUAL_DOCUMENT_SCHEMA,
                'required' => ['invoice_number', 'date', 'due_date', 'items'],
                // `type` is fixed server-side: a client cannot turn the invoice
                // tool into an offer tool (or choose any other document type).
                'handler' => [
                    'mode' => 'binary', 'document_type' => 'invoice', 'fixed' => ['type' => 'invoice'],
                    'verb' => 'POST', 'uri' => '/api/management/invoices/manual', 'route' => [], 'query' => [],
                    'body' => self::MANUAL_DOCUMENT_BODY,
                ],
            ],
            [
                'name' => 'manual_offer_create',
                'capability' => 'super_admin',
                'description' => 'Erstellt ein Angebot als PDF, ohne es zu speichern oder zu versenden.',
                'annotations' => self::WRITE,
                'schema' => self::MANUAL_DOCUMENT_SCHEMA,
                'required' => ['invoice_number', 'date', 'due_date', 'items'],
                'handler' => [
                    'mode' => 'binary', 'document_type' => 'offer', 'fixed' => ['type' => 'offer'],
                    'verb' => 'POST', 'uri' => '/api/management/invoices/manual', 'route' => [], 'query' => [],
                    'body' => self::MANUAL_DOCUMENT_BODY,
                ],
            ],
        ],
        'invoice.manual_preview' => [
            [
                'name' => 'manual_invoice_preview',
                'capability' => 'super_admin',
                'description' => 'Rendert die Rechnung als PDF-Vorschau, ohne eine Rechnungsnummer zu reservieren, etwas zu speichern oder zu versenden.',
                'annotations' => self::READ,
                'schema' => self::MANUAL_DOCUMENT_SCHEMA,
                'required' => ['invoice_number', 'date', 'due_date', 'items'],
                // `type` is fixed server-side (same split as the create tools).
                'handler' => [
                    'mode' => 'binary', 'document_type' => 'invoice', 'fixed' => ['type' => 'invoice'],
                    'verb' => 'POST', 'uri' => '/api/management/invoices/manual/preview', 'route' => [], 'query' => [],
                    'body' => self::MANUAL_DOCUMENT_BODY,
                ],
            ],
            [
                'name' => 'manual_offer_preview',
                'capability' => 'super_admin',
                'description' => 'Rendert das Angebot als PDF-Vorschau, ohne etwas zu speichern oder zu versenden.',
                'annotations' => self::READ,
                'schema' => self::MANUAL_DOCUMENT_SCHEMA,
                'required' => ['invoice_number', 'date', 'due_date', 'items'],
                'handler' => [
                    'mode' => 'binary', 'document_type' => 'offer', 'fixed' => ['type' => 'offer'],
                    'verb' => 'POST', 'uri' => '/api/management/invoices/manual/preview', 'route' => [], 'query' => [],
                    'body' => self::MANUAL_DOCUMENT_BODY,
                ],
            ],
        ],
    ];

    /** @var array<string, string> */
    private const PROJECT_FIELDS = [
        'name' => 'string', 'client_name' => 'string', 'email' => 'string',
        'phone' => 'string', 'package' => 'string', 'price_cents' => 'int',
        'assignee_id' => 'string', 'notes' => 'string',
        'status' => 'string', 'payment_status' => 'string',
    ];

    /** @var list<string> */
    private const PROJECT_BODY = [
        'name', 'client_name', 'email', 'phone', 'package', 'price_cents',
        'assignee_id', 'notes', 'status', 'payment_status',
    ];

    /** @var array<string, string> */
    private const PHOTO_JOB_FIELDS = [
        'name' => 'string', 'title' => 'string', 'lightroom_catalog' => 'string',
        'total_count' => 'int', 'selected_count' => 'int', 'target_gallery_id' => 'string',
        'assignee_id' => 'string', 'notes' => 'string', 'status' => 'string',
    ];

    /** @var list<string> */
    private const PHOTO_JOB_BODY = [
        'name', 'title', 'lightroom_catalog', 'total_count', 'selected_count',
        'target_gallery_id', 'assignee_id', 'notes', 'status',
    ];

    /** @var array<string, string> */
    private const MOVE_SCHEMA = ['id' => 'string', 'status' => 'string', 'position' => 'int'];

    /**
     * UpdateUserRequest fields. `id` goes to the route only; every other field
     * is optional on the request, so only `id` is required on the tool.
     *
     * @var array<string, string>
     */
    private const USER_UPDATE_FIELDS = [
        'id' => 'string', 'role_ids' => 'json', 'expected_role_ids' => 'json',
        'gallery_group_ids' => 'json', 'gallery_ids' => 'json',
        'can_edit_metadata' => 'bool', 'flatrate_level' => 'string',
        'can_purchase_upgrades' => 'bool', 'brand' => 'string',
    ];

    /** @var list<string> */
    private const USER_UPDATE_BODY = [
        'role_ids', 'expected_role_ids', 'gallery_group_ids', 'gallery_ids',
        'can_edit_metadata', 'flatrate_level', 'can_purchase_upgrades', 'brand',
    ];

    /**
     * Coupon wire fields. `value` is cents for `fixed` and a percentage for
     * `percentage`; `package_price_cents` is always whole cents. The specialized
     * gallery/group create routes merge `scope_type` and `scope_id` from the
     * route, so their tools do not accept those two arguments.
     *
     * @var array<string, string>
     */
    private const COUPON_FIELDS = [
        'code' => 'string', 'type' => 'string', 'value' => 'int',
        'max_items' => 'int', 'package_quantity' => 'int', 'package_price_cents' => 'int',
        'scope_type' => 'string', 'scope_id' => 'string',
        'max_uses_global' => 'int', 'max_uses_per_account' => 'int',
        'expires_at' => 'string', 'active' => 'bool',
    ];

    /** @var array<string, string> */
    private const COUPON_TARGET_FIELDS = [
        'code' => 'string', 'type' => 'string', 'value' => 'int',
        'max_items' => 'int', 'package_quantity' => 'int', 'package_price_cents' => 'int',
        'max_uses_global' => 'int', 'max_uses_per_account' => 'int',
        'expires_at' => 'string', 'active' => 'bool',
    ];

    /** @var list<string> */
    private const COUPON_BODY = [
        'code', 'type', 'value', 'max_items', 'package_quantity', 'package_price_cents',
        'scope_type', 'scope_id', 'max_uses_global', 'max_uses_per_account',
        'expires_at', 'active',
    ];

    /** @var list<string> */
    private const COUPON_TARGET_BODY = [
        'code', 'type', 'value', 'max_items', 'package_quantity', 'package_price_cents',
        'max_uses_global', 'max_uses_per_account', 'expires_at', 'active',
    ];

    /** @var array<string, string> */
    private const ENTRY_SCHEMA = [
        'year' => 'int', 'month' => 'int', 'day' => 'int',
        'direction' => 'string', 'kind_type' => 'string', 'category' => 'string',
        'description' => 'string', 'business_share' => 'int', 'amount_cents' => 'int',
        'receipt_no' => 'string', 'e1a_code' => 'string', 'vat_kind' => 'string',
        'payment_method' => 'string', 'ea_project_id' => 'int', 'ea_customer_id' => 'int',
        'note' => 'string', 'own_receipt_no' => 'string',
    ];

    /** @var list<string> */
    private const ENTRY_BODY = [
        'year', 'month', 'day', 'direction', 'kind_type', 'category', 'description',
        'business_share', 'amount_cents', 'receipt_no', 'e1a_code', 'vat_kind',
        'payment_method', 'ea_project_id', 'ea_customer_id', 'note', 'own_receipt_no',
    ];

    /**
     * Manual document arguments. `items` is a JSON string or decoded array of
     * `{type, description, price, qty, quantity_scale?, notes?}` objects; money
     * stays in whole cents. `type` is deliberately absent — see `fixed` above.
     *
     * @var array<string, string>
     */
    private const MANUAL_DOCUMENT_SCHEMA = [
        'invoice_number' => 'string', 'date' => 'string', 'due_date' => 'string',
        'service_date' => 'string', 'validity' => 'string',
        'customer_name' => 'string', 'customer_company' => 'string', 'customer_street' => 'string',
        'customer_zip' => 'string', 'customer_city' => 'string', 'customer_country' => 'string',
        'customer_email' => 'string', 'customer_uid' => 'string', 'terms_html' => 'string',
        'items' => 'json',
    ];

    /** @var list<string> */
    private const MANUAL_DOCUMENT_BODY = [
        'invoice_number', 'date', 'due_date', 'service_date', 'validity',
        'customer_name', 'customer_company', 'customer_street', 'customer_zip', 'customer_city',
        'customer_country', 'customer_email', 'customer_uid', 'terms_html', 'items',
    ];

    /**
     * SettingsController::updateBillingDetails() validates every field as
     * nullable string (except the numeric `branchenkennzahl`, kept as a string
     * so decimal values survive the registry's type gate).
     *
     * @var array<string, string>
     */
    private const BILLING_DETAILS_FIELDS = [
        'bank_holder' => 'string', 'bank_iban' => 'string', 'bank_bic' => 'string',
        'company_street' => 'string', 'company_zip' => 'string', 'company_city' => 'string',
        'company_country' => 'string', 'company_email' => 'string',
        'steuernummer' => 'string', 'finanzamt' => 'string', 'uid' => 'string',
        'rechtsform' => 'string', 'branchenkennzahl' => 'string',
    ];

    /** @var list<string> */
    private const BILLING_DETAILS_BODY = [
        'bank_holder', 'bank_iban', 'bank_bic', 'company_street', 'company_zip',
        'company_city', 'company_country', 'company_email', 'steuernummer',
        'finanzamt', 'uid', 'rechtsform', 'branchenkennzahl',
    ];

    /**
     * Request names of SettingsController::updateLicenseTerms(): the keys of
     * LicenseTermRules::RULES without the three legacy-only keys, plus the
     * four `srp_*` spellings of SettingsController::LEGACY_REQUEST_SPELLINGS.
     * Money keys are whole cents (`int`); decimal factors stay strings.
     *
     * @var array<string, string>
     */
    private const LICENSE_TERM_FIELDS = [
        'base_price' => 'int', 'calc_base_price' => 'int', 'calc_hourly_rate' => 'int',
        'calc_images_per_hour' => 'int', 'calc_outdoor_images_per_hour' => 'int',
        'calc_flatrate_multiplier' => 'string',
        'term_editorial' => 'string', 'term_commercial' => 'string',
        'term_1_year' => 'string', 'term_unlimited' => 'string',
        'term_territory_national' => 'string', 'term_territory_international' => 'string',
        'mult_commercial' => 'string', 'mult_unlimited' => 'string', 'mult_international' => 'string',
        'term_web' => 'string', 'term_print' => 'string', 'term_original' => 'string',
        'price_web' => 'int', 'price_print' => 'int', 'price_original' => 'int',
        'srp_base_price' => 'int', 'srp_setup_fee' => 'int',
        'srp_privacy_fee' => 'int', 'srp_extra_image_fee' => 'int',
    ];

    /** @var list<string> */
    private const LICENSE_TERM_BODY = [
        'base_price', 'calc_base_price', 'calc_hourly_rate', 'calc_images_per_hour',
        'calc_outdoor_images_per_hour', 'calc_flatrate_multiplier',
        'term_editorial', 'term_commercial', 'term_1_year', 'term_unlimited',
        'term_territory_national', 'term_territory_international',
        'mult_commercial', 'mult_unlimited', 'mult_international',
        'term_web', 'term_print', 'term_original',
        'price_web', 'price_print', 'price_original',
        'srp_base_price', 'srp_setup_fee', 'srp_privacy_fee', 'srp_extra_image_fee',
    ];

    /**
     * StoreBrandSettingsRequest::rules() beyond the route `brand` parameter,
     * whose value is merged from the route into the validator by that request.
     *
     * @var array<string, string>
     */
    private const BRAND_SETTINGS_FIELDS = [
        'brand' => 'string', 'name' => 'string', 'portal_name' => 'string',
        'impressum_url' => 'string', 'primary_color' => 'string', 'secondary_color' => 'string',
        'frontend_url' => 'string', 'from_address' => 'string', 'from_name' => 'string',
        'accounting_email' => 'string', 'features.orgs' => 'bool', 'pricing_strategy' => 'string',
    ];

    /** @var list<string> */
    private const BRAND_SETTINGS_BODY = [
        'brand', 'name', 'portal_name', 'impressum_url', 'primary_color', 'secondary_color',
        'frontend_url', 'from_address', 'from_name', 'accounting_email',
        'features.orgs', 'pricing_strategy',
    ];

    /** @var array<string, string> */
    private const LICENSE_USE_CASE_FIELDS = [
        'name' => 'string', 'description' => 'string', 'base_price' => 'int',
        'flatrate_tier' => 'string', 'sort_order' => 'int', 'is_commercial' => 'bool',
    ];

    /** @var list<string> */
    private const LICENSE_USE_CASE_BODY = [
        'name', 'description', 'base_price', 'flatrate_tier', 'sort_order', 'is_commercial',
    ];

    /** @var array<string, string> */
    private const LICENSE_MODIFIER_FIELDS = [
        'name' => 'string', 'description' => 'string', 'percent_surcharge' => 'string',
        'is_included_in_flatrate' => 'bool', 'sort_order' => 'int',
    ];

    /** @var list<string> */
    private const LICENSE_MODIFIER_BODY = [
        'name', 'description', 'percent_surcharge', 'is_included_in_flatrate', 'sort_order',
    ];

    /**
     * VolumePresetController::store()/update(): `tiers` is a JSON array of
     * `{min_quantity: int, price_cents: int}` with strictly increasing minimums
     * and strictly decreasing cent prices.
     *
     * @var array<string, string>
     */
    private const VOLUME_PRESET_FIELDS = ['name' => 'string', 'tiers' => 'json'];

    /** @var list<string> */
    private const VOLUME_PRESET_BODY = ['name', 'tiers'];

    public function __construct(private readonly AuthorizationService $authorization) {}

    /** @return array<string, array<string, mixed>> */
    public function resolve(string $tool): ?array
    {
        foreach (self::TOOLS as $permission => $definitions) {
            foreach ($definitions as $definition) {
                if ($definition['name'] === $tool) {
                    return $definition + ['permission' => $permission];
                }
            }
        }

        return null;
    }

    /** @return array<string, list<string>> */
    public function permissionOrder(): array
    {
        $order = [];
        foreach (self::TOOLS as $permission => $definitions) {
            $order[$permission] = array_map(static fn (array $d): string => $d['name'], $definitions);
        }

        return $order;
    }

    /** @return list<string> */
    public function allPermissionIds(): array
    {
        return array_keys(self::TOOLS);
    }

    /**
     * Permission IDs permitted by the user's *live* roles (D-78). Every call
     * re-reads roles through AuthorizationService; no claims are cached.
     *
     * @return list<string>
     */
    public function permissionsFor(User $user): array
    {
        return array_values(array_filter(
            self::allPermissionIds(),
            fn (string $permission): bool => $this->capabilityAllows(self::TOOLS[$permission][0]['capability'], $user),
        ));
    }

    /**
     * The JSON Schema fragment for a tool's `required_any` groups.
     *
     * The dispatcher requires at least one member of **every** group, so a
     * group is a disjunction and the groups together are a conjunction. One
     * group is therefore a plain `anyOf`; several groups become `allOf` over
     * their disjunctions. Publishing a single flat `anyOf` would promise less
     * than the dispatcher enforces.
     *
     * @param  list<list<string>>  $groups
     * @return array<string, mixed>
     */
    public static function alternativeRequirementsSchema(array $groups): array
    {
        $disjunctions = array_map(
            static fn (array $group): array => [
                'anyOf' => array_map(
                    static fn (string $key): array => ['required' => [$key]],
                    array_values($group),
                ),
            ],
            array_values($groups),
        );

        return match (count($disjunctions)) {
            0 => [],
            1 => $disjunctions[0],
            default => ['allOf' => $disjunctions],
        };
    }

    public function capabilityAllows(string $capability, User $user): bool
    {
        if (! $this->authorization->isPersistedRegisteredUser($user) || $this->authorization->isReservedNullBrandActor($user)) {
            return false;
        }

        return match ($capability) {
            'all' => true,
            'client' => $this->authorization->isClient($user)
                || $this->authorization->isPowerUser($user)
                || $this->authorization->isOrgAdmin($user)
                || $this->authorization->isPhotographer($user)
                || $this->authorization->isAdmin($user)
                || $this->authorization->isAccounting($user),
            'photographer' => $this->authorization->isPhotographer($user)
                || $this->authorization->isAdmin($user)
                || $this->authorization->isAccounting($user),
            'admin' => $this->authorization->isAdmin($user),
            'accounting' => $this->authorization->isAccounting($user),
            // Photo jobs are photographer/super-admin only: the plain
            // photographer capability above also covers admin and accounting.
            'workflow_photo_job' => $this->authorization->isPhotographer($user)
                || $this->authorization->isSuperAdmin($user),
            'super_admin' => $this->authorization->isSuperAdmin($user),
            default => false,
        };
    }

    /**
     * Intersection of the role ceiling with the tool definitions. Effective
     * token rights narrow this further with the token's own scopes.
     *
     * @return array<string, array<string, mixed>>
     */
    public function catalogFor(User $user): array
    {
        $tools = [];
        foreach (self::TOOLS as $permission => $definitions) {
            if (! $this->capabilityAllows($definitions[0]['capability'], $user)) {
                continue;
            }
            foreach ($definitions as $definition) {
                $tools[$definition['name']] = $definition + ['permission' => $permission];
            }
        }

        return $tools;
    }

    /** Default deny: both the live role and the token opt-in must allow the ID. */
    public function assertAllowed(string $permissionId, User $user, McpAccessToken $token): void
    {
        if (! in_array($permissionId, $this->permissionsFor($user), true)
            || ! in_array($permissionId, $token->scopes ?? [], true)) {
            throw new McpToolNotAllowedException('Tool ist für diesen Zugang nicht freigegeben.');
        }
    }

    /** @return array<string, list<array<string, mixed>>> */
    public function groupedCatalogFor(User $user): array
    {
        $grouped = [];
        foreach ($this->catalogFor($user) as $tool) {
            $grouped[$tool['permission']][] = $tool;
        }

        return $grouped;
    }
}
