<?php

namespace App\Http\Controllers;

use App\Http\Resources\CustomerResource;
use App\Models\Customer;
use App\Services\CustomerSearchSyncService;
use App\Services\ModelFileStore;
use App\Services\ModelProfileContactService;
use App\Services\ModelProfileEraser;
use App\Support\BearerRouteCachePolicy;
use App\Support\BrandRegistry;
use App\Support\IdentityDocumentRules;
use Illuminate\Http\Request;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Validation\ValidationException;
use RuntimeException;

class CustomerController extends Controller
{
    public function __construct(
        private readonly CustomerSearchSyncService $searchSync,
        private readonly ModelProfileContactService $profileContacts,
    ) {}

    public function index(Request $request)
    {
        $brand = BrandRegistry::currentOrDefault()->value;

        $q = $request->query('q');
        if ($q && strlen($q) >= 2) {
            $customers = Customer::search($q)
                ->query(fn ($query) => $query->where('brand', $brand))
                ->orderBy('created_at', 'desc')
                ->take(20)
                ->get();

            return response()->json(
                $customers->map(fn ($c) => new CustomerResource($c))->values()
            );
        }

        $customers = Customer::where('brand', $brand)->orderBy('created_at', 'desc')->get();

        return response()->json($customers->map(fn ($c) => new CustomerResource($c))->values());
    }

    public function store(Request $request)
    {
        $validated = $request->validate([
            'name' => 'nullable|string|max:255',
            'company' => 'nullable|string|max:255',
            'email' => 'nullable|email|max:255',
            'street' => 'nullable|string|max:255',
            'zip' => 'nullable|string|max:50',
            'city' => 'nullable|string|max:255',
            'country' => 'nullable|string|max:255',
            'uid' => 'nullable|string|max:100',
            'birthdate' => 'nullable|date|before:today|before:-16 years',
        ]);

        $validated['brand'] = BrandRegistry::currentOrDefault()->value;
        $customer = Customer::create($validated);

        return response()->json(['success' => true, 'customer' => new CustomerResource($customer)]);
    }

    public function uploadIdentityDocument(Request $request, $id, ModelFileStore $fileStore)
    {
        $request->validate([
            'document' => 'required|file|mimes:'.IdentityDocumentRules::MIMES.'|max:'.IdentityDocumentRules::MAX_KILOBYTES,
        ]);

        // Brand isolation: the row must belong to the active brand.
        $customer = Customer::query()
            ->where('brand', BrandRegistry::currentOrDefault()->value)
            ->whereKey($id)
            ->firstOrFail();

        /** @var UploadedFile $file */
        $file = $request->file('document');
        $contents = file_get_contents($file->getRealPath() ?: $file->getPathname());
        if (! is_string($contents) || $contents === '') {
            throw ValidationException::withMessages([
                'document' => 'Die Datei konnte nicht gelesen werden.',
            ]);
        }

        $stored = $fileStore->storeUpload('customer-identity/'.$customer->getKey(), $file);
        $previous = $customer->identity_document_path;

        $customer->forceFill([
            'identity_document_path' => $stored['path'],
            // Hash the bytes actually stored: storeUpload() may strip EXIF or
            // re-encode a raster, and the takeover hashes those same bytes.
            'identity_document_sha256' => hash('sha256', $fileStore->getDecrypted($stored['path'])),
            'identity_document_uploaded_at' => now(),
        ])->save();

        // The new document is committed; the replaced file must not linger.
        if (is_string($previous) && $previous !== '' && $previous !== $stored['path']) {
            $fileStore->delete($previous);
        }

        return response()->json([
            'success' => true,
            'customer' => new CustomerResource($customer->fresh()),
        ]);
    }

