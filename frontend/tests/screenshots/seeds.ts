// Per-state seed helpers for the UI-review screenshot manifest.
//
// Seeds resolve dynamic ids/credentials from data created at runtime (invite
// tokens, a registered model) so the manifest never hard-codes anything. They
// are per-worker cached: each Playwright worker gets its own module instance,
// so one worker performs one API login/invite instead of one per screenshot
// test — the backend throttles logins per IP.
//
// The screenshot harness runs against the LOCAL DEV backend (portal.test via
// the :4322 Vite proxy). QUEUE_CONNECTION=sync there, so invite mails reach
// Mailpit immediately; MailpitHelper polls up to 10 s for the message.

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { APIRequestContext, APIResponse } from '@playwright/test';
import { E2ESessionHelper } from '../e2e/helpers/E2ESessionHelper';
import { browserAuthHeadersFromRequest } from '../e2e/helpers/BrowserAuthHeaders';
import { MailpitHelper } from '../e2e/helpers/MailpitHelper';

/** Short random suffix so repeated runs never collide on unique constraints. */
function uniqueId(): string {
    return Math.random().toString(36).slice(2, 10);
}

interface OpenInvite {
    token: string;
    email: string;
}

interface RegisteredModel {
    /** Search term typed into the Models "Suche" field so the seeded row shows. */
    query: string;
}

/**
 * A type alias, not an `interface`, on purpose: `UiReviewSeed` returns
 * `Record<string, unknown>`, and only object literal *types* get an implicit
 * index signature. An `interface` with the same members is not assignable to
 * `Record<string, unknown>` and fails `tsc -b` (the seed's return type would
 * otherwise never satisfy its manifest slot).
 */
type PhotographerCredentials = {
    email: string;
    password: string;
};

/**
 * A `type` alias for the same reason as `PhotographerCredentials` above — and
 * it MUST stay one: every gallery seed (`seedGallery`,
 * `seedSelectionGallery`, `seedNotifiedGallery`) returns this type into the
 * manifest's `Record<string, unknown>` seed slot, and converting it to an
 * `interface` breaks `tsc -b` on `tests/`.
 *
 * `id` is the numeric primary key of the created gallery, normalised to a
 * string. It is not a route param — the public route is addressed by slug — but
 * the notification opt-in endpoint is addressed by id
 * (`POST /api/galleries/:id/opt-in`), so a seed that has to produce a
 * recipient needs it.
 */
type SeededGallery = {
    id: string;
    slug: string;
};

/**
 * A `type` alias for the same reason as `SeededGallery` above — the group seed
 * returns into the same `Record<string, unknown>` slot, where only an object
 * literal type gets an implicit index signature.
 */
type SeededGalleryGroup = {
    id: string;
};

/** Admin login of the harness, same defaults as E2ESessionHelper and the spec. */
const ADMIN_EMAIL = process.env.ADMIN_EMAIL ?? 'admin@example.com';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD ?? 'admin';

let openInviteCache: OpenInvite | null = null;
let inviteListCache: Record<string, unknown> | null = null;
let registeredModelCache: RegisteredModel | null = null;
let photographerCache: PhotographerCredentials | null = null;
let galleryCache: SeededGallery | null = null;
let galleryWithPhotoCache: SeededGallery | null = null;
let selectionGalleryCache: SeededGallery | null = null;
let notifiedGalleryCache: SeededGallery | null = null;
let galleryGroupCache: SeededGalleryGroup | null = null;
let workflowBoardsCache: SeededWorkflowBoards | null = null;

/** Representative EA bookkeeping data for the full UI/UX review. */
type SeededEaBookkeeping = {
    expenseReceipt: string;
    incomeReceipt: string;
    businessAsset: string;
    privateAsset: string;
    invoiceNumber: string;
    /** Ids for the asset-side receipt preview (#214), read back after creation. */
    privateAssetId: number;
    receiptDocumentId: number;
};
let eaBookkeepingCache: SeededEaBookkeeping | null = null;
let eaAssetDocumentPreviewCache = false;
let eaIntakePdfPathCache: string | null = null;

/**
 * Create one admin invite and resolve its magic-link token from Mailpit. The
 * invite API response intentionally does not leak the token, so the mail is the
 * only source (mirrors tests/e2e/crm/model-registration.spec.ts).
 */
