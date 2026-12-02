# Dữ liệu tương tác thuốc (DDInter)

Chép 5 file CSV sau vào thư mục này, rồi chạy tay `npm run import:interaction-data -- --yes`
(thêm `<thư-mục>` hoặc đặt `INTERACTION_DATA_DIR` nếu muốn đọc chỗ khác). Chạy không kèm `--yes` chỉ in DB đích và kiểm tra header.

| File | Bảng | Nội dung |
|---|---|---|
| `ddinter_drug_list.csv` | `ddinter_drugs` | Danh sách hoạt chất (`DDInterID, Drug`), chỉ để hiển thị danh mục |
| `ddinter_interactions_final.csv` | `ddinter_interactions_final` | Tương tác hoạt chất – hoạt chất |
| `drug_disease_interactions.csv` | `drug_disease_interactions` | Hoạt chất – bệnh |
| `drug_food_interactions.csv` | `drug_food_interactions` | Hoạt chất – thức ăn |
| `national-drug-ddinter-mapping.csv` | `national_drug_ddinter_mapping` | Số đăng ký thuốc → hoạt chất (POS tra cứu; màn quản trị hiện tab "Thuốc – Hoạt chất": mỗi thuốc một dòng, gộp các hoạt chất, + ghi chú) |

- Tab "Thuốc - Thuốc" của màn quản trị (`GET /interaction-catalog/drug-pairs`) không có file riêng: suy ra từ bảng ánh xạ và
  bảng cặp hoạt chất.
- Cả 5 bảng được thay trong một transaction: lỗi giữa chừng thì giữ nguyên bản cũ.
- Ghi chú của quản trị lưu ở bảng riêng `interaction_notes`, nạp lại không làm mất. Ghi chú gắn theo khoá tự nhiên
  (mã hoạt chất / cặp / thuốc + tên bệnh|thức ăn + thứ tự trong nhóm trùng / số đăng ký thuốc), không theo `id` của CSV.
- Giữ nguyên thứ tự dòng của các file bệnh / thức ăn khi cập nhật: thứ tự đó quyết định nhóm trùng gắn ghi chú nào.
