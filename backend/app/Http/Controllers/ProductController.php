<?php

namespace App\Http\Controllers;

use App\Http\Resources\ProductResource;
use App\Models\Product;
use App\Models\User;
use App\Support\BrandRegistry;
use Illuminate\Http\Request;

class ProductController extends Controller
{
    public function index(Request $request)
    {
        $query = Product::forCurrentBrand();

        if ($request->query('type')) {
            $query->whereIn('type', explode(',', $request->query('type')));
        }

        $q = $request->query('q');
        if ($q && strlen($q) >= 2) {
            $query->where('name', 'like', '%'.$q.'%');
            $products = $query->take(20)->get();

            return response()->json($products->map(fn ($p) => new ProductResource($p))->values());
        }

        $products = $query->orderBy('name', 'asc')->get();

        return response()->json($products->map(fn ($p) => new ProductResource($p))->values());
    }

    /**
     * `price` is whole cents for `item`/`discount_fixed` and percent-
     * hundredths for `discount_percent` — so the percent branch is capped at
     * 10000 (= 100,00 %) here, mirroring the form's own bound (PR-05).
     */
    private function productRules(Request $request): array
    {
        $priceRules = ['required', 'integer', 'min:0'];
        if ($request->input('type') === 'discount_percent') {
            $priceRules[] = 'max:10000';
        }

        return [
            'type' => 'required|string|in:item,discount_fixed,discount_percent',
            'name' => 'required|string|max:255',
            'description' => 'nullable|string|max:1000',
            'price' => $priceRules,
        ];
    }

    public function store(Request $request)
    {
        $validated = $request->validate($this->productRules($request));

        $validated['brand'] = BrandRegistry::currentOrDefault()->value;
        $product = Product::create($validated);

        return response()->json(['success' => true, 'product' => new ProductResource($product)]);
    }

    public function update(Request $request, $id)
    {
        $product = Product::forCurrentBrand()->findOrFail($id);

        $validated = $request->validate($this->productRules($request));

        $product->update($validated);

        return response()->json(['success' => true, 'product' => new ProductResource($product)]);
    }

    public function destroy($id)
    {
        /** @var User $actor */
        $actor = auth('api')->user();
        Product::forCurrentBrand()->findOrFail($id)->deleteBy($actor);

        return response()->json(['success' => true]);
    }
}
