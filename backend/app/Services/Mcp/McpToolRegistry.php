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
 * outcome. No destructive, mail, checkout, payout, month-close, sign-all,
 * mark-paid, takeover, invite, FTP or file-upload tool is present. The workflow
 * boards offer read/create/update/move/handoff only; both hard-delete routes
 * stay outside the catalogue.
 */
final class McpToolRegistry
{
    private const READ = ['readOnlyHint' => true, 'destructiveHint' => false, 'openWorldHint' => false];

    private const WRITE = ['readOnlyHint' => false, 'destructiveHint' => false, 'openWorldHint' => false];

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
                'capability' => 'admin',
                'description' => 'Zeigt einen Vertrag.',
                'annotations' => self::READ,
                'schema' => ['id' => 'string'],
                'required' => ['id'],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/contracts/{id}', 'route' => ['id'], 'query' => [], 'body' => []],
            ],
        ],
        'contract.create' => [
            [
                'name' => 'contract.create_draft',
                'capability' => 'admin',
                'description' => 'Legt einen Vertragsentwurf an.',
                'annotations' => self::WRITE,
                'schema' => [
                    'available_roles' => 'json', 'type' => 'string', 'terms_html' => 'string',
                    'billing_details' => 'json', 'items' => 'json', 'discounts' => 'json',
                    'expires_at' => 'string', 'closes_at' => 'string', 'allow_multiple_roles_per_signer' => 'bool',
                ],
                'required' => ['available_roles'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/contracts', 'route' => [], 'query' => [],
                    'body' => ['available_roles', 'type', 'terms_html', 'billing_details', 'items', 'discounts', 'expires_at', 'closes_at', 'allow_multiple_roles_per_signer']],
            ],
        ],
        'contract.update' => [
            [
                'name' => 'contract.update_draft',
                'capability' => 'admin',
                'description' => 'Ändert einen Vertragsentwurf.',
                'annotations' => self::WRITE,
                'schema' => [
                    'id' => 'string', 'available_roles' => 'json', 'type' => 'string', 'terms_html' => 'string',
                    'billing_details' => 'json', 'items' => 'json', 'discounts' => 'json',
                    'expires_at' => 'string', 'closes_at' => 'string', 'allow_multiple_roles_per_signer' => 'bool',
                ],
                'required' => ['id'],
                'handler' => ['verb' => 'PUT', 'uri' => '/api/management/contracts/{id}', 'route' => ['id'], 'query' => [],
                    'body' => ['available_roles', 'type', 'terms_html', 'billing_details', 'items', 'discounts', 'expires_at', 'closes_at', 'allow_multiple_roles_per_signer']],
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
                'schema' => [
                    'year' => 'int', 'month' => 'int', 'day' => 'int', 'amount_cents' => 'int',
                    'invoice_number' => 'string', 'document_id' => 'int', 'note' => 'string',
                ],
                'required' => ['year', 'month', 'day', 'amount_cents'],
                'handler' => ['verb' => 'POST', 'uri' => '/api/management/ea/invoice-preparations', 'route' => [], 'query' => [],
                    'body' => ['year', 'month', 'day', 'amount_cents', 'invoice_number', 'document_id', 'note']],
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
        // Actual bookings (`ea.entry.create`, `ea.entry.update`) are permanently
        // excluded: booking, sending and releasing stay human actions (D-139).
        // Both IDs are retired and must never be reused for another tool.
        'ea.export.read' => [
            [
                'name' => 'ea.export.month',
                'capability' => 'accounting',
                'description' => 'Exportiert die Buchungen eines Monats.',
                'annotations' => self::READ,
                // The export validates year, month and scope (`signed`|`all`)
                // as required query parameters.
                'schema' => ['month' => 'int', 'year' => 'int', 'scope' => 'string'],
                'required' => ['year', 'month', 'scope'],
                'handler' => ['verb' => 'GET', 'uri' => '/api/management/ea/export/month', 'route' => [], 'query' => ['month', 'year', 'scope'], 'body' => []],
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
                'required' => ['client_name'],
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
                'required' => ['title'],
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
    ];

    /** @var array<string, string> */
    private const PROJECT_FIELDS = [
        'client_name' => 'string', 'email' => 'string', 'phone' => 'string', 'package' => 'string',
        'price_cents' => 'int', 'assignee_id' => 'string', 'notes' => 'string',
        'status' => 'string', 'payment_status' => 'string',
    ];

    /** @var list<string> */
    private const PROJECT_BODY = [
        'client_name', 'email', 'phone', 'package', 'price_cents', 'assignee_id',
        'notes', 'status', 'payment_status',
    ];

    /** @var array<string, string> */
    private const PHOTO_JOB_FIELDS = [
        'title' => 'string', 'lightroom_catalog' => 'string', 'total_count' => 'int',
        'selected_count' => 'int', 'target_gallery_id' => 'string', 'assignee_id' => 'string',
        'notes' => 'string', 'status' => 'string',
    ];

    /** @var list<string> */
    private const PHOTO_JOB_BODY = [
        'title', 'lightroom_catalog', 'total_count', 'selected_count',
        'target_gallery_id', 'assignee_id', 'notes', 'status',
    ];

    /** @var array<string, string> */
    private const MOVE_SCHEMA = ['id' => 'string', 'status' => 'string', 'position' => 'int'];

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
