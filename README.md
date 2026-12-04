# Pharmacy Management System — Backend

REST API cho hệ thống quản lý nhà thuốc, xây dựng trên **NestJS 11 + Prisma + PostgreSQL**.

> Package manager: **npm** (dự án này dùng `package-lock.json`, không dùng `pnpm` hay `yarn`).

---

## 1. Yêu cầu môi trường

| Phần mềm | Phiên bản tối thiểu |
|---|---|
| Node.js | ≥ 20.x |
| npm | ≥ 10.x (đi kèm với Node.js 20+) |

Kiểm tra nhanh:

```bash
node -v
npm -v
```

---

## 2. Cài đặt

```bash
# 1) Cài dependency
npm install

# 2) Tạo file môi trường từ file mẫu
cp .env.example .env
```

Mở `.env` và chỉnh các giá trị cho phù hợp (port, chuỗi kết nối PostgreSQL, JWT secret, tài khoản super admin, …).

---

## 3. Chạy dự án

```bash
# Build output vào thư mục dist/
npm run build

# Production — chạy file đã build
npm run start:prod

# Development — auto-restart khi sửa code
npm run start:dev

# Debug — listen trên port 9229 cho Chrome DevTools
npm run start:debug
```

Sau khi chạy thành công:

- API: <http://localhost:3790>
- Swagger UI: <http://localhost:3790/docs>

---

## 4. Cấu trúc dự án

```
src/
├── app.module.ts                 # Root module
├── main.ts                       # Bootstrap (Fastify, CORS, global pipes, Swagger)
├── common/
│   ├── configs/                  # Configuration loader (ConfigService)
│   ├── databases/                # Prisma client / driver module
│   ├── exceptions/               # Global exception filter
│   ├── interceptors/             # Transform interceptor (response shape)
│   └── types/                    # Enum / type chung
├── modules/
│   └── feature-auth/             # Module xác thực & phân quyền
│       ├── authz/                # /auth: login, refresh, logout, password, sessions
│       ├── permission/           # Quyền
│       └── user/                 # Người dùng
├── providers/
│   └── mailer/                   # Gửi email (SMTP qua nodemailer)
└── scripts/
    └── seed-super-admin.ts       # Seed tài khoản admin đầu tiên
```

---

## 5. Các biến môi trường (`.env`)

| Biến | Mô tả | Mặc định |
|---|---|---|
| `PORT` | Port HTTP server | `3790` |
| `CORS_ORIGINS` | Origin frontend được gọi API kèm cookie, ngăn cách bằng dấu phẩy (vd. `http://localhost:5790`). Để trống: chặn mọi lời gọi chéo origin | (trống) |
| `TRUST_PROXY` | Số proxy tin cậy phía trước app (0–5), dùng để xác định IP client từ `X-Forwarded-For` | `0` |
| `REPORT_RECONCILE_ENABLED` | Bật job đối soát doanh thu hằng đêm (`true`/`false`); tắt thì không đăng ký cron, ADMIN vẫn chạy tay được | `true` |
| `REPORT_RECONCILE_CRON` | Lịch chạy job đối soát (cron, giờ Asia/Ho_Chi_Minh) | `15 0 * * *` |
| `DATABASE_URL` | Chuỗi kết nối PostgreSQL, dạng `postgresql://user:password@host:5432/dbname?connection_limit=10&pool_timeout=20`. Ký tự đặc biệt trong mật khẩu phải URL-encode (`@` → `%40`). Luôn đặt `connection_limit` — DB chỉ có 60 kết nối dùng chung | (bắt buộc) |
| `DB_LOGGING` | In câu SQL ra log | `false` |
| `S3_ENDPOINT` | Kho ảnh S3/MinIO (vd. `http://127.0.0.1:9000`). Để trống: lưu đĩa ở `uploads/` | (trống) |
| `S3_ACCESS_KEY` / `S3_SECRET_KEY` / `S3_BUCKET` | Bắt buộc khi có `S3_ENDPOINT` | (trống) |
| `S3_REGION` | Region của kho | `us-east-1` |
| `JWT_ACCESS_SECRET` | Secret ký access JWT, tối thiểu 32 ký tự | (bắt buộc) |
| `JWT_ACCESS_TTL` | Thời hạn access JWT | `15m` |
| `REFRESH_TTL` | Thời hạn opaque refresh token | `7d` |
| `AUTH_REFRESH_IN_BODY` | Cho phép refresh token trong body để test | `false` |
| `COOKIE_SECURE` | Chỉ gửi cookie qua HTTPS | `false` |
| `COOKIE_SAMESITE` | strict, lax, none | `strict` |
| `COOKIE_PATH` | Đường dẫn cookie, bao gồm global prefix nếu có | `/auth` |
| `SUPER_ADMIN_EMAIL` | Email super admin | (bắt buộc để seed) |
| `SUPER_ADMIN_USERNAME` | Username đăng nhập của super admin | (bắt buộc để seed) |
| `SUPER_ADMIN_PASSWORD` | Mật khẩu super admin | (bắt buộc để seed) |
| `SUPER_ADMIN_FULL_NAME` | Họ tên | `Super Admin` |
| `SUPER_ADMIN_PHONE_NUMBER` / `_ADDRESS` | Thông tin phụ | — |
| `SUPER_ADMIN_DATE_OF_BIRTH` | Ngày sinh, định dạng `YYYY-MM-DD` | — |
| `SUPER_ADMIN_GENDER` | `MALE`, `FEMALE` hoặc `OTHER` | — |

