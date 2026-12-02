/** Cấu hình gọi một LLM tương thích OpenAI (`POST {baseUrl}/chat/completions`). */
export type LlmChatConfig = { baseUrl: string; apiKey: string; model: string; timeoutMs: number };
export type LlmChatMessage = { role: 'system' | 'user'; content: string };

/**
 * LLM không dùng được (lỗi mạng, hết giờ, HTTP lỗi, phản hồi thiếu hoặc sai JSON). Người gọi coi đây là "AI không
 * có" và quay về dữ liệu gốc, không chặn nghiệp vụ. Message cố ý chỉ chứa lý do chung và mã HTTP: KHÔNG bao giờ
 * chứa API key, nội dung prompt hay nội dung phản hồi (có thể là dữ liệu sức khỏe khách hàng).
 */
export class LlmUnavailableError extends Error {
  constructor(reason: string) {
    super(`LLM không khả dụng: ${reason}`);
    this.name = 'LlmUnavailableError';
  }
}

/**
 * Gọi chat completion ở chế độ JSON và trả về JSON đã parse từ `choices[0].message.content`.
 * Mọi lỗi đều thành `LlmUnavailableError`; lỗi gốc bị bỏ vì message của `fetch`/`JSON.parse` có thể chép lại URL
 * hoặc nội dung nhạy cảm.
 */
export async function chatJson(cfg: LlmChatConfig, messages: LlmChatMessage[]): Promise<unknown> {
  const url = `${cfg.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), cfg.timeoutMs);

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${cfg.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: cfg.model,
        messages,
        response_format: { type: 'json_object' },
        temperature: 0,
      }),
      signal: controller.signal,
    });
    if (!response.ok) throw new LlmUnavailableError(`HTTP ${response.status}`);
    return parseContent(await response.json());
  } catch (error) {
    if (error instanceof LlmUnavailableError) throw error;
    throw new LlmUnavailableError(controller.signal.aborted ? 'hết thời gian chờ' : 'lỗi mạng hoặc phản hồi không đọc được');
  } finally {
    // Timer phải tắt cả khi đã có phản hồi, nếu không giữ tiến trình sống tới hết timeout.
    clearTimeout(timer);
  }
}

/** Lấy `choices[0].message.content` rồi parse JSON; thiếu hoặc sai dạng thì ném lỗi chung. */
function parseContent(body: unknown): unknown {
  const content = (body as { choices?: { message?: { content?: unknown } }[] } | null)?.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || content.trim() === '') throw new LlmUnavailableError('phản hồi thiếu nội dung');
  try {
    return JSON.parse(content);
  } catch {
    throw new LlmUnavailableError('nội dung phản hồi không phải JSON');
  }
}