    /**
     * Authenticated, brand-isolated delivery of the encrypted identity
     * document (#354). The JSON contract stays presence-only: this endpoint
     * streams bytes and never echoes the storage path.
     */
    public function downloadIdentityDocument(Request $request, $id, ModelFileStore $fileStore)
    {
        $customer = Customer::query()
            ->where('brand', BrandRegistry::currentOrDefault()->value)
            ->whereKey($id)
            ->firstOrFail();

        $path = $customer->identity_document_path;
        if (! is_string($path) || $path === '' || ! $fileStore->exists($path)) {
            abort(response()->json(['error' => 'Kein Ausweisdokument hinterlegt.'], 404));
        }

        $extension = strtolower(pathinfo($path, PATHINFO_EXTENSION));
        $mime = match ($extension) {
            'jpg', 'jpeg' => 'image/jpeg',
            'png' => 'image/png',
            'webp' => 'image/webp',
            'pdf' => 'application/pdf',
            default => 'application/octet-stream',
        };
        $safeExtension = in_array($extension, ['jpg', 'jpeg', 'png', 'webp', 'pdf'], true)
            ? ($extension === 'jpeg' ? 'jpg' : $extension)
            : 'bin';
        $disposition = $request->boolean('download') ? 'attachment' : 'inline';

        $response = response()->stream(function () use ($path, $fileStore): void {
            try {
                $fileStore->streamDecrypted($path, static function (string $chunk): void {
                    echo $chunk;
                });
            } catch (\Throwable) {
                // Headers are already on the wire; never expose an internal
                // path through an exception body or a half-written stream.
                Log::warning('customer.identity_document.stream_failed');
            }
        }, 200, [
            'Content-Type' => $mime,
            'Content-Disposition' => $disposition.'; filename="ausweis.'.$safeExtension.'"',
            'X-Content-Type-Options' => 'nosniff',
        ]);

        return BearerRouteCachePolicy::applyHeader($response);
    }

    public function update(Request $request, $id)
    {
        $validated = $request->validate([
            'name' => 'nullable|string|max:255',
            'company' => 'nullable|string|max:255',
            'email' => 'nullable|email|max:255',
            'street' => 'nullable|string|max:255',
            'zip' => 'nullable|string|max:50',
            'city' => 'nullable|string|max:255',
            'country' => 'nullable|string|max:255',
            'uid' => 'nullable|string|max:100',
            'birthdate' => 'nullable|date|before:today|before:-16 years',
        ]);

        $customer = DB::transaction(function () use ($id, $validated): Customer {
            $customer = Customer::forCurrentBrand()
                ->whereKey($id)
                ->lockForUpdate()
                ->firstOrFail();

            $this->searchSync->withoutSync(function () use ($customer, $validated): void {
                if ($customer->update($validated) !== true) {
                    throw new RuntimeException('Customer update was cancelled.');
                }
            });

            // A CRM admin can edit the canonical row directly. Keep the
            // encrypted profile snapshot in the same transaction so a later
            // contact-sheet/lifecycle read cannot observe a different address.
            if (array_key_exists('email', $validated) && $customer->modelProfile) {
                $this->profileContacts->syncEmail(
                    $customer->modelProfile,
                    $validated['email'] ?? null,
                );
            }

            return $customer;
        }, 3);

        if ($customer->wasChanged()) {
            $this->searchSync->defer($customer);
        }

        return response()->json(['success' => true, 'customer' => new CustomerResource($customer)]);
    }

    public function destroy($id)
    {
        $customer = Customer::forCurrentBrand()->findOrFail($id);

        // Keep the generic customer delete for ordinary CRM records, but route
        // model customers through the same transactional DSGVO routine as the
        // lifecycle and dedicated model-delete endpoints. This prevents the
        // customer shortcut from bypassing invite/Search cleanup.
        if ($customer->is_model) {
            app(ModelProfileEraser::class)->erase(
                $customer,
                'customer_admin_delete',
                auth('api')->id(),
            );
        } else {
            $customer->delete();
        }

        return response()->json(['success' => true]);
    }
}
