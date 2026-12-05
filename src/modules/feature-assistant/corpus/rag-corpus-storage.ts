import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { readFile } from 'node:fs/promises';
import { text } from 'node:stream/consumers';
import { S3FileStorage } from 'src/common/storage/s3-file-storage';
import type { ExportManifest, LatestExport } from './corpus-export.types';

const LATEST_EXPORT_KEY = 'corpus/latest-export.json';

/** Bucket `pharmacy-rag` với user riêng của backend (đọc/ghi trong `corpus/`, không xoá). */
@Injectable()
export class RagCorpusStorage {
  private readonly storage: S3FileStorage | null;

  constructor(config: ConfigService) {
    const endpoint = config.get<string>('S3_ENDPOINT');
    const accessKey = config.get<string>('RAG_CORPUS_S3_ACCESS_KEY');
    const secretKey = config.get<string>('RAG_CORPUS_S3_SECRET_KEY');
    this.storage =
      endpoint && accessKey && secretKey
        ? new S3FileStorage({
            endpoint,
            accessKey,
            secretKey,
            bucket: config.get<string>('RAG_CORPUS_S3_BUCKET') ?? 'pharmacy-rag',
            region: config.get<string>('S3_REGION') ?? 'us-east-1',
          })
        : null;
  }

  isConfigured(): boolean {
    return this.storage !== null;
  }

  async getLatestExport(): Promise<LatestExport | null> {
    const file = await this.require().get(LATEST_EXPORT_KEY);
    return file ? (JSON.parse(await text(file.stream)) as LatestExport) : null;
  }

  /** `latest-export.json` ghi sau cùng, để nó chỉ trỏ tới phiên bản đã đủ file. */
  async uploadExport(version: string, gzPath: string, manifest: ExportManifest): Promise<void> {
    const storage = this.require();
    await storage.put(`corpus/${version}/documents.jsonl.gz`, await readFile(gzPath), 'application/gzip');
    await this.putJson(`corpus/${version}/export.json`, manifest);
    await this.putJson(LATEST_EXPORT_KEY, { version, sha256: manifest.sha256 } satisfies LatestExport);
  }

  private putJson(key: string, value: unknown): Promise<void> {
    return this.require().put(key, Buffer.from(JSON.stringify(value)), 'application/json');
  }

  private require(): S3FileStorage {
    if (!this.storage) throw new Error('RAG_CORPUS_S3 chưa cấu hình');
    return this.storage;
  }
}