> ENV authentication được validate khi khởi động. Xem [hướng dẫn authentication](docs/AUTHENTICATION.md) để chuyển cấu hình cũ, test Swagger, tích hợp frontend và chuẩn bị Redis.

### TRUST_PROXY

- `0`: app không đứng sau proxy, `request.ip` là địa chỉ socket và bỏ qua `X-Forwarded-For`.
- `N` (1–5): app đứng sau đúng N proxy tin cậy (nginx, load balancer...); IP client lấy từ `X-Forwarded-For` đã đi qua N proxy đó.
- Đặt sai giá trị thì IP ghi vào nhật ký sai hoặc bị giả mạo qua header, và có thể khoá nhầm người dùng khác theo IP.

### Kho ảnh (S3/MinIO)

- Ảnh sản phẩm và ảnh tờ HDSD cũ phục vụ ở `/uploads/...`. Không có `S3_ENDPOINT` thì đọc, ghi trên đĩa; có thì đọc, ghi qua bucket. URL lưu trong DB giống nhau ở cả hai chế độ.
- Kho lỗi thì tải ảnh lên báo lỗi, không ghi xuống đĩa.
- Tờ HDSD mới: nhân viên đối chiếu và duyệt bản nháp (`/drug-leaflet-draft`), BE lưu thành version gắn với thuốc (`/drug-leaflet-version`) gồm file gốc, text máy đọc, text đã duyệt và đánh giá. File gốc đọc qua API có phân quyền, không qua `/uploads`.
- Vừa bật kho thì chạy `npm run storage:upload` để đưa ảnh cũ trong `uploads/` lên bucket (chạy lại được, không xoá file gốc). Ảnh chưa đưa lên sẽ báo 404.

> **Không commit file `.env`** — đã được liệt kê trong `.gitignore`.

---

## 6. Database

- **PostgreSQL** qua Prisma, cấu hình bằng `DATABASE_URL`.
- Schema khai báo tại `prisma/schema.prisma`; thay đổi schema bằng **Prisma Migrate**, không tự đồng bộ khi khởi động.
- Khoá chính là **UUID** (`@default(uuid())`, sinh phía client — INSERT thô bằng SQL phải tự cấp `id`).
- Mọi cột thời gian là `timestamptz`; `createdAt` tự điền khi tạo, `updatedAt` do repository gán khi cập nhật (bản ghi mới có `updatedAt = null`).
- Cột trạng thái dùng **enum thật của PostgreSQL** (`RecordStatus`, `UserStatus`, `Gender`, `DosageForm`), giá trị lưu dạng chữ HOA.
- Model đặt trong `prisma/schema.prisma`; type sinh ra được dùng trực tiếp (`User`, `Auth`, `RefreshToken` từ `@prisma/client`).
- Repository nền: `src/providers/abstract-base/repositories/prisma-base.repository.ts` — mọi filter tự động thêm `isDeleted: false` (soft delete).
- `createdBy` / `updatedBy` là kiểu `uuid`; thao tác do hệ thống khởi phát dùng hằng `SYSTEM_ACTOR_ID` trong `src/common/constants/app.constant.ts`, **không** ghi chuỗi tự do.

