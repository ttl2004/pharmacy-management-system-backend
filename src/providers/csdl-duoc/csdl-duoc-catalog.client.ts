import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { CsdlDuocHttpClient, CsdlDuocHttpError } from './csdl-duoc-http.client';

export type CsdlDuocCatalogKind = 'units' | 'drug-groups' | 'countries' | 'routes';

export interface CsdlDuocCatalogItem {
  id: string;
  name: string;
}

export interface CsdlDuocDrugPageFilter {
  /** `YYYY-MM-DD` */
  lastUpdateFrom?: string;
  lastUpdateTo?: string;
}

export interface CsdlDuocPage<T> {
  page: number;
  total: number;
  data: T[];
}

/** Tối đa của sandbox/thật. */
export const CSDL_DUOC_PAGE_SIZE = 50;

/** Số (hoặc chuỗi số) hay chuỗi phía nguồn đều đọc về chuỗi; thiếu/rỗng = null. */
const looseString = z
  .union([z.string(), z.number()])
  .nullable()
  .optional()
  .transform((v) => {
    if (v === null || v === undefined) return null;
    const text = String(v).trim();
    return text === '' ? null : text;
  });

const looseInt = z
  .union([z.number(), z.string()])
  .nullable()
  .optional()
  .transform((v) => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  });

/** Một thuốc như `GET /master/drugs` trả về. Khoá lạ bỏ qua, trường thiếu = null. */
export const csdlDuocDrugSchema = z.object({
  id: z.union([z.string(), z.number()]).transform((v) => String(v).trim()),
  name: z.string().trim().min(1),
  drug_group_id: looseString,
  registration_number: looseString,
  old_registration_number: looseString,
  active_pharmaceutical_ingredient: looseString,
  strength: looseString,
  routes: z
    .array(z.object({ id: looseString, name: looseString }))
    .nullable()
    .optional(),
  approval_date: looseString,
  expiry_date: looseString,
  prescription_status: looseInt,
  special_control_type: looseInt,
  manufacturer: z.object({ name: looseString, country: looseString }).nullable().optional(),
  packagings: z
    .array(z.object({ unit_id: looseString, gtin: looseString }))
    .nullable()
    .optional(),
  last_update_time: looseString,
});

export type CsdlDuocDrug = z.infer<typeof csdlDuocDrugSchema>;

const countSchema = z.coerce.number().int().nonnegative().nullable().optional();
const catalogItemSchema = z.object({
  id: z.union([z.string(), z.number()]).transform((v) => String(v).trim()),
  name: z.union([z.string(), z.number()]).transform((v) => String(v).trim()),
});

/** Đọc danh mục thuốc và danh mục phụ (`/master/*`) bằng một tài khoản CSDL Dược. */
@Injectable()
export class CsdlDuocCatalogClient {
  constructor(private readonly http: CsdlDuocHttpClient) {}

  /** Một trang `GET /master/drugs`. */
  async fetchDrugPage(
    accountId: string,
    page: number,
    filter: CsdlDuocDrugPageFilter = {},
    pageSize = CSDL_DUOC_PAGE_SIZE,
  ): Promise<CsdlDuocPage<CsdlDuocDrug>> {
    const body = await this.http.request('master/drugs', {
      accountId,
      query: {
        page,
        page_size: Math.min(pageSize, CSDL_DUOC_PAGE_SIZE),
        last_update_from: filter.lastUpdateFrom,
        last_update_to: filter.lastUpdateTo,
      },
    });
    return this.parsePage(body, page, csdlDuocDrugSchema);
  }

  /** Tải đủ mọi trang của một danh mục phụ (units, drug-groups, countries, routes). */
  async fetchCatalog(accountId: string, kind: CsdlDuocCatalogKind): Promise<CsdlDuocCatalogItem[]> {
    const items: CsdlDuocCatalogItem[] = [];
    for (let page = 1; ; page++) {
      const body = await this.http.request(`master/${kind}`, {
        accountId,
        query: { page, page_size: CSDL_DUOC_PAGE_SIZE },
      });
      const result = this.parsePage(body, page, catalogItemSchema);
      items.push(...result.data);
      if (items.length >= result.total) return items;
      if (!result.data.length) throw new CsdlDuocHttpError(`CSDL Dược trả thiếu trang danh mục ${kind}`);
    }
  }

  private parsePage<T extends z.ZodType>(body: unknown, page: number, item: T): CsdlDuocPage<z.output<T>> {
    const parsed = z
      .object({ page: countSchema, total: countSchema, data: z.array(item).nullable().optional() })
      .safeParse(body);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new CsdlDuocHttpError(`Dữ liệu CSDL Dược sai định dạng tại ${issue.path.join('.')}: ${issue.message}`);
    }
    const data = (parsed.data.data ?? []) as z.output<T>[];
    return { page: parsed.data.page ?? page, total: parsed.data.total ?? data.length, data };
  }
}
