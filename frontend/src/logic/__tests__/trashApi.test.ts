import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchTrash, restoreTrashItem } from '../../api';

afterEach(() => {
    vi.unstubAllGlobals();
});

const jsonResponse = (body: unknown) => new Response(JSON.stringify(body), {
    status: 200,
    headers: {'Content-Type': 'application/json'},
});

describe('trash API helpers', () => {
    it('sends the domain as the list query parameter', async () => {
        const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ items: [] }));
        vi.stubGlobal('fetch', fetchMock);

        await expect(fetchTrash('workflow_photo_job')).resolves.toEqual({ items: [] });
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock.mock.calls[0][0]).toBe('/api/management/trash?domain=workflow_photo_job');
        expect(fetchMock.mock.calls[0][1]).toEqual(expect.objectContaining({ credentials: 'include' }));
    });

    it('posts to the domain-scoped restore URL with the item id', async () => {
        const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ restored: true, item: { id: 7 } }));
        vi.stubGlobal('fetch', fetchMock);

        await expect(restoreTrashItem('product', 7)).resolves.toEqual({ restored: true, item: { id: 7 } });
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock.mock.calls[0][0]).toBe('/api/management/trash/product/7/restore');
        expect(fetchMock.mock.calls[0][1]).toEqual(expect.objectContaining({ method: 'POST' }));
    });
});
