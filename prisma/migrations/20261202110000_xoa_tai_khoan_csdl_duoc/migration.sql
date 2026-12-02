-- Cho phép xoá tài khoản CSDL Dược của chuỗi: kết nối chi nhánh đã ngắt giữ lại lịch sử (mốc tồn đầu đã gửi...) nhưng
-- không còn trỏ vào tài khoản. Việc chặn xoá khi còn chi nhánh đang kết nối nằm ở tầng ứng dụng.
ALTER TABLE "branch_dqg_connections" ALTER COLUMN "accountId" DROP NOT NULL;

ALTER TABLE "branch_dqg_connections" DROP CONSTRAINT "branch_dqg_connections_accountId_fkey";
ALTER TABLE "branch_dqg_connections" ADD CONSTRAINT "branch_dqg_connections_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "dqg_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
