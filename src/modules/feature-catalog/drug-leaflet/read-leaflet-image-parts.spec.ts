import multipart from '@fastify/multipart';
import Fastify from 'fastify';
import { readLeafletImageParts } from './read-leaflet-image-parts';

describe('leaflet multipart limits', () => {
  const app = Fastify();
  const limits = { maxImages: 2, maxImageMb: 1 };
  const mib = 1024 * 1024;

  beforeAll(async () => {
    await app.register(multipart, { limits: { files: 20, fileSize: 5 * mib } });
    app.post('/', async (request) => (await readLeafletImageParts(request, limits)).map((file) => file.buffer.length));
    await app.ready();
  });
  afterAll(() => app.close());

  function upload(sizes: number[]) {
    const boundary = 'test-leaflet-boundary';
    const parts = sizes.flatMap((size, index) => [
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="images"; filename="${index}.png"\r\nContent-Type: image/png\r\n\r\n`),
      Buffer.alloc(size),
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
    expect((await upload([mib, 1])).json()).toEqual([mib, 1]);
    expect((await upload([mib + 1])).json()).toHaveProperty('message', 'Mỗi ảnh tối đa 1 MiB');
    expect((await upload([1, 1, 1])).json()).toHaveProperty('message', 'Tối đa 2 ảnh');
  });

  it('can raise both limits above the defaults registered for other routes', async () => {
    limits.maxImages = 21;
    limits.maxImageMb = 6;
    const sizes = [6 * mib, ...Array<number>(20).fill(1)];
    expect((await upload(sizes)).json()).toEqual(sizes);
  });
});
