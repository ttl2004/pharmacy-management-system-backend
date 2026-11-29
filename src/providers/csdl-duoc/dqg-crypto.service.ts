import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

const IV_LENGTH = 12;
const TAG_LENGTH = 16;

/** Mã hoá mật khẩu tài khoản CSDL Dược bằng AES-256-GCM; khoá `DQG_SECRET_KEY` (32 byte, base64 hoặc hex). */
@Injectable()
export class DqgCryptoService {
  private readonly key: Buffer;

  constructor(config: ConfigService) {
    const raw = config.getOrThrow<string>('DQG_SECRET_KEY');
    this.key = Buffer.from(raw, /^[0-9a-fA-F]{64}$/.test(raw) ? 'hex' : 'base64');
    if (this.key.length !== 32) throw new Error('DQG_SECRET_KEY phải đúng 32 byte');
  }

  /** Trả `iv(12) + tag(16) + ciphertext`. */
  encrypt(plain: string): Uint8Array<ArrayBuffer> {
    const iv = randomBytes(IV_LENGTH);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return new Uint8Array(Buffer.concat([iv, cipher.getAuthTag(), encrypted]));
  }

  decrypt(data: Uint8Array): string {
    const buf = Buffer.from(data);
    const decipher = createDecipheriv('aes-256-gcm', this.key, buf.subarray(0, IV_LENGTH));
    decipher.setAuthTag(buf.subarray(IV_LENGTH, IV_LENGTH + TAG_LENGTH));
    return Buffer.concat([decipher.update(buf.subarray(IV_LENGTH + TAG_LENGTH)), decipher.final()]).toString('utf8');
  }
}
