import { ApiProperty } from '@nestjs/swagger';

export class SessionResponse {
  @ApiProperty({
    example: '0b8f5c1e-6d0a-4f7e-9a51-3c2d1e0f9a77',
    description: 'Mã phiên, dùng cho DELETE /auth/sessions/:sid',
  })
  sid: string;
  @ApiProperty({ example: 'Chrome · Windows', description: 'Tên thiết bị dễ đọc, tách từ User-Agent' })
  device: string;
  @ApiProperty({ type: String, nullable: true, example: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) ...' })
  userAgent: string | null;
  @ApiProperty({ type: String, nullable: true, example: '203.0.113.7' })
  ip: string | null;
  @ApiProperty({ example: '2026-12-02T08:00:00.000Z' })
  createdAt: string;
  @ApiProperty({
    type: String,
    nullable: true,
    example: '2026-12-02T09:15:00.000Z',
    description: 'Lần làm mới access token gần nhất; null nếu chưa làm mới lần nào',
  })
  lastUsedAt: string | null;
  @ApiProperty({ example: '2026-12-09T08:00:00.000Z' })
  expiresAt: string;
  @ApiProperty({ example: true, description: 'Phiên đang gọi API này' })
  current: boolean;
}

export class SessionListEnvelopeResponse {
  @ApiProperty({ type: [SessionResponse] }) data: SessionResponse[];
  @ApiProperty({ example: 0 }) errorCode: number;
  @ApiProperty({ example: '' }) traceId: string;
}
