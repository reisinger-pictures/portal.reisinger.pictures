<?php

use App\Http\Controllers\ActionDraftController;
use App\Http\Controllers\AIController;
use App\Http\Controllers\ApiTokenController;
use App\Http\Controllers\AuthController;
use App\Http\Controllers\CheckoutController;
use App\Http\Controllers\ContractController;
use App\Http\Controllers\ContractDownloadController;
use App\Http\Controllers\ContractDraftController;
use App\Http\Controllers\ContractIdentityInvalidationController;
use App\Http\Controllers\ContractJoinController;
use App\Http\Controllers\ContractPreviewController;
use App\Http\Controllers\ContractSignerController;
use App\Http\Controllers\ContractSignerCustomerController;
use App\Http\Controllers\ContractWithdrawalController;
use App\Http\Controllers\ContractWithdrawalManagementController;
use App\Http\Controllers\CouponAdminController;
use App\Http\Controllers\CouponCheckoutController;
use App\Http\Controllers\CustomerController;
use App\Http\Controllers\E2ETestAuthController;
use App\Http\Controllers\Ea\EaAnalyticsController;
use App\Http\Controllers\Ea\EaAssetController;
use App\Http\Controllers\Ea\EaAssetGroupController;
use App\Http\Controllers\Ea\EaAssetShareSimulationController;
use App\Http\Controllers\Ea\EaAusfuellhilfeController;
use App\Http\Controllers\Ea\EaClosingPreparationController;
use App\Http\Controllers\Ea\EaDocumentController;
use App\Http\Controllers\Ea\EaDocumentIntakeController;
use App\Http\Controllers\Ea\EaDocumentPositionController;
use App\Http\Controllers\Ea\EaEntryController;
use App\Http\Controllers\Ea\EaExportController;
use App\Http\Controllers\Ea\EaHourController;
use App\Http\Controllers\Ea\EaIncomeTaxController;
use App\Http\Controllers\Ea\EaInterneAusgabeController;
use App\Http\Controllers\Ea\EaInvoiceCorrectionController;
use App\Http\Controllers\Ea\EaInvoicePreparationController;
use App\Http\Controllers\Ea\EaKindController;
use App\Http\Controllers\Ea\EaLeistungstauschController;
use App\Http\Controllers\Ea\EaMonthController;
use App\Http\Controllers\Ea\EaPdfController;
use App\Http\Controllers\Ea\EaReferenceController;
use App\Http\Controllers\Ea\EaSettingsController;
use App\Http\Controllers\Ea\EaSignatureController;
use App\Http\Controllers\Ea\EaSummaryController;
use App\Http\Controllers\Ea\EaTestSignatureController;
use App\Http\Controllers\Ea\EaTestStateController;
use App\Http\Controllers\Ea\EaTravelController;
use App\Http\Controllers\Ea\EaVatController;
use App\Http\Controllers\Ea\EaWarehouseController;
use App\Http\Controllers\Ea\EaYearsController;
use App\Http\Controllers\FileDeliveryController;
use App\Http\Controllers\FtpController;
use App\Http\Controllers\FtpCredentialController;
use App\Http\Controllers\FtpEventController;
use App\Http\Controllers\FtpsCertificateController;
use App\Http\Controllers\GalleryController;
use App\Http\Controllers\GalleryFrontendController;
use App\Http\Controllers\ImageController;
use App\Http\Controllers\InviteController;
use App\Http\Controllers\InvoiceController;
use App\Http\Controllers\InvoiceDownloadController;
use App\Http\Controllers\LicenseCatalogController;
use App\Http\Controllers\LightroomCatalogController;
use App\Http\Controllers\MagicLinkController;
use App\Http\Controllers\MailController;
use App\Http\Controllers\McpAccessController;
use App\Http\Controllers\McpController;
use App\Http\Controllers\McpFileTransferController;
use App\Http\Controllers\ModelContactSheetPublicController;
use App\Http\Controllers\ModelInviteController;
use App\Http\Controllers\ModelManagementController;
use App\Http\Controllers\ModelProfileAccessController;
use App\Http\Controllers\ModelRegistrationController;
use App\Http\Controllers\MolliePaymentCheckController;
use App\Http\Controllers\MollieWebhookController;
use App\Http\Controllers\NotificationController;
use App\Http\Controllers\OidcController;
use App\Http\Controllers\OrderController;
use App\Http\Controllers\OrgController;
use App\Http\Controllers\OrgInviteController;
use App\Http\Controllers\PayoutController;
use App\Http\Controllers\PhotoController;
use App\Http\Controllers\PhotoDownloadController;
use App\Http\Controllers\ProductController;
use App\Http\Controllers\QuoteController;
use App\Http\Controllers\SearchController;
use App\Http\Controllers\SettingsController;
use App\Http\Controllers\SitemapController;
use App\Http\Controllers\StatsController;
use App\Http\Controllers\TextSnippetController;
use App\Http\Controllers\TrashController;
use App\Http\Controllers\UserController;
use App\Http\Controllers\VolumePresetController;
use App\Http\Controllers\WorkflowPhotoJobBoardController;
use App\Http\Controllers\WorkflowProjectBoardController;
use App\Http\Middleware\AtomicThrottleRequests;
use App\Http\Middleware\BrowserSessionOnly;
use App\Http\Middleware\CachePrivateNoStore;
use App\Models\DownloadLog;
use App\Models\InvoiceSnapshot;
use App\Models\MolliePaymentAttempt;
use App\Models\Order;
use App\Models\PhotographerStatement;
use App\Models\User;
use App\Support\BearerRouteCachePolicy;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Route;

// AIS-3: the `ai-generate` limiter is registered in AppServiceProvider, not
// here: `php artisan optimize` caches routes in production and would skip this
// file, leaving the named limiter undefined at runtime. The two AI POST routes
// below reference `throttle:ai-generate`.
$throttleLimit = config('app.throttle_auth', 5);
// Magic activation link (issue #487): the GET validates the one-time token and
// binds it to this browser through the `rp_magic_tx` transaction cookie without
// consuming it (mail scanners must not burn the link); the POST consumes it
// exactly once and opens the browser session. The former password endpoints
// (login, register, forgot-password, reset-password) are gone - SSO is the
// only other login.
Route::middleware("throttle:$throttleLimit,1")->group(function () {
    Route::get('/auth/magic/validate', [MagicLinkController::class, 'validate'])->name('api.auth.magic.validate');
    Route::post('/auth/magic/consume', [MagicLinkController::class, 'consume'])->name('api.auth.magic.consume');
});
// SSO/OIDC (issues #478/#479): public login endpoints. Both are GET
// navigations (the callback comes from the IdP), so they are outside the
// mutation CSRF boundary; state/nonce/PKCE are validated server-side instead.
Route::middleware('throttle:api')->group(function () {
    Route::get('/auth/oidc/redirect', [OidcController::class, 'redirect'])->name('api.auth.oidc.redirect');
    Route::get('/auth/oidc/callback', [OidcController::class, 'callback'])->name('api.auth.oidc.callback');
});
// SSO/OIDC (issues #478/#479): public login endpoints. Both are GET
// navigations (the callback comes from the IdP), so they are outside the
// mutation CSRF boundary; state/nonce/PKCE are validated server-side instead.
Route::middleware('throttle:api')->group(function () {
    Route::get('/auth/oidc/redirect', [OidcController::class, 'redirect'])->name('api.auth.oidc.redirect');
    Route::get('/auth/oidc/callback', [OidcController::class, 'callback'])->name('api.auth.oidc.callback');
});
Route::get('/ping', function () {
    return response()->json(['message' => 'API OK']);
})->name('api.ping');
// R-01 (naming): Brand-Konfiguration — öffentlich, KEINE Bank-/Firmendaten
// (diese liegen in /settings/billing-details hinter auth:api).
Route::get('/settings/brand-config', [SettingsController::class, 'getBrandConfig'])
    ->middleware('throttle:api')
    ->name('api.settings.brand-config');
// Öffentlicher, bewusst minimierter Preisanzeige-Endpunkt für den Kauf-Flow:
// ausschliesslich Lizenz-Modus und Mengenrabatt-Staffel. Die vollständigen
// Preisparameter liefert nur noch der super_admin-Endpunkt /settings/license-terms.
Route::get('/settings/license-pricing', [SettingsController::class, 'getLicensePricing'])
    ->middleware('throttle:api')
    ->name('api.settings.license-pricing');
// Öffentlich **by design** (D-32): das ist die veröffentlichte Kunden-Preisliste
// (Nutzungsarten und Modifier), die der Client-Lizenz-Selector rendert. Die internen
// Preisparameter (calc_*, srp_*, mult_*, price_*) liegen NICHT hier — sie liefert nur
// der super_admin-Endpunkt /settings/license-terms. Gedrosselt wie /settings/license-pricing.
Route::get('/settings/license-catalog', [LicenseCatalogController::class, 'index'])
    ->middleware('throttle:api')
    ->name('api.settings.license-catalog');
