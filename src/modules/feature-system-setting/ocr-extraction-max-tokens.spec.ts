import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { OCR_SYSTEM_SETTING_DEFAULTS } from 'src/scripts/system-settings-ocr-defaults';
import { UpdateOcrSettingsRequest } from './dtos/update-ocr-settings.request';
import { OCR_SETTING_FIELDS } from './ocr-setting-fields';
import { diffOcrUpdate, flattenOcrUpdate, toOcrSettingsResponse } from './ocr-settings.mapper';
import { OcrSettingsService } from './ocr-settings.service';

const KEY = 'ocr.extraction.max_tokens';

/** Mọi dòng nhóm "ocr" trừ `max_tokens`: môi trường chưa chạy migration/seed mới. */
const oldRows = () => OCR_SETTING_FIELDS.filter(({ key }) => key !== KEY).map(({ key }) => ({ key, value: null }));

function serviceWith(rows: { key: string; value: unknown }[]) {
  const tx = {
    systemSetting: { findMany: jest.fn().mockResolvedValue(rows), update: jest.fn(), upsert: jest.fn() },
    visionQuotaMonth: { findUnique: jest.fn().mockResolvedValue(null), upsert: jest.fn() },
  };
  const prisma = { ...tx, $transaction: (run: (db: typeof tx) => unknown) => run(tx) };
  const audit = { record: jest.fn() };
  return { tx, audit, service: new OcrSettingsService(prisma as never, audit as never) };
}

const actor = { user: { userId: 'user-1' } } as never;

describe('OCR extraction maxTokens', () => {
  it.each([3999, 64001, 16000.5, '16000', null])('rejects %j', async (maxTokens) => {
    const dto = plainToInstance(UpdateOcrSettingsRequest, { extraction: { maxTokens } });
    expect(await validate(dto)).not.toHaveLength(0);
  });

  it.each([4000, 64000])('accepts %j and maps it to the database key', async (maxTokens) => {
    const dto = plainToInstance(UpdateOcrSettingsRequest, { extraction: { maxTokens } });
    expect(await validate(dto)).toHaveLength(0);
    expect(diffOcrUpdate(new Map([[KEY, 16000]]), flattenOcrUpdate(dto))).toEqual({
      changes: [{ key: KEY, value: maxTokens, secret: false }],
      before: { 'extraction.maxTokens': 16000 },
      after: { 'extraction.maxTokens': maxTokens },
    });
  });

  it('returns the stored value, or 16000 when the row does not exist', () => {
    expect(toOcrSettingsResponse(new Map([[KEY, 32000]])).extraction.maxTokens).toBe(32000);
    expect(toOcrSettingsResponse(new Map()).extraction.maxTokens).toBe(16000);
  });

  it('seeds the default row', () => {
    expect(OCR_SYSTEM_SETTING_DEFAULTS).toContainEqual(
      expect.objectContaining({ key: KEY, value: 16000, type: 'integer' }),
    );
  });

  it('GET works without the row', async () => {
    const { service } = serviceWith(oldRows());
    await expect(service.get()).resolves.toMatchObject({ extraction: { maxTokens: 16000 } });
  });

  it('PATCH creates the missing row', async () => {
    const { service, tx } = serviceWith(oldRows());
    const saved = await service.update({ extraction: { maxTokens: 32000 } }, actor);
    expect(saved.extraction.maxTokens).toBe(32000);
    expect(tx.systemSetting.upsert).toHaveBeenCalledWith({
      where: { key: KEY },
      create: expect.objectContaining({ key: KEY, value: 32000, type: 'integer', group: 'ocr' }),
      update: { value: 32000 },
    });
  });
});
