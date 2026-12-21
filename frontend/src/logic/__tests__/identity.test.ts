import { describe, expect, it } from 'vitest';
import { isRegisteredUser } from '../identity';

describe('isRegisteredUser', () => {
    it('is false without a session', () => {
        expect(isRegisteredUser(undefined)).toBe(false);
        expect(isRegisteredUser(null)).toBe(false);
    });

    it('is false for a transient guest session', () => {
        expect(isRegisteredUser({ guest_id: 'guest-1' })).toBe(false);
    });

    it('is true for a persisted account', () => {
        expect(isRegisteredUser({ guest_id: null })).toBe(true);
    });
});
