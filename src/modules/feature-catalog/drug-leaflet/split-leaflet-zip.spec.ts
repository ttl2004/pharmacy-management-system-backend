import { strToU8, zipSync } from 'fflate';
import { createZipBudget, splitLeafletZip, ZIP_MAX_ENTRIES } from './split-leaflet-zip';

const limits = { maxImages: 3, maxImageMb: 1, maxDocumentMb: 2 };
const MIB = 1024 * 1024;

/** File giả: đầu file là chữ ký để qua `detectLeafletFileType`. */
const png = (size = 8) => {
  const data = new Uint8Array(size);
  data.set([0x89, 0x50, 0x4e, 0x47]);
  return data;
};
const pdf = (size = 8) => {
  const data = new Uint8Array(size);
  data.set(strToU8('%PDF-1.4'));
  return data;
};
const docx = () =>
  zipSync({ 'word/document.xml': strToU8('<w:document/>'), '[Content_Types].xml': strToU8('<Types/>') });
const zip = (files: Record<string, Uint8Array>) => splitLeafletZip(zipSync(files, { level: 0 }), limits);
const summary = (items: ReturnType<typeof zip>) =>
  items.map((item) => `${item.source}|${item.kind}|${item.imageCount}|${item.status}`);

describe('splitLeafletZip', () => {
  it('groups images by direct parent folder and ignores the wrapping folder', () => {
    const items = zip({
      'ds-anh/thuoc-a/1.png': png(),
      'ds-anh/thuoc-a/2.png': png(),
      'ds-anh/thuoc-b/1.png': png(),
    });
    expect(summary(items)).toEqual(['ds-anh/thuoc-a|IMAGES|2|READY', 'ds-anh/thuoc-b|IMAGES|1|READY']);
  });

  it('works without a wrapping folder', () => {
    expect(summary(zip({ 'a/1.png': png(), 'b/1.png': png() }))).toEqual(['a|IMAGES|1|READY', 'b|IMAGES|1|READY']);
  });

  it('merges root images into one FAILED item', () => {
    const items = zip({ '1.png': png(), '2.png': png() });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      kind: 'IMAGES',
      imageCount: 2,
      status: 'FAILED',
      message: 'Ảnh phải nằm trong thư mục, mỗi thư mục là 1 thuốc',
    });
  });

  it('ignores junk files and folders', () => {
    const items = zip({
      '__MACOSX/a/._1.png': png(),
      'a/.DS_Store': strToU8('x'),
      'a/Thumbs.db': strToU8('x'),
      'a/desktop.ini': strToU8('x'),
      'a/1.png': png(),
      'empty/': new Uint8Array(0),
    });
    expect(summary(items)).toEqual(['a|IMAGES|1|READY']);
  });

  it('treats PDF and DOCX at any depth as one drug each', () => {
    const items = zip({ 'x/y/a.pdf': pdf(), 'b.docx': docx() });
    expect(summary(items)).toEqual(['b.docx|DOCX|0|READY', 'x/y/a.pdf|PDF|0|READY']);
    expect(items[1].upload?.files[0].filename).toBe('a.pdf');
  });

  it('skips other file types by content, not extension', () => {
    const items = zip({ 'a/notes.txt': strToU8('hello'), 'a/fake.png': strToU8('not an image') });
    expect(items.map((item) => [item.status, item.message])).toEqual([
      ['SKIPPED', 'Không phải ảnh, PDF hoặc DOCX'],
      ['SKIPPED', 'Không phải ảnh, PDF hoặc DOCX'],
    ]);
  });

  it('fails a folder over maxImages or with an oversized image', () => {
    const many = zip({ 'a/1.png': png(), 'a/2.png': png(), 'a/3.png': png(), 'a/4.png': png() });
    expect(many[0]).toMatchObject({ status: 'FAILED', imageCount: 4 });
    const big = zip({ 'a/1.png': png(MIB + 1) });
    expect(big[0].status).toBe('FAILED');
  });

  it('fails a document over maxDocumentMb', () => {
    expect(zip({ 'a.pdf': pdf(2 * MIB + 1) })[0].status).toBe('FAILED');
  });

  it('sorts images in natural order', () => {
    const items = splitLeafletZip(zipSync({ 'a/10.png': png(), 'a/2.png': png(), 'a/1.png': png() }), {
      ...limits,
      maxImages: 5,
    });
    expect(items[0].upload?.files.map((file) => file.filename)).toEqual(['1.png', '2.png', '10.png']);
  });

  it('rejects a corrupt ZIP', () => {
    expect(() => splitLeafletZip(strToU8('this is not a zip file'), limits)).toThrow('ZIP bị hỏng');
  });

  it('rejects when entry count exceeds the safety cap', () => {
    const files: Record<string, Uint8Array> = {};
    for (let i = 0; i <= ZIP_MAX_ENTRIES; i += 1) files[`d${i}/1.png`] = png(4);
    expect(() => zip(files)).toThrow(`quá ${ZIP_MAX_ENTRIES} mục`);
  });

  it('rejects when total uncompressed size exceeds the cap before extracting', () => {
    const files = { 'a.bin': new Uint8Array(2 * MIB), 'b.bin': new Uint8Array(2 * MIB) };
    expect(() => splitLeafletZip(zipSync(files), limits, { budget: createZipBudget(3 * MIB) })).toThrow('vượt 3 MiB');
  });

  it('counts the real size of stored entries even when originalSize is forged to 0', () => {
    const data = zipSync(
      { 'a.bin': new Uint8Array(MIB), 'b.bin': new Uint8Array(MIB), 'c.bin': new Uint8Array(MIB) },
      { level: 0 },
    );
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    let forged = 0;
    for (let i = 0; i + 28 < data.length; i += 1) {
      if (view.getUint32(i, true) === 0x02014b50) {
        view.setUint32(i + 24, 0, true);
        forged += 1;
      }
    }
    expect(forged).toBe(3);
    expect(() => splitLeafletZip(data, limits, { budget: createZipBudget(2 * MIB) })).toThrow('vượt 2 MiB');
  });

  it('detects a DOCX nested in a ZIP as DOCX, not as a ZIP', () => {
    const outer = zipSync({ 'a.docx': docx() }, { level: 0 });
    expect(summary(splitLeafletZip(outer, limits))).toEqual(['a.docx|DOCX|0|READY']);
  });

  it('prefixes source with the ZIP name, including root images', () => {
    const data = zipSync({ 'a/1.png': png(), '1.png': png(), 'b.pdf': pdf() }, { level: 0 });
    const items = splitLeafletZip(data, limits, { zipName: 'ds-anh.zip', prefixSource: true });
    expect(summary(items)).toEqual([
      'ds-anh.zip/(thư mục gốc của ZIP)|IMAGES|1|FAILED',
      'ds-anh.zip/a|IMAGES|1|READY',
      'ds-anh.zip/b.pdf|PDF|0|READY',
    ]);
  });

  it('names the corrupt ZIP in the error', () => {
    expect(() => splitLeafletZip(strToU8('nope'), limits, { zipName: 'hong.zip' })).toThrow('"hong.zip" bị hỏng');
  });

  it('shares the safety budget across several ZIPs', () => {
    const budget = createZipBudget(3 * MIB);
    const one = zipSync({ 'a.bin': new Uint8Array(2 * MIB) }, { level: 0 });
    expect(() => splitLeafletZip(one, limits, { budget })).not.toThrow();
    expect(() => splitLeafletZip(one, limits, { budget })).toThrow('vượt 3 MiB');
  });

  it('shares the entry cap across several ZIPs', () => {
    const budget = createZipBudget();
    const files: Record<string, Uint8Array> = {};
    for (let i = 0; i < ZIP_MAX_ENTRIES - 1; i += 1) files[`d${i}/1.png`] = png(4);
    splitLeafletZip(zipSync(files, { level: 0 }), limits, { budget });
    const more = zipSync({ 'x/1.png': png(), 'y/1.png': png() }, { level: 0 });
    expect(() => splitLeafletZip(more, limits, { budget })).toThrow(`quá ${ZIP_MAX_ENTRIES} mục`);
  });
});
