<?php

namespace App\Console\Commands;

use App\Models\Customer;
use App\Models\Gallery;
use App\Models\Location;
use App\Models\Photo;
use App\Models\TextSnippet;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\Artisan;
use Laravel\Scout\EngineManager;

class SearchRebuild extends Command
{
    protected $signature = 'app:search-rebuild';

    protected $description = 'Flushes all searchable models, syncs index settings, and re-imports data into Meilisearch';

    public function handle()
    {
        $models = [
            Photo::class,
            Gallery::class,
            Location::class,
            Customer::class,
            TextSnippet::class,
        ];

        // Create missing indexes with an explicit primary key first: inference
        // is ambiguous for Customer (`uid`) and Photo (`gallery_id`) documents,
        // so a fresh index would reject the import batch (#559 root cause).
        $this->info('Ensuring indexes exist with an explicit primary key...');
        $engine = app(EngineManager::class)->engine();
        if (method_exists($engine, 'createIndex')) {
            foreach ($models as $model) {
                $engine->createIndex((new $model)->indexableAs(), ['primaryKey' => 'id']);
            }
        }

        $this->info('Flushing existing indexes...');
        foreach ($models as $model) {
            $this->line("  Flushing {$model}...");
            Artisan::call('scout:flush', ['model' => $model]);
            $this->line('    '.Artisan::output());
        }

        $this->info('Syncing index settings from config/scout.php...');
        Artisan::call('scout:sync-index-settings');
        $this->line('  '.Artisan::output());

        $this->info('Importing all models into fresh indexes...');
        foreach ($models as $model) {
            $this->line("  Importing {$model}...");
            Artisan::call('scout:import', ['model' => $model]);
            $this->line('    '.Artisan::output());
        }

        $this->info('Restarting queue workers to pick up fresh model definitions...');
        Artisan::call('queue:restart');

        $this->newLine();
        $this->info('Search rebuild complete.');
    }
}
