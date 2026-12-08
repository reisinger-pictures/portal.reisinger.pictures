<?php

declare(strict_types=1);

namespace App\Services\Ea;

use InvalidArgumentException;

/**
 * #348: eine Ausscheidung darf nach dem Jahresabschluss nicht mehr
 * zurückgenommen werden. Der Controller bildet diese Ausnahme auf 409 ab;
 * Korrekturen laufen danach über den bestehenden Korrekturbeleg-Pfad.
 */
final class EaDisposalLockedException extends InvalidArgumentException {}
