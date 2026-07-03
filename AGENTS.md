# Control Room — Project Instructions

## Công nghệ
- Next.js App Router, JavaScript, CSS thuần.
- Không thêm dependency nếu task không yêu cầu.

## Dữ liệu MyOffice
- Chỉ đọc dữ liệu thông qua `MYOFFICE_ROOT`.
- Không ghi, sửa hoặc xóa `state`, `events`, `reviews`, `runs`.
- Xử lý an toàn khi thư mục, file hoặc JSON/JSONL không hợp lệ.

## Kiểm tra
- Chạy `npm.cmd run build`.
- Chạy Node test liên quan trong `tests/`.

## Git và phạm vi
- Không sửa `.env`, secret hoặc API key.
- Không tự stage, commit, merge hoặc push.
- Không sửa MyOffice Pipeline hoặc `next_demo` trừ khi task yêu cầu rõ.