async function createInviteToken(request: APIRequestContext, prefix: string): Promise<OpenInvite> {
    const helper = new E2ESessionHelper(request);
    const email = `ui-review-${prefix}-${uniqueId()}@example.com`;
    await helper.createModelInvite(email);

    const mailpit = new MailpitHelper(request);
    const token = await mailpit.extractModelRegistrationToken(email);
    if (!token) {
        throw new Error(`UI-review seed: no invite token was mailed to ${email}. Is Mailpit up and the queue worker running?`);
    }

    return { token, email };
}

/**
 * Filled state of the public registration page: an open (unused, unexpired)
 * invite token.
 */
export async function seedOpenModelInvite(request: APIRequestContext): Promise<Record<string, unknown>> {
    openInviteCache ??= await createInviteToken(request, 'open');
    return { token: openInviteCache.token };
}

/**
 * Filled state of the admin invite list: guarantee at least one invite exists
 * in the brand. Returns the seeded e-mail for reference (not used by the spec).
 */
export async function seedModelInviteList(request: APIRequestContext): Promise<Record<string, unknown>> {
    if (!inviteListCache) {
        const invite = await createInviteToken(request, 'list');
        inviteListCache = { email: invite.email };
    }
    return inviteListCache;
}

/**
 * Filled state of the admin Models search: register one person through the
 * public API using the current single-v1 catalogue (enriched with willingness,
 * stock, photo consent and a mandatory age proof). The returned `q` is the
 * spec's search term so the seeded row is guaranteed to be visible.
 */
export async function seedRegisteredModel(request: APIRequestContext): Promise<Record<string, unknown>> {
    if (!registeredModelCache) {
        const invite = await createInviteToken(request, 'model');
        const firstName = `UIReview${uniqueId()}`;
        const email = `ui-review-model-${uniqueId()}@example.com`;
        const ageProof = readFileSync(path.resolve(process.cwd(), '../backend/tests/Fixtures/sample.jpg'));

        // Willingness is required for every category (and stock) in the current
        // catalogue; `experience_*` stays optional. Portrait is the showcased
        // category, hence "gerne".
        const willingness = [
            'willingness_portrait',
            'willingness_fashion',
            'willingness_business',
            'willingness_boudoir',
            'willingness_bikini',
            'willingness_akt',
            'willingness_sport',
            'willingness_couple_family',
        ];

        const fields: Record<string, string> = {
            'persons[0][answers][first_name]': firstName,
            'persons[0][answers][last_name]': 'Modell',
            'persons[0][answers][birthdate]': '1995-05-05',
            'persons[0][answers][gender]': 'weiblich',
            'persons[0][answers][email]': email,
            'persons[0][answers][phone]': '+43 660 1234567',
            'persons[0][answers][street]': 'Teststraße 1',
            'persons[0][answers][zip]': '4020',
            'persons[0][answers][city]': 'Linz',
            'persons[0][answers][country]': 'Österreich',
            // Experience > "keine" marks the category as in use.
            'persons[0][answers][experience_portrait]': '0',
            'persons[0][answers][consent_privacy]': '1',
            'persons[0][answers][consent_accuracy]': '1',
            'persons[0][answers][consent_contact]': '1',
            'persons[0][answers][consent_photos]': '1',
            'persons[0][answers][consent_all_persons]': '1',
            'persons[0][create_account]': '0',
            'manager_index': '0',
        };
        for (const key of willingness) {
            fields[`persons[0][answers][${key}]`] = key === 'willingness_portrait' ? 'gerne' : 'nein';
        }
        fields['persons[0][answers][willingness_stock]'] = 'nein';

        const response = await request.post(`/api/model-registration/${invite.token}`, {
            headers: { Accept: 'application/json', ...await browserAuthHeadersFromRequest(request) },
            multipart: {
                ...fields,
                // `age_proof` is mandatory for every person in the current catalogue.
                'persons[0][age_proof]': { name: 'sample.jpg', mimeType: 'image/jpeg', buffer: ageProof },
            },
        });

        if (!response.ok()) {
            throw new Error(`UI-review seed: model registration failed (${response.status()}): ${await response.text()}`);
        }

        registeredModelCache = { query: firstName };
    }

    return { q: registeredModelCache.query };
}

/**
 * Filled state of the photographer dashboard: a photographer who owns a camera
 * account. The FTP inbox is photographer-only, so the admin login cannot reach
 * it — this seed creates the role the inbox renders for. The credentials are
 * returned so the spec can log in through the real sidebar form.
 */
export async function seedPhotographer(request: APIRequestContext): Promise<PhotographerCredentials> {
    if (photographerCache) return photographerCache;

    const helper = new E2ESessionHelper(request);
    photographerCache = await helper.createIsolatedUser('photographer');

    return photographerCache;
}

