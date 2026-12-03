import {
  Body,
  Controller,
  Headers,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { PaymentProvider } from '@prisma/client';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { PrismaService } from 'src/common/databases/prisma.service';
import { ErrorCode } from 'src/common/types/error-code';
import { secretMatches } from '../payment-secret';
import { BankTransactionProcessor } from './bank-transaction.processor';
import { parseProviderPayload, readWebhookSecret } from './provider-payload';

/** Địa chỉ công khai SePay / Pay2S gọi khi có giao dịch; xác thực bằng khoá riêng của từng tài khoản. */
@Controller('webhooks/payment')
@ApiTags('Payment')
export class PaymentWebhookController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly processor: BankTransactionProcessor,
  ) {}

  @Post(':accountId')
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @ApiOperation({ description: 'Webhook SePay / Pay2S. Trả đúng `{"success": true}` (không bọc envelope).' })
  async receive(
    @Param('accountId', ParseUUIDPipe) accountId: string,
    @Headers('authorization') authorization: string | undefined,
    @Body() body: unknown,
    @Req() request: FastifyRequest,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    const account = await this.prisma.paymentAccount.findFirst({
      where: { id: accountId, isDeleted: false, isActive: true, provider: { not: PaymentProvider.MANUAL } },
    });
    const secret = account && readWebhookSecret(account.provider, authorization);
    if (!account?.webhookSecretHash || !secret || !secretMatches(secret, account.webhookSecretHash)) {
      // Không dùng ErrorException: bộ lọc lỗi trả mọi ErrorException thành HTTP 400.
      throw new UnauthorizedException({ code: ErrorCode.HTTP_UNAUTHORIZED, message: 'Khoá webhook không hợp lệ' });
    }
    for (const txn of parseProviderPayload(account.provider, body)) {
      await this.processor.process(account, txn, String(request.id));
    }
    await reply.status(200).send({ success: true });
  }
}
