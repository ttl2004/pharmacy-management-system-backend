import { Injectable } from '@nestjs/common';
import { PrismaService } from 'src/common/databases/prisma.service';
import type { AssistantCustomerAccess } from './assistant-customer-access.service';
import type { AssistantChatRequest, AssistantCommand } from './dtos/assistant.request';

/** Số lượt hỏi gần nhất còn mang theo thuốc đã `@`, để câu hỏi tiếp vẫn có đúng id. */
const EARLIER_TURNS = 5;

export interface ContextProduct {
  productId: string;
  name: string;
  /** Id thuốc Dược Quốc gia (khoá của corpus RAG); null khi hàng chưa liên kết thuốc. */
  drugId: string | null;
}

/** Dòng giỏ POS kèm nhãn "Mua cho" (null = chưa gán). */
export interface ContextCartLine extends ContextProduct {
  forWhom: string | null;
}

export interface RagChatContext {
  mentions: ContextProduct[];
  earlierMentions: ContextProduct[];
  cart: ContextCartLine[];
  /** Khách đang xem hồ sơ: chỉ mã khách. Tên, SĐT, id khách không sang RAG. */
  customer: { code: string } | null;
  /** FE gửi khách nhưng người hỏi không được xem hồ sơ. */
  customerDenied: boolean;
}

/** Thân `/chat` gửi sang RAG. */
export interface RagChatRequest {
  question: string;
  history?: { role: 'user' | 'assistant'; content: string }[];
  topK?: number;
  context: RagChatContext;
  command?: AssistantCommand;
  toolTicket: string;
  /** Chỉ super admin: RAG phát thêm sự kiện `tool-debug`. */
  debug?: boolean;
}

/** Đổi id hàng hoá FE gửi (`@`, giỏ) thành tên và id thuốc lấy từ DB. */
@Injectable()
export class AssistantChatContextService {
  constructor(private readonly prisma: PrismaService) {}

  async build(
    dto: AssistantChatRequest,
    customer: AssistantCustomerAccess | null,
    customerDenied: boolean,
  ): Promise<RagChatContext> {
    // Mục khách chỉ để thay tên trong chữ (xem controller); sang RAG chỉ có mục thuốc.
    const drugIds = (list?: { type: string; id: string }[]) => (list ?? []).filter((m) => m.type === 'drug').map((m) => m.id);
    const mentionIds = drugIds(dto.mentions);
    const earlierIds = (dto.history ?? [])
      .filter((turn) => turn.role === 'user')
      .slice(-EARLIER_TURNS)
      .flatMap((turn) => drugIds(turn.mentions))
      .filter((id) => !mentionIds.includes(id));
    const cartItems = dto.cart ?? [];

    const ids = [...new Set([...mentionIds, ...earlierIds, ...cartItems.map((item) => item.productId)])];
    // Id không còn (giỏ vừa đổi, hàng đã xoá) thì bỏ, không làm hỏng câu hỏi.
    const rows = ids.length
      ? await this.prisma.product.findMany({
          where: { id: { in: ids }, isDeleted: false },
          select: { id: true, name: true, drugId: true },
        })
      : [];
    const byId = new Map(rows.map((row) => [row.id, { productId: row.id, name: row.name, drugId: row.drugId }]));
    const pick = (list: string[]) => [...new Set(list)].flatMap((id) => byId.get(id) ?? []);

    // Giỏ giữ một mục cho mỗi cặp (hàng, "Mua cho"): cùng hàng mua cho hai người khác nhau không được gộp.
    const seen = new Set<string>();
    const cart = cartItems.flatMap((item): ContextCartLine[] => {
      const product = byId.get(item.productId);
      const forWhom = item.forWhom?.trim() || null;
      const key = `${item.productId}|${forWhom?.toLowerCase() ?? ''}`;
      if (!product || seen.has(key)) return [];
      seen.add(key);
      return [{ ...product, forWhom }];
    });

    return {
      mentions: pick(mentionIds),
      earlierMentions: pick(earlierIds),
      cart,
      customer: customer ? { code: customer.code } : null,
      customerDenied,
    };
  }
}
