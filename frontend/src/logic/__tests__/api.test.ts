import {afterEach, describe, expect, it, vi} from 'vitest';
import {
    apiDownload,
    apiMutate,
    apiUpload,
    fetcher,
    uploadCustomerIdentityDocument,
    setGlobalErrorCallback,
} from '../../api';

afterEach(() => {
    setGlobalErrorCallback(null);
    vi.unstubAllGlobals();
});

describe('apiMutate', () => {
    it('sends caller headers together with the JSON defaults', async () => {
        const customHeaders = {
            'Idempotency-Key': 'checkout-key-1234567890',
            'Authorization': 'Bearer test-token',
            'X-Test-Header': 'test-value'
        };
        const fetchMock = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({success: true}), {
            status: 200,
            headers: {'Content-Type': 'application/json'}
        }));
        vi.stubGlobal('fetch', fetchMock);

        await expect(apiMutate<{success: boolean}>('/api/orders/checkout', 'POST', {item: 'photo-1'}, {
            headers: customHeaders
        })).resolves.toEqual({success: true});

        expect(fetchMock).toHaveBeenCalledTimes(1);
        const [url, options] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(url).toBe('/api/orders/checkout');
        expect(options.headers).toEqual(expect.objectContaining({
            'Content-Type': 'application/json',
            'Accept': 'application/json',
            ...customHeaders
        }));
        expect(options.body).toBe(JSON.stringify({item: 'photo-1'}));
    });

    it('surfaces a 401 without retrying or replaying the mutation', async () => {
        const fetchMock = vi.fn().mockResolvedValueOnce(new Response(
            JSON.stringify({error: 'Unauthenticated.'}),
            {status: 401, headers: {'Content-Type': 'application/json'}}
        ));
        vi.stubGlobal('fetch', fetchMock);

        await expect(apiMutate('/api/photos/p1/rate', 'POST', {rating: 5, comment: 'Great!'}))
            .rejects.toMatchObject({status: 401, message: 'Unauthenticated.'});

        expect(fetchMock).toHaveBeenCalledTimes(1);
        const [url, options] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(url).toBe('/api/photos/p1/rate');
        expect(options).toEqual(expect.objectContaining({
            method: 'POST',
            body: JSON.stringify({rating: 5, comment: 'Great!'}),
        }));
    });
});

describe('CSRF token header', () => {
    it('echoes the readable token on every unsafe helper and omits it from reads', async () => {
        const csrfToken = 'signed.token.value';
        vi.stubGlobal('document', {cookie: 'theme=dark; XSRF-TOKEN=signed%2Etoken%2Evalue'});
        const fetchMock = vi.fn()
            .mockResolvedValueOnce(new Response(JSON.stringify({success: true}), {
                status: 200,
                headers: {'Content-Type': 'application/json'},
            }))
            .mockResolvedValueOnce(new Response(JSON.stringify({success: true}), {
                status: 200,
                headers: {'Content-Type': 'application/json'},
            }))
            .mockResolvedValueOnce(new Response(new Blob(['%PDF']), {
                status: 200,
                headers: {'Content-Type': 'application/pdf'},
            }))
            .mockResolvedValueOnce(new Response(JSON.stringify({data: true}), {
                status: 200,
                headers: {'Content-Type': 'application/json'},
            }));
        vi.stubGlobal('fetch', fetchMock);

        await apiMutate('/api/example', 'POST', {value: true});
        await apiUpload('/api/management/upload', new FormData());
        await apiDownload('/api/management/invoices/manual', {
            method: 'POST',
            body: JSON.stringify({invoice_number: 'R-1'}),
        });
        await fetcher('/api/read');

        for (const requestIndex of [0, 1, 2]) {
            const request = fetchMock.mock.calls[requestIndex][1] as RequestInit;
            expect(request.headers).toEqual(expect.objectContaining({'X-XSRF-TOKEN': csrfToken}));
        }
        const readRequest = fetchMock.mock.calls[3][1] as RequestInit;
        expect(readRequest.headers).not.toHaveProperty('X-XSRF-TOKEN');
    });
});

describe('error normalisation', () => {
    it('rejects a 401 from the session probe and leaves the guest decision to the caller', async () => {
        const fetchMock = vi.fn().mockResolvedValueOnce(new Response(
            JSON.stringify({error: 'Unauthenticated.'}),
            {status: 401, headers: {'Content-Type': 'application/json'}}
        ));
        vi.stubGlobal('fetch', fetchMock);

        await expect(fetcher('/api/auth/me')).rejects.toMatchObject({
            status: 401,
            message: 'Unauthenticated.',
        });

        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock.mock.calls[0][0]).toBe('/api/auth/me');
    });

    it('does not replay a transient /api/auth/me failure', async () => {
        const fetchMock = vi.fn().mockResolvedValueOnce(new Response(
            JSON.stringify({error: 'Auth-Dienst vorübergehend nicht verfügbar.'}),
            {status: 503, headers: {'Content-Type': 'application/json'}}
        ));
        vi.stubGlobal('fetch', fetchMock);

        await expect(fetcher('/api/auth/me')).rejects.toMatchObject({
            status: 503,
            message: 'Auth-Dienst vorübergehend nicht verfügbar.'
        });

        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock.mock.calls[0][0]).toBe('/api/auth/me');
    });

    it('preserves the status when a failed auth response contains non-object JSON', async () => {
        const fetchMock = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify(null), {
            status: 401,
            headers: {'Content-Type': 'application/json'}
        }));
        vi.stubGlobal('fetch', fetchMock);

        await expect(fetcher('/api/auth/me')).rejects.toMatchObject({
            status: 401,
            message: 'HTTP Fehler 401',
            info: {body: null},
        });

        expect(fetchMock).toHaveBeenCalledTimes(1);
    });
});

