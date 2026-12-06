import { strToU8, zipSync } from 'fflate';
import { detectLeafletFileType } from './detect-leaflet-file-type';

const docx = () => zipSync({ 'word/document.xml': strToU8('<w:document/>') }, { level: 0 });

describe('detectLeafletFileType', () => {
  it('recognizes a real DOCX', () => {
    expect(detectLeafletFileType(Buffer.from(docx()))?.kind).toBe('DOCX');
  });

  it('does not mistake a ZIP of stored DOCX files for a DOCX', () => {
    const outer = zipSync({ 'a.docx': docx(), 'b.docx': docx() }, { level: 0 });
    expect(Buffer.from(outer).includes('word/document.xml')).toBe(true);
    expect(detectLeafletFileType(Buffer.from(outer))).toBeNull();
  });

  it('does not accept word/document.xml nested in a subfolder', () => {
    const data = zipSync({ 'x/word/document.xml': strToU8('<a/>') });
    expect(detectLeafletFileType(Buffer.from(data))).toBeNull();
  });
});