/**
 * The ONE gallery seed the whole gallery family hangs on.
 *
 * Every gallery-scoped dialog entry (Fotografen-Team, Zugriff, Einladungslink,
 * Bewertungen, Metadaten-Vorgaben, E-Mail, Galerie bearbeiten, Meta-Galerie
 * bearbeiten) is created through this one function; the exported seeds below
 * differ only in the definition they pass. That is deliberate: the family's
 * determinism is a property of the single create-and-resolve contract, so it is
 * fixed in one place instead of copied three times.
 *
 * Two server-side facts this contract has to respect, both found by reading
 * rather than assuming:
 *
 * - `is_public` is sent but not trusted for a selection gallery:
 *   `GalleryService::storeGallery` forces `is_public` (and `is_free_download`)
 *   to `false` (GalleryService.php:118 and the re-assert at 138-143), and the
 *   route stays loadable through the super-admin bypass instead — see
 *   `seedSelectionGallery` below.
 * - The slug is read from the RESPONSE, never echoed from the request:
 *   `SlugService::makeUnique` appends a counter on a collision, and a stale
 *   slug would 404 the route.
 */
async function createGallerySeed(
    request: APIRequestContext,
    definition: { name: string; slug: string; type: 'delivery' | 'selection'; isPublic: boolean; label: string },
): Promise<SeededGallery> {
    const helper = new E2ESessionHelper(request);
    const cookie = await helper.loginAs(ADMIN_EMAIL, ADMIN_PASSWORD);

    const response = await request.post('/api/management/galleries', {
        data: {
            name: definition.name,
            slug: definition.slug,
            type: definition.type,
            is_public: definition.isPublic,
        },
        headers: {
            'Accept': 'application/json',
            'Cookie': cookie,
            // A cookie-authenticated mutation needs the same Origin + XSRF
            // headers as the E2E helper's other writes; without them the
            // backend's CSRF guard rejects the seed with 403.
            ...await browserAuthHeadersFromRequest(request),
        },
    });

    if (!response.ok()) {
        throw new Error(`UI-review seed: ${definition.label} creation failed (${response.status()}): ${await response.text()}`);
    }

    const body = (await response.json()) as { gallery?: { id?: string | number; slug?: string } };
    const slug = body.gallery?.slug;
    const id = body.gallery?.id;
    if (!slug || id === undefined || id === null) {
        throw new Error(`UI-review seed: ${definition.label} creation returned no id/slug: ${JSON.stringify(body)}`);
    }

    // `GalleryResource` passes the raw primary key through, so the JSON type is
    // not guaranteed — normalise it to the string every seed type declares.
    return { id: String(id), slug };
}

/**
 * Filled state of a management gallery: one delivery gallery created through
 * the management API, so a gallery-scoped dialog has a gallery to hang on.
 *
 * The admin account is used for the create call because the harness route logs
 * in as admin: GalleryService::storeGallery attaches a creating *photographer*
 * to the new gallery, and `E2ETestUserSeeder` gives admin every role, so the
 * same session that creates the gallery can also open its dialogs.
 *
 * `is_public: true` is what makes the gallery loadable at all:
 * GalleryFrontendController::show only serves a private gallery to a user with
 * gallery access, and the public entry point is a plain slug lookup.
 *
 * The returned slug is the one from the RESPONSE, not the one sent — the
 * service runs it through SlugService::makeUnique, which appends a counter on
 * a collision, and a stale slug would 404 the route.
 */
export async function seedGallery(request: APIRequestContext): Promise<SeededGallery> {
    if (galleryCache) return galleryCache;

    const suffix = uniqueId();
    galleryCache = await createGallerySeed(request, {
        name: `UI Review Galerie ${suffix}`,
        slug: `ui-review-galerie-${suffix}`,
        type: 'delivery',
        isPublic: true,
        label: 'gallery',
    });
    return galleryCache;
}

/**
 * Filled state of the KI-Batch-Edit dialog: the delivery gallery of `seedGallery`
 * plus one photo, so the dialog's per-photo rows actually render. Without a
 * photo the dialog opens with an empty row list and its row layout — the
 * surface #224 is about — cannot be reviewed at all.
 *
 * The upload is the same API call as the E2E coupon setup
 * (tests/e2e/admin/pricing/coupon-admin-crud.spec.ts:104): the harness admin
 * (every role via E2ETestUserSeeder) owns the cached gallery, and the mutation
 * headers come from the same browser-auth helper every other harness mutation
 * uses. The returned slug is the cached gallery's one — no second gallery.
 */