// Öffentlich **by design** (D-62): die Datenbasis des Paket-Rechners, damit der
// Build der statischen Website sie ohne super-admin-Login laden kann. Enthält
// ausschliesslich die neun Rechner-Parameter — KEINE Lizenztexte und keine
// `price_*`/`mult_*`/`base_price`-Interna. Die vollständigen Preisparameter
// liefert weiterhin nur der super_admin-Endpunkt /settings/license-terms.
// Gedrosselt wie /settings/license-pricing.
Route::get('/settings/calculator-terms', [SettingsController::class, 'getCalculatorTerms'])
    ->middleware('throttle:api')
    ->name('api.settings.calculator-terms');

if (app()->environment('local', 'testing')) {
    // E2E only: opens a real session for a fixture user. The password login
    // no longer exists, so browser tests cannot log in through the product UI.
    Route::post('/test/login', [E2ETestAuthController::class, 'login'])
        ->name('api.test.login');

    // E2E only: produces a real, self-signed PAdES signature over a portal
    // document so the signed-upload flow can be exercised end to end. No
    // equivalent route is registered in production.
    Route::post('/test/ea/sign-document/{id}', [EaTestSignatureController::class, 'sign'])
        ->name('api.test.ea.sign-document');

    // E2E only: remove the month-scoped state of the current brand so a spec
    // starts from an untouched month without `migrate:fresh`. Both routes are
    // registered only here and the controller refuses outside local/testing.
    Route::post('/test/ea/reset-month', [EaTestStateController::class, 'resetMonth'])
        ->name('api.test.ea.reset-month');
    Route::post('/test/ea/reset-year', [EaTestStateController::class, 'resetYear'])
        ->name('api.test.ea.reset-year');

    Route::delete('/test/cleanup-user/{id}', function ($id) {
        $user = User::find($id);
        if ($user) {
            DB::transaction(function () use ($id, $user) {
                PhotographerStatement::where('user_id', $id)->delete();
                $orderIds = Order::where('user_id', $id)->pluck('id');
                if ($orderIds->isNotEmpty()) {
                    // A payment attempt pins its order with `on delete
                    // restrict`. Deleting the snapshot before the order (and
                    // failing here) is what used to leave a paid order behind
                    // without its invoice evidence, so the attempt goes first
                    // and the whole teardown is atomic.
                    MolliePaymentAttempt::whereIn('order_id', $orderIds)->delete();
                    InvoiceSnapshot::whereIn('order_id', $orderIds)->delete();
                    Order::whereIn('id', $orderIds)->delete();
                }
                DownloadLog::where('user_id', $id)->delete();
                $user->delete();
            });
        }

        return response()->json(['success' => true]);
    })->name('api.test.cleanup-user');

    Route::post('/test/flush-queue', function () {
        Artisan::call('queue:work', ['--stop-when-empty' => true]);

        return response()->json(['success' => true]);
    })->name('api.test.flush-queue');

}

// Mollie posts only the payment id here; the controller fetches the payment
// with the server credential before any transition. The endpoint is
// idempotent and provider-fetched.
Route::post('/webhooks/mollie', [MollieWebhookController::class, 'handle'])->name('api.webhooks.mollie')->middleware(AtomicThrottleRequests::class.':60,1');

// D-36: SFTPGo posts one filesystem event per uploaded file here; the endpoint
// resolves the account and enqueues the background import. Deliberately outside
// `throttle:api`: an ordinary shooting is a burst of dozens of events within a
// second, so a limiter sized for humans would drop exactly the events the feature
// exists for. It is secret-gated instead (FTP_EVENT_SECRET, 401 otherwise) and
// does no heavy work — it never touches the inbox, it only enqueues a job.
Route::post('/internal/ftp/upload-event', [FtpEventController::class, 'handleUpload'])->name('api.internal.ftp.upload-event');

Route::get('/sitemap-galleries.xml', [SitemapController::class, 'galleries'])
    ->middleware('throttle:api')
    ->name('api.sitemap.galleries');
Route::get('/sitemap-images.xml', [SitemapController::class, 'images'])
    ->middleware('throttle:api')
    ->name('api.sitemap.images');

Route::get('/invites/{token}', [InviteController::class, 'check'])
    ->middleware('throttle:api')
    ->name('api.invites.check');
Route::get('/org-invites/{token}', [OrgInviteController::class, 'check'])
    ->middleware('throttle:api')
    ->name('api.org-invites.check');

// Model-Registrierung (öffentlich, Token = Credential). Eigener benannter
// Rate-Limiter, damit das Budget nicht mit den positionalen `throttle:*`-Routen
// (Auth/Invites, geteilter `sha1(domain|ip)`-Key) geteilt wird.
Route::middleware('throttle:model-registration')->group(function () {
    Route::get('/model-registration/{token}', [ModelRegistrationController::class, 'check'])->name('api.model-registration.check');
    Route::post('/model-registration/{token}', [ModelRegistrationController::class, 'submit'])->name('api.model-registration.submit');

    // Profil-Zugang (Token = Credential): einsehen, bestätigen, aktualisieren.
    Route::get('/model-profil/{token}', [ModelProfileAccessController::class, 'show'])->name('api.model-profile.show');
    Route::get('/model-profil/{token}/photos/{photoId}', [ModelProfileAccessController::class, 'photo'])->name('api.model-profile.photo');
    Route::post('/model-profil/{token}', [ModelProfileAccessController::class, 'update'])->name('api.model-profile.update');
    Route::post('/model-profil/{token}/confirm', [ModelProfileAccessController::class, 'confirm'])->name('api.model-profile.confirm');
    Route::post('/model-profil/{token}/transfer-manager', [ModelProfileAccessController::class, 'transferManager'])->name('api.model-profile.transfer-manager');
});

// Öffentliche Auslieferung des externen Contact Sheets über einen signierten
// Link (Phase 4). Der Token selbst ist das Bearer-Credential — der Endpunkt
// ist deshalb bewusst ohne Authentifizierung erreichbar, aber fail-closed:
// Brand-Bindung, 7-Tage-Ablauf und eine generische 404-Meldung für jeden
// Fehlerfall (kein Token-Orakel). Gedrosselt wie die übrigen öffentlichen
// Lese-Endpunkte.
Route::get('/public/model-contact-sheet/{token}', [ModelContactSheetPublicController::class, 'show'])
    ->middleware('throttle:api')
    ->name('api.public.model-contact-sheet.show');

// F5: the join token is the credential on these public routes, so they carry
// the generic `throttle:api` budget like the other public read endpoints
// instead of sitting unthrottled next to them.
Route::middleware([CachePrivateNoStore::class, 'throttle:api'])->group(function () {
    Route::get('/contracts/join/{token}', [ContractJoinController::class, 'check'])->name('api.contracts.join.check');
    Route::post('/contracts/join/{token}', [ContractJoinController::class, 'join'])->name('api.contracts.join.join');
});
// SEC-20261018-12: the per-token budget must hold under simultaneous requests,
// so this route uses the count-first middleware instead of `throttle:contract-content`.
// The limiter's response callback renders its 429 through Laravel's exception
// handler and sets no-store without depending on middleware exception wrapping.
// The other contract-token writes use count-first limits too; unrelated routes
// keep their existing framework throttles.
Route::middleware([CachePrivateNoStore::class, AtomicThrottleRequests::class.':contract-content'])
    ->get('/contracts/sign/{personalToken}', [ContractJoinController::class, 'contractContent'])
    ->name('api.contracts.sign.content');
// The generic API/actor-IP budget is the first limit in the named atomic
// limiter, avoiding token-key allocation for requests already rejected by API.
Route::post('/contracts/sign/{personalToken}', [ContractJoinController::class, 'sign'])
    ->middleware([CachePrivateNoStore::class, AtomicThrottleRequests::class.':api'])
    ->name('api.contracts.sign.sign');
Route::post('/contracts/sign/{personalToken}/party-data', [ContractJoinController::class, 'updatePartyData'])
    ->middleware([CachePrivateNoStore::class, AtomicThrottleRequests::class.':api'])
    ->name('api.contracts.sign.party-data');
// #509: token-scoped PDF download (after own signature or once closed). The
// personal token is the credential and the response must never be cached.
Route::middleware([CachePrivateNoStore::class, 'throttle:10,1'])->get('/contracts/sign/{personalToken}/download', [ContractJoinController::class, 'download'])->name('api.contracts.sign.download');
Route::middleware([CachePrivateNoStore::class, AtomicThrottleRequests::class.':contract-identity-upload'])
    ->post('/contracts/sign/{personalToken}/identity-document', [ContractJoinController::class, 'uploadIdentityDocument'])
    ->name('api.contracts.sign.identity-document');
Route::middleware([CachePrivateNoStore::class, 'throttle:60,1'])->post('/contracts/sign/{personalToken}/page-exit', [ContractJoinController::class, 'pageExit'])->name('api.contracts.sign.page-exit');

