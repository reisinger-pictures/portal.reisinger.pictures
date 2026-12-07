<?php

namespace App\Http\Controllers;

use App\Http\Resources\TextSnippetResource;
use App\Models\TextSnippet;
use App\Models\User;
use App\Support\BrandRegistry;
use Illuminate\Http\Request;
use Illuminate\Validation\Rule;
use Symfony\Component\HtmlSanitizer\HtmlSanitizer;

class TextSnippetController extends Controller
{
    public function __construct(
        private readonly HtmlSanitizer $htmlSanitizer,
    ) {}

    public function index(Request $request)
    {
        $brand = BrandRegistry::currentOrDefault()->value;

        $q = $request->query('q');
        if ($q && strlen($q) >= 2) {
            $snippets = TextSnippet::search($q)
                ->query(fn ($query) => $query->where('brand', $brand))
                ->orderBy('created_at', 'desc')
                ->take(20)
                ->get();

            return response()->json(
                $snippets->map(fn ($s) => new TextSnippetResource($s))->values()
            );
        }

        $snippets = TextSnippet::where('brand', $brand)->orderBy('created_at', 'desc')->get();

        return response()->json($snippets->map(fn ($s) => new TextSnippetResource($s))->values());
    }

    public function show($id)
    {
        $snippet = TextSnippet::forCurrentBrand()->findOrFail($id);

        return response()->json(['snippet' => new TextSnippetResource($snippet)]);
    }

    public function store(Request $request)
    {
        $brand = BrandRegistry::currentOrDefault()->value;

        $validated = $request->validate([
            'title' => 'required|string|max:255',
            'shortcut' => ['nullable', 'string', 'min:1', 'max:100', Rule::unique('text_snippets', 'shortcut')->where(fn ($query) => $query->where('brand', $brand))],
            'content_html' => 'nullable|string',
        ]);

        $validated['content_html'] = $this->htmlSanitizer->sanitize($validated['content_html'] ?? '');
        $validated['brand'] = $brand;
        $snippet = TextSnippet::create($validated);

        return response()->json(['success' => true, 'snippet' => new TextSnippetResource($snippet)]);
    }

    public function update(Request $request, $id)
    {
        $brand = BrandRegistry::currentOrDefault()->value;
        $snippet = TextSnippet::forCurrentBrand()->findOrFail($id);

        $validated = $request->validate([
            'title' => 'required|string|max:255',
            'shortcut' => ['nullable', 'string', 'min:1', 'max:100', Rule::unique('text_snippets', 'shortcut')->where(fn ($query) => $query->where('brand', $brand))->ignore($id)],
            'content_html' => 'nullable|string',
        ]);

        if (isset($validated['content_html'])) {
            $validated['content_html'] = $this->htmlSanitizer->sanitize($validated['content_html']);
        }
        $snippet->update($validated);

        return response()->json(['success' => true, 'snippet' => new TextSnippetResource($snippet)]);
    }

    public function destroy($id)
    {
        /** @var User $actor */
        $actor = auth('api')->user();
        TextSnippet::forCurrentBrand()->findOrFail($id)->deleteBy($actor);

        return response()->json(['success' => true]);
    }
}
