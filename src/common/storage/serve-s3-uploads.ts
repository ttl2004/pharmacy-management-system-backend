import { Logger } from '@nestjs/common';
import type { FastifyInstance } from 'fastify';
import type { StoredFile } from './file-storage';
import { S3FileStorage } from './s3-file-storage';

/** Chỉ hai loại tệp do app ghi; mọi key khác (kể cả chứa `..`) không được đọc từ bucket. */
const SERVABLE_KEY = /^(products\/[0-9a-f-]{36}\.(png|jpg|webp|gif)|leaflets\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\.webp)$/;

/** `GET /uploads/*` đọc từ kho S3, giữ nguyên URL như khi phục vụ tĩnh từ đĩa (công khai, không cần đăng nhập). */
export function registerS3Uploads(fastify: FastifyInstance, storage: S3FileStorage): void {
  const logger = new Logger('S3Uploads');

  fastify.get<{ Params: { '*': string } }>('/uploads/*', async (request, reply) => {
    const key = request.params['*'];
    if (!SERVABLE_KEY.test(key)) return reply.code(404).send();

    let file: StoredFile | null;
    try {
      file = await storage.get(key);
    } catch (error) {
      // Không trả thông báo lỗi của SDK ra ngoài: nó chứa địa chỉ nội bộ của kho.
      logger.error(`Không đọc được ${key} từ kho`, error as Error);
      return reply.code(503).send();
    }
    if (!file) return reply.code(404).send();

    reply.header('content-type', file.contentType);
    if (file.contentLength !== undefined) reply.header('content-length', file.contentLength);
    // Key chứa uuid hoặc mã trích xuất nên nội dung không đổi: cho trình duyệt giữ lâu, đỡ tải lại qua backend.
    reply.header('cache-control', 'public, max-age=31536000, immutable');
    return reply.send(file.stream);
  });
}
