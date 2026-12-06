/**
 * A single status transition as delivered by the workflow board payloads.
 *
 * Both board hooks carry the same event shape; the payload service emits only
 * the events of the track the board shows, ordered by id.
 */
export interface WorkflowEvent {
    id: number;
    track: string;
    from_status: string | null;
    to_status: string | null;
    user_name: string | null;
    created_at: string;
}