export async function seedGalleryWithPhoto(request: APIRequestContext): Promise<SeededGallery> {
    if (galleryWithPhotoCache) return galleryWithPhotoCache;

    const gallery = await seedGallery(request);
    const helper = new E2ESessionHelper(request);
    const cookie = await helper.loginAs(ADMIN_EMAIL, ADMIN_PASSWORD);
    const sample = readFileSync(path.resolve(process.cwd(), '../backend/tests/Fixtures/sample.jpg'));

    const response = await request.post('/api/management/upload', {
        headers: {
            'Accept': 'application/json',
            'Cookie': cookie,
            ...await browserAuthHeadersFromRequest(request),
        },
        multipart: {
            gallery_id: gallery.id,
            lr_uuid: `ui-review-ki-batch-${uniqueId()}`,
            file: {name: 'ui-review-ki-batch.jpg', mimeType: 'image/jpeg', buffer: sample},
        },
    });
    if (!response.ok()) {
        throw new Error(`UI-review seed: gallery photo upload failed (${response.status()}): ${await response.text()}`);
    }
    const body = (await response.json()) as { photo_id?: string | number };
    if (body.photo_id === undefined || body.photo_id === null) {
        throw new Error(`UI-review seed: gallery photo upload returned no photo_id: ${JSON.stringify(body)}`);
    }

    galleryWithPhotoCache = gallery;
    return galleryWithPhotoCache;
}

/**
 * Filled state of a management *selection* gallery — the second gallery the
 * action-row dialogs need, because "Bewertungen..." is the one trigger on
 * that row that only renders for `gallery.type === 'selection'`
 * (ManagementGalleryActions.tsx:25).
 *
 * Same create-and-resolve contract as `seedGallery` above (`createGallerySeed`),
 * and deliberately the same payload shape, so the two seeds stay comparable
 * side by side. Two things differ:
 *
 * 1. Only the definition differs — type, name and slug. The two seeds carried a
 *    copied ~20-line create-and-resolve body until `createGallerySeed` above
 *    was extracted: the payload is identical apart from the definition, so one
 *    function now takes the definition and returns the resolved gallery.
 * 2. `is_public: true` is sent for symmetry, but the backend deliberately
 *    OVERRIDES it: `GalleryService::storeGallery` forces `is_public` (and
 *    `is_free_download`) to `false` for every selection gallery — a
 *    free-download group must not turn a selection gallery into an
 *    unrestricted original-download surface (GalleryService.php:118 and the
 *    re-assert at 138-143). A selection gallery is therefore never public.
 *
 * The route stays loadable anyway, via the super-admin bypass rather than via
 * `is_public`: `GalleryFrontendController::show` lets a non-public gallery
 * through when `AuthorizationService::canAccessGallery()` is true, and that
 * returns `true` immediately for a cross-brand super admin
 * (AuthorizationService.php:868-870). The harness admin qualifies — it is
 * created with `brand => null` and every `UserRole` including
 * `UserRole::SUPER_ADMIN` (E2ETestUserSeeder.php:20-29). Without that bypass
 * the SPA route would render "Galerie nicht gefunden." for a logged-out reader
 * and "Kein Zugriff auf diese Galerie." for a non-admin one.
 */
export async function seedSelectionGallery(request: APIRequestContext): Promise<SeededGallery> {
    if (selectionGalleryCache) return selectionGalleryCache;

    const suffix = uniqueId();
    selectionGalleryCache = await createGallerySeed(request, {
        name: `UI Review Auswahlgalerie ${suffix}`,
        slug: `ui-review-auswahlgalerie-${suffix}`,
        type: 'selection',
        isPublic: true,
        label: 'selection gallery',
    });
    return selectionGalleryCache;
}

