import { Injectable } from '@nestjs/common';
import { ErrorException } from 'src/common/exceptions/error.exception';
import { ErrorCode } from 'src/common/types/error-code';
import { SafetyCheckService } from 'src/modules/feature-safety/safety-check.service';
import type { SafetyWarning } from 'src/modules/feature-safety/safety.types';
import { OrderGuidanceDosageRepository } from './order-guidance-dosage.repository';
import {
  GUIDANCE_DISCLAIMER,
  GUIDANCE_TEXT_MAX,
  type GuidanceContent,
  type GuidanceItem,
  type GuidancePairItem,
  type GuidanceSourceItem,
  type GuidanceText,
} from './order-guidance.types';

type DrugWarningRow = Awaited<ReturnType<SafetyCheckService['drugWarnings']>>[number];

/** Cắt chữ dài hơn giới hạn lưu (DTO từ chối > GUIDANCE_TEXT_MAX): liều dùng trong HDSD có thể dài vài nghìn ký tự. */
function clip(text: string): string {
  return text.length > GUIDANCE_TEXT_MAX ? `${text.slice(0, GUIDANCE_TEXT_MAX - 3)}...` : text;
}

const plain = (text: string): GuidanceText => ({ text: clip(text), edited: false, hidden: false });

/** Lỗi 1611 (bảng dữ liệu tương tác chưa nạp / DB không dùng được): bỏ phần tương tác, vẫn dựng được liều dùng. */
function isInteractionUnavailable(error: unknown): boolean {
  return error instanceof ErrorException && error.errorCode === ErrorCode.INTERACTION_SERVICE_UNAVAILABLE;
}

/**
 * Dựng NHÁP hướng dẫn dùng thuốc cho đơn từ dữ liệu hiện tại (không lưu). Tái dùng `SafetyCheckService` cho tương tác
 * thuốc - thuốc và thuốc - bệnh / thức ăn; liều dùng lấy nguyên văn từ thuốc, không phân tích lại.
 */
@Injectable()
export class OrderGuidanceDraftBuilder {
  constructor(
    private readonly safety: SafetyCheckService,
    private readonly dosages: OrderGuidanceDosageRepository,
  ) {}

  async build(items: GuidanceSourceItem[]): Promise<GuidanceContent> {
    const productIds = [...new Set(items.map((item) => item.productId))];
    // Hàng hoá đã bị xoá mềm sau khi bán làm `SafetyCheckService` ném INVALID_REFERENCE cho cả đơn: chỉ tra phần còn sống.
    const liveIds = await this.dosages.findLiveProductIds(productIds);
    const [dosageByProduct, pairWarnings, drugWarnings] = await Promise.all([
      this.dosages.findDosageByProductIds(liveIds),
      this.loadPairWarnings(liveIds),
      this.loadDrugWarnings(liveIds),
    ]);
    const warningsByProduct = new Map(drugWarnings.map((row) => [row.productId, row]));
    const nameByProduct = new Map(items.map((item) => [item.productId, item.productName]));

    return {
      version: 1,
      generatedAt: new Date().toISOString(),
      items: items.map((item) =>
        buildItem(item, dosageByProduct.get(item.productId), warningsByProduct.get(item.productId), pairWarnings, nameByProduct),
      ),
      sellerNote: null,
      disclaimer: GUIDANCE_DISCLAIMER,
    };
  }

  private async loadPairWarnings(productIds: string[]): Promise<SafetyWarning[]> {
    try {
      const result = await this.safety.check(productIds);
      return result.warnings.filter((warning) => warning.kind === 'DRUG_DRUG');
    } catch (error) {
      if (isInteractionUnavailable(error)) return [];
      throw error;
    }
  }

  private async loadDrugWarnings(productIds: string[]): Promise<DrugWarningRow[]> {
    try {
      return await this.safety.drugWarnings(productIds);
    } catch (error) {
      if (isInteractionUnavailable(error)) return [];
      throw error;
    }
  }
}

function buildItem(
  item: GuidanceSourceItem,
  dosage: string | undefined,
  warnings: DrugWarningRow | undefined,
  pairWarnings: SafetyWarning[],
  nameByProduct: Map<string, string>,
): GuidanceItem {
  return {
    orderItemId: item.orderItemId,
    productName: item.productName,
    hidden: false,
    hasData: warnings?.hasData ?? false,
    dosage: dosage ? plain(dosage) : null,
    pairInteractions: pairsOf(item.productId, pairWarnings, nameByProduct),
    diseaseWarnings: (warnings?.diseases ?? []).map((d) => ({
      ...plain(d.description),
      diseaseName: d.diseaseName,
      severity: d.severity,
    })),
    foodWarnings: (warnings?.foods ?? []).map((f) => ({
      ...plain(f.description),
      foodName: f.foodName,
      severity: f.severity,
      management: clip(f.management),
    })),
  };
}

/** Với một thuốc: các cặp tương tác nó tham gia, kèm tên thuốc còn lại (theo `productPairs` của từng cảnh báo). */
function pairsOf(productId: string, warnings: SafetyWarning[], nameByProduct: Map<string, string>): GuidancePairItem[] {
  const result: GuidancePairItem[] = [];
  for (const warning of warnings) {
    const others = new Set<string>();
    for (const [a, b] of warning.productPairs ?? []) {
      if (a === productId) others.add(b);
      else if (b === productId) others.add(a);
    }
    for (const otherId of others) {
      const other = nameByProduct.get(otherId) ?? warning.products.find((p) => p.productId === otherId)?.name;
      if (!other) continue;
      result.push({
        ...plain(warning.description),
        otherProductName: other,
        level: warning.severity,
        management: clip(warning.management),
      });
    }
  }
  return result;
}
