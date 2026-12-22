<?php

namespace Tests\Support;

use App\Models\User;

/**
 * Das gemeinsame 50-Datei-Fixture der beiden FTP-Import-Pfade (Test-Audit #500).
 *
 * `FtpImportTest` fährt den HTTP-Loop über `/api/management/ftp/process`,
 * `FtpImportBatchTest` die Auto-Chain mit Re-Enqueue. Die Vorbedingung ist in
 * beiden identisch: 50 Bilder in der Inbox, `max_files = 20`, ein Datei-Limit
 * von genau einem Sample und ein Batch-Limit über alle 50. Nur das Orakel
 * (Response-Folge bzw. gelaufene Chain-Schritte) unterscheidet sich und bleibt
 * in der jeweiligen Klasse.
 *
 * Die nutzende Klasse stellt `putSampleImage()`, `sampleImageBytes()` und
 * `mockFastImageProcessing()` bereit.
 */
trait SeedsFiftyFileFtpInbox
{
    protected function seedFiftyFileInbox(User $user): void
    {
        for ($index = 2; $index <= 50; $index++) {
            $this->putSampleImage($user, sprintf('batch-%02d.jpg', $index));
        }
    }

    protected function configureFiftyFileBatchLimits(): void
    {
        $sampleBytes = $this->sampleImageBytes();
        $this->mockFastImageProcessing(50);
        config([
            'ftp.import.max_files' => 20,
            'ftp.import.max_file_bytes' => $sampleBytes,
            'ftp.import.max_batch_bytes' => 50 * $sampleBytes,
        ]);
    }
}
