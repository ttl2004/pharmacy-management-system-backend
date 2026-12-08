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

export const ASSISTANT_COMMANDS = ['tim-thuoc', 'tim-san-pham', 'tuong-tac', 'ton-kho'] as const;
export type AssistantCommand = (typeof ASSISTANT_COMMANDS)[number];

const MAX_MENTIONS = 10;
const MAX_CART_ITEMS = 50;

/**
 * Thuốc hoặc khách được nhắc bằng `@`. Mục khách chỉ để BE thay tên khách trong câu hỏi bằng mã khách:
 * tên, SĐT của khách không được đi sang AI.
 */
export class AssistantMentionInput {
  @IsIn(['drug', 'customer'])
  @ApiProperty({ enum: ['drug', 'customer'] })
  type: 'drug' | 'customer';

  @IsUUID()
  @ApiProperty({ description: 'Id hàng hoá (type drug) hoặc id khách (type customer).' })
  id: string;

  @IsString()
  @MaxLength(200)
  @ApiProperty({ description: 'Chữ hiển thị trong câu hỏi; BE dùng tên trong DB, không dùng trường này.' })
  label: string;
}

/** Một dòng giỏ POS. Cùng hàng ở hai dòng "Mua cho" khác nhau thì gửi hai mục. */
export class AssistantCartItem {
  @IsUUID()
  @ApiProperty()
  productId: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(50)
  @ApiPropertyOptional({ description: 'Nhãn "Mua cho" của dòng (Bản thân, Mẹ...).' })
  forWhom?: string;
}

/** Khách đang được xem hồ sơ trong chat; FE giữ qua các lượt cho tới khi đổi khách / hoá đơn / cuộc chat. */
export class AssistantCustomerInput {
  @IsUUID()
  @ApiProperty({ description: 'Id khách.' })
  id: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  @ApiPropertyOptional({ description: 'SĐT tra cứu tại quầy; chỉ gửi khi khách chưa liên kết chi nhánh.' })
  lookupPhone?: string;
}

/** Giới hạn khớp với RAG service (base-rag/api.py) để lỗi bị chặn ở BE, không đi tới RAG mới báo. */
export class AssistantChatTurn {
  @IsIn(['user', 'assistant'])
  @ApiProperty({ enum: ['user', 'assistant'] })
  role: 'user' | 'assistant';

  @IsString()
  @MaxLength(8000)
  @ApiProperty()
  content: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_MENTIONS)
  @ValidateNested({ each: true })
  @Type(() => AssistantMentionInput)
  @ApiPropertyOptional({ type: [AssistantMentionInput], description: 'Thuốc đã `@` ở lượt hỏi đó.' })
  mentions?: AssistantMentionInput[];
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
  @IsArray()
  @ArrayMaxSize(MAX_MENTIONS)
  @ValidateNested({ each: true })
  @Type(() => AssistantMentionInput)
  @ApiPropertyOptional({ type: [AssistantMentionInput] })
  mentions?: AssistantMentionInput[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_CART_ITEMS)
  @ValidateNested({ each: true })
  @Type(() => AssistantCartItem)
  @ApiPropertyOptional({ type: [AssistantCartItem], description: 'Hàng trong giỏ đang mở ở POS.' })
  cart?: AssistantCartItem[];

  @IsOptional()
  @ValidateNested()
  @Type(() => AssistantCustomerInput)
  @ApiPropertyOptional({
    type: AssistantCustomerInput,
    description: 'Khách đang xem hồ sơ (cho tool xem_ho_so_khach). BE kiểm quyền xem bệnh sử ở mỗi lượt.',
  })
  customer?: AssistantCustomerInput;

  @IsOptional()
  @IsIn(ASSISTANT_COMMANDS)
  @ApiPropertyOptional({ enum: ASSISTANT_COMMANDS, description: 'Lệnh `/` ép AI dùng công cụ tương ứng.' })
  command?: AssistantCommand;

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
