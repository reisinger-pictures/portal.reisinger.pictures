import {Trans} from "@lingui/react/macro";
import type {ResolutionTier} from '../../../logic/pricingLogic';

/**
 * KK-05: name the resolution a licence actually buys. The tier labels match
 * the download tiers in DeliveryView ("Web & Social" / "Print (A4)" /
 * "Original") so the customer sees the same words everywhere. An unknown or
 * missing tier falls back to 'web', mirroring the existing
 * `flatrate_tier || 'web'` defaults in LicenseSelectorCard.
 */
export default function ResolutionTierBadge({tier, className = ''}: { tier?: ResolutionTier | string | null; className?: string }) {
    const label = tier === 'print'
        ? <Trans>Enthalten: Print (A4)</Trans>
        : tier === 'original'
            ? <Trans>Enthalten: Original (volle Auflösung)</Trans>
            : <Trans>Enthalten: Web & Social</Trans>;
    return (
        <span data-testid="resolution-tier-badge" className={`badge badge-outline badge-sm shrink-0 ${className}`}>
            {label}
        </span>
    );
}
