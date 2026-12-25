import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    IDENTITY_DOCUMENT_COMPRESSION_MAX_INPUT_PIXELS,
    prepareIdentityDocumentFile,
} from '../identityDocumentCompression';

const MAX_BYTES = 10 * 1024 * 1024;

interface ImageProbe {
    sources: string[];
    images: unknown[];
    loads: number;
    failures: number;
}

interface MockImage {
    onload: (() => void) | null;
    onerror: ((err?: unknown) => void) | null;
    width: number;
    height: number;
    naturalWidth: number;
    naturalHeight: number;
    src: string;
}

interface MockReader {
    onload: (() => void) | null;
    onerror: (() => void) | null;
    onabort: (() => void) | null;
    result: string | null;
    abort: ReturnType<typeof vi.fn>;
}

let imageProbe: ImageProbe;
let imageWidth: number;
let imageHeight: number;
let failImageLoad: boolean;
let holdImageLoad: boolean;
let holdReaderRead: boolean;
let holdToBlob: boolean;
let throwToBlob: boolean;
let readers: MockReader[];
let onToBlob: (() => void) | null;
let mockCanvas: HTMLCanvasElement;
let mockContext: {
    drawImage: ReturnType<typeof vi.fn>;
    fillStyle: string;
    fillRect: ReturnType<typeof vi.fn>;
};
let toBlobCalls: Array<{ type: string; quality: number; width: number; height: number }>;
let blobFor: (width: number, height: number, quality: number) => Blob | null;

/** Mirrors the production CSP `img-src 'self' data: https:` (no `blob:`). */
function installMockImage(): ImageProbe {
    const probe: ImageProbe = { sources: [], images: [], loads: 0, failures: 0 };

    vi.stubGlobal('Image', function (this: MockImage) {
        let src = '';
        probe.images.push(this);
        Object.defineProperties(this, {
            width: { get: () => imageWidth },
            height: { get: () => imageHeight },
            naturalWidth: { get: () => imageWidth },
            naturalHeight: { get: () => imageHeight },
            src: {
                get: () => src,
                set: (value: string) => {
                    src = value;
                    probe.sources.push(value);
                    if (holdImageLoad && value !== '') return;
                    setTimeout(() => {
                        if (failImageLoad) {
                            probe.failures += 1;
                            this.onerror?.(new Error('decoder refused image'));
                        } else {
                            probe.loads += 1;
                            this.onload?.();
                        }
                    }, 0);
                },
            },
        });
    });

    return probe;
}

function installMockFileReader(): MockReader[] {
    const created: MockReader[] = [];
    vi.stubGlobal('FileReader', class {
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        onabort: (() => void) | null = null;
        result: string | null = null;
        abort = vi.fn(() => {
            this.onabort?.();
        });
        readAsDataURL(): void {
            created.push(this);
            if (holdReaderRead) return;
            setTimeout(() => {
                this.result = 'data:image/png;base64,YXVzd2Vpcw==';
                this.onload?.();
            }, 0);
        }
    });
    return created;
}

function writeU16BE(bytes: Uint8Array, offset: number, value: number): void {
    bytes[offset] = (value >>> 8) & 0xff;
    bytes[offset + 1] = value & 0xff;
}

function writeU16LE(bytes: Uint8Array, offset: number, value: number): void {
    bytes[offset] = value & 0xff;
    bytes[offset + 1] = (value >>> 8) & 0xff;
}

function writeU32BE(bytes: Uint8Array, offset: number, value: number): void {
    bytes[offset] = (value >>> 24) & 0xff;
    bytes[offset + 1] = (value >>> 16) & 0xff;
    bytes[offset + 2] = (value >>> 8) & 0xff;
    bytes[offset + 3] = value & 0xff;
}

function pngHeader(width: number, height: number): Uint8Array {
    const bytes = new Uint8Array(24);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    bytes[11] = 13; // IHDR chunk length
    bytes.set([0x49, 0x48, 0x44, 0x52], 12);
    writeU32BE(bytes, 16, width);
    writeU32BE(bytes, 20, height);
    return bytes;
}

