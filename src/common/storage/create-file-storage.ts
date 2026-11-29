import { DiskFileStorage } from './disk-file-storage';
import { FileStorage, UPLOAD_ROOT } from './file-storage';
import { S3FileStorage } from './s3-file-storage';

/** S3 khi có `S3_ENDPOINT` (schema env đã bắt buộc đủ khoá và bucket), ngược lại ghi đĩa. */
export function createFileStorage(env: NodeJS.ProcessEnv): FileStorage {
  if (!env.S3_ENDPOINT) return new DiskFileStorage(UPLOAD_ROOT);
  const { S3_ACCESS_KEY, S3_SECRET_KEY, S3_BUCKET } = env;
  if (!S3_ACCESS_KEY || !S3_SECRET_KEY || !S3_BUCKET) {
    throw new Error('S3_ENDPOINT yêu cầu S3_ACCESS_KEY, S3_SECRET_KEY và S3_BUCKET');
  }
  return new S3FileStorage({
    endpoint: env.S3_ENDPOINT,
    accessKey: S3_ACCESS_KEY,
    secretKey: S3_SECRET_KEY,
    bucket: S3_BUCKET,
    region: env.S3_REGION || 'us-east-1',
  });
}
