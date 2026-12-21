import type { User } from '../api';

/**
 * Whether the session belongs to a registered account rather than a DB-less
 * guest.
 *
 * `useAuth` also returns a `user` object for guests (transient gallery access):
 * only a non-empty `guest_id` distinguishes them. Shared by every view that
 * branches on it so the three copies cannot drift apart.
 */
export function isRegisteredUser(user: Pick<User, 'guest_id'> | null | undefined): boolean {
    return !!user && !user.guest_id;
}