> **Prisma Migrate cần shadow database** — tạo và xoá một CSDL tạm trên cùng server. Nếu tài khoản
> không có quyền `CREATEDB`, dùng phương án dự phòng: `prisma migrate diff --from-empty
> --to-schema-datamodel prisma/schema.prisma --script` để sinh SQL, `prisma db execute --file` để áp,
> rồi `prisma migrate resolve --applied <tên migration>`.
>
> Khi dùng nhà cung cấp có pooler (Supabase, Neon…): migrate cần **session pooler (cổng 5432)**.
> Cổng 6543 là transaction pooler, không chạy được DDL.
>
> Trên Supabase (tài khoản không tạo được database tạm), migration đợt danh mục được sinh bằng
> `prisma migrate diff --from-schema-datasource prisma/schema.prisma --to-schema-datamodel prisma/schema.prisma --script`
> → lưu vào `prisma/migrations/<timestamp>_<tên>/migration.sql` → `npm run db:deploy`.

Các lệnh thường dùng:

```bash
npm run db:migrate    # tạo migration mới khi sửa schema (dev)
npm run db:deploy     # áp migration đã commit (máy mới / production)
npm run db:generate   # sinh lại Prisma Client
npm run db:studio     # mở giao diện xem dữ liệu
```

Thiết lập máy mới: `npm install` → `cp .env.example .env` → `npm run db:deploy` → `npm run seed:permissions` → `npm run seed:catalog` → `npm run seed:users` → `npm run seed:super-admin` → `npm run seed:inventory`.

Thứ tự này không tuỳ tiện: `seed:users` cần vai trò (do `seed:permissions` tạo) và chi nhánh (do
`seed:catalog` tạo), còn `seed:super-admin` cần vai trò `SUPER_ADMIN` đã tồn tại.

`seed:inventory` tạo 3 nhà cung cấp mẫu và tồn đầu kỳ cho CN001–CN003 bằng cách lập rồi xác nhận phiếu nhập qua
`GoodsReceiptService` — sổ kho, giá vốn và nhật ký mẫu nhất quán như dữ liệu thật. Chạy lại an toàn (bỏ qua chi nhánh
đã có phiếu ghi chú `SEED_OPENING_STOCK`). Cần chạy sau `seed:permissions` và `seed:catalog`.

`seed:permissions` còn tạo **tác nhân hệ thống**: dòng `users` mang đúng id `SYSTEM_ACTOR_ID`
(`src/common/constants/app.constant.ts`), tên "Hệ thống", trạng thái INACTIVE, không có tài khoản đăng nhập. Seed
và job ghi id này vào `createdBy`/`updatedBy`; nó phải là người dùng thật để các cột người thao tác gắn được khoá
ngoại sang `users` (bắt đầu từ nhóm bảng kho).

### Nhật ký thao tác là bất biến

