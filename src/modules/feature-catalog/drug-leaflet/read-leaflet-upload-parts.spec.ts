import multipart from '@fastify/multipart';
import Fastify from 'fastify';
import { readLeafletUploadParts } from './read-leaflet-upload-parts';

describe('leaflet multipart limits', () => {
  const app = Fastify();
  const limits = { maxImages: 2, maxImageMb: 1, maxDocumentMb: 2, maxPdfPages: 30, maxImportLeaflets: 20, maxImportMb: 100 };
  const mib = 1024 * 1024;

  beforeAll(async () => {
    await app.register(multipart, { limits: { files: 20, fileSize: 5 * mib } });
    app.post('/', async (request) => (await readLeafletUploadParts(request, limits)).files.map((file) => file.buffer.length));
    await app.ready();
  });
  afterAll(() => app.close());

  /** Ảnh giả: đầu file là chữ ký PNG để qua bước nhận loại. */
  function png(size: number): Buffer {
    const buffer = Buffer.alloc(size);
    Buffer.from([0x89, 0x50, 0x4e, 0x47]).copy(buffer);
    return buffer;
  }

  function upload(sizes: number[]) {
    const boundary = 'test-leaflet-boundary';
    const parts = sizes.flatMap((size, index) => [
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="images"; filename="${index}.png"\r\nContent-Type: image/png\r\n\r\n`),
      png(size),
      Buffer.from('\r\n'),
    ]);
    parts.push(Buffer.from(`--${boundary}--\r\n`));
    return app.inject({
      method: 'POST',
      url: '/',
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: Buffer.concat(parts),
    });
  }

  it('accepts equality and rejects the first extra file or byte', async () => {
    expect((await upload([mib, 4])).json()).toEqual([mib, 4]);
    expect((await upload([mib + 1])).json()).toHaveProperty('message', 'Mỗi ảnh tối đa 1 MiB');
    expect((await upload([4, 4, 4])).json()).toHaveProperty('message', 'Tối đa 2 ảnh');
  });

  it('can raise both limits above the defaults registered for other routes', async () => {
    limits.maxImages = 21;
    limits.maxImageMb = 6;
    const sizes = [6 * mib, ...Array<number>(20).fill(4)];
    expect((await upload(sizes)).json()).toEqual(sizes);
  });
});
