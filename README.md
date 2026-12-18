# Pharmacy Management System — Backend

REST API cho hệ thống quản lý chuỗi nhà thuốc: hàng hoá và kho theo lô, bán hàng tại quầy (POS) và thanh toán, nhập hàng và công nợ nhà cung cấp, khách hàng và hồ sơ sức khoẻ, cảnh báo tương tác thuốc, liên thông CSDL Dược Quốc gia, báo cáo, cùng các trợ lý AI (hỏi đáp thuốc, nhập hồ sơ thuốc từ ảnh tờ hướng dẫn sử dụng).

## Công nghệ

- **NestJS 11** chạy trên **Fastify**, viết bằng TypeScript
- **Prisma 6** và **PostgreSQL**
- Xác thực **JWT** (access token ngắn hạn, refresh token trong cookie `HttpOnly`) và phân quyền theo vai trò, có phạm vi theo chi nhánh
- `class-validator` và Zod để kiểm tra dữ liệu, `nestjs-pino` để ghi log
- Lưu tệp trên đĩa hoặc S3/MinIO

## Các module chính

Mã nguồn nằm trong `src/modules/`:

| Module | Nội dung |
|---|---|
| `feature-auth` | Đăng nhập, phiên, người dùng, vai trò và quyền |
| `feature-branch`, `feature-catalog` | Chi nhánh, danh mục thuốc, hàng hoá, đơn vị, hãng |
| `feature-inventory` | Phiếu nhập, kiểm kho, điều chuyển, nhà cung cấp, công nợ |
| `feature-sales`, `feature-payment` | Bán hàng POS và thanh toán |
| `feature-customer`, `feature-safety` | Khách hàng, hồ sơ sức khoẻ, cảnh báo tương tác thuốc |
| `feature-dqg` | Gửi phiếu lên CSDL Dược Quốc gia |
| `feature-report` | Báo cáo và đối soát doanh thu |
| `feature-assistant` | Trợ lý hỏi đáp và nhập hồ sơ thuốc |
| `feature-audit`, `feature-system-setting`, `feature-storefront` | Nhật ký thao tác, cấu hình hệ thống, giao diện công khai |

## Chạy thử

Cần Node.js 20 trở lên, npm và một PostgreSQL.

```bash
npm install
cp .env.example .env        # điền DATABASE_URL, JWT_ACCESS_SECRET, tài khoản super admin
npm run db:deploy           # áp migration
npm run seed:permissions    # vai trò và quyền
npm run seed:catalog        # chi nhánh, danh mục mẫu
npm run seed:super-admin    # tài khoản quản trị đầu tiên
npm run start:dev
```

- API: <http://localhost:3790>
- Swagger: <http://localhost:3790/docs> (chỉ bật khi `NODE_ENV=development`)

Danh sách đầy đủ biến môi trường và các giá trị mặc định nằm ở `.env.example` và `src/common/configs/env.validation.ts`. Không commit file `.env`.

## Lệnh thường dùng

| Lệnh | Việc làm |
|---|---|
| `npm run build` / `npm run start:prod` | Build và chạy bản production |
| `npm run db:migrate` | Tạo migration mới khi sửa schema (dev) |
| `npm run test` | Unit test |
| `npm run test:db` | Test cần cơ sở dữ liệu, chạy trên schema riêng |
| `npm run lint` / `npm run format` | Kiểm tra và định dạng mã |
