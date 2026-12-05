import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/** Giới hạn khớp với RAG service (base-rag/api.py) để lỗi bị chặn ở BE, không đi tới RAG mới báo. */
export class AssistantChatTurn {
  @IsIn(['user', 'assistant'])
  @ApiProperty({ enum: ['user', 'assistant'] })
  role: 'user' | 'assistant';

  @IsString()
  @MaxLength(8000)
  @ApiProperty()
  content: string;
}

export class AssistantChatRequest {
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  @ApiProperty({ example: 'Metformin chống chỉ định với những trường hợp nào?' })
  question: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => AssistantChatTurn)
  @ApiPropertyOptional({ type: [AssistantChatTurn], description: 'Các lượt hỏi/đáp trước, cũ → mới.' })
  history?: AssistantChatTurn[];

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(15)
  @ApiPropertyOptional({ description: 'Số đoạn truy xuất; bỏ trống = mặc định của RAG service.' })
  topK?: number;

  @IsOptional()
  @IsUUID()
  @ApiPropertyOptional({ description: 'Cuộc trò chuyện (FE sinh). Bỏ trống = không lưu lịch sử.' })
  conversationId?: string;

  @ValidateIf((o: AssistantChatRequest) => o.conversationId !== undefined)
  @IsUUID()
  @ApiPropertyOptional({ description: 'Id của dòng trả lời (FE sinh); bắt buộc khi có conversationId.' })
  answerMessageId?: string;

  @IsOptional()
  @IsBoolean()
  @ApiPropertyOptional({ description: 'true = được phép tạo cuộc nếu chưa tồn tại.' })
  newConversation?: boolean;
}

export class AssistantFeedbackRequest {
  @IsUUID()
  @ApiProperty({ description: 'Id của dòng trả lời trong lịch sử.' })
  answerId: string;

  @IsIn(['up', 'down'])
  @ApiProperty({ enum: ['up', 'down'] })
  rating: 'up' | 'down';

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  @ApiPropertyOptional()
  comment?: string;
}