- `audit_logs` và `security_events` chỉ cho thêm: trigger `audit_block_mutation` chặn UPDATE/DELETE/TRUNCATE (lỗi `append-only`).
- Dọn DB dev: `npx prisma migrate reset` (**xoá sạch toàn bộ dữ liệu DB dev — sẽ mất dữ liệu**), hoặc trong code test dùng `withAuditMaintenance` (`src/test-support/db-test.ts`) — bật cờ `app.audit_maintenance` trong một transaction. `npm run test:db` chạy trên schema riêng `audit_db_test`.
- Giới hạn đã biết (D7): app đang kết nối bằng superuser `postgres` nên về kỹ thuật trigger vẫn tắt được. Trước khi deploy thật phải tạo role DB riêng (NOSUPERUSER, không có UPDATE/DELETE/TRUNCATE trên hai bảng log, đặt `ALTER DEFAULT PRIVILEGES`), tách `DATABASE_URL` cho app và `DIRECT_URL` cho migrate/seed.
- IP ghi vào nhật ký phụ thuộc cấu hình proxy — xem [TRUST_PROXY](#trust_proxy).

Xem cấu hình tại: `src/common/configs/configuration.ts` và `src/common/databases/prisma.service.ts`.

---

## 7. Seed super admin

Seed **không** tự chạy khi khởi động — phải gọi thủ công. Script sẽ tạo super admin nếu email chưa tồn tại, và bỏ qua nếu đã có:

```bash
npm run seed:super-admin
```

Script cần `SUPER_ADMIN_EMAIL`, `SUPER_ADMIN_USERNAME`, `SUPER_ADMIN_PASSWORD`; thiếu một trong ba thì sẽ cảnh báo và thoát mà không tạo gì.

Xem `src/scripts/seed-super-admin.ts` và `AuthzService.seedSuperAdmin()`.

---

## 8. Phân quyền

Hệ thống dùng RBAC: 5 vai trò cố định (`SUPER_ADMIN`, `ADMIN`, `PHARMACY_MANAGER`, `SALES_STAFF`,
`CUSTOMER`) nằm trong bảng `roles`; danh mục quyền khai báo trong
`src/modules/feature-auth/permission/permission.constant.ts` rồi seed xuống bảng `permissions`;
bảng `role_permissions` là ma trận quyền của từng vai trò.

```bash
npm run seed:permissions   # đồng bộ danh mục vai trò + quyền, cấp quyền mặc định lần đầu
npm run seed:catalog       # dữ liệu nền: 3 chi nhánh, 5 nhóm sản phẩm, 4 hãng, 6 đơn vị, 10 sản phẩm
npm run seed:users         # tài khoản mẫu: admin, quanly, nhanvien
```

Chạy lại nhiều lần vẫn an toàn: vai trò và quyền được upsert theo `code`; quyền mặc định được cấp theo
**từng cặp (vai trò, quyền) chưa từng có bản ghi**. Thêm mã mới vào `DEFAULT_ROLE_GRANTS` rồi chạy lại
seed là vai trò đã có ma trận cũng nhận được, còn quyền đã bị thu hồi trên giao diện (bản ghi xoá mềm)
thì không bị cấp lại.

Hai script sau chỉ là **dữ liệu mẫu để thử phân quyền**, không bắt buộc khi dựng môi trường thật.
`seed:users` tạo một tài khoản cho mỗi vai trò nội bộ, kèm dòng `auths` để đăng nhập được; tài khoản
`CUSTOMER` cố ý không seed vì chưa có luồng tạo khách hàng.

Thêm nghiệp vụ mới: thêm một dòng vào `PERMISSION_CATALOG` rồi chạy lại `npm run seed:permissions`.

API quản trị nằm dưới `/permission`: `GET /permission/me`, `GET /permission/catalog`,
`GET /permission/roles`, `GET /permission/roles/:code/permissions`,
`PUT /permission/roles/:code/permissions`, `PATCH /permission/users/:userId/role`.

API người dùng nằm dưới `/user`: `GET /user`, `GET /user/:id`, `POST /user`, `PATCH /user/:id`,
`DELETE /user/:id`. Quyền tương ứng là `user:read` · `user:create` · `user:update` · `user:delete`.
`PHARMACY_MANAGER` có `user:read` nhưng chỉ thấy người dùng thuộc chi nhánh của mình (xem *Phạm vi chi
nhánh* bên dưới).
`user:create` **cố ý không cấp cho vai trò nào** — tài khoản của các vai trò nội bộ chỉ `SUPER_ADMIN`
tạo được. `PATCH /user/:id` không đổi vai trò; việc đó đi qua
`PATCH /permission/users/:userId/role`. Hai luật bảo vệ ở tầng service, áp cho mọi vai trò gọi:
không sửa/xoá được tài khoản `SUPER_ADMIN` (1604), và không tự xoá mình hay tự đổi trạng thái của
mình (1605).

API danh mục và sản phẩm nằm dưới `/category`, `/manufacturer`, `/unit`, `/product` (mỗi nhóm 5
endpoint, tổng 20). Quyền theo hành động: `category:*`, `manufacturer:*`, `unit:*`, `product:*` với
bốn biến thể `read` · `create` · `update` · `delete`. Ma trận mặc định: `ADMIN` toàn quyền, còn
`PHARMACY_MANAGER` và `SALES_STAFF` chỉ được `read`.

Ba quy ước bắt buộc nhớ khi gọi API sản phẩm:

- **`units` là replace-all.** Bỏ trống `units` khi `PATCH /product/:id` là giữ nguyên cấu hình đơn vị
  bán; gửi `units` là **thay toàn bộ** — dòng vắng mặt bị xoá mềm, dòng đã xoá mềm mà được gửi lại sẽ
  được kích hoạt lại. Mảng rỗng bị từ chối vì sản phẩm luôn phải có đúng một đơn vị cơ bản. Đổi
  `baseUnitId` bắt buộc gửi kèm `units`.
- **Bảng `units` không có cột trạng thái.** DTO của `/unit` cố ý không nhận `status`; đơn vị đang được
  dùng (làm đơn vị cơ bản hoặc có trong cấu hình đơn vị bán) chỉ có thể giữ nguyên, không xoá được.
- **Xoá mềm vẫn giữ giá trị unique.** `code` và `barcode` của bản ghi đã xoá mềm không được tái sử
  dụng: tạo lại sẽ trả `DUPLICATE_CODE` (1601). Nhóm sản phẩm, hãng và đơn vị đang được tham chiếu
  (kể cả bởi bản ghi đã xoá mềm) không xoá được — trả `INVALID_REFERENCE` (1602); nghiệp vụ đúng là
  chuyển `status = INACTIVE`.

**Bề mặt công khai cho khách (`/storefront`)** — 4 route GET **không cần đăng nhập**:
`GET /storefront/product`, `GET /storefront/product/:id`, `GET /storefront/category`,
`GET /storefront/manufacturer`. Đây là đường khách vãng lai xem hàng trước khi đăng nhập:

- Chỉ trả bản đang `ACTIVE`; sản phẩm ngừng bán hoặc đã xoá mềm trả `1600` **như không tồn tại**.
- Chỉ trả trường công khai: có giá bán theo từng đơn vị, hoạt chất, chỉ định, liều dùng; **không** có
  `code`/`barcode` (mã nội bộ), `minStockLevel`, `status` hay cột audit.
- DTO công khai không nhận `status` (gửi vào bị 400), nên khách không lọc được bản ngừng bán.
- Không gắn `AuthzGuard`/`PermissionGuard` — cố ý: route quản trị vẫn khoá bằng token + quyền như cũ,
  và nhóm này là chỗ sẽ gắn cache (Redis) sau này vì URL không phụ thuộc người gọi.

Trên route, khai báo quyền bằng decorator:

```ts
@RequirePermissions('product:update')
@UseGuards(AuthzGuard, PermissionGuard)
@Patch('product/:id')
update() { ... }
```

`PermissionGuard` chặn mọi route không khai báo quyền, kể cả khi đã gắn guard — muốn route chỉ cần
đăng nhập thì ghi rõ `@AnyAuthenticated()`. `SUPER_ADMIN` bỏ qua toàn bộ kiểm tra quyền. Module
nghiệp vụ muốn dùng guard phải `imports: [PermissionModule, AuthzModule]`.

### Nhà cung cấp, phiếu nhập và công nợ NCC

Module nằm trong `src/modules/feature-inventory/` (`supplier`, `supplier-group`, `supplier-debt`, `goods-receipt`).

| Nhóm | Endpoint | Quyền |
|---|---|---|
| Nhóm NCC | `GET·POST /supplier-group`, `PATCH·DELETE /supplier-group/:id` | `supplier:read` · `create` · `update` · `delete` |
| Phiếu chi (TTPN) | `POST /supplier-payment`, `GET /supplier-payment/:id`, `POST /supplier-payment/:id/cancel` | `supplier-debt:write` / `read` |
| Điều chỉnh nợ (DCN) | `POST /supplier-debt-adjustment`, `GET /supplier-debt-adjustment/:id`, `POST …/:id/cancel` | `supplier-debt:write` / `read` |
| Sổ nợ, phiếu còn nợ | `GET /supplier-debt/:supplierId/ledger`, `GET /supplier-debt/:supplierId/open-receipts?branchId=`, `GET /supplier-debt/receipts/:receiptId/payments` | `supplier-debt:read` (open-receipts: `write`) |
| Phiếu nhập bổ sung | `GET /goods-receipt/receivers`, `PATCH /goods-receipt/:id/meta` | `goods-receipt:read` · `create` |
| Cập nhật đã trả | `PATCH /goods-receipt/:id/payment` | `goods-receipt:confirm` + `supplier-debt:write` |

Quy tắc chính:

- **Nợ theo chi nhánh.** Nợ NCC = Σ phiếu nhập + Σ DCN chưa huỷ của đúng chi nhánh (không gửi `branchId` mới là toàn chuỗi). `open-receipts` trả thêm `debt` của chi nhánh đang chọn.
- **Điều chỉnh nợ có kiểm tra đồng thời.** `expectedDebtBefore` là nợ chi nhánh client đang thấy; lệch so với DB → `DEBT_CHANGED` (1715), tải lại rồi thử. Chênh lệch = `debtAfter − expectedDebtBefore`.
- **Trần nợ.** Trả vượt nợ còn lại (phiếu chi, hoặc tăng số đã trả trên phiếu nhập) → `DEBT_EXCEEDED` (1714). Huỷ làm nợ chi nhánh âm cũng bị 1714 và rollback.
- **Huỷ phiếu nhập đã xác nhận.** Phiếu chi do hệ thống sinh tự huỷ theo; phiếu chi lập tay → `RECEIPT_HAS_PAYMENTS` (1713), phải huỷ phiếu chi trước.
- **`PATCH …/payment`.** Tăng số đã trả → tự lập phiếu chi phần chênh; giảm → từ chối (phải huỷ phiếu chi).
- **`PATCH …/meta`.** Chỉ áp cho phiếu CONFIRMED (khác trạng thái → 1701); chỉ sửa người nhập, ngày nhập, ghi chú, body rỗng → 1002. Người nhập được kiểm tra lại chỉ khi đổi.
- **Thứ tự khoá.** NCC (`suppliers`) khoá trước, phiếu nhập (`goods_receipts`) khoá sau — mọi đường ghi đều theo thứ tự này để tránh deadlock.
- **Phạm vi chi nhánh.** PM/NV bị ép theo chi nhánh của mình (chi nhánh khác → `BRANCH_ACCESS_DENIED`, 1506); chi nhánh không tồn tại, đã xoá hoặc ngừng hoạt động → `INVALID_REFERENCE` (1602).

> Migration `20261023160000_bo_sung_ncc_phieu_nhap_cong_no` chỉ cộng thêm (đã áp lên DB dùng chung ngày 2026-10-23). Migration sau này trên DB dùng chung vẫn cần xác nhận trước khi `prisma migrate deploy`. Dữ liệu DCN tạo trước bản sửa phạm vi chi nhánh có thể làm nợ từng chi nhánh lệch; nên huỷ các DCN đó thủ công.

### Phạm vi chi nhánh

`PermissionGuard` chỉ trả lời "vai trò này được gọi API này không". Dữ liệu gắn chi nhánh còn qua lớp
thứ hai ở tầng service, viết một lần trong `src/modules/feature-auth/permission/branch-scope.ts`:

| Vai trò | Phạm vi |
|---|---|
| `SUPER_ADMIN`, `ADMIN` | Mọi chi nhánh |
| `PHARMACY_MANAGER`, `SALES_STAFF` | Chỉ chi nhánh của mình (`users.branchId`, đọc từ DB ở mỗi request) |
| `CUSTOMER` | Không có phạm vi chi nhánh |

- Lọc hoặc ghi vào chi nhánh khác: `BRANCH_ACCESS_DENIED` (1506, HTTP 403). Không gửi chi nhánh thì
  nhân viên được tự điền chi nhánh của mình.
- Nhân viên chưa được gán chi nhánh: `BRANCH_NOT_ASSIGNED` (1507, HTTP 403) — không bao giờ được hiểu
  thành "mọi chi nhánh".
- Đọc/sửa/xoá theo id một bản ghi ngoài phạm vi: trả mã "không tồn tại" như bản ghi không có thật.
- Danh mục, sản phẩm, đơn vị, hãng, storefront và danh sách chi nhánh là dữ liệu dùng chung, không áp
  phạm vi.
- Phạm vi vẫn giữ dù ma trận quyền bị chỉnh trên giao diện. Hiện áp cho `/user` và
  `PATCH /permission/users/:userId/role`; `GET /permission/me` trả thêm `branchId` và `branchScope`
  (`ALL` · `BRANCH` · `NONE`).

Module mới có dữ liệu gắn chi nhánh (kho, đơn hàng…) phải dùng lại các hàm trong `branch-scope.ts`, không
tự viết phép kiểm riêng.

### Rào cấp bậc

Không ai thay đổi được người dùng hay vai trò **cùng cấp hoặc cao hơn** mình (cấp bậc là `roles.level`:
SUPER_ADMIN 100 · ADMIN 80 · PHARMACY_MANAGER 60 · SALES_STAFF 40 · CUSTOMER 20) — `ROLE_LEVEL_FORBIDDEN` (1508).
Áp cho tạo/sửa/xoá người dùng, đổi vai trò (cả người bị đổi lẫn vai trò mới) và sửa ma trận quyền. Tự sửa hồ sơ của
chính mình vẫn được (trừ tài khoản `SUPER_ADMIN` — tự sửa vẫn bị chặn 1604 theo luật 14).

- Không đổi được vai trò của tài khoản `SUPER_ADMIN` (1604), không gán vai trò `SUPER_ADMIN` qua API (1603).
- Sửa ma trận quyền chỉ được cấp **thêm** quyền chính mình đang có — `PERMISSION_NOT_GRANTABLE` (1509); thu hồi thì được.
- Hệ quả: `ADMIN` không sửa/xoá được `ADMIN` khác.

> **Cẩn thận vòng lặp module:** `AuthzModule` và `PermissionModule` đều import `UserModule` để lấy
> `UserRepository`. Nên module nào vừa cung cấp repository cho chúng, vừa cần guard của chúng — như
> `UserModule` — sẽ tạo vòng lặp, và phải bọc `forwardRef(() => ...)` ở **cả hai đầu** của mỗi cạnh.
> Module nghiệp vụ mới chỉ cần guard mà không bị chúng import thì import thẳng, không cần `forwardRef`.

---

## 9. Test

```bash
# Unit test
npm run test

# Unit test watch mode
npm run test:watch

# Coverage
npm run test:cov

# End-to-end
npm run test:e2e
```

Unit test chạy trong `src/` (jest `rootDir: src`). E2E dùng cấu hình riêng `test/jest-e2e.json` và
chạy trên **schema Postgres riêng** `catalog_e2e` trong cùng database: spec tự `prisma migrate deploy`
lên schema đó, tự dọn dữ liệu, và có chốt chặn `current_schema()` — nếu app lỡ nối vào schema khác thì
suite dừng ngay trước khi xoá gì. File `test/prisma-base.repository.e2e-spec.ts` là di sản thời SQLite
(import `RecordStatusEnum` đã bị xoá) nên đang bị loại khỏi `testRegex`; cần dọn ở đợt riêng.

---

## 10. Lint & Format

```bash
npm run lint           # eslint (type-aware)
npm run format         # prettier cho src/ và test/
```

---

## 11. Logging

Dự án đang dùng `Logger` mặc định của NestJS — log được in ra **stdout/stderr** của terminal nơi bạn chạy lệnh. Chưa có cơ chế ghi file log. Nếu cần giữ log lâu dài, có thể cân nhắc tích hợp `nestjs-pino` hoặc `nest-winston`.

---

## 12. Công nghệ sử dụng

- **NestJS 11** (Fastify adapter)
- **Prisma 6** + **PostgreSQL**
- **Passport JWT** cho xác thực
- **class-validator** + **class-transformer** cho DTO
- **@nestjs/swagger** cho API docs
- **nodemailer** + **handlebars** cho gửi email template
- **bcrypt** cho hash mật khẩu

---

## 13. License

UNLICENSED — dự án nội bộ.