// FAGG § 13a: electronic withdrawal without login. The lookup is deliberately
// indistinguishable for hit and miss (always 202); the form endpoints are
// authorised by the mailed credential (contract, signer, e-mail, expiry), never
// by a session. The mailed link lands on the SPA and the SPA forwards the
// signed query string verbatim to these endpoints.
Route::middleware('throttle:10,1')->post('/contracts/withdraw/lookup', [ContractWithdrawalController::class, 'lookup'])->name('api.withdrawal.lookup');
Route::middleware('throttle:10,1')->get('/contracts/withdraw/form.pdf', [ContractWithdrawalController::class, 'form'])->name('api.withdrawal.model-form');
Route::middleware([CachePrivateNoStore::class, 'signed:relative', 'throttle:30,1'])->get('/contracts/withdraw/{contract}', [ContractWithdrawalController::class, 'show'])->name('api.withdrawal.form.show');
Route::middleware([CachePrivateNoStore::class, 'signed:relative', 'throttle:10,1'])->post('/contracts/withdraw/{contract}', [ContractWithdrawalController::class, 'submit'])->name('api.withdrawal.form.submit');
Route::middleware("throttle:$throttleLimit,1")->post('/invites/redeem', [InviteController::class, 'redeem'])->name('api.invites.redeem');
Route::middleware("throttle:$throttleLimit,1")->post('/org-invites/redeem', [OrgInviteController::class, 'redeem'])->name('api.org-invites.redeem');

// F5: these public read/delivery routes were reachable with no rate limit at
// all (bootstrap never calls `throttleApi()`); the search/gallery reads use
// the shared `api` limiter, media delivery the looser positional budget —
// a gallery page legitimately loads many derivatives in one minute, so the
// bound has to stop scraping without breaking browsing.
Route::middleware('throttle:api')->group(function () {
    Route::get('/search', [SearchController::class, 'search'])->name('api.search');
    Route::get('/search/locations', [SearchController::class, 'locations'])->name('api.search.locations');
    Route::get('/photos/{id}/context', [SearchController::class, 'photoContext'])->name('api.photos.context');
    Route::get('/galleries/{slug}', [GalleryFrontendController::class, 'show'])->name('api.galleries.show');
});
Route::get('/media/{slug}/{filename}', [FileDeliveryController::class, 'serve'])->middleware('throttle:600,1')->name('api.media.serve')->where('filename', '.*');

$downloadThrottle = config('app.throttle_download', 60);
Route::middleware("throttle:$downloadThrottle,1")->get('/photos/{id}/download', [PhotoDownloadController::class, 'downloadSingle'])->name('api.photos.download');
Route::get('/orders/quote-decode', [QuoteController::class, 'decodeQuoteLink'])
    ->middleware('throttle:api')
    ->name('api.orders.quote-decode');
Route::middleware('throttle:'.config('app.throttle_zip_download', 3).',1')->get('/galleries/{galleryId}/download-zip', [PhotoDownloadController::class, 'downloadZip'])->name('api.galleries.download-zip');

// Logout is deliberately outside auth:api: it only revokes whatever session is
// presented and answers 200 even without a valid one (idempotent). The global
// mutation boundary still requires the CSRF token whenever a session cookie is
// sent.
Route::post('/auth/logout', [AuthController::class, 'logout'])
    ->middleware('throttle:api')
    ->name('api.auth.logout');

Route::middleware(['auth:api', 'throttle:api'])->group(function () {
    Route::get('/auth/me', [AuthController::class, 'me'])->name('api.auth.me');

    // #484: API-Tokens für das Lightroom-Plugin (nativer Client ohne Browser).
    // Verwaltung nur über den Bearer-Pfad; der Klartext erscheint einmalig in
    // der store-Antwort, die Liste enthält nie einen Token-Wert.
    Route::get('/auth/tokens', [ApiTokenController::class, 'index'])->name('api.auth.tokens.index');
    Route::post('/auth/tokens', [ApiTokenController::class, 'store'])->name('api.auth.tokens.store');
    Route::delete('/auth/tokens/{token}', [ApiTokenController::class, 'destroy'])->name('api.auth.tokens.destroy');
    Route::get('/me/models', [ModelProfileAccessController::class, 'mine'])->name('api.me.models');
    Route::put('/auth/profile', [AuthController::class, 'updateProfile'])->name('api.auth.profile');
    // R-01 (naming): Bankverbindung & Impressum — sensibel, nur authentifiziert.
    Route::get('/settings/billing-details', [SettingsController::class, 'getBillingDetails'])->name('api.settings.billing-details');
    // R-01 (naming): vollständige Lizenz- und Preisparameter — NICHT öffentlich.
    // Der anonyme Kauf-Flow liest ausschliesslich /settings/license-pricing (oben).
    // Reihenfolge: `auth:api` (anonym → 401), dann `super_admin` (falsche Rolle → 403).
    Route::get('/settings/license-terms', [SettingsController::class, 'getLicenseTerms'])
        ->middleware('super_admin')
        ->name('api.settings.license-terms');
    Route::post('/photos/{photoId}/rate', [GalleryFrontendController::class, 'rate'])->name('api.photos.rate');
    Route::post('/galleries/{id}/finish-rating', [MailController::class, 'finishRating'])->name('api.galleries.finish-rating');

    Route::get('/notifications/preferences', [NotificationController::class, 'preferences'])->name('api.notifications.preferences');
    Route::post('/galleries/{id}/opt-in', [NotificationController::class, 'toggleGalleryOptIn'])->name('api.galleries.opt-in');
    Route::post('/gallery-groups/{id}/opt-in', [NotificationController::class, 'toggleGroupOptIn'])->name('api.gallery-groups.opt-in');
    Route::put('/photos/{id}/meta', [PhotoController::class, 'updateMetadata'])->name('api.photos.meta');
    Route::get('/photos/{id}/versions', [PhotoController::class, 'getVersions'])->name('api.photos.versions');
    Route::post('/photos/{id}/revert/{versionId}', [PhotoController::class, 'revertMetadata'])->name('api.photos.revert');
    Route::post('/orders/checkout', [CheckoutController::class, 'checkout'])->name('api.orders.checkout');
    Route::get('/payment-methods', [CheckoutController::class, 'paymentMethods'])->name('api.payment-methods');
    Route::get('/orders/{id}', [OrderController::class, 'show'])->name('api.orders.show');
    Route::get('/orders/{id}/payment-status', [OrderController::class, 'paymentStatus'])->name('api.orders.payment-status');
    Route::get('/orders', [OrderController::class, 'index'])->name('api.orders.index');
    Route::get('/orders/{id}/invoice', [InvoiceDownloadController::class, 'downloadInvoice'])->name('api.orders.invoice');
    Route::middleware('throttle:'.config('app.throttle_zip_download', 3).',1')->get('/orders/{id}/download-zip', [PhotoDownloadController::class, 'downloadOrderZip'])->name('api.orders.download-zip');
    Route::delete('/photos/{id}', [PhotoController::class, 'destroy'])->name('api.photos.destroy');
    Route::get('/payouts/my-statements', [PayoutController::class, 'myStatements'])->name('api.payouts.my-statements');

    // AI Metadata Generation
    Route::get('/ai/status', [AIController::class, 'status'])->name('api.ai.status');
    Route::post('/ai/generate-metadata', [AIController::class, 'generateMetadata'])->middleware('throttle:ai-generate')->name('api.ai.generate-metadata');
    Route::post('/ai/generate-metadata-text', [AIController::class, 'generateMetadataText'])->middleware('throttle:ai-generate')->name('api.ai.generate-metadata-text');

    // Coupon validation (public, auth-required)
    // D-38: billing-relevant path, counts before it decides (SEC-20261018-12).
    Route::post('/coupons/validate', [CouponCheckoutController::class, 'validateCoupon'])->name('api.coupons.validate')->middleware(AtomicThrottleRequests::class.':coupon-validate');

    // D-139: self-service token administration stays on the browser/sanctum
    // credential. Registered before the optional-secret MCP route below, so
    // `POST /api/mcp/tokens` is never mistaken for an MCP secret.
    Route::get('/mcp/catalog', [McpAccessController::class, 'catalog'])->name('api.mcp.catalog');
    Route::get('/mcp/tokens', [McpAccessController::class, 'index'])->name('api.mcp.tokens.index');
    Route::delete('/mcp/tokens/{id}', [McpAccessController::class, 'destroy'])->name('api.mcp.tokens.destroy');
});

// D-139: issuance, update and reveal of MCP credentials are browser-session
// only. A Bearer credential may list and revoke (above), but must not mint an
// independent successor or read a secret back. Any Authorization header is
// refused, but Laravel's middleware priority runs `auth:api` before
// BrowserSessionOnly: a valid Bearer is refused by the middleware with 403,
// while a malformed or invalid Bearer is already unauthenticated (401) and
// never falls back to the browser cookie. No MCP credential is issued,
// changed or revealed in either case.
Route::middleware([BrowserSessionOnly::class, 'auth:api', 'throttle:api'])->group(function () {
    Route::post('/mcp/tokens', [McpAccessController::class, 'store'])->name('api.mcp.tokens.store');
    Route::put('/mcp/tokens/{id}', [McpAccessController::class, 'update'])->name('api.mcp.tokens.update');
    Route::post('/mcp/tokens/{id}/secret', [McpAccessController::class, 'reveal'])->name('api.mcp.tokens.secret');
});

// Wave 5: one-time signed file links for binary MCP results. The link is the
// credential; the signature covers token, tool and arguments, and every use is
// single-use and re-checked by the controller. Registered before the JSON-RPC
// route so `/api/mcp/files/...` is never mistaken for an MCP secret.
Route::get('/mcp/files/download', [McpFileTransferController::class, 'download'])
    ->middleware(['signed', 'throttle:60,1', CachePrivateNoStore::class])
    ->name('api.mcp.files.download');
