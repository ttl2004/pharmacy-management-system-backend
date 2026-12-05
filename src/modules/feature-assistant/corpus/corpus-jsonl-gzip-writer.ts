import { createHash, type Hash } from 'node:crypto';
import { once } from 'node:events';
import { createWriteStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { createGzip, type Gzip } from 'node:zlib';
import { emptyCounts, type CorpusDocCounts, type CorpusDocument } from './corpus-document.types';

/** Ghi tài liệu ra file JSONL nén theo dạng stream; sha256 tính trên nội dung CHƯA nén (gzip chứa timestamp). */
export class CorpusJsonlGzipWriter {
  private readonly gzip: Gzip = createGzip();
  private readonly hash: Hash = createHash('sha256');
  private readonly counts: CorpusDocCounts = emptyCounts();
  private readonly completed: Promise<void>;
  private documentCount = 0;

  constructor(private readonly filePath: string) {
    this.completed = pipeline(this.gzip, createWriteStream(filePath));
    // Lỗi được ném ra ở `write`/`finish`; chặn cảnh báo unhandled rejection trong lúc đó.
    this.completed.catch(() => {});
  }

  async write(doc: CorpusDocument): Promise<void> {
    // Stream đã bị huỷ (vd hết chỗ ghi) thì không còn `drain` lẫn `error`: chờ tiếp là treo cả vòng export.
    if (this.gzip.destroyed) {
      await this.completed;
      throw new Error('Luồng ghi file corpus đã đóng');
    }
    const line = `${JSON.stringify(doc)}\n`;
    this.hash.update(line, 'utf8');
    this.counts[doc.docType] += 1;
    this.documentCount += 1;
    // `completed` chỉ thắng cuộc đua khi pipeline lỗi giữa lúc đang chờ `drain`.
    if (!this.gzip.write(line)) await Promise.race([once(this.gzip, 'drain'), this.completed]);
  }

  async finish(): Promise<{ sha256: string; counts: CorpusDocCounts; documentCount: number }> {
    this.gzip.end();
    await this.completed;
    return { sha256: this.hash.digest('hex'), counts: this.counts, documentCount: this.documentCount };
  }

  /** Đóng stream và xoá file; gọi được cả sau `finish`. */
  async abort(): Promise<void> {
    this.gzip.destroy();
    await this.completed.catch(() => {});
    await rm(this.filePath, { force: true });
  }
}