/**
 * Filled state of the delivery gallery's "E-Mail senden..." dialog: the
 * delivery gallery of `seedGallery`, plus one recipient that has opted in to
 * notifications.
 *
 * The opt-in is the load-bearing part of this seed, and it cannot be skipped:
 * `ManagementGalleryActions` renders the trigger unconditionally
 * (ManagementGalleryActions.tsx:47) but disables it unless `canSendMail`, and
 * `ManagementGalleryView` computes that as `(notified_count || 0) > 0`
 * (ManagementGalleryView.tsx:89). `notified_count` is the number of
 * `gallery_notification_subscriptions` rows for that gallery
 * (GalleryFrontendController::show) — the subscription has its own table since
 * D-45 in features/infrastructure/02-email-system.md, because a subscription
 * must never be a client grant — so a gallery with no recipient therefore
 * renders a disabled button and the manifest's `click` step would sit in
 * Playwright's actionability wait until the test times out, with a timeout as
 * the only symptom.
 *
 * The recipient is produced by `E2ESessionHelper::createIsolatedUser` with
 * `assignGalleryId` + `wantsNotifications`, which runs the whole chain: create a
 * `client` user, assign it the gallery, then POST
 * `/api/galleries/:id/opt-in` with `{ wants_notifications: true }`
 * (frontend/tests/e2e/helpers/E2ESessionHelper.ts:410-412). Both options are
 * required together — the opt-in endpoint is IDOR-guarded by
 * `canAccessGallery()` (NotificationController.php), so the user needs the
 * gallery assignment before the opt-in can be stored.
 *
 * The gallery itself is the CACHED one from `seedGallery` on purpose: this
 * seed adds a recipient, not a second gallery, so the dialog entries keep
 * sharing one gallery per worker.
 */
export async function seedNotifiedGallery(request: APIRequestContext): Promise<SeededGallery> {
    if (notifiedGalleryCache) return notifiedGalleryCache;

    const gallery = await seedGallery(request);

    const helper = new E2ESessionHelper(request);
    await helper.createIsolatedUser('client', {
        assignGalleryId: gallery.id,
        wantsNotifications: true,
    });

    // `createIsolatedUser` does not assert the opt-in response (E2ESessionHelper.ts:183),
    // so a 403 from the IDOR guard would stay silent and surface as a click
    // timeout on a disabled button instead. One public read of the same payload
    // the page renders turns that into a legible seed error. `GET
    // /api/galleries/{slug}` is outside the auth:api group
    // (routes/api.php:132) and the gallery is public, so no extra login is
    // needed for this check.
    const check = await request.get(`/api/galleries/${gallery.slug}`, {
        headers: { 'Accept': 'application/json' },
    });
    if (!check.ok()) {
        throw new Error(`UI-review seed: notified_count check failed (${check.status()}): ${await check.text()}`);
    }
    const payload = (await check.json()) as { notified_count?: number };
    if (!payload.notified_count) {
        throw new Error(
            `UI-review seed: gallery ${gallery.slug} still has notified_count=0 after the opt-in, `
            + 'so "E-Mail senden..." would render disabled.',
        );
    }

    notifiedGalleryCache = gallery;
    return notifiedGalleryCache;
}

/**
 * Filled state of a meta-gallery (gallery group): one group created through the
 * management API, so the `/meta/:id` route has a group to load and the
 * `GalleryGroupModal` mounted on that route has a group to edit.
 *
 * The create call is the proven one from
 * tests/e2e/admin/galleries/gallery-modals.spec.ts:44-54 — same endpoint, same
 * `adminHeaders` (the harness admin session), same
 * `{ group: { id } }` response shape. `is_public: true` is chosen over the
 * spec's `null` so the dialog's "Sichtbarkeits-Vorgabe" select shows a
 * concrete policy ("Öffentlich erzwingen") instead of the neutral
 * "Keine Vorgabe" — the group only has to exist, and a definite value is the
 * more informative capture.
 *
 * No slug is needed: the route param is the group's numeric id
 * (`/meta/:id` in App.tsx:106, read by `useMetaGallery` which fetches
 * `/api/management/gallery-groups/{id}`).
 */
export async function seedGalleryGroup(request: APIRequestContext): Promise<SeededGalleryGroup> {
    if (galleryGroupCache) return galleryGroupCache;

    const helper = new E2ESessionHelper(request);
    const cookie = await helper.loginAs(ADMIN_EMAIL, ADMIN_PASSWORD);

    const response = await request.post('/api/management/gallery-groups', {
        data: {
            name: `UI Review Meta-Galerie ${uniqueId()}`,
            is_public: true,
        },
        headers: { 'Accept': 'application/json', 'Cookie': cookie, ...await browserAuthHeadersFromRequest(request) },
    });

    if (!response.ok()) {
        throw new Error(`UI-review seed: gallery group creation failed (${response.status()}): ${await response.text()}`);
    }

    const body = (await response.json()) as { group?: { id?: string | number } };
    const id = body.group?.id;
    if (id === undefined || id === null) {
        throw new Error(`UI-review seed: gallery group creation returned no id: ${JSON.stringify(body)}`);
    }

    galleryGroupCache = { id: String(id) };
    return galleryGroupCache;
}

