import type { FastifyReply } from 'fastify';
import type { StoredFile } from 'src/common/storage/file-storage';

/** Trả file gốc tờ HDSD cho người đã đăng nhập; dùng với `@Res()` nên không bị bọc envelope. */
export async function sendLeafletFile(reply: FastifyReply, file: StoredFile, name: string): Promise<void> {
  reply
    .header('Content-Type', file.contentType)
    .header('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(name)}`)
    .header('Cache-Control', 'private, max-age=300')
    .header('X-Content-Type-Options', 'nosniff');
  if (file.contentLength !== undefined) reply.header('Content-Length', file.contentLength);
  await reply.send(file.stream);
}