Route::post('/mcp/files/upload', [McpFileTransferController::class, 'upload'])
    ->middleware(['signed', 'throttle:60,1', CachePrivateNoStore::class])
    ->name('api.mcp.files.upload');

// D-139: single POST-only JSON-RPC endpoint; deliberately outside `auth:api`
// and the management groups. `auth:mcp` resolves the opaque secret; a browser
// session cookie is never accepted as an MCP credential.
// Registered after the self-service routes so a Bearer call to `/api/mcp` and
// a secret in the path segment both reach the same controller.
Route::post('/mcp/{secret?}', [McpController::class, 'handle'])
    ->middleware([CachePrivateNoStore::class, 'auth:mcp', 'throttle:mcp', 'throttle:mcp-global'])
    ->where('secret', BearerRouteCachePolicy::mcpSecretRouteConstraint())
    ->name('api.mcp.rpc');

// #94/D-97: `ea_month_writable` sitzt auf der ganzen Management-Gruppe und
// greift selbst nur für mutierende Requests unter /api/management/ea/*; so ist
// jeder EA-Schreibpfad zentral geschützt, auch ein künftig ergänzter.
Route::middleware(['auth:api', 'management', 'ea_month_writable'])->group(function () {
    Route::get('/management/galleries', [GalleryController::class, 'indexAdmin'])->name('api.management.galleries.index');
    Route::post('/management/gallery-groups', [GalleryController::class, 'storeGroup'])->name('api.management.gallery-groups.store');
    Route::put('/management/gallery-groups/{id}', [GalleryController::class, 'updateGroup'])->name('api.management.gallery-groups.update');
    Route::delete('/management/gallery-groups/{id}', [GalleryController::class, 'deleteGroup'])->name('api.management.gallery-groups.destroy');
    Route::post('/management/galleries', [GalleryController::class, 'storeGallery'])->name('api.management.galleries.store');
    Route::post('/management/galleries/{id}/sync-access', [GalleryController::class, 'syncAccess'])->name('api.management.galleries.sync-access');
    Route::post('/management/galleries/{id}/sync-photographers', [GalleryController::class, 'syncPhotographers'])->name('api.management.galleries.sync-photographers');
    Route::post('/management/gallery-groups/{id}/sync-photographers', [GalleryController::class, 'syncGroupPhotographers'])->name('api.management.gallery-groups.sync-photographers');
    Route::put('/management/galleries/{id}', [GalleryController::class, 'updateGallery'])->name('api.management.galleries.update');
    Route::delete('/management/galleries/{id}', [GalleryController::class, 'destroyGallery'])->name('api.management.galleries.destroy');
    Route::get('/management/gallery-groups/{id}', [GalleryController::class, 'showGroup'])->name('api.management.gallery-groups.show');
    Route::get('/management/galleries/{id}/export', [GalleryController::class, 'exportRatings'])->name('api.management.galleries.export');
    Route::get('/management/galleries/{id}/rating-status', [GalleryController::class, 'ratingStatus'])->name('api.management.galleries.rating-status');

    Route::get('/management/galleries/{id}/invites', [InviteController::class, 'index'])->name('api.management.galleries.invites');
    Route::post('/management/galleries/{id}/invites', [InviteController::class, 'generate'])->name('api.management.galleries.invites.generate');
    Route::put('/management/invites/{id}', [InviteController::class, 'update'])->name('api.management.invites.update');
    Route::delete('/management/invites/{id}', [InviteController::class, 'destroy'])->name('api.management.invites.destroy');
    Route::post('/management/galleries/{id}/invites/send', [InviteController::class, 'sendEmail'])->name('api.management.galleries.invites.send');
    Route::post('/management/upload', [ImageController::class, 'upload'])->name('api.management.upload');
    Route::post('/management/galleries/{id}/send-custom-email', [MailController::class, 'sendCustom'])->name('api.management.galleries.send-custom-email');

    // Action drafts carry a pre-filled payload for a concrete business action.
    // There is deliberately no send route: a human executes the action in its
    // own domain UI, reached through the returned confirmation_url.
    Route::get('/management/action-drafts', [ActionDraftController::class, 'index'])->name('api.management.action-drafts.index');
    Route::post('/management/action-drafts', [ActionDraftController::class, 'store'])->name('api.management.action-drafts.store');
    Route::get('/management/action-drafts/{id}', [ActionDraftController::class, 'show'])->name('api.management.action-drafts.show');
    Route::put('/management/action-drafts/{id}', [ActionDraftController::class, 'update'])->name('api.management.action-drafts.update');
    Route::get('/management/action-drafts/{id}/preview', [ActionDraftController::class, 'preview'])->name('api.management.action-drafts.preview');
    Route::post('/management/action-drafts/{id}/complete', [ActionDraftController::class, 'complete'])->name('api.management.action-drafts.complete');
    Route::post('/management/action-drafts/{id}/cancel', [ActionDraftController::class, 'cancel'])->name('api.management.action-drafts.cancel');
    Route::delete('/management/action-drafts/{id}', [ActionDraftController::class, 'destroy'])->name('api.management.action-drafts.destroy');

    // #329/#330: human-only Papierkorb. Soft-deleted rows stay queryable here
    // until the separate 30-day purge job removes them physically.
    Route::get('/management/trash', [TrashController::class, 'index'])->name('api.management.trash.index');
    Route::post('/management/trash/{domain}/{id}/restore', [TrashController::class, 'restore'])->name('api.management.trash.restore');

    Route::get('/management/roles', [UserController::class, 'roles'])->name('api.management.roles');
    Route::get('/management/users', [UserController::class, 'index'])->name('api.management.users.index');
    Route::post('/management/users', [UserController::class, 'store'])->name('api.management.users.store');
    Route::put('/management/users/{id}', [UserController::class, 'update'])->name('api.management.users.update');
    Route::delete('/management/users/{id}', [UserController::class, 'destroy'])->name('api.management.users.destroy');

    Route::get('/management/settings/watermark', [SettingsController::class, 'getWatermark'])->name('api.management.settings.watermark');
    Route::get('/management/settings/watermark/svg', [SettingsController::class, 'getWatermarkSvg'])->name('api.management.settings.watermark-svg');

    Route::post('/management/settings/watermark', [SettingsController::class, 'updateWatermark'])->name('api.management.settings.watermark.update');
    Route::put('/management/settings/license-terms', [SettingsController::class, 'updateLicenseTerms'])->name('api.management.settings.license-terms');
    // Volume-Presets lesen ist für alle Management-Rollen (Gallery-Zuordnung); Schreiben nur Super-Admin (unten).
    Route::get('/management/settings/volume-presets', [VolumePresetController::class, 'index'])->name('api.management.settings.volume-presets.index');

    // EAR (Portal #22–#30): Referenzdaten, Buchungen, Anlagen, Übersicht.
    // Alle Antworten sind brand-scoped; Geld ist ganzzahlige Cent.
    Route::get('/management/ea/ausfuellhilfe', [EaAusfuellhilfeController::class, 'show'])->name('api.management.ea.ausfuellhilfe');
    Route::get('/management/ea/reference', [EaReferenceController::class, 'show'])->name('api.management.ea.reference');
    Route::get('/management/ea/help-texts', [EaReferenceController::class, 'helpTexts'])->name('api.management.ea.help-texts');
    Route::get('/management/ea/settings', [EaSettingsController::class, 'show'])->name('api.management.ea.settings');
    Route::put('/management/ea/settings', [EaSettingsController::class, 'update'])->name('api.management.ea.settings.update')->middleware('super_admin');
    Route::put('/management/ea/settings/payment-opening-balances', [EaAnalyticsController::class, 'updatePaymentOpeningBalances'])->name('api.management.ea.settings.payment-opening-balances.update')->middleware('super_admin');
    Route::get('/management/ea/summary', [EaSummaryController::class, 'show'])->name('api.management.ea.summary');
    Route::get('/management/ea/kinds', [EaKindController::class, 'index'])->name('api.management.ea.kinds.index');
    Route::put('/management/ea/kinds', [EaKindController::class, 'update'])->name('api.management.ea.kinds.update')->middleware('super_admin');
    Route::get('/management/ea/invoice-preparations/next-number', [EaInvoicePreparationController::class, 'nextNumber'])->name('api.management.ea.invoice-preparations.next-number');
    Route::get('/management/ea/invoice-preparations', [EaInvoicePreparationController::class, 'index'])->name('api.management.ea.invoice-preparations.index');
    Route::post('/management/ea/invoice-preparations', [EaInvoicePreparationController::class, 'store'])->name('api.management.ea.invoice-preparations.store');
    Route::put('/management/ea/invoice-preparations/{id}/mark-paid', [EaInvoicePreparationController::class, 'markPaid'])->name('api.management.ea.invoice-preparations.mark-paid');
    Route::delete('/management/ea/invoice-preparations/{id}', [EaInvoicePreparationController::class, 'destroy'])->name('api.management.ea.invoice-preparations.destroy');
    Route::get('/management/ea/entries', [EaEntryController::class, 'index'])->name('api.management.ea.entries.index');
    Route::post('/management/ea/entries', [EaEntryController::class, 'store'])->name('api.management.ea.entries.store');
    Route::post('/management/ea/entries/import', [EaEntryController::class, 'import'])->name('api.management.ea.entries.import');
    Route::post('/management/ea/entries/invoice-corrections', [EaInvoiceCorrectionController::class, 'store'])->name('api.management.ea.entries.invoice-corrections');
    // D-115: ein Vorgang bucht Einnahme und Ausgabe gemeinsam; die Monatssperre
    // (D-97) greift über `year`/`month` für beide Zeilen.
    Route::post('/management/ea/leistungstausch', [EaLeistungstauschController::class, 'store'])->name('api.management.ea.leistungstausch.store');
    Route::post('/management/ea/interne-ausgaben', [EaInterneAusgabeController::class, 'store'])->name('api.management.ea.interne_ausgaben.store');

    // #384: Abschlussvorbereitung als eigener POST; PDF-GETs bleiben lesend.
    Route::post('/management/ea/closing-preparation', [EaClosingPreparationController::class, 'store'])->name('api.management.ea.closing-preparation.store');
    Route::put('/management/ea/entries/{id}', [EaEntryController::class, 'update'])->name('api.management.ea.entries.update');
    Route::delete('/management/ea/entries/{id}', [EaEntryController::class, 'destroy'])->name('api.management.ea.entries.destroy');
    Route::get('/management/ea/asset-groups', [EaAssetGroupController::class, 'index'])->name('api.management.ea.asset-groups.index');
    Route::post('/management/ea/asset-groups', [EaAssetGroupController::class, 'store'])->name('api.management.ea.asset-groups.store');
    Route::put('/management/ea/asset-groups/{id}', [EaAssetGroupController::class, 'update'])->name('api.management.ea.asset-groups.update');
    Route::post('/management/ea/asset-groups/{id}/assets', [EaAssetGroupController::class, 'assign'])->name('api.management.ea.asset-groups.assign');
    Route::delete('/management/ea/asset-groups/{id}/assets/{assetId}', [EaAssetGroupController::class, 'unassign'])->name('api.management.ea.asset-groups.unassign');
    Route::delete('/management/ea/asset-groups/{id}', [EaAssetGroupController::class, 'destroy'])->name('api.management.ea.asset-groups.destroy');
    Route::get('/management/ea/assets', [EaAssetController::class, 'index'])->name('api.management.ea.assets.index');
    Route::get('/management/ea/assets/compare', [EaAssetController::class, 'compare'])->name('api.management.ea.assets.compare');
    // #113: read-only Vorschau je Anlagegut; schreibt weder Buchung noch Audit.
    Route::post('/management/ea/assets/share-simulation', [EaAssetShareSimulationController::class, 'store'])->name('api.management.ea.assets.share-simulation');
    Route::post('/management/ea/vat/calc', [EaVatController::class, 'calculate'])->name('api.management.ea.vat.calc');
    Route::post('/management/ea/travel/calc', [EaTravelController::class, 'calculate'])->name('api.management.ea.travel.calc');
    Route::get('/management/ea/travel', [EaTravelController::class, 'index'])->name('api.management.ea.travel.index');
    Route::post('/management/ea/travel', [EaTravelController::class, 'store'])->name('api.management.ea.travel.store');
    Route::delete('/management/ea/travel/{id}', [EaTravelController::class, 'destroy'])->name('api.management.ea.travel.destroy');
    // #305: ausdrückliches Setzen/Ersetzen/Entfernen der Belegdatei einer Reise.
    Route::put('/management/ea/travel/{id}/document', [EaTravelController::class, 'updateDocument'])->name('api.management.ea.travel.document.update');
    Route::post('/management/ea/est/calc', [EaIncomeTaxController::class, 'calculate'])->name('api.management.ea.est.calc');
    Route::post('/management/ea/assets', [EaAssetController::class, 'store'])->name('api.management.ea.assets.store');
    Route::put('/management/ea/assets/{id}', [EaAssetController::class, 'update'])->name('api.management.ea.assets.update');
    Route::post('/management/ea/assets/carry-over', [EaAssetController::class, 'carryOver'])->name('api.management.ea.assets.carry-over');
    Route::get('/management/ea/assets/{id}/plan', [EaAssetController::class, 'plan'])->name('api.management.ea.assets.plan');
    Route::post('/management/ea/assets/{id}/switch-to-linear', [EaAssetController::class, 'switchToLinear'])->name('api.management.ea.assets.switch');
    // D-131/#289: ausdrücklicher Verzeichniswechsel mit Verzeichniswechsel-Beleg.
    Route::post('/management/ea/assets/{id}/switch-directory', [EaAssetController::class, 'switchDirectory'])->name('api.management.ea.assets.switch-directory');
    Route::post('/management/ea/assets/{id}/book-depreciation', [EaAssetController::class, 'bookDepreciation'])->name('api.management.ea.assets.book-depreciation');
    // #348: Ausscheidung mit Stichtag und Rücknahme im offenen Jahr. POST, weil
    // beide Endpunkte einen fachlichen Vorgang auslösen (Zeilen/Buchungen
    // entstehen bzw. werden zurückgenommen), nicht nur Felder ersetzen.
    Route::post('/management/ea/assets/{id}/dispose', [EaAssetController::class, 'dispose'])->name('api.management.ea.assets.dispose');
    Route::post('/management/ea/assets/{id}/dispose/undo', [EaAssetController::class, 'undoDisposal'])->name('api.management.ea.assets.dispose.undo');
    Route::post('/management/ea/assets/{id}/documents', [EaAssetController::class, 'attachDocument'])->name('api.management.ea.assets.documents.attach');
    Route::delete('/management/ea/assets/{id}/documents/{documentId}', [EaAssetController::class, 'detachDocument'])->name('api.management.ea.assets.documents.detach');
    Route::delete('/management/ea/assets/{id}', [EaAssetController::class, 'destroy'])->name('api.management.ea.assets.destroy');
    // EAR · Buchhaltungsansicht: Jahre, Monat/Abschluss, Belege, Stunden,
    // Wareneingang, Signaturen und Auswertungen. Alle brand-scoped.
    Route::get('/management/ea/years', [EaYearsController::class, 'index'])->name('api.management.ea.years');
    Route::get('/management/ea/month', [EaMonthController::class, 'show'])->name('api.management.ea.month.show');
    Route::post('/management/ea/month/close', [EaMonthController::class, 'close'])->name('api.management.ea.month.close');
    Route::post('/management/ea/months', [EaMonthController::class, 'store'])->name('api.management.ea.months.store');
    Route::post('/management/ea/months/year', [EaMonthController::class, 'createYear'])->name('api.management.ea.months.year');
    Route::post('/management/ea/month/create', [EaMonthController::class, 'store'])->name('api.management.ea.month.store');
    Route::post('/management/ea/month/create-year', [EaMonthController::class, 'createYear'])->name('api.management.ea.month.create-year');
    Route::get('/management/ea/documents', [EaDocumentController::class, 'index'])->name('api.management.ea.documents.index');
    Route::post('/management/ea/documents', [EaDocumentController::class, 'store'])->name('api.management.ea.documents.store');
    // D-132: Dokumente einstufen und signierte Rechnungsmarker übernehmen.
    // Die Entscheidung kommt immer vom Server; der Client liefert nur die Datei.
    Route::post('/management/ea/documents/intake/classify', [EaDocumentIntakeController::class, 'classify'])->name('api.management.ea.documents.intake.classify');
    Route::post('/management/ea/documents/intake/manual-invoice', [EaDocumentIntakeController::class, 'takeover'])->name('api.management.ea.documents.intake.manual-invoice');
    // Portal #183: Beleg anlegen und im selben Request prüfen.
    Route::post('/management/ea/documents/ocr', [EaDocumentController::class, 'storeWithOcr'])->name('api.management.ea.documents.store-ocr');
    Route::post('/management/ea/documents/{id}/ocr', [EaDocumentController::class, 'ocr'])->name('api.management.ea.documents.ocr');
    // Portal #59/D-90: 1 Beleg → N Positionen und N Belege → 1 Gruppe.
    // Die statische Positions-Route steht vor den dynamischen `{id}`-Routen.
    Route::delete('/management/ea/documents/positions/{positionId}', [EaDocumentPositionController::class, 'destroy'])->name('api.management.ea.documents.positions.destroy');
    Route::get('/management/ea/documents/{id}/positions', [EaDocumentPositionController::class, 'index'])->name('api.management.ea.documents.positions.index');
    Route::post('/management/ea/documents/{id}/positions', [EaDocumentPositionController::class, 'store'])->name('api.management.ea.documents.positions.store');
    Route::put('/management/ea/documents/{id}/group', [EaDocumentPositionController::class, 'assignGroup'])->name('api.management.ea.documents.group');
    // #397 (n→n): mehrere Belege atomar einer (bestehenden oder neuen) Gruppe zuordnen.
    Route::put('/management/ea/documents/group', [EaDocumentPositionController::class, 'assignDocumentsGroup'])->name('api.management.ea.documents.group-batch');
    // Berichtigungs-PDFs: unsigned erzeugen, extern signieren, mit Inhaltsbindung
    // wieder einliefern. Content-Identity, keine QES (kein CMS/PAdES, kein pdfsig).
    Route::post('/management/ea/documents/corrections', [EaDocumentController::class, 'createCorrection'])->name('api.management.ea.documents.corrections');
    // #311: der Standard-Monatsbericht wird ohne Marker extern signiert und direkt
    // gegen den aktuellen Berichtsinhalt geprüft. Die Literal-Route steht vor
    // `/{id}/signed`, damit `monthly-signed` nicht als ID gelesen wird.
    Route::post('/management/ea/documents/monthly-signed', [EaDocumentController::class, 'storeSignedMonthly'])->name('api.management.ea.documents.monthly-signed');
    Route::post('/management/ea/documents/{id}/signed', [EaDocumentController::class, 'storeSigned'])->name('api.management.ea.documents.signed');
    Route::get('/management/ea/documents/{id}/signed/download', [EaDocumentController::class, 'downloadSigned'])->name('api.management.ea.documents.signed.download');
    Route::get('/management/ea/documents/{id}/download', [EaDocumentController::class, 'download'])->name('api.management.ea.documents.download');
    // #104: derselbe entschlüsselte Lesepfad wie der Download, aber inline.
    Route::get('/management/ea/documents/{id}/preview', [EaDocumentController::class, 'preview'])->name('api.management.ea.documents.preview');
    Route::delete('/management/ea/documents/{id}', [EaDocumentController::class, 'destroy'])->name('api.management.ea.documents.destroy');
    Route::get('/management/ea/hours', [EaHourController::class, 'index'])->name('api.management.ea.hours.index');
    Route::post('/management/ea/hours', [EaHourController::class, 'store'])->name('api.management.ea.hours.store');
    Route::get('/management/ea/warehouse', [EaWarehouseController::class, 'index'])->name('api.management.ea.warehouse.index');
    Route::post('/management/ea/warehouse', [EaWarehouseController::class, 'store'])->name('api.management.ea.warehouse.store');
    Route::get('/management/ea/signatures', [EaSignatureController::class, 'index'])->name('api.management.ea.signatures.index');
    Route::post('/management/ea/signatures', [EaSignatureController::class, 'store'])->name('api.management.ea.signatures.store');
    // Nachsignieren aller vollständigen, noch unsignierten Monate bis zum
    // aktuellen Monat in einem Vorgang; unvollständige Monate werden benannt,
    // nicht abgebrochen.
    Route::get('/management/ea/signatures/sign-all', [EaSignatureController::class, 'signAllPreview'])->name('api.management.ea.signatures.sign-all-preview');
    Route::post('/management/ea/signatures/sign-all', [EaSignatureController::class, 'signAll'])->name('api.management.ea.signatures.sign-all');
    Route::get('/management/ea/analytics', [EaAnalyticsController::class, 'index'])->name('api.management.ea.analytics');
    Route::get('/management/ea/analytics/by-income-type', [EaAnalyticsController::class, 'byIncomeType'])->name('api.management.ea.analytics.income-types');
    Route::get('/management/ea/analytics/by-expense-type', [EaAnalyticsController::class, 'byExpenseType'])->name('api.management.ea.analytics.expense-types');
    Route::get('/management/ea/analytics/by-project', [EaAnalyticsController::class, 'byProject'])->name('api.management.ea.analytics.by-project');
    Route::get('/management/ea/payment-reconciliation', [EaAnalyticsController::class, 'paymentReconciliation'])->name('api.management.ea.payment-reconciliation');
    Route::get('/management/ea/pdf/ausfuellhilfe', [EaPdfController::class, 'ausfuellhilfe'])->name('api.management.ea.pdf.ausfuellhilfe');
    Route::get('/management/ea/pdf/month', [EaPdfController::class, 'monthly'])->name('api.management.ea.pdf.month');
    Route::get('/management/ea/pdf/annual', [EaPdfController::class, 'annual'])->name('api.management.ea.pdf.annual');
    // D-131: eigene Endpunkte je Belegart — `nutzungseinlage_beleg` (Art A) und
    // `interne-ausgabe` (Art B) teilen den Download-Namen, aber nicht den Pfad.
    Route::get('/management/ea/pdf/nutzungseinlage_beleg', [EaPdfController::class, 'nutzungseinlageBeleg'])->name('api.management.ea.pdf.nutzungseinlage_beleg');
    Route::get('/management/ea/pdf/interne-ausgabe', [EaPdfController::class, 'interneAusgabe'])->name('api.management.ea.pdf.interne_ausgabe');
    Route::get('/management/ea/pdf/assets', [EaPdfController::class, 'assets'])->name('api.management.ea.pdf.assets');
    // Issue #317: brand-scoped Export-Pakete mit derselben Middleware wie die
    // übrigen /management/ea-Routen: signierte Fassung oder ZIP mit allen Belegen.
    Route::get('/management/ea/export/month', [EaExportController::class, 'month'])->name('api.management.ea.export.month');
    Route::get('/management/ea/export/year', [EaExportController::class, 'year'])->name('api.management.ea.export.year');
    // R-01: Billing-/Impressum-Konfiguration ist ein Super-Admin-Anliegen (s. isImpressumMissing-
    // Gate im Frontend) → zusätzlich super_admin-gesichert. Lesen (GET /settings/billing-details)
    // bleibt auth:api, da Klienten die Bankdaten für "Kauf auf Rechnung" brauchen.
    Route::put('/management/settings/billing-details', [SettingsController::class, 'updateBillingDetails'])->name('api.management.settings.billing-details')->middleware('super_admin');

    // F3 (Step 2): brand settings overlay — read for all management roles,
    // write (partial, super_admin only).
    Route::get('/management/brand-settings', [SettingsController::class, 'getBrandSettings'])->name('api.management.brand-settings.index');
    Route::put('/management/brand-settings/{brand}', [SettingsController::class, 'updateBrandSettings'])->name('api.management.brand-settings.update')->middleware('super_admin');

    // Issue #345: admins and super admins invalidate a signer's identity
    // document on their own brand; the controller repeats the role check and
    // applies the same brand-isolation guard as the other contract routes.
    Route::post('/management/contracts/{contract}/signers/{signer}/identity/invalidate', [ContractIdentityInvalidationController::class, 'invalidate'])
        ->middleware(CachePrivateNoStore::class)
        ->name('api.management.contracts.signers.identity.invalidate');

    // FAGG withdrawal requests: effective on receipt; these endpoints only
    // record internal processing (status, refund in cents, resend receipt).
    // Like the contract management routes, the UI and the server authorize
    // super admins only.
    Route::middleware('super_admin')->group(function () {
        Route::get('/management/contract-withdrawals', [ContractWithdrawalManagementController::class, 'index'])->name('api.management.withdrawals.index');
        Route::get('/management/contract-withdrawals/{id}', [ContractWithdrawalManagementController::class, 'show'])->name('api.management.withdrawals.show');
        Route::patch('/management/contract-withdrawals/{id}', [ContractWithdrawalManagementController::class, 'update'])->name('api.management.withdrawals.update');
        Route::post('/management/contract-withdrawals/{id}/refund', [ContractWithdrawalManagementController::class, 'refund'])->name('api.management.withdrawals.refund');
        Route::post('/management/contract-withdrawals/{id}/resend-confirmation', [ContractWithdrawalManagementController::class, 'resendConfirmation'])->name('api.management.withdrawals.resend-confirmation');
    });

    Route::middleware(['super_admin'])->group(function () {
        Route::post('/management/settings/license-use-cases', [LicenseCatalogController::class, 'storeUseCase'])->name('api.management.settings.license-use-cases.store');
        Route::put('/management/settings/license-use-cases/{id}', [LicenseCatalogController::class, 'updateUseCase'])->name('api.management.settings.license-use-cases.update');
        Route::delete('/management/settings/license-use-cases/{id}', [LicenseCatalogController::class, 'destroyUseCase'])->name('api.management.settings.license-use-cases.destroy');
        Route::post('/management/settings/license-modifiers', [LicenseCatalogController::class, 'storeModifier'])->name('api.management.settings.license-modifiers.store');
        Route::put('/management/settings/license-modifiers/{id}', [LicenseCatalogController::class, 'updateModifier'])->name('api.management.settings.license-modifiers.update');
        Route::delete('/management/settings/license-modifiers/{id}', [LicenseCatalogController::class, 'destroyModifier'])->name('api.management.settings.license-modifiers.destroy');

        Route::post('/management/settings/volume-presets', [VolumePresetController::class, 'store'])->name('api.management.settings.volume-presets.store');
        Route::put('/management/settings/volume-presets/{id}', [VolumePresetController::class, 'update'])->name('api.management.settings.volume-presets.update');
        Route::delete('/management/settings/volume-presets/{id}', [VolumePresetController::class, 'destroy'])->name('api.management.settings.volume-presets.destroy');
        Route::post('/management/settings/volume-presets/{id}/default', [VolumePresetController::class, 'setDefault'])->name('api.management.settings.volume-presets.default');

        Route::get('/management/payouts', [PayoutController::class, 'adminIndex'])->name('api.management.payouts');
        Route::post('/management/payouts/calculate', [PayoutController::class, 'calculate'])->name('api.management.payouts.calculate');
        Route::post('/management/payouts/{id}/approve', [PayoutController::class, 'approveStatement'])->name('api.management.payouts.approve');
        Route::post('/management/payouts/{id}/pay', [PayoutController::class, 'markAsPaid'])->name('api.management.payouts.pay');

        Route::get('/management/contracts', [ContractController::class, 'index'])
            ->middleware(CachePrivateNoStore::class)
            ->name('api.management.contracts.index');
        Route::post('/management/contracts', [ContractController::class, 'store'])
            ->middleware(CachePrivateNoStore::class)
            ->name('api.management.contracts.store');
        Route::get('/management/contracts/{id}', [ContractController::class, 'show'])
            ->middleware(CachePrivateNoStore::class)
            ->name('api.management.contracts.show');
        Route::put('/management/contracts/{id}', [ContractController::class, 'update'])
            ->middleware(CachePrivateNoStore::class)
            ->name('api.management.contracts.update');
        Route::post('/management/contracts/{id}/open', [ContractController::class, 'open'])
            ->middleware(CachePrivateNoStore::class)
            ->name('api.management.contracts.open');
        // #531: reopen a prematurely closed contract into the draft state.
        Route::post('/management/contracts/{id}/reopen', [ContractController::class, 'reopen'])
            ->middleware(CachePrivateNoStore::class)
            ->name('api.management.contracts.reopen');
        Route::post('/management/contracts/{id}/signers', [ContractSignerController::class, 'store'])
            ->middleware(CachePrivateNoStore::class)
            ->name('api.management.contracts.signers.store');
        Route::post('/management/contracts/{id}/signers/self', [ContractSignerController::class, 'storeSelf'])
            ->middleware(CachePrivateNoStore::class)
            ->name('api.management.contracts.signers.self');
        Route::post('/management/contracts/{id}/signers/{signer_id}/link', [ContractSignerController::class, 'link'])
            ->middleware(CachePrivateNoStore::class)
            ->name('api.management.contracts.signers.link');
        // #531: resend the invitation e-mail to an unsigned e-mail party.
        Route::post('/management/contracts/{id}/signers/{signer_id}/resend', [ContractSignerController::class, 'resend'])->name('api.management.contracts.signers.resend');
        // Issue #522: staff save a verified signer identity document on a CRM
        // customer (find-or-create by normalized e-mail) for later reuse.
        Route::post('/management/contracts/{contract}/signers/{signer}/customer', [ContractSignerCustomerController::class, 'save'])
            ->middleware(CachePrivateNoStore::class)
            ->name('api.management.contracts.signers.customer.save');
        Route::post('/management/contracts/{id}/draft/append', [ContractDraftController::class, 'append'])
            ->middleware(CachePrivateNoStore::class)
            ->name('api.management.contracts.draft.append');
        Route::post('/management/contracts/{id}/draft/patch', [ContractDraftController::class, 'patch'])
            ->middleware(CachePrivateNoStore::class)
            ->name('api.management.contracts.draft.patch');
        Route::post('/management/contracts/{id}/close', [ContractController::class, 'close'])
            ->middleware(CachePrivateNoStore::class)
            ->name('api.management.contracts.close');
        Route::get('/management/contracts/{id}/instances', [ContractController::class, 'instances'])
            ->middleware(CachePrivateNoStore::class)
            ->name('api.management.contracts.instances');
        Route::get('/management/contracts/{id}/download', [ContractDownloadController::class, 'downloadContract'])
            ->middleware(CachePrivateNoStore::class)
            ->name('api.management.contracts.download');
        // Issue #517: read-only preview of the signer page, no token and no
        // writes. Same super_admin/brand-scoped group as the other routes.
        Route::get('/management/contracts/{id}/preview', [ContractPreviewController::class, 'preview'])
            ->middleware(CachePrivateNoStore::class)
            ->name('api.management.contracts.preview');
        // Side-effect-free inline PDF preview of the archive variant (draft/active/closed).
        Route::get('/management/contracts/{id}/preview-pdf', [ContractDownloadController::class, 'previewContractPdf'])
            ->middleware(CachePrivateNoStore::class)
            ->name('api.management.contracts.preview-pdf');

        // Super-Admin SMTP-Verbindungstest: sendet eine Test-Mail an die eigene Adresse.
        Route::post('/management/settings/test-email', [MailController::class, 'sendTest'])->name('api.management.settings.test-email');

        // Super-Admin Mollie-Selbsttest: prüft Schlüssel-Modus, Webhook-URL,
        // Methodenliste, eine authentifizierte Kontoabfrage und die
        // serverseitige Zahlungsbereitschaft (fünf stabile Befunde).
        Route::post('/management/settings/mollie-check', [MolliePaymentCheckController::class, 'check'])->name('api.management.settings.mollie-check');

        // D-139: super-admin usage evaluation of MCP tool calls. Inside the
        // management + super_admin groups; no raw secrets and no per-row IPs.
        Route::get('/management/mcp/usage', [McpAccessController::class, 'usage'])->name('api.management.mcp.usage');
    });

    Route::get('/management/settings/system', [SettingsController::class, 'getSystemInfo'])->name('api.management.settings.system');

    Route::get('/management/ftp/status', [FtpController::class, 'status'])->name('api.management.ftp.status');
    Route::get('/management/ftp/certificate', [FtpsCertificateController::class, 'download'])->name('api.management.ftp.certificate');
    Route::post('/management/ftp/target', [FtpController::class, 'setTarget'])->name('api.management.ftp.target');
    Route::post('/management/ftp/process', [FtpController::class, 'process'])->name('api.management.ftp.process');
    // P1-M33: Passwort-Reset — der einzige Recovery-Weg (SFTPGo kennt das alte
    // Passwort nicht wiederherstellbar). Eigener Controller, damit der
    // Import-Pfad in FtpController unangetastet bleibt (§7.8). `api/management/ftp*`
    // ist für Fotografen in der ManagementMiddleware bereits freigegeben.
    Route::post('/management/ftp/reset-password', [FtpCredentialController::class, 'resetPassword'])->name('api.management.ftp.reset-password');
    // D-51: Passwort-Änderung durch den Fotografen selbst. Anders als der Reset
    // verlangt sie den Nachweis des aktuellen Passworts (Prüfung gegen SFTPGo),
    // weil sie ein bestehendes Passwort ersetzt statt eines verlorenen zu
    // ersetzen. Gleiche Quota, gleicher Audit-Trail, gleiche Show-once-Semantik.
    Route::post('/management/ftp/change-password', [FtpCredentialController::class, 'changePassword'])->name('api.management.ftp.change-password');

    Route::get('/management/orgs', [OrgController::class, 'index'])->name('api.management.orgs.index');
    Route::post('/management/orgs', [OrgController::class, 'store'])->name('api.management.orgs.store');
    Route::get('/management/orgs/{id}', [OrgController::class, 'show'])->name('api.management.orgs.show');
    Route::post('/management/orgs/{id}/invites', [OrgInviteController::class, 'invite'])->name('api.management.orgs.invites');
    Route::put('/management/orgs/{id}', [OrgController::class, 'update'])->name('api.management.orgs.update');
    Route::delete('/management/orgs/{id}', [OrgController::class, 'destroy'])->name('api.management.orgs.destroy');
    Route::post('/management/orgs/{id}/collective-invoice', [OrgController::class, 'generateCollectiveInvoice'])->name('api.management.orgs.collective-invoice');
    Route::put('/management/orgs/{id}/users', [OrgController::class, 'syncUsers'])->name('api.management.orgs.sync-users');
    Route::put('/management/orgs/{id}/groups', [OrgController::class, 'syncGroups'])->name('api.management.orgs.sync-groups');

    // Model-Registrierung: Einladungen + Model-Suche (Admin-Gate im Controller).
    Route::get('/management/model-invites', [ModelInviteController::class, 'index'])->name('api.management.model-invites.index');
    Route::post('/management/model-invites', [ModelInviteController::class, 'store'])->name('api.management.model-invites.store');
    Route::delete('/management/model-invites/{id}', [ModelInviteController::class, 'destroy'])->name('api.management.model-invites.destroy');
    Route::get('/management/models', [ModelManagementController::class, 'index'])->name('api.management.models.index');
    Route::get('/management/models/{id}/age-proof', [ModelManagementController::class, 'ageProof'])->name('api.management.models.age-proof');
    Route::get('/management/models/{id}/contact-sheet', [ModelManagementController::class, 'contactSheet'])->name('api.management.models.contact-sheet');
    // Phase 3/4: die beiden neuen Export-Routen sind die teuersten
    // Management-Endpunkte (bis zu 25 Profile, bis zu 32 MiB eingebettete
    // Bytes je Dokument) — sie werden deshalb mit demselben `throttle:api`-
    // Limiter gedrosselt, den auch der öffentliche Auslieferungs-Endpunkt
    // nutzt. Die Bestandsroute des Einzelbogens (Phase 1/2) bleibt unberührt.
    Route::post('/management/models/contact-sheet', [ModelManagementController::class, 'contactSheetBulk'])
        ->middleware('throttle:api')
        ->name('api.management.models.contact-sheet.bulk');
    // Phase 4: signierter Extern-Link (immer die externe Variante).
    Route::post('/management/models/contact-sheet/share', [ModelManagementController::class, 'contactSheetShare'])
        ->middleware('throttle:api')
        ->name('api.management.models.contact-sheet.share');
    Route::get('/management/models/{id}/photos/{photoId}', [ModelManagementController::class, 'photo'])->name('api.management.models.photos.download');
    Route::delete('/management/models/{id}/photos/{photoId}', [ModelManagementController::class, 'destroyPhoto'])->name('api.management.models.photos.destroy');
    Route::post('/management/models/{id}/photos/{photoId}/primary', [ModelManagementController::class, 'setPrimaryPhoto'])->name('api.management.models.photos.primary');
    Route::post('/management/models/{customer}/access-link', [ModelManagementController::class, 'accessLink'])->name('api.management.models.access-link.store');
    Route::delete('/management/models/{customer}/access-link', [ModelManagementController::class, 'revokeAccessLink'])->name('api.management.models.access-link.destroy');

    Route::get('/management/orders', [OrderController::class, 'indexAdmin'])->name('api.management.orders.index');
    Route::put('/management/orders/{id}/status', [OrderController::class, 'updateStatus'])->name('api.management.orders.status');
    Route::put('/management/orders/{id}/workflow-project', [OrderController::class, 'updateWorkflowProject'])->name('api.management.orders.workflow-project');
    Route::post('/management/orders/quote-link', [QuoteController::class, 'generateQuoteLink'])->name('api.management.orders.quote-link');
    Route::post('/management/orders/{id}/send-quote', [QuoteController::class, 'sendQuote'])->name('api.management.orders.send-quote');
    Route::post('/management/invoices/manual', [InvoiceController::class, 'generateManualInvoice'])->name('api.management.invoices.manual');
    Route::post('/management/invoices/manual/preview', [InvoiceController::class, 'previewManualInvoice'])->name('api.management.invoices.manual.preview');
    Route::post('/management/invoices/extract-offer', [QuoteController::class, 'extractOffer'])->name('api.management.invoices.extract-offer');
    Route::middleware(['super_admin'])->group(function () {
        Route::get('/management/products', [ProductController::class, 'index'])->name('api.management.products.index');
        Route::post('/management/products', [ProductController::class, 'store'])->name('api.management.products.store');
        Route::put('/management/products/{id}', [ProductController::class, 'update'])->name('api.management.products.update');
        Route::delete('/management/products/{id}', [ProductController::class, 'destroy'])->name('api.management.products.destroy');
        Route::get('/management/customers', [CustomerController::class, 'index'])->name('api.management.customers.index');
        Route::post('/management/customers', [CustomerController::class, 'store'])->name('api.management.customers.store');
        Route::put('/management/customers/{id}', [CustomerController::class, 'update'])->name('api.management.customers.update');
        Route::delete('/management/customers/{id}', [CustomerController::class, 'destroy'])->name('api.management.customers.destroy');
        Route::post('/management/customers/{id}/identity-document', [CustomerController::class, 'uploadIdentityDocument'])->name('api.management.customers.identity-document.store');
        Route::get('/management/customers/{id}/identity-document', [CustomerController::class, 'downloadIdentityDocument'])->name('api.management.customers.identity-document.show');

        // DSGVO-Löschung eines Model-Profils (restlos, inkl. Storage-Dateien).
        Route::delete('/management/models/{customer}', [ModelManagementController::class, 'destroyModel'])->name('api.management.models.destroy');

        Route::get('/management/text-snippets', [TextSnippetController::class, 'index'])->name('api.management.text-snippets.index');
        Route::get('/management/text-snippets/{id}', [TextSnippetController::class, 'show'])->name('api.management.text-snippets.show');
        Route::post('/management/text-snippets', [TextSnippetController::class, 'store'])->name('api.management.text-snippets.store');
        Route::put('/management/text-snippets/{id}', [TextSnippetController::class, 'update'])->name('api.management.text-snippets.update');
        Route::delete('/management/text-snippets/{id}', [TextSnippetController::class, 'destroy'])->name('api.management.text-snippets.destroy');
    });

    // SRP-01: Coupon management (super_admin, admin, photographer)
    Route::get('/management/coupons', [CouponAdminController::class, 'index'])->name('api.management.coupons.index');
    Route::post('/management/coupons', [CouponAdminController::class, 'store'])->name('api.management.coupons.store');
    Route::put('/management/coupons/{id}', [CouponAdminController::class, 'update'])->name('api.management.coupons.update');
    Route::delete('/management/coupons/{id}', [CouponAdminController::class, 'destroy'])->name('api.management.coupons.destroy');

    // SRP-01: Gallery/Group coupon endpoints
    Route::get('/management/galleries/{id}/coupons', [CouponAdminController::class, 'galleryCoupons'])->name('api.management.galleries.coupons');
    Route::post('/management/galleries/{id}/coupons', [CouponAdminController::class, 'storeGalleryCoupon'])->name('api.management.galleries.coupons.store');
    Route::get('/management/gallery-groups/{id}/coupons', [CouponAdminController::class, 'groupCoupons'])->name('api.management.gallery-groups.coupons');
    Route::post('/management/gallery-groups/{id}/coupons', [CouponAdminController::class, 'storeGroupCoupon'])->name('api.management.gallery-groups.coupons.store');

    Route::get('/management/stats', [StatsController::class, 'index'])->name('api.management.stats');
    Route::get('/management/logs', [StatsController::class, 'logs'])->name('api.management.logs');

    // Unified workflow boards. The old paths stay available as aliases for one
    // version, with their original route names unchanged.
    Route::get('/management/workflow/projects', [WorkflowProjectBoardController::class, 'index'])->name('api.management.workflow.projects.index');
    Route::post('/management/workflow/projects', [WorkflowProjectBoardController::class, 'store'])->name('api.management.workflow.projects.store');
    Route::put('/management/workflow/projects/{id}', [WorkflowProjectBoardController::class, 'update'])->name('api.management.workflow.projects.update');
    Route::patch('/management/workflow/projects/{id}/move', [WorkflowProjectBoardController::class, 'move'])->name('api.management.workflow.projects.move');
    Route::post('/management/workflow/projects/{id}/handoff', [WorkflowProjectBoardController::class, 'handoff'])->name('api.management.workflow.projects.handoff');
    Route::delete('/management/workflow/projects/{id}', [WorkflowProjectBoardController::class, 'destroy'])->name('api.management.workflow.projects.destroy');

    Route::get('/management/workflow/photo-jobs', [WorkflowPhotoJobBoardController::class, 'index'])->name('api.management.workflow.photo-jobs.index');
    Route::post('/management/workflow/photo-jobs', [WorkflowPhotoJobBoardController::class, 'store'])->name('api.management.workflow.photo-jobs.store');
    Route::put('/management/workflow/photo-jobs/{id}', [WorkflowPhotoJobBoardController::class, 'update'])->name('api.management.workflow.photo-jobs.update');
    Route::patch('/management/workflow/photo-jobs/{id}/move', [WorkflowPhotoJobBoardController::class, 'move'])->name('api.management.workflow.photo-jobs.move');
    Route::post('/management/workflow/photo-jobs/{id}/handoff', [WorkflowPhotoJobBoardController::class, 'handoff'])->name('api.management.workflow.photo-jobs.handoff');
    Route::delete('/management/workflow/photo-jobs/{id}', [WorkflowPhotoJobBoardController::class, 'destroy'])->name('api.management.workflow.photo-jobs.destroy');

    Route::get('/management/projects', [WorkflowProjectBoardController::class, 'index'])->name('api.management.projects.index');
    Route::post('/management/projects', [WorkflowProjectBoardController::class, 'store'])->name('api.management.projects.store');
    Route::put('/management/projects/{id}', [WorkflowProjectBoardController::class, 'update'])->name('api.management.projects.update');
    Route::patch('/management/projects/{id}/move', [WorkflowProjectBoardController::class, 'move'])->name('api.management.projects.move');
    Route::post('/management/projects/{id}/handoff', [WorkflowProjectBoardController::class, 'handoff'])->name('api.management.projects.handoff');
    Route::delete('/management/projects/{id}', [WorkflowProjectBoardController::class, 'destroy'])->name('api.management.projects.destroy');

    Route::get('/management/photo-jobs', [WorkflowPhotoJobBoardController::class, 'index'])->name('api.management.photo-jobs.index');
    Route::post('/management/photo-jobs', [WorkflowPhotoJobBoardController::class, 'store'])->name('api.management.photo-jobs.store');
    Route::put('/management/photo-jobs/{id}', [WorkflowPhotoJobBoardController::class, 'update'])->name('api.management.photo-jobs.update');
    Route::patch('/management/photo-jobs/{id}/move', [WorkflowPhotoJobBoardController::class, 'move'])->name('api.management.photo-jobs.move');
    Route::post('/management/photo-jobs/{id}/handoff', [WorkflowPhotoJobBoardController::class, 'handoff'])->name('api.management.photo-jobs.handoff');
    Route::delete('/management/photo-jobs/{id}', [WorkflowPhotoJobBoardController::class, 'destroy'])->name('api.management.photo-jobs.destroy');

    Route::get('/management/lightroom-catalogs', [LightroomCatalogController::class, 'index'])->name('api.management.lightroom-catalogs.index');
    Route::post('/management/lightroom-catalogs', [LightroomCatalogController::class, 'store'])->name('api.management.lightroom-catalogs.store');
    Route::put('/management/lightroom-catalogs/{id}', [LightroomCatalogController::class, 'update'])->name('api.management.lightroom-catalogs.update');
    Route::delete('/management/lightroom-catalogs/{id}', [LightroomCatalogController::class, 'destroy'])->name('api.management.lightroom-catalogs.destroy');

});
