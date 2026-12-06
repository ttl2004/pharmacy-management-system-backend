import { strToU8, zipSync } from 'fflate';
import { LeafletImportService } from './leaflet-import.service';
import { readLeafletImportParts, type LeafletImportEntry } from './read-leaflet-import-parts';

jest.mock('./read-leaflet-import-parts', () => ({ readLeafletImportParts: jest.fn() }));

const limits = { maxImages: 3, maxImageMb: 1, maxDocumentMb: 2, maxImportMb: 100, maxImportLeaflets: 10 };
const actor = { user: { userId: 'u1' } } as never;

const png = () => {
  const data = new Uint8Array(8);
  data.set([0x89, 0x50, 0x4e, 0x47]);
  return data;
};
const pdfFile = (filename: string): LeafletImportEntry => ({
  type: 'DOCUMENT',
  kind: 'PDF',
  file: { buffer: Buffer.from(strToU8('%PDF-1.4....')), filename, contentType: 'application/pdf', extension: 'pdf' },
});
const zipEntry = (filename: string, files: Record<string, Uint8Array>): LeafletImportEntry => ({
  type: 'ZIP',
  filename,
  zip: Buffer.from(zipSync(files, { level: 0 })),
});

function setup(entries: LeafletImportEntry[], overrides: Partial<typeof limits> = {}) {
  (readLeafletImportParts as jest.Mock).mockResolvedValue(entries);
  const create = jest.fn().mockImplementation(async (_u, _a, _t, source: string) => ({ id: `id:${source}` }));
  const service = new LeafletImportService(
    { create } as never,
    { getUploadLimits: async () => ({ ...limits, ...overrides }) } as never,
  );
  return { service, create };
}

describe('LeafletImportService.import', () => {
  it('keeps source unprefixed for a single ZIP', async () => {
    const { service } = setup([zipEntry('ds.zip', { 'a/1.png': png() })]);
    const res = await service.import({} as never, actor);
    expect(res.items.map((i) => i.source)).toEqual(['a']);
  });

  it('prefixes ZIP sources and keeps request order for several ZIPs mixed with PDF', async () => {
    const { service, create } = setup([
      pdfFile('z.pdf'),
      zipEntry('b.zip', { 'x/1.png': png(), '1.png': png() }),
      zipEntry('a.zip', { 'y/1.png': png() }),
    ]);
    const res = await service.import({} as never, actor);
    expect(res.items.map((i) => `${i.source}|${i.status}`)).toEqual([
      'z.pdf|CREATED',
      'b.zip/(thư mục gốc của ZIP)|FAILED',
      'b.zip/x|CREATED',
      'a.zip/y|CREATED',
    ]);
    expect(create).toHaveBeenCalledTimes(3);
  });

  it('prefixes a single ZIP when it comes with another file', async () => {
    const { service } = setup([pdfFile('z.pdf'), zipEntry('a.zip', { 'y/1.png': png() })]);
    const res = await service.import({} as never, actor);
    expect(res.items.map((i) => i.source)).toEqual(['z.pdf', 'a.zip/y']);
  });

  it('rejects the whole batch when one of several ZIPs is corrupt, naming it', async () => {
    const bad: LeafletImportEntry = { type: 'ZIP', filename: 'hong.zip', zip: Buffer.from('PK\x03\x04junk') };
    const { service, create } = setup([zipEntry('a.zip', { 'y/1.png': png() }), pdfFile('z.pdf'), bad]);
    await expect(service.import({} as never, actor)).rejects.toThrow('"hong.zip"');
    expect(create).not.toHaveBeenCalled();
  });

  it('rejects when the combined valid count exceeds maxImportLeaflets', async () => {
    const { service } = setup([zipEntry('a.zip', { 'x/1.png': png(), 'y/1.png': png() }), pdfFile('z.pdf')], {
      maxImportLeaflets: 2,
    });
    await expect(service.import({} as never, actor)).rejects.toThrow('vượt giới hạn 2');
  });

  it('rejects when there is no valid drug', async () => {
    const { service } = setup([zipEntry('a.zip', { '1.png': png() })]);
    await expect(service.import({} as never, actor)).rejects.toThrow('Không có thuốc hợp lệ');
  });
});
