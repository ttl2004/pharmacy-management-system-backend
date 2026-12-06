import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { UpdateOcrSettingsRequest } from './dtos/update-ocr-settings.request';
import { diffOcrUpdate, flattenOcrUpdate, toOcrSettingsResponse } from './ocr-settings.mapper';

describe('OCR upload settings', () => {
  it.each([
    { maxImages: 0 }, { maxImages: 1.2 }, { maxImages: 1001 }, { maxImages: null },
    { maxImageMb: 0 }, { maxImageMb: '7' }, { maxImageMb: 8589934592 },
  ])('rejects invalid upload settings %j', async (upload) => {
    const dto = plainToInstance(UpdateOcrSettingsRequest, { upload });
    expect(await validate(dto)).not.toHaveLength(0);
  });

  it('maps partial changes to database keys and audit entries', async () => {
    const dto = plainToInstance(UpdateOcrSettingsRequest, { upload: { maxImages: 1000 } });
    expect(await validate(dto)).toHaveLength(0);
    const rows = new Map([['ocr.upload.max_images', 20], ['ocr.upload.max_image_mb', 5]]);
    expect(toOcrSettingsResponse(rows).upload).toMatchObject({ maxImages: 20, maxImageMb: 5 });
    expect(diffOcrUpdate(rows, flattenOcrUpdate(dto))).toEqual({
      changes: [{ key: 'ocr.upload.max_images', value: 1000, secret: false }],
      before: { 'upload.maxImages': 20 },
      after: { 'upload.maxImages': 1000 },
    });
  });
});
