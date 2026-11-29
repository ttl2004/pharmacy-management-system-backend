import { Module } from '@nestjs/common';
import { DqgDocumentGuard } from './dqg-document-guard.service';

@Module({ providers: [DqgDocumentGuard], exports: [DqgDocumentGuard] })
export class DqgDocumentGuardModule {}