/**
 * Filled EA bookkeeping state for the whole UI/UX review: business and private
 * bookings, one business and one private asset, a private receipt and an unpaid
 * invoice preparation. All calls use the same real admin API as the UI.
 */
export async function seedEaBookkeeping(request: APIRequestContext): Promise<SeededEaBookkeeping> {
    if (eaBookkeepingCache) return eaBookkeepingCache;

    // Fixed identities, not a random suffix: every screenshot test seeds, and
    // random receipts made a repeated run accumulate duplicate bookings until
    // the lists were several screens long. The seed now only creates what is
    // missing, so one run shows exactly one review dataset.
    const expenseReceipt = 'UI-R-EXP';
    const incomeReceipt = 'UI-R-INC';
    const businessAsset = 'UI Review Kamera';
    const privateAsset = 'UI Review Privatkamera';
    const invoiceNumber = 'UI-INV';

    const helper = new E2ESessionHelper(request);
    const cookie = await helper.loginAs(ADMIN_EMAIL, ADMIN_PASSWORD);
    const headers = {'Accept': 'application/json', 'Cookie': cookie, ...await browserAuthHeadersFromRequest(request)};
    const post = async (path: string, data: Record<string, unknown>): Promise<void> => {
        const response = await request.post(path, {data, headers});
        if (!response.ok()) {
            throw new Error(`UI-review EA seed: POST ${path} failed (${response.status()}): ${await response.text()}`);
        }
    };
    /** Reads one existing collection; a read failure is a seed error, not "empty". */
    const list = async <T>(path: string, key: string): Promise<T[]> => {
        const response = await request.get(path, {headers});
        if (!response.ok()) {
            throw new Error(`UI-review EA seed: GET ${path} failed (${response.status()}): ${await response.text()}`);
        }
        return ((await response.json()) as Record<string, T[]>)[key] ?? [];
    };

    const receipts = new Set(
        (await list<{receipt_no: string | null}>('/api/management/ea/entries?year=2026', 'entries'))
            .map((entry) => entry.receipt_no),
    );
    if (!receipts.has(expenseReceipt)) {
        await post('/api/management/ea/entries', {
            year: 2026, month: 5, day: 5, direction: 'expense', kind_type: 'Software',
            category: 'Software', description: 'UI Review Ausgabe – Lizenz',
            business_share: 70, amount_cents: 12000, receipt_no: expenseReceipt,
            payment_method: 'Bank', note: 'UI Review Ausgabe',
        });
    }
    if (!receipts.has(incomeReceipt)) {
        await post('/api/management/ea/entries', {
            year: 2026, month: 5, day: 12, direction: 'income', kind_type: 'Dienstleistung',
            category: 'Dienstleistung', description: 'UI Review Einnahme – Shooting',
            business_share: 100, amount_cents: 250000, receipt_no: incomeReceipt,
            note: 'UI Review Einnahme',
        });
    }

    const assetNames = new Set(
        (await list<{name: string}>('/api/management/ea/assets', 'assets')).map((asset) => asset.name),
    );
    if (!assetNames.has(businessAsset)) {
        await post('/api/management/ea/assets', {
            name: businessAsset, invoice_no: 'UI-ASSET', supplier: 'UI Review Lieferant',
            purchase_date: '2026-02-15', cost_cents: 240000, useful_life_years: 7,
            business_share: 70, method: 'degressive', degressive_rate: 3000, is_used: false,
        });
    }
    if (!assetNames.has(privateAsset)) {
        await post('/api/management/ea/assets', {
            name: privateAsset, invoice_no: 'UI-PRIVATE', supplier: 'UI Review Lieferant',
            purchase_date: '2022-06-10', cost_cents: 90000, useful_life_years: 5,
            business_share: 0, method: 'linear',
        });
    }

    const invoiceNumbers = new Set(
        (await list<{invoice_number: string}>('/api/management/ea/invoice-preparations?year=2026', 'preparations'))
            .map((preparation) => preparation.invoice_number),
    );
    if (!invoiceNumbers.has(invoiceNumber)) {
        await post('/api/management/ea/invoice-preparations', {
            invoice_number: invoiceNumber, year: 2026, month: 5, day: 15,
            amount_cents: 350000, note: 'UI Review unbezahlte Rechnung',
        });
    }

    // Minimal valid PDF bytes; the document endpoint stores them encrypted in
    // private storage and only exposes metadata to the review UI.
    const pdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Count 0/Kids[]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');
    const upload = await request.post('/api/management/ea/documents', {
        headers,
        multipart: {
            file: {name: 'ui-review-eigenbeleg.pdf', mimeType: 'application/pdf', buffer: pdf},
            year: '2026', month: '5', receipt_no: expenseReceipt,
        },
    });
    if (!upload.ok()) {
        throw new Error(`UI-review EA seed: document upload failed (${upload.status()}): ${await upload.text()}`);
    }

    // #214: read the created ids back for the asset-side preview. The upload
    // above deliberately re-uploads the minimal PDF on every run, so the first
    // document with this name is a valid, stable target for the preview route.
    const assets = await list<{id: number; name: string}>('/api/management/ea/assets', 'assets');
    const documents = await list<{id: number; original_name: string}>('/api/management/ea/documents?year=2026', 'documents');
    const privateAssetId = assets.find((asset) => asset.name === privateAsset)?.id;
    const receiptDocumentId = documents.find((document) => document.original_name === 'ui-review-eigenbeleg.pdf')?.id;
    if (privateAssetId === undefined || receiptDocumentId === undefined) {
        throw new Error('UI-review EA seed: could not resolve the private asset and its receipt for the asset-side preview.');
    }

    eaBookkeepingCache = {
        expenseReceipt, incomeReceipt, businessAsset, privateAsset, invoiceNumber,
        privateAssetId, receiptDocumentId,
    };
    return eaBookkeepingCache;
}

