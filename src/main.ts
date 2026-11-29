import { NestFactory } from '@nestjs/core';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';

import compress from '@fastify/compress';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { FileStorage, UPLOAD_ROOT } from './common/storage/file-storage';
import { S3FileStorage } from './common/storage/s3-file-storage';
import { registerS3Uploads } from './common/storage/serve-s3-uploads';

import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Logger } from 'nestjs-pino';
import { AUTH_JWT } from './common/constants/app.constant';
import { createFastifyAdapter } from './common/configs/fastify-adapter';
import { swaggerEnabled } from './common/configs/logger.config';
import { productionEnvWarnings, trustProxySchema } from './common/configs/env.validation';
import { ResolveExceptionFilter } from './common/exceptions/resolve.exception';
import { TransformInterceptor } from './common/interceptors/transform.interceptor';

async function bootstrap() {
  // Adapter dựng trước ConfigService nên đọc TRUST_PROXY qua đúng schema zod của env.
  const trustProxy = trustProxySchema.parse(process.env.TRUST_PROXY);
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    createFastifyAdapter({ TRUST_PROXY: trustProxy }),
    { bufferLogs: true }, // không để bị log kép
  );

  await app.register(helmet);

  await app.register(compress, {
    global: true,
    encodings: ['gzip', 'deflate', 'br'],
  });

  const configService = app.get(ConfigService);

  // Chỉ origin được khai báo mới được gọi kèm cookie: `/auth/refresh` trả access token trong body, phản chiếu mọi
  // origin thì trang lạ nào trình duyệt chịu gửi cookie tới (cùng site, hoặc mọi nơi khi SameSite=none) đọc được token.
  const corsOrigins = configService.get<string[]>('CORS_ORIGINS') ?? [];
  await app.register(cors, {
    origin: corsOrigins.length ? corsOrigins : false,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'Accept'],
  });

  await app.register(cookie);

  // Tải ảnh tờ HDSD (POST /drug-leaflet-draft): tối đa 20 file x 5 MB. Multipart đọc theo luồng nên không chịu `bodyLimit`
  // (4 MB) của adapter; tổng dung lượng bị chặn bởi `limits` này (<= 100 MB).
  await app.register(multipart, { limits: { files: 20, fileSize: 5 * 1024 * 1024 } });

  // Ảnh sản phẩm, ảnh tờ HDSD ở `/uploads/` - không cần đăng nhập như ảnh công khai storefront.
  // Có kho S3 thì đọc từ bucket, ngược lại phục vụ tĩnh từ đĩa.
  const fileStorage = app.get(FileStorage, { strict: false });
  if (fileStorage instanceof S3FileStorage) {
    registerS3Uploads(app.getHttpAdapter().getInstance(), fileStorage);
  } else {
    await mkdir(join(UPLOAD_ROOT, 'products'), { recursive: true });
    await app.register(fastifyStatic, { root: UPLOAD_ROOT, prefix: '/uploads/', decorateReply: false });
  }

  const pinoLogger = app.get(Logger);
  app.useLogger(pinoLogger);

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  app.useGlobalInterceptors(new TransformInterceptor());
  app.useGlobalFilters(new ResolveExceptionFilter());
  // L4: nhận SIGTERM/SIGINT (deploy, Ctrl+C) thì tắt êm — Fastify ngừng nhận request mới và chờ request đang chạy xong,
  // cron dừng, Prisma đóng kết nối (onModuleDestroy) thay vì bị cắt ngang.
  app.enableShutdownHooks();

  // Swagger chỉ khi chạy dev (L1) — chạy thật không để lộ danh sách API.
  const docsEnabled = swaggerEnabled(configService.get<string>('NODE_ENV'));
  if (docsEnabled) {
    const config = new DocumentBuilder()
      .setTitle('POS NDM')
      .setDescription('Hệ thống POS')
      .addBearerAuth(
        {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
          name: 'Authorization',
          description: 'Nhập access token JWT',
          in: 'header',
        },
        AUTH_JWT,
      )
      .setVersion('1.0')
      .addTag('POS')
      .build();

    const documentFactory = () => SwaggerModule.createDocument(app, config);
    SwaggerModule.setup('docs', app, documentFactory, {
      swaggerOptions: { persistAuthorization: true },
    });
  }

  const port = configService.get<number>('port') || 3790;

  await app.listen(port, '0.0.0.0');

  pinoLogger.log(`App Running at: http://localhost:${port}`, 'Bootstrap');
  for (const warning of productionEnvWarnings({
    NODE_ENV: configService.get<string>('NODE_ENV'),
    COOKIE_SECURE: configService.get<string>('COOKIE_SECURE'),
    TRUST_PROXY: trustProxy,
  })) {
    pinoLogger.warn(warning, 'Bootstrap');
  }
  pinoLogger.log(`trustProxy=${trustProxy || false}`, 'Bootstrap');
  pinoLogger.log(
    docsEnabled ? `Swagger at: http://localhost:${port}/docs` : 'Swagger tắt (NODE_ENV khác development)',
    'Swagger',
  );
}

void bootstrap();
