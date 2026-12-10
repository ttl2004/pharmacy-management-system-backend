import { Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AUTH_JWT } from 'src/common/constants/app.constant';
import { CurrentActor, type RequestActor } from 'src/common/decorators/current-actor.decorator';
import { AuthRole } from 'src/common/types/common.enum';
import { AuthzGuard } from '../feature-auth/authz/guards/auth.guard';
import { AssistantHistoryService } from './assistant-history.service';

/** Lịch sử trò chuyện: mỗi tài khoản chỉ thấy và xoá được cuộc của chính mình. */
@Controller('assistant/conversations')
@ApiTags('Assistant')
@ApiBearerAuth(AUTH_JWT)
@UseGuards(AuthzGuard)
export class AssistantConversationController {
  constructor(private readonly history: AssistantHistoryService) {}

  @Get()
  @ApiOperation({ description: 'Tối đa 200 cuộc trò chuyện mới cập nhật nhất của người đang đăng nhập.' })
  list(@CurrentActor() actor: RequestActor) {
    return this.history.list(actor.user.userId);
  }

  @Get(':id')
  @ApiOperation({ description: 'Một cuộc trò chuyện và toàn bộ tin nhắn. Mã lỗi: RECORD_NOT_FOUND (1600).' })
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: RequestActor) {
    return this.history.get(actor.user.userId, id, actor.user.role === AuthRole.SUPER_ADMIN);
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({ description: 'Xoá mềm: biến mất khỏi lịch sử, tin nhắn và đánh giá vẫn còn trong DB.' })
  async remove(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: RequestActor): Promise<void> {
    await this.history.remove(actor.user.userId, id);
  }
}
