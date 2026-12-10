import useSWR from 'swr';
import { fetcher, apiMutate } from '../api';

export interface PayoutPool { id: string; month: number; year: number; net_pool_cents: number; total_unique_downloads: number; total_shares: number; value_per_share_cents: number; }
export interface PayoutCorrection { id: string; order_id: string; order_reference: string; amount_cents: number; closed_month: number; closed_year: number; settled_month: number; settled_year: number; status: 'pending' | 'settled'; }
export interface PhotographerStatement { id: string; sequence_number: string; month: number; year: number; total_shares_earned: number; pool_earnings_cents: number; delta_surcharge_earnings_cents: number; earned_amount_cents: number; rolled_over_amount_cents: number; total_payable_cents: number; status: string; corrections: PayoutCorrection[]; user?: { id: string; name: string; email: string; }; }

// PJ-12: payout periods read as "Juli 2026", not "7 / 2026" — the reader
// must not have to translate the month number.
export function formatPayoutMonthYear(month: number, year: number): string {
    return new Intl.DateTimeFormat('de-DE', { month: 'long', year: 'numeric' }).format(new Date(year, month - 1, 1));
}

export function useAdminPayouts() {
    const { data, isLoading, error, mutate } = useSWR<{pools: PayoutPool[], statements: PhotographerStatement[]}>('/api/management/payouts', fetcher);
    
    const calculateMonth = async (month: number, year: number, net_pool_cents: number) => {
        await apiMutate('/api/management/payouts/calculate', 'POST', { month, year, net_pool_cents });
        await mutate();
    };

    const updateStatus = async (id: string, action: 'approve' | 'pay') => {
        await apiMutate(`/api/management/payouts/${id}/${action}`, 'POST');
        await mutate();
    };

    return { data, isLoading, error, mutate, calculateMonth, updateStatus };
}

export function useMyPayouts() {
    const { data: statements, isLoading, error, mutate } = useSWR<PhotographerStatement[]>('/api/payouts/my-statements', fetcher);
    return { statements, isLoading, error, mutate };
}
