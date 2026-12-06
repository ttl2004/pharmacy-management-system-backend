import { Injectable } from '@nestjs/common';
import { PrismaService } from 'src/common/databases/prisma.service';
import type { AssistantChatRequest, AssistantCommand } from './dtos/assistant.request';

/** Số lượt hỏi gần nhất còn mang theo thuốc đã `@`, để câu hỏi tiếp vẫn có đúng id. */
const EARLIER_TURNS = 5;

export interface ContextProduct {
  productId: string;
  name: string;
  /** Id thuốc Dược Quốc gia (khoá của corpus RAG); null khi hàng chưa liên kết thuốc. */
  drugId: string | null;
}

export interface RagChatContext {
  mentions: ContextProduct[];
  earlierMentions: ContextProduct[];
  cart: ContextProduct[];
}

/** Thân `/chat` gửi sang RAG. */
export interface RagChatRequest {
  question: string;
  history?: { role: 'user' | 'assistant'; content: string }[];
  topK?: number;
  context: RagChatContext;
  command?: AssistantCommand;
  toolTicket: string;
}

/** Đổi id hàng hoá FE gửi (`@`, giỏ) thành tên và id thuốc lấy từ DB. */
@Injectable()
export class AssistantChatContextService {
  constructor(private readonly prisma: PrismaService) {}

  async build(dto: AssistantChatRequest): Promise<RagChatContext> {
    const mentionIds = (dto.mentions ?? []).map((m) => m.id);
    const earlierIds = (dto.history ?? [])
      .filter((turn) => turn.role === 'user')
      .slice(-EARLIER_TURNS)
      .flatMap((turn) => turn.mentions ?? [])
      .map((m) => m.id)
      .filter((id) => !mentionIds.includes(id));
    const cartIds = (dto.cart ?? []).map((item) => item.productId);

    const ids = [...new Set([...mentionIds, ...earlierIds, ...cartIds])];
    // Id không còn (giỏ vừa đổi, hàng đã xoá) thì bỏ, không làm hỏng câu hỏi.
    const rows = ids.length
      ? await this.prisma.product.findMany({
          where: { id: { in: ids }, isDeleted: false },
          select: { id: true, name: true, drugId: true },
        })
      : [];
    const byId = new Map(rows.map((row) => [row.id, { productId: row.id, name: row.name, drugId: row.drugId }]));
    const pick = (list: string[]) => [...new Set(list)].flatMap((id) => byId.get(id) ?? []);

    return { mentions: pick(mentionIds), earlierMentions: pick(earlierIds), cart: pick(cartIds) };
  }
}
