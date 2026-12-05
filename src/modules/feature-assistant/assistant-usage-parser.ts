/** Số liệu một lời gọi mô hình, đọc từ trường `usage` trong sự kiện `done` / `error` của RAG. */
export interface UsageEntry {
  kind: 'LLM' | 'EMBEDDING';
  model: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
}

const MAX_ENTRIES = 20;
const MODEL_MAX_CHARS = 200;
const INT_MAX = 2_147_483_647;
/** Cột `Decimal(18,10)` chứa được tối đa 8 chữ số phần nguyên. */
const COST_LIMIT = 1e8;

const isTokenCount = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= INT_MAX;

function parseEntry(raw: unknown): UsageEntry | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const { kind, model, inputTokens, outputTokens, costUsd } = raw as Record<string, unknown>;
  if (kind !== 'llm' && kind !== 'embedding') return null;
  if (typeof model !== 'string' || !model) return null;
  if (!isTokenCount(inputTokens) || !isTokenCount(outputTokens)) return null;
  const cost = costUsd ?? null;
  if (cost !== null && !(typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 && cost < COST_LIMIT)) {
    return null;
  }
  return {
    kind: kind === 'llm' ? 'LLM' : 'EMBEDDING',
    model: model.slice(0, MODEL_MAX_CHARS),
    inputTokens,
    outputTokens,
    costUsd: cost,
  };
}

/** Phần tử sai định dạng bị bỏ; dữ liệu lạ không bao giờ làm hỏng việc lưu câu trả lời. */
export function parseUsageEntries(raw: unknown): UsageEntry[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .slice(0, MAX_ENTRIES)
    .map(parseEntry)
    .filter((entry): entry is UsageEntry => entry !== null);
}