describe('apiUpload', () => {
    it('posts the multipart body once with credentials', async () => {
        const formData = new FormData();
        formData.append('gallery_id', 'gallery-1');
        formData.append('file', new Blob(['image'], {type: 'image/jpeg'}), 'photo.jpg');
        const fetchMock = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({photo_id: 'photo-1'}), {
            status: 200,
            headers: {'Content-Type': 'application/json'}
        }));
        vi.stubGlobal('fetch', fetchMock);

        await expect(apiUpload<{photo_id: string}>('/api/management/upload', formData))
            .resolves.toEqual({photo_id: 'photo-1'});

        expect(fetchMock).toHaveBeenCalledTimes(1);
        const [url, options] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(url).toBe('/api/management/upload');
        expect(options).toEqual(expect.objectContaining({
            method: 'POST',
            credentials: 'include',
            body: formData,
        }));
        expect(options.headers).not.toHaveProperty('Content-Type');
    });
});

describe('apiDownload', () => {
    it('downloads a binary POST response with the same body', async () => {
        const fetchMock = vi.fn().mockResolvedValueOnce(new Response(new Blob(['%PDF']), {
            status: 200,
            headers: {'Content-Type': 'application/pdf'}
        }));
        vi.stubGlobal('fetch', fetchMock);

        const result = await apiDownload('/api/management/invoices/manual', {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({invoice_number: 'R-1'}),
        });

        expect(result.blob.type).toBe('application/pdf');
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock.mock.calls[0][1]).toEqual(expect.objectContaining({
            method: 'POST',
            credentials: 'include',
            body: JSON.stringify({invoice_number: 'R-1'}),
        }));
    });
});

describe('setGlobalErrorCallback', () => {
    it('stops invoking the previous callback after it is cleared with null', async () => {
        const callback = vi.fn();
        setGlobalErrorCallback(callback);
        setGlobalErrorCallback(null);

        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));

        await expect(apiMutate('/api/anything', 'POST')).rejects.toThrow('Netzwerkfehler');
        expect(callback).not.toHaveBeenCalled();
    });

    it('invokes the registered callback on a network error', async () => {
        const callback = vi.fn();
        setGlobalErrorCallback(callback);

        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));

        await expect(apiMutate('/api/anything', 'POST')).rejects.toThrow('Netzwerkfehler');
        expect(callback).toHaveBeenCalledWith(0, expect.stringContaining('Netzwerkfehler'));
    });
});

describe('AbortError preservation', () => {
    it('rethrows the original cancellation error from every shared API helper', async () => {
        const abortError = new DOMException('The operation was aborted.', 'AbortError');
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(abortError));

        await expect(fetcher('/api/gallery')).rejects.toBe(abortError);
        await expect(apiMutate('/api/gallery/opt-in', 'POST', {wants_notifications: true})).rejects.toBe(abortError);
        await expect(apiDownload('/api/photos/1/image')).rejects.toBe(abortError);
        await expect(apiUpload('/api/management/upload', new FormData())).rejects.toBe(abortError);
    });

    it('does not invoke the global network-error callback for cancellation', async () => {
        const callback = vi.fn();
        const abortError = new DOMException('The operation was aborted.', 'AbortError');
        setGlobalErrorCallback(callback);
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(abortError));

        await expect(apiMutate('/api/anything', 'POST')).rejects.toBe(abortError);
        expect(callback).not.toHaveBeenCalled();
    });

    it('stops before sending when the caller is already aborted', async () => {
        const controller = new AbortController();
        const abortError = new DOMException('caller cancelled', 'AbortError');
        const fetchMock = vi.fn();
        vi.stubGlobal('fetch', fetchMock);
        controller.abort(abortError);

        await expect(fetcher('/api/gallery', {signal: controller.signal})).rejects.toBe(abortError);
        expect(fetchMock).not.toHaveBeenCalled();
    });
});

// KV-09: the customer identity-document upload wiring (FormData field name
// `document` and the encoded URL) was only ever proven by mocks of
// `uploadCustomerIdentityDocument` itself; pin the real request here.
describe('uploadCustomerIdentityDocument wiring', () => {
    it('posts the file as the `document` field to the encoded customer URL', async () => {
        const customer = { id: 'a/b c', name: 'Anna', has_identity_document: true };
        const fetchMock = vi.fn().mockResolvedValue(new Response(
            JSON.stringify({ success: true, customer }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
        ));
        vi.stubGlobal('fetch', fetchMock);

        const file = new File(['png'], 'ausweis.png', { type: 'image/png' });
        await expect(uploadCustomerIdentityDocument('a/b c', file)).resolves.toEqual(customer);

        expect(fetchMock).toHaveBeenCalledTimes(1);
        const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(url).toBe('/api/management/customers/a%2Fb%20c/identity-document');
        expect(init.method).toBe('POST');
        expect(init.body).toBeInstanceOf(FormData);
        expect((init.body as FormData).get('document')).toBe(file);
    });
});
