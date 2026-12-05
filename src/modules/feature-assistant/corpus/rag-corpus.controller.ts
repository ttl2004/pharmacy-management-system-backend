import { Body, Controller, Get, HttpCode, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AUTH_JWT } from 'src/common/constants/app.constant';
import { CurrentActor, type RequestActor } from 'src/common/decorators/current-actor.decorator';
import { AuthzGuard } from '../../feature-auth/authz/guards/auth.guard';
import { RequirePermissions } from '../../feature-auth/permission/decorators/require-permissions.decorator';
import { PermissionGuard } from '../../feature-auth/permission/guards/permission.guard';
import { RagCorpusRebuildRequest } from './dtos/rag-corpus-rebuild.request';
import { RagCorpusStatusService } from './rag-corpus-status.service';

/** Kiến thức chatbot: corpus dựng từ CSDL dược, index ở RAG service. */
@Controller('assistant/corpus')
@ApiTags('Assistant')
@ApiBearerAuth(AUTH_JWT)
@UseGuards(AuthzGuard, PermissionGuard)
export class RagCorpusController {
  constructor(private readonly service: RagCorpusStatusService) {}

  @RequirePermissions('system-setting:update')
  @Post('rebuild')
  @HttpCode(202)
  @ApiOperation({ summary: 'Export lại corpus và báo RAG cập nhật chỉ mục' })
  rebuild(@Body() body: RagCorpusRebuildRequest, @CurrentActor() actor: RequestActor) {
    return this.service.requestRebuild(actor, body.full ?? false);
  }

  @RequirePermissions('system-setting:read')
  @Get('status')
  @ApiOperation({ summary: 'Trạng thái export và index, 10 lần gần nhất' })
  status() {
    return this.service.status();
  }
}
