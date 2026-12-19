<?php

declare(strict_types=1);

namespace Tests\Unit\Support;

use App\Support\ContractLegalClassification;
use PHPUnit\Framework\TestCase;

final class ContractLegalClassificationTest extends TestCase
{
    public function test_legacy_rows_without_storage_fall_back_to_the_boolean(): void
    {
        $this->assertSame(
            ContractLegalClassification::CONSUMER_DISTANCE,
            ContractLegalClassification::resolve(null, true),
        );
        $this->assertSame(
            ContractLegalClassification::BUSINESS,
            ContractLegalClassification::resolve(null, false),
        );
        $this->assertSame(
            ContractLegalClassification::CONSUMER_DISTANCE,
            ContractLegalClassification::resolve('', true),
        );
    }

    public function test_known_stored_values_win_over_the_legacy_boolean(): void
    {
        $this->assertSame(
            ContractLegalClassification::BUSINESS,
            ContractLegalClassification::resolve(ContractLegalClassification::BUSINESS, true),
        );
        $this->assertSame(
            ContractLegalClassification::CONSUMER_NO_WITHDRAWAL,
            ContractLegalClassification::resolve(ContractLegalClassification::CONSUMER_NO_WITHDRAWAL, false),
        );
        $this->assertSame(
            ContractLegalClassification::UNCLEAR,
            ContractLegalClassification::resolve(ContractLegalClassification::UNCLEAR, false),
        );
    }

    public function test_unknown_stored_values_fail_safe_to_unclear(): void
    {
        $this->assertSame(
            ContractLegalClassification::UNCLEAR,
            ContractLegalClassification::resolve('future_classification', false),
        );
        $this->assertTrue(ContractLegalClassification::isConsumer(
            ContractLegalClassification::resolve('future_classification', false),
        ));
        $this->assertTrue(ContractLegalClassification::hasWithdrawalRight(
            ContractLegalClassification::resolve('future_classification', false),
        ));
    }

    public function test_consumer_without_withdrawal_right_is_consumer_but_has_no_withdrawal_right(): void
    {
        $this->assertTrue(ContractLegalClassification::isConsumer(ContractLegalClassification::CONSUMER_NO_WITHDRAWAL));
        $this->assertFalse(ContractLegalClassification::hasWithdrawalRight(ContractLegalClassification::CONSUMER_NO_WITHDRAWAL));
        $this->assertFalse(ContractLegalClassification::isConsumer(ContractLegalClassification::BUSINESS));
        $this->assertTrue(ContractLegalClassification::hasWithdrawalRight(ContractLegalClassification::UNCLEAR));
    }
}
