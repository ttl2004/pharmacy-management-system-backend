import type { FastifyInstance } from 'fastify';
import { S3FileStorage } from './s3-file-storage';

/** Chỉ hai loại tệp do app ghi; mọi key khác (kể cả chứa `..`) không được đọc từ bucket. */
const SERVABLE_KEY = /^(products\/[0-9a-f-]{36}\.(png|jpg|webp|gif)|leaflets\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\.webp)$/;

/** `GET /uploads/*` đọc từ kho S3, giữ nguyên URL như khi phục vụ tĩnh từ đĩa (công khai, không cần đăng nhập). */
export function registerS3Uploads(fastify: FastifyInstance, storage: S3FileStorage): void {
  fastify.get<{ Params: { '*': string } }>('/uploads/*', async (request, reply) => {
    const key = request.params['*'];
    const file = SERVABLE_KEY.test(key) ? await storage.get(key) : null;
    if (!file) return reply.code(404).send();
    reply.header('content-type', file.contentType);
    if (file.contentLength !== undefined) reply.header('content-length', file.contentLength);
    return reply.send(file.stream);
  });
}
