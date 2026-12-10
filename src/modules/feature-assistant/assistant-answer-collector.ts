import { parseUsageEntries, type UsageEntry } from './assistant-usage-parser';

/** Câu trả lời gom được từ luồng SSE, dùng để lưu lịch sử. */
export interface TurnResult {
  content: string;
  status: 'DONE' | 'STOPPED' | 'ERROR';
  error: string | null;
  sources: unknown[] | null;
  /** Kết quả gốc của các công cụ AI đã gọi, theo thứ tự nhận. */
  toolResults: unknown[] | null;
  /** Vết gọi công cụ (`tool-debug`), RAG chỉ gửi cho lượt của super admin. */
  debugTrace: unknown[] | null;
  ragAnswerId: string | null;
  /** Phiên bản corpus RAG đã dùng để trả lời; null khi RAG bản cũ không gửi. */
  corpusVersion: string | null;
  usage: UsageEntry[];
}

const MAX_TOOL_RESULTS = 20;
const MAX_TOOL_RESULT_CHARS = 50_000;

/** Luồng kết thúc thế nào: RAG đóng bình thường, người dùng ngắt, hay hỏng (kèm câu thông báo). */
export type StreamEnd = { kind: 'closed' } | { kind: 'aborted' } | { kind: 'failed'; message: string };

type EventData = {
  text?: unknown;
  sources?: unknown;
  answerId?: unknown;
  corpusVersion?: unknown;
  message?: unknown;
  usage?: unknown;
  callId?: unknown;
  name?: unknown;
  ok?: unknown;
};

/**
 * Đọc ké các chunk SSE đang được chuyển tiếp về FE; không sửa, không giữ lại chunk nào.
 * Một sự kiện (hay một ký tự UTF-8) có thể bị cắt giữa hai chunk.
 */
export class AssistantAnswerCollector {
  private readonly decoder = new TextDecoder();
  private buffer = '';
  private event = 'message';
  private dataLines: string[] = [];
  private content = '';
  private sources: unknown[] | null = null;
  private toolResults: unknown[] = [];
  private debugTrace: unknown[] = [];
  private ragAnswerId: string | null = null;
  private corpusVersion: string | null = null;
  private usage: UsageEntry[] = [];
  private done = false;
  private errorMessage: string | null = null;

  push(chunk: Uint8Array): void {
    this.buffer += this.decoder.decode(chunk, { stream: true });
    const lines = this.buffer.split('\n');
    this.buffer = lines.pop() ?? '';
    for (const line of lines) this.readLine(line.replace(/\r$/, ''));
  }

  result(end: StreamEnd): TurnResult {
    // Sự kiện cuối có thể thiếu dòng trống kết thúc.
    this.readLine((this.buffer + this.decoder.decode()).replace(/\r$/, ''));
    this.buffer = '';
    this.flushEvent();
    const base = {
      content: this.content,
      sources: this.sources,
      toolResults: this.toolResults.length ? this.toolResults : null,
      debugTrace: this.debugTrace.length ? this.debugTrace : null,
      ragAnswerId: this.ragAnswerId,
      corpusVersion: this.corpusVersion,
      usage: this.usage,
    };
    // Sự kiện RAG đã gửi được ưu tiên: `done` rồi FE mới đóng kết nối thì vẫn là trả lời xong.
    if (this.errorMessage !== null) return { ...base, status: 'ERROR', error: this.errorMessage };
    if (this.done) return { ...base, status: 'DONE', error: null };
    if (end.kind === 'aborted') return { ...base, status: 'STOPPED', error: null };
    if (end.kind === 'failed') return { ...base, status: 'ERROR', error: end.message };
    return { ...base, status: 'DONE', error: null };
  }

  private readLine(line: string): void {
    if (line === '') return this.flushEvent();
    if (line.startsWith('event:')) this.event = line.slice('event:'.length).trim();
    else if (line.startsWith('data:')) this.dataLines.push(line.slice('data:'.length).replace(/^ /, ''));
  }

  private flushEvent(): void {
    const event = this.event;
    const raw = this.dataLines.join('\n');
    this.event = 'message';
    this.dataLines = [];
    if (!raw) return;
    let data: EventData;
    try {
      data = (JSON.parse(raw) ?? {}) as EventData;
    } catch {
      return; // sự kiện hỏng: FE tự báo lỗi, ở đây chỉ bỏ qua
    }
    if (event === 'delta' && typeof data.text === 'string') this.content += data.text;
    else if (event === 'sources' && Array.isArray(data.sources)) this.sources = data.sources;
    else if (event === 'tool-result') this.addToolResult(data, raw.length);
    // RAG đã cắt độ dài từng chuỗi; ở đây chỉ chặn số mục.
    else if (event === 'tool-debug') {
      if (this.debugTrace.length < MAX_TOOL_RESULTS) this.debugTrace.push(data);
    }
    else if (event === 'done') {
      this.done = true;
      if (typeof data.answerId === 'string') this.ragAnswerId = data.answerId.slice(0, 200);
      if (typeof data.corpusVersion === 'string') this.corpusVersion = data.corpusVersion.slice(0, 32);
      this.usage = parseUsageEntries(data.usage);
    } else if (event === 'error') {
      this.usage = parseUsageEntries(data.usage);
      this.errorMessage = typeof data.message === 'string' ? data.message : 'Trợ lý trả lỗi';
    }
  }

  /** Kết quả quá lớn chỉ giữ phần định danh, để một lượt hỏi không phình dòng lịch sử. */
  private addToolResult(data: EventData, size: number): void {
    if (this.toolResults.length >= MAX_TOOL_RESULTS) return;
    const { callId, name, ok } = data;
    this.toolResults.push(size > MAX_TOOL_RESULT_CHARS ? { callId, name, ok, truncated: true } : data);
  }
}
