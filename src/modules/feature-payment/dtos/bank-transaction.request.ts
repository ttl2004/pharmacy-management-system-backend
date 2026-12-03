import { ApiPropertyOptional } from '@nestjs/swagger';
import { BankTransactionStatus } from '@prisma/client';
import { IsEnum, IsOptional, IsString, MaxLength } from 'class-validator';
import { AbstractBaseQuery } from 'src/providers/abstract-base/abstract-base.query';

export class BankTransactionQuery extends AbstractBaseQuery {
  @IsOptional()
  @IsEnum(BankTransactionStatus)
  @ApiPropertyOptional({ enum: BankTransactionStatus })
  status?: BankTransactionStatus;
}

export class ResolveBankTransactionRequest {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  @ApiPropertyOptional({ example: 'Đã hoàn tiền cho khách' })
  note?: string;
}