/**
 * Filled state of the asset-side receipt preview (#214): the shared EA seed plus
 * one attachment of the seeded PDF to the seeded private asset, so the filename
 * button in the Nutzungseinlagen table has a deterministic target. Attachment
 * is idempotent server-side, and the helper is cached per worker.
 */
export async function seedEaAssetDocumentPreview(request: APIRequestContext): Promise<Record<string, unknown>> {
    if (eaAssetDocumentPreviewCache) return {};

    const ea = await seedEaBookkeeping(request);
    const helper = new E2ESessionHelper(request);
    const cookie = await helper.loginAs(ADMIN_EMAIL, ADMIN_PASSWORD);
    const headers = {'Accept': 'application/json', 'Cookie': cookie, ...await browserAuthHeadersFromRequest(request)};
    const response = await request.post(`/api/management/ea/assets/${ea.privateAssetId}/documents`, {
        data: {document_id: ea.receiptDocumentId},
        headers,
    });
    if (!response.ok()) {
        throw new Error(`UI-review EA seed: attaching the receipt to the asset failed (${response.status()}): ${await response.text()}`);
    }

    eaAssetDocumentPreviewCache = true;
    return {};
}

/**
 * #304: a real A4 PDF on disk for the manifest's `upload` nav step.
 * `setInputFiles` takes a path, so the bytes of the app's own asset directory
 * PDF are written to a private temp dir instead of a repository fixture. The
 * seeded admin is the same one the bookings UI uses; the cached bookkeeping
 * seed guarantees the asset directory exists in a focused screenshot run.
 */
export async function seedEaIntakePdf(request: APIRequestContext): Promise<Record<string, unknown>> {
    if (eaIntakePdfPathCache !== null) return { intakePdfPath: eaIntakePdfPathCache };

    await seedEaBookkeeping(request);
    const helper = new E2ESessionHelper(request);
    const cookie = await helper.loginAs(ADMIN_EMAIL, ADMIN_PASSWORD);
    const headers = {
        'Accept': 'application/pdf',
        'Cookie': cookie,
        ...await browserAuthHeadersFromRequest(request),
    };
    const response = await request.get('/api/management/ea/pdf/assets?year=2026&scope=business', {headers});
    if (!response.ok()) {
        throw new Error(`UI-review EA seed: A4-PDF konnte nicht geladen werden / could not load the A4 PDF (${response.status()}): ${await response.text()}`);
    }

    const directory = mkdtempSync(path.join(tmpdir(), 'ea-intake-preview-'));
    const file = path.join(directory, 'intake-vorschau.pdf');
    writeFileSync(file, await response.body());
    eaIntakePdfPathCache = file;
    return { intakePdfPath: file };
}

