interface Mention {
  type: string;
  label: string;
}

interface MentionedLists {
  mentions?: Mention[];
  history?: { mentions?: Mention[] }[];
}

/**
 * Thay tên khách trong chữ gửi sang AI. Chỉ thay dạng `@<tên>` (cách ô nhập chèn mention), so khớp nguyên văn, không
 * dựng regex từ chữ người dùng. Tại mỗi `@` lấy nhãn DÀI NHẤT trong mọi mention (cả thuốc) khớp ở vị trí đó, nên
 * "Nguyễn Văn An" không bị "Nguyễn Văn" ăn mất và khách "An" không làm hỏng nhãn thuốc "@An Thần". Nhãn thuốc được giữ
 * nguyên; nhãn khách được thay bằng `replace(label)`.
 * Giới hạn: tên gõ tay không có `@` thì không nhận ra được.
 */
function redactMentions(text: string, mentions: Mention[], replace: (label: string) => string | null): string {
  const labels = [...new Set(mentions.map((m) => m.label.trim()).filter(Boolean))].sort((a, b) => b.length - a.length);
  let out = '';
  let i = 0;
  while (i < text.length) {
    if (text[i] === '@') {
      const label = labels.find((l) => text.startsWith(l, i + 1));
      if (label) {
        const replacement = replace(label);
        out += replacement === null ? `@${label}` : `@${replacement}`;
        i += 1 + label.length;
        continue;
      }
    }
    out += text[i];
    i += 1;
  }
  return out;
}

/**
 * Chữ gửi sang AI: tên khách đang xem -> `@<mã khách>`; tên mọi khách khác được `@` (lượt này hoặc lượt trước) ->
 * `@khách`, để tên không bao giờ sang AI dù khách đó không được xem hồ sơ.
 */
export function redactChatText(text: string, dto: MentionedLists, viewedName?: string, viewedCode?: string): string {
  const mentions = [...(dto.mentions ?? []), ...(dto.history ?? []).flatMap((turn) => turn.mentions ?? [])];
  const customerLabels = new Set(mentions.filter((m) => m.type === 'customer').map((m) => m.label.trim()));
  const viewed = viewedName?.trim();
  // Khách đang xem có thể chưa nằm trong mentions (vd chip giữ từ lượt trước): vẫn phải thay tên.
  const all = viewed ? [...mentions, { type: 'customer', label: viewed }] : mentions;
  return redactMentions(text, all, (label) => {
    if (viewed && viewedCode && label === viewed) return viewedCode;
    return customerLabels.has(label) ? 'khách' : null;
  });
}
