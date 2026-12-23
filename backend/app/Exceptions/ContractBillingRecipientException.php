<?php

namespace App\Exceptions;

use RuntimeException;

/**
 * The contract has neither a customer party nor a usable legacy billing
 * snapshot. The photographer must never become the invoice recipient (#510),
 * so closing is refused visibly instead of falling back to them.
 */
class ContractBillingRecipientException extends RuntimeException
{
    public const MESSAGE = 'Für den Rechnungsempfänger fehlt eine Kundenpartei. Bitte füge dem Vertrag einen Kunden als Unterzeichner hinzu.';

    public function __construct()
    {
        parent::__construct(self::MESSAGE);
    }
}