/**
 * WF-1: one project and one photo job for the two workflow boards, each with a
 * real status transition so both detail dialogs show a populated Chronik.
 *
 * The harness admin is a super admin (every role via the seeder): that is what
 * the Handoff endpoint requires, and unlike a photographer it sees every item
 * in the active brand — a photographer would only see items it owns or is
 * assigned to. The Handoff is what puts the green "Übernommen" badge on the
 * project card; it also gives that same item a photo track (a title-less card
 * on the production board), which is expected, not a second seed.
 *
 * Names are stable so the manifest's nav locators find the cards on repeated
 * runs; the per-worker cache keeps one login and one seed for all four WF-1
 * manifest entries.
 */
type SeededWorkflowBoards = {
    /** client_name of the seeded project card, used by the manifest nav. */
    projectName: string;
    /** title of the seeded photo-job card, used by the manifest nav. */
    photoJobName: string;
    /** Why the project card carries the track badge rather than a Handoff button. */
    badgeHint: string;
};

type WorkflowItemPayload = {
    id?: unknown;
    events?: unknown;
};

export async function seedWorkflowBoards(request: APIRequestContext): Promise<SeededWorkflowBoards> {
    if (workflowBoardsCache) return workflowBoardsCache;

    const projectName = 'UIReview Workflow Projekt';
    const photoJobName = 'UIReview Workflow Auftrag';

    const helper = new E2ESessionHelper(request);
    const cookie = await helper.loginAs(ADMIN_EMAIL, ADMIN_PASSWORD);
    const headers = {
        'Accept': 'application/json',
        'Cookie': cookie,
        ...await browserAuthHeadersFromRequest(request),
    };

    const send = async (label: string, call: () => Promise<APIResponse>): Promise<Record<string, unknown>> => {
        const response = await call();
        if (!response.ok()) {
            throw new Error(`UI-review workflow seed: ${label} failed (${response.status()}): ${await response.text()}`);
        }
        return (await response.json()) as Record<string, unknown>;
    };

    const itemFrom = (payload: Record<string, unknown>, key: 'project' | 'photo_job', label: string): WorkflowItemPayload => {
        const item = payload[key];
        if (typeof item !== 'object' || item === null) {
            throw new Error(`UI-review workflow seed: ${label} returned no ${key}: ${JSON.stringify(payload)}`);
        }
        const result = item as WorkflowItemPayload;
        if (result.id === undefined || result.id === null) {
            throw new Error(`UI-review workflow seed: ${label} returned no ${key} id: ${JSON.stringify(payload)}`);
        }
        return result;
    };

    const assertChronik = (item: WorkflowItemPayload, label: string): void => {
        if (!Array.isArray(item.events) || item.events.length === 0) {
            throw new Error(`UI-review workflow seed: ${label} produced no Chronik event, so the detail dialog would stay empty.`);
        }
    };

    const project = itemFrom(
        await send('project creation', () => request.post('/api/management/workflow/projects', {
            data: {
                client_name: projectName,
                email: 'ui-review-workflow@example.com',
                package: 'UI Review Paket',
                price_cents: 14900,
                payment_status: 'open',
            },
            headers,
        })),
        'project',
        'project creation',
    );
    const projectId = String(project.id);

    assertChronik(itemFrom(
        await send('project status change', () => request.patch(`/api/management/workflow/projects/${projectId}/move`, {
            data: { status: 'angebot', position: 0 },
            headers,
        })),
        'project',
        'project status change',
    ), 'project');

    itemFrom(
        await send('project handoff', () => request.post(`/api/management/workflow/projects/${projectId}/handoff`, {
            data: {},
            headers,
        })),
        'photo_job',
        'project handoff',
    );

    const photoJob = itemFrom(
        await send('photo-job creation', () => request.post('/api/management/workflow/photo-jobs', {
            data: {
                title: photoJobName,
                total_count: 12,
                selected_count: 8,
                notes: 'UI Review Auftrag mit Chronik',
            },
            headers,
        })),
        'photo_job',
        'photo-job creation',
    );
    const photoJobId = String(photoJob.id);

    assertChronik(itemFrom(
        await send('photo-job status change', () => request.patch(`/api/management/workflow/photo-jobs/${photoJobId}/move`, {
            data: { status: 'importiert', position: 0 },
            headers,
        })),
        'photo_job',
        'photo-job status change',
    ), 'photo job');

    workflowBoardsCache = {
        projectName,
        photoJobName,
        badgeHint: 'Der Badge „Übernommen“ auf der Projektkarte entsteht durch den Handoff in den Foto-Track; er ersetzt die Handoff-Schaltfläche.',
    };
    return workflowBoardsCache;
}