/** SOI, fill bytes, APP0, standalone RST0, non-SOF DHT, then SOF0. */
function jpegHeader(width: number, height: number): Uint8Array {
    const bytes = new Uint8Array([
        0xff, 0xd8,
        0xff, 0xff, 0xe0, 0x00, 0x08, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
        0xff, 0xd0,
        0xff, 0xc4, 0x00, 0x04, 0x00, 0x00,
        0xff, 0xc0, 0x00, 0x11, 0x08,
        0x00, 0x00, 0x00, 0x00,
        0x03, 0x01, 0x11, 0x00, 0x02, 0x11, 0x00, 0x03, 0x11, 0x00,
    ]);
    writeU16BE(bytes, 26, height);
    writeU16BE(bytes, 28, width);
    return bytes;
}

function webpVp8xHeader(width: number, height: number): Uint8Array {
    const bytes = new Uint8Array(30);
    bytes.set([0x52, 0x49, 0x46, 0x46], 0);
    bytes.set([0x57, 0x45, 0x42, 0x50], 8);
    bytes.set([0x56, 0x50, 0x38, 0x58], 12);
    bytes[19] = 10;
    const w = width - 1;
    const h = height - 1;
    bytes[24] = w & 0xff;
    bytes[25] = (w >>> 8) & 0xff;
    bytes[26] = (w >>> 16) & 0xff;
    bytes[27] = h & 0xff;
    bytes[28] = (h >>> 8) & 0xff;
    bytes[29] = (h >>> 16) & 0xff;
    return bytes;
}

function webpVp8lHeader(width: number, height: number): Uint8Array {
    const bytes = new Uint8Array(25);
    bytes.set([0x52, 0x49, 0x46, 0x46], 0);
    bytes.set([0x57, 0x45, 0x42, 0x50], 8);
    bytes.set([0x56, 0x50, 0x38, 0x4c], 12);
    bytes[20] = 0x2f;
    const bits = (((height - 1) << 14) | (width - 1)) >>> 0;
    bytes[21] = bits & 0xff;
    bytes[22] = (bits >>> 8) & 0xff;
    bytes[23] = (bits >>> 16) & 0xff;
    bytes[24] = (bits >>> 24) & 0xff;
    return bytes;
}

/** SOI, two large APP1 segments, then SOF0 with the given dimensions. */
function jpegWithApp1Segments(
    width: number, height: number, segments: number, payloadSize: number,
): Uint8Array {
    const sof = [
        0xff, 0xc0, 0x00, 0x11, 0x08,
        0x00, 0x00, 0x00, 0x00,
        0x03, 0x01, 0x11, 0x00, 0x02, 0x11, 0x00, 0x03, 0x11, 0x00,
    ];
    const app1Length = payloadSize + 2;
    const bytes = new Uint8Array(2 + segments * (4 + payloadSize) + sof.length);
    bytes[0] = 0xff;
    bytes[1] = 0xd8;
    let offset = 2;
    for (let i = 0; i < segments; i += 1) {
        bytes[offset] = 0xff;
        bytes[offset + 1] = 0xe1;
        writeU16BE(bytes, offset + 2, app1Length);
        offset += 4 + payloadSize;
    }
    bytes.set(sof, offset);
    writeU16BE(bytes, offset + 5, height);
    writeU16BE(bytes, offset + 7, width);
    return bytes;
}

/** Lossy VP8 frame tag at 20..22 (bit 0 = 0 for keyframe), keyframe start code at 23..25. */
function webpVp8Header(width: number, height: number, frameTag = 0x70): Uint8Array {
    const bytes = new Uint8Array(30);
    bytes.set([0x52, 0x49, 0x46, 0x46], 0);
    bytes.set([0x57, 0x45, 0x42, 0x50], 8);
    bytes.set([0x56, 0x50, 0x38, 0x20], 12);
    bytes[20] = frameTag;
    bytes[22] = 0x0d; // first_part_size high byte with low bit set
    bytes.set([0x9d, 0x01, 0x2a], 23); // keyframe start code
    writeU16LE(bytes, 26, width);
    writeU16LE(bytes, 28, height);
    return bytes;
}

function fileWithHeader(
    header: Uint8Array,
    size: number,
    name = 'max-mustermann.png',
    type = 'image/png',
): File {
    const bytes = new Uint8Array(size);
    bytes.set(header.subarray(0, size), 0);
    return new File([bytes], name, { type });
}

function smallJpeg(): Blob {
    return new Blob(['compressed-jpeg'], { type: 'image/jpeg' });
}

function oversizedFile(
    name = 'max-mustermann.png',
    type = 'image/png',
    header = pngHeader(imageWidth, imageHeight),
): File {
    return fileWithHeader(header, MAX_BYTES + 1, name, type);
}

