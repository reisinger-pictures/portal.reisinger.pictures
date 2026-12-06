<?php

namespace Database\Factories;

use App\Enums\Brand;
use App\Enums\PaymentStatus;
use App\Enums\ProjectStatus;
use App\Models\User;
use App\Models\WorkflowItem;
use Illuminate\Database\Eloquent\Factories\Factory;

/**
 * @extends Factory<WorkflowItem>
 */
class WorkflowItemFactory extends Factory
{
    public function definition(): array
    {
        return [
            'brand' => Brand::B2B,
            'owner_id' => User::factory(),
            'project_status' => ProjectStatus::ANFRAGE->value,
            'photo_status' => null,
            'project_position' => 0,
            'photo_position' => 0,
            'client_name' => $this->faker->name(),
            'email' => $this->faker->safeEmail(),
            'phone' => $this->faker->optional()->phoneNumber(),
            'package' => $this->faker->optional()->word(),
            'price_cents' => 0,
            'payment_status' => PaymentStatus::OPEN->value,
            'title' => $this->faker->sentence(3),
            'lightroom_catalog' => $this->faker->optional()->sentence(2),
            'total_count' => 0,
            'selected_count' => 0,
            'notes' => null,
        ];
    }
}