beforeEach(() => {
    vi.stubGlobal('URL', {
        createObjectURL: vi.fn(() => 'blob:mock'),
        revokeObjectURL: vi.fn(),
    });

    imageWidth = 6000;
    imageHeight = 4000;
    failImageLoad = false;
    holdImageLoad = false;
    holdReaderRead = false;
    holdToBlob = false;
    throwToBlob = false;
    onToBlob = null;
    imageProbe = installMockImage();
    readers = installMockFileReader();

    toBlobCalls = [];
    blobFor = () => smallJpeg();
    mockContext = {
        drawImage: vi.fn(),
        fillStyle: '',
        fillRect: vi.fn(),
    };
    mockCanvas = {
        width: 0,
        height: 0,
        getContext: vi.fn(() => mockContext),
        toBlob: vi.fn((cb: (blob: Blob | null) => void, type: string, quality: number) => {
            toBlobCalls.push({ type, quality, width: mockCanvas.width, height: mockCanvas.height });
            if (throwToBlob) throw new Error('toBlob failed synchronously');
            onToBlob?.();
            if (!holdToBlob) cb(blobFor(mockCanvas.width, mockCanvas.height, quality));
        }),
    } as unknown as HTMLCanvasElement;

    const realCreateElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
        if (tag === 'canvas') return mockCanvas;
        return realCreateElement(tag) as HTMLElement;
    });
});

afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('prepareIdentityDocumentFile', () => {
    it('exports a 24 MP input pixel cap', () => {
        expect(IDENTITY_DOCUMENT_COMPRESSION_MAX_INPUT_PIXELS).toBe(24_000_000);
    });

    it('returns a small file unchanged without touching Image or canvas', async () => {
        const file = new File(['small'], 'ausweis.png', { type: 'image/png' });

        const result = await prepareIdentityDocumentFile(file);

        expect(result).toEqual({ file, compressed: false, originalBytes: file.size });
        expect(result.file).toBe(file);
        expect(imageProbe.images).toHaveLength(0);
        expect(document.createElement).not.toHaveBeenCalledWith('canvas');
    });

    it('returns an oversized PDF unchanged without decoding it', async () => {
        const file = oversizedFile('ausweis.pdf', 'application/pdf');

        const result = await prepareIdentityDocumentFile(file);

        expect(result).toEqual({ file, compressed: false, originalBytes: MAX_BYTES + 1 });
        expect(result.file).toBe(file);
        expect(imageProbe.images).toHaveLength(0);
        expect(document.createElement).not.toHaveBeenCalledWith('canvas');
    });

    it('compresses an oversized image via data: URL and caps the output edge at 3000px', async () => {
        const file = oversizedFile();

        const result = await prepareIdentityDocumentFile(file);

        expect(result.compressed).toBe(true);
        expect(result.originalBytes).toBe(MAX_BYTES + 1);
        expect(result.file).not.toBe(file);
        expect(result.file.name).toBe('max-mustermann.jpg');
        expect(result.file.type).toBe('image/jpeg');
        expect(result.file.size).toBe(smallJpeg().size);

        expect(imageProbe.loads).toBe(1);
        expect(imageProbe.sources).toHaveLength(1);
        expect(imageProbe.sources[0].startsWith('data:')).toBe(true);
        expect(URL.createObjectURL).not.toHaveBeenCalled();

        expect(mockCanvas.width).toBe(3000);
        expect(mockCanvas.height).toBe(2000);
        expect(mockContext.fillStyle).toBe('#ffffff');
        expect(mockContext.fillRect).toHaveBeenCalledWith(0, 0, 3000, 2000);
        expect(mockContext.drawImage).toHaveBeenCalledWith(imageProbe.images[0], 0, 0, 3000, 2000);
        expect(toBlobCalls).toEqual([{ type: 'image/jpeg', quality: 0.9, width: 3000, height: 2000 }]);
    });

    it('compresses valid PNG, JPEG and WebP headers within the 24 MP cap', async () => {
        const fixtures: Array<[string, string, Uint8Array]> = [
            ['scan.png', 'image/png', pngHeader(6000, 4000)],
            ['scan.jpg', 'image/jpeg', jpegHeader(6000, 4000)],
            ['scan.webp', 'image/webp', webpVp8xHeader(6000, 4000)],
            ['scan.webp', 'image/webp', webpVp8lHeader(6000, 4000)],
            ['scan.webp', 'image/webp', webpVp8Header(6000, 4000)],
        ];
        for (const [name, type, header] of fixtures) {
            const file = fileWithHeader(header, 120, name, type);
            const result = await prepareIdentityDocumentFile(file, 100);
            expect(result.compressed, `${name} (${type})`).toBe(true);
            expect(result.file).not.toBe(file);
        }
        expect(readers).toHaveLength(fixtures.length);
        expect(imageProbe.loads).toBe(fixtures.length);
    });

    it('parses lossy WebP VP8 keyframes (bit 0 = 0, byte 22 low bit set) and rejects non-keyframes', async () => {
        for (const frameTag of [0x70, 0x50]) {
            const header = webpVp8Header(6000, 4000, frameTag);
            expect(header[20] & 0x01, `frame tag 0x${frameTag.toString(16)}`).toBe(0);
            expect(header[22] & 0x01).toBe(1);
            const keyframe = fileWithHeader(header, 120, 'scan.webp', 'image/webp');
            const result = await prepareIdentityDocumentFile(keyframe, 100);
            expect(result.compressed, `frame tag 0x${frameTag.toString(16)}`).toBe(true);
            expect(result.file).not.toBe(keyframe);
        }

        for (const frameTag of [0x71, 0x51]) {
            const header = webpVp8Header(6000, 4000, frameTag);
            expect(header[20] & 0x01, `frame tag 0x${frameTag.toString(16)}`).toBe(1);
            const nonKeyframe = fileWithHeader(header, 120, 'scan.webp', 'image/webp');
            const result = await prepareIdentityDocumentFile(nonKeyframe, 100);
            expect(result, `frame tag 0x${frameTag.toString(16)}`).toEqual({
                file: nonKeyframe, compressed: false, originalBytes: nonKeyframe.size,
            });
        }

        expect(readers).toHaveLength(2);
        expect(imageProbe.loads).toBe(2);
    });

    it('reads JPEG dimensions behind two 40 KiB APP1 segments within the 256 KiB slice', async () => {
        const header = jpegWithApp1Segments(6000, 4000, 2, 40 * 1024);
        expect(header.length).toBeGreaterThan(65_536);
        expect(header.length).toBeLessThan(262_144);
        const file = fileWithHeader(header, header.length, 'scan.jpg', 'image/jpeg');

        const result = await prepareIdentityDocumentFile(file, 100);

        expect(result.compressed).toBe(true);
        expect(result.file).not.toBe(file);
        expect(readers).toHaveLength(1);
        expect(imageProbe.loads).toBe(1);
    });

    it('fails closed when the JPEG SOF lies beyond the 256 KiB header slice', async () => {
        const header = jpegWithApp1Segments(6000, 4000, 5, 60_000);
        expect(header.length).toBeGreaterThan(262_144);
        const file = fileWithHeader(header, header.length, 'scan.jpg', 'image/jpeg');

        const result = await prepareIdentityDocumentFile(file, 100);

        expect(result).toEqual({ file, compressed: false, originalBytes: file.size });
        expect(readers).toHaveLength(0);
        expect(imageProbe.images).toHaveLength(0);
        expect(document.createElement).not.toHaveBeenCalledWith('canvas');
    });

    it('never upscales a small oversized-by-bytes image and falls back to ausweis.jpg', async () => {
        imageWidth = 800;
        imageHeight = 500;
        const file = fileWithHeader(webpVp8xHeader(800, 500), 100, '', 'image/webp');

        const result = await prepareIdentityDocumentFile(file, 50);

        expect(result.compressed).toBe(true);
        expect(result.file.name).toBe('ausweis.jpg');
        expect(mockCanvas.width).toBe(800);
        expect(mockCanvas.height).toBe(500);
    });

    it('retries lower qualities and scales until the output fits', async () => {
        const huge = new Blob([new Uint8Array(500)], { type: 'image/jpeg' });
        blobFor = (_width, _height, quality) => (quality > 0.7 ? huge : smallJpeg());
        const file = oversizedFile();

        const result = await prepareIdentityDocumentFile(file, 100);

        expect(result.compressed).toBe(true);
        expect(toBlobCalls.map(call => call.quality)).toEqual([0.9, 0.8, 0.7]);
        expect(toBlobCalls.every(call => call.width === 3000 && call.height === 2000)).toBe(true);
    });

    it('reduces canvas dimensions when quality alone is not enough', async () => {
        const huge = new Blob([new Uint8Array(500)], { type: 'image/jpeg' });
        let calls = 0;
        blobFor = () => (++calls < 15 ? huge : smallJpeg());
        const file = oversizedFile();

        const result = await prepareIdentityDocumentFile(file, 100);

        expect(result.compressed).toBe(true);
        expect(toBlobCalls.map(call => [call.width, call.quality])).toEqual([
            [3000, 0.9], [3000, 0.8], [3000, 0.7], [3000, 0.6], [3000, 0.5],
            [2400, 0.9], [2400, 0.8], [2400, 0.7], [2400, 0.6], [2400, 0.5],
            [1950, 0.9], [1950, 0.8], [1950, 0.7], [1950, 0.6], [1950, 0.5],
        ]);
        expect(result.file.size).toBe(smallJpeg().size);
    });

    it('returns the original file when the image cannot be decoded', async () => {
        failImageLoad = true;
        const file = oversizedFile();

        const result = await prepareIdentityDocumentFile(file);

        expect(result).toEqual({ file, compressed: false, originalBytes: file.size });
        expect(result.file).toBe(file);
        expect(imageProbe.failures).toBe(1);
        expect(toBlobCalls).toHaveLength(0);
    });

    it('returns the original file when canvas encoding fails or never fits', async () => {
        const file = oversizedFile();
        blobFor = () => null;

        const nullResult = await prepareIdentityDocumentFile(file);
        expect(nullResult).toEqual({ file, compressed: false, originalBytes: file.size });
        expect(nullResult.file).toBe(file);
        expect(toBlobCalls).toHaveLength(15);

        blobFor = () => new Blob([new Uint8Array(MAX_BYTES + 1)], { type: 'image/jpeg' });
        const tooBigResult = await prepareIdentityDocumentFile(file);
        expect(tooBigResult).toEqual({ file, compressed: false, originalBytes: file.size });
        expect(tooBigResult.file).toBe(file);
        expect(toBlobCalls).toHaveLength(30);
    });

    it('returns the original file above maxInputBytes without decoding it', async () => {
        const file = oversizedFile();

        const result = await prepareIdentityDocumentFile(file, MAX_BYTES, { maxInputBytes: 100 });

        expect(result).toEqual({ file, compressed: false, originalBytes: file.size });
        expect(result.file).toBe(file);
        expect(imageProbe.images).toHaveLength(0);
        expect(readers).toHaveLength(0);
        expect(document.createElement).not.toHaveBeenCalledWith('canvas');
    });

    it('returns the original file above the 24 MP header cap before any decode', async () => {
        const jpeg = oversizedFile('scan.jpg', 'image/jpeg', jpegHeader(8000, 6000));
        const png = oversizedFile('scan.png', 'image/png', pngHeader(6000, 5000));

        const jpegResult = await prepareIdentityDocumentFile(jpeg);
        const pngResult = await prepareIdentityDocumentFile(png);

        expect(jpegResult).toEqual({ file: jpeg, compressed: false, originalBytes: jpeg.size });
        expect(pngResult).toEqual({ file: png, compressed: false, originalBytes: png.size });
        expect(readers).toHaveLength(0);
        expect(imageProbe.images).toHaveLength(0);
        expect(document.createElement).not.toHaveBeenCalledWith('canvas');
    });

    it('returns the original file for malformed or truncated headers without decoding', async () => {
        const fixtures: File[] = [
            fileWithHeader(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), 120),
            oversizedFile('scan.jpg', 'image/jpeg', new Uint8Array([0xff, 0xd8])),
            oversizedFile('scan.jpg', 'image/jpeg', new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x03])),
            oversizedFile('scan.webp', 'image/webp', new Uint8Array(40)),
            oversizedFile('scan.webp', 'image/webp', webpVp8lHeader(6000, 4000).map((b, i) => (i === 20 ? 0x00 : b))),
        ];

        for (const file of fixtures) {
            const result = await prepareIdentityDocumentFile(file, 100);
            expect(result).toEqual({ file, compressed: false, originalBytes: file.size });
        }
        expect(readers).toHaveLength(0);
        expect(imageProbe.images).toHaveLength(0);
        expect(document.createElement).not.toHaveBeenCalledWith('canvas');
    });

    it('returns the original file for a pre-aborted signal without decoding', async () => {
        const controller = new AbortController();
        controller.abort();
        const file = oversizedFile();

        const result = await prepareIdentityDocumentFile(file, MAX_BYTES, { signal: controller.signal });

        expect(result).toEqual({ file, compressed: false, originalBytes: file.size });
        expect(result.file).toBe(file);
        expect(imageProbe.images).toHaveLength(0);
        expect(readers).toHaveLength(0);
        expect(toBlobCalls).toHaveLength(0);
        expect(document.createElement).not.toHaveBeenCalledWith('canvas');
    });

    it('aborts the FileReader when the signal fires during the read', async () => {
        holdReaderRead = true;
        const controller = new AbortController();
        const file = oversizedFile();
        const pending = prepareIdentityDocumentFile(file, MAX_BYTES, { signal: controller.signal });

        await vi.waitFor(() => expect(readers).toHaveLength(1));
        controller.abort();

        const result = await pending;
        expect(result).toEqual({ file, compressed: false, originalBytes: file.size });
        expect(result.file).toBe(file);
        expect(readers[0].abort).toHaveBeenCalledTimes(1);
        expect(readers[0].onload).toBeNull();
        expect(readers[0].onabort).toBeNull();
        expect(imageProbe.images).toHaveLength(0);
        expect(document.createElement).not.toHaveBeenCalledWith('canvas');
    });

    it('aborts the FileReader when the read times out', async () => {
        vi.useFakeTimers();
        holdReaderRead = true;
        const file = oversizedFile();
        const pending = prepareIdentityDocumentFile(file, MAX_BYTES);

        await vi.advanceTimersByTimeAsync(16_000);
        const result = await pending;

        expect(result).toEqual({ file, compressed: false, originalBytes: file.size });
        expect(readers).toHaveLength(1);
        expect(readers[0].abort).toHaveBeenCalledTimes(1);
        expect(imageProbe.images).toHaveLength(0);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('stops decoding and encoding when aborted during image load', async () => {
        holdImageLoad = true;
        const controller = new AbortController();
        const file = oversizedFile();
        const pending = prepareIdentityDocumentFile(file, MAX_BYTES, { signal: controller.signal });

        await vi.waitFor(() => expect(imageProbe.images).toHaveLength(1));
        controller.abort();

        const result = await pending;
        expect(result).toEqual({ file, compressed: false, originalBytes: file.size });
        expect(result.file).toBe(file);
        expect(toBlobCalls).toHaveLength(0);
        expect(document.createElement).not.toHaveBeenCalledWith('canvas');
    });

    it('stops the encode loop when aborted during canvas encoding', async () => {
        const controller = new AbortController();
        onToBlob = () => controller.abort();
        const file = oversizedFile();

        const result = await prepareIdentityDocumentFile(file, MAX_BYTES, { signal: controller.signal });

        expect(result).toEqual({ file, compressed: false, originalBytes: file.size });
        expect(result.file).toBe(file);
        expect(toBlobCalls).toHaveLength(1);
    });

    it('returns the original file when canvas encoding times out without continuing the ladder', async () => {
        vi.useFakeTimers();
        holdToBlob = true;
        const file = oversizedFile();
        const pending = prepareIdentityDocumentFile(file, MAX_BYTES);

        await vi.advanceTimersByTimeAsync(1);
        await vi.advanceTimersByTimeAsync(16_000);
        const result = await pending;

        expect(result).toEqual({ file, compressed: false, originalBytes: file.size });
        expect(result.file).toBe(file);
        expect(toBlobCalls).toHaveLength(1);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('cleans up the timer when canvas.toBlob throws synchronously', async () => {
        vi.useFakeTimers();
        throwToBlob = true;
        const file = oversizedFile();
        const pending = prepareIdentityDocumentFile(file, MAX_BYTES);

        await vi.advanceTimersByTimeAsync(1);
        const result = await pending;

        expect(result).toEqual({ file, compressed: false, originalBytes: file.size });
        expect(result.file).toBe(file);
        expect(toBlobCalls).toHaveLength(1);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('returns the original file when image decoding times out', async () => {
        vi.useFakeTimers();
        holdImageLoad = true;
        const file = oversizedFile();
        const pending = prepareIdentityDocumentFile(file);

        await vi.advanceTimersByTimeAsync(20_000);
        const result = await pending;

        expect(result).toEqual({ file, compressed: false, originalBytes: file.size });
        expect(result.file).toBe(file);
        expect(toBlobCalls).toHaveLength(0);
        expect(document.createElement).not.toHaveBeenCalledWith('canvas');
        expect(vi.getTimerCount()).toBe(0);
    });
});
