# Tài liệu tổng hợp ACCESSTRADE Publisher API cho App Hoàn Tiền (`hoantien`)

Tài liệu này tổng hợp toàn bộ các API hữu ích từ [ACCESSTRADE Publisher API (Tiếng Việt)](https://developers.accesstrade.vn/api-publisher-vietnamese) và [English Docs](https://developers.accesstrade.vn/api-accesstrade-tai-lieu-tich-hop), được chọn lọc và ánh xạ trực tiếp vào kiến trúc backend hiện tại (`Node.js + TypeScript + PostgreSQL + BullMQ`).

---

## 1. Xác thực chung (Authentication)

Mọi request (GET, POST, PUT...) đều phải truyền Header sau:

```http
Authorization: Token <ACCESS_KEY>
Content-Type: application/json
```

> Lưu ý: Có chữ `Token` + **1 dấu cách** + `<ACCESS_KEY>`. Không commit `<ACCESS_KEY>` lên Git, lưu trong `.env` (ví dụ `ACCESSTRADE_API_TOKEN=...`).

---

## 2. Nhóm API Cốt Lõi cho App Hoàn Tiền

### 2.1. Lấy danh sách chiến dịch (Campaigns)

#### Cách 1: API Campaign chuẩn hóa cho Cashback (Khuyên dùng)
- **Endpoint:** `GET https://api.accesstrade.vn/v1/cashback/campaigns`
- **Query Params (tùy chọn):**
  - `page` (int, mặc định `1`), `page_size` (int)
  - `category_id` (string)
  - `sort_by` (`min_commission` | `max_commission`)
  - `sort_order` (`asc` | `desc`)
  - `sort_by_category` (boolean)
- **Response chính:** `campaign_id`, `min_commission`, `max_commission`, `commission_type` (`percentage` | `fixed`), `campaign_type`, `category_id`, `category_name`, `is_default`.

#### Cách 2: API Danh sách Campaign đầy đủ
- **Endpoint:** `GET https://api.accesstrade.vn/v1/campaigns`
- **Query Params (tùy chọn):**
  - `approval=successful` (lọc các chiến dịch tài khoản đã được duyệt chạy)
  - `campaign_id` (lọc chi tiết 1 chiến dịch)
  - `limit`, `page`
- **Response chính:** `total`, `data[].id`, `data[].name`, `data[].approval` (`unregistered` | `pending` | `successful`), `data[].status` (`1` = Running), `data[].merchant`, `data[].cookie_duration` (giây), `data[].cookie_policy`, `data[].description`, `data[].start_time`, `data[].end_time`, `data[].category`, `data[].sub_category`, `data[].type`, `data[].url`.

---

### 2.2. Tạo Tracking Link (Bắt buộc — Thay thế Playwright Link Generator)

- **Endpoint:** `POST https://api.accesstrade.vn/v1/product_link/create`
- **Body (JSON):**
  - `campaign_id` *(bắt buộc)*: ID chiến dịch (lấy từ API Campaigns)
  - `urls` *(tùy chọn)*: Mảng hoặc chuỗi link sản phẩm gốc (ví dụ `["https://shopee.vn/..."]`). Nếu bỏ trống sẽ lấy URL mặc định của campaign.
  - `url_enc` *(tùy chọn)*: `true`
  - **Tham số gắn định danh user (`sub_id_code`):**
    - `utm_source`, `utm_medium`, `utm_campaign`, `utm_content`
    - `sub1`, `sub2`, `sub3`, `sub4`
  - `short_domain` *(tùy chọn)*: Domain rút gọn riêng đã park trên ACCESSTRADE (`https://pub2.accesstrade.vn/tool/parking_domain`).

---

### 2.3. Đồng bộ Đơn hàng & Giao dịch (Thay thế Playwright CSV Scraper)

> **Rate Limit chung:** Tối đa **10 requests / 1 phút**. Kết quả `/v1/order-list` được **cache 1 phút**.

#### Option A: Lấy danh sách đơn hàng v2 (`order-list`) — Cấp độ Đơn hàng
- **Endpoint:** `GET https://api.accesstrade.vn/v1/order-list`
- **Query Params:**
  - `since` *(bắt buộc)*: ISO datetime (VD: `2026-01-01T00:00:00Z`)
  - `until` *(bắt buộc)*: ISO datetime (khoảng `since` -> `until` không quá 366 ngày)
  - `page` (mặc định `1`), `limit` (mặc định `30`, tối đa `300`)
  - `status`: `0` (Pending/Hold), `1` (Approved), `2` (Rejected)
  - `merchant`, `utm_source`, `utm_medium`, `utm_campaign`, `utm_content`
- **Response chính (`data[]`):**
  - Định danh & tiền: `order_id`, `billing` (giá trị đơn), `pub_commission` (hoa hồng publisher), `products_count`, `merchant`, `category_name`, `product_category`
  - Trạng thái: `is_confirmed` (`0` = chưa duyệt, `1` = đã duyệt), `order_pending`, `order_approved`, `order_reject` (số lượng item theo từng trạng thái)
  - Thời gian: `click_time`, `sales_time`, `confirmed_time`, `update_time`
  - Tracking & nguồn: `at_product_link`, `landing_page`, `website`, `website_url`, `browser`, `client_platform`, `conversion_platform`, `customer_type`, `utm_source`, `utm_medium`, `utm_campaign`, `utm_content`

#### Option B: Lấy danh sách giao dịch (`transactions`) — Cấp độ Giao dịch/Sản phẩm
- **Endpoint:** `GET https://api.accesstrade.vn/v1/transactions`
- **Query Params:**
  - `since` & `until` *(bắt buộc nếu không lọc update_time)*: theo `sales_time` (ISO, tối đa 366 ngày)
  - `update_time_start` & `update_time_end`: lọc theo thời gian cập nhật (tối đa **31 ngày**)
  - `page`, `limit` (`<= 300`), `offset`, `status`, `conversion_id`
- **Response chính (`data[]`):**
  - `conversion_id`, `is_confirmed` (`0`/`1`), `transaction_value`, `commission`, `reason_reject`, `is_brand_bonus` (`true`/`false`)
  - `product_id`, `product_name`, `product_image`, `product_price`, `product_quantity`, `product_category`, `category_name`
  - `sales_time`, `update_time`, `confirmed_time`, `_utm*`, `_extra`, `conversion_platform`, `customer_type`

#### Option C: Lấy chi tiết sản phẩm trong 1 đơn hàng (`order-products` / `orders_detail`)
- **Endpoint 1:** `GET https://api.accesstrade.vn/v1/order-products?order_id=...&merchant=...`
  - Trả về từng sản phẩm trong đơn: `_id`, `product_price`, `product_quantity`, `billing.{approved,pending,reject}`, `commission.{approved,pending,reject}`, `quantity.{approved,pending,reject}`, `reason_rejected`.
- **Endpoint 2 (English Docs):** `GET https://api.accesstrade.vn/v1/orders_detail?order_id=...&merchant=...`
  - Trả về: `amount`, `product_id`, `product_price`, `product_quantity`, `pub_commission`, `reason_rejected`, `status`, `_at`, `_extra`.

#### Option D: Lấy thông tin chi tiết sản phẩm từ giao dịch
- **Endpoint:** `GET https://api.accesstrade.vn/v1/product_detail?merchant=...&product_id=...&transaction_id=...` *(cả 3 params bắt buộc)*
- Trả về: `name`, `price`, `discount`, `short_desc`, `desc`, `link`, `image`, `shop_id`, `shop_name`, `category_id`, `category_name`, `brand`.

---

## 3. Nhóm API cho TikTok Shop (Version 2)

Nếu app hỗ trợ hoàn tiền **TikTok Shop**, cần dùng bộ API v2 riêng:

1. **Tạo tracking link TikTok Shop:**
   - **Endpoint:** `POST https://api.accesstrade.vn/v2/tiktokshop_product_feeds/create_link?minify=true`
   - **Body:** `product_url` (string), `product_id` (optional), `utm_source`, `utm_medium`, `utm_campaign`, `utm_content`, `sub_1`..`sub_4`.
   - **Response:** `data.aff_short_url`, `data.aff_url`, `data.status`.
   - *(Tip: Truyền `?minify=true` để bỏ qua thông tin sản phẩm, tăng tốc độ tạo link).*

2. **Tìm kiếm sản phẩm TikTok Shop:**
   - **Endpoint:** `GET https://api.accesstrade.vn/v2/tiktokshop_product_feeds`
   - **Params:** `sort_field` (`RECOMMENDED`, `BEST_SELLERS`, `LOW_PRICE`, `HIGH_PRICE`, `NEWLY_RELEASED`, `HIGH_COMMISSION_RATE`), `limit`, `title_keywords`, `page_token` (`next_page_token`), `product_ids`.

---

## 4. Nhóm API Bổ Trợ (Mã giảm giá, Deal hot, Datafeeds)

Dùng nếu app muốn hiển thị thêm trang Săn Deal / Mã giảm giá / Sản phẩm bán chạy:

- **Vouchers / Coupons / Deals:**
  - `GET https://api.accesstrade.vn/v1/offers_informations/keyword_list` — Lấy từ khóa hot
  - `GET https://api.accesstrade.vn/v1/offers_informations/merchant_list` — Lấy danh sách nhà cung cấp có mã
  - `GET https://api.accesstrade.vn/v1/offers_informations/icontext_list?merchant=...` — Nhóm voucher theo merchant
  - `GET https://api.accesstrade.vn/v1/offers_informations/coupon?icon_text=...&limit=...` — Danh sách coupon chi tiết (`coupons`, `coin_cap`, `coin_percentage`, `prod_link`, `start_time`, `end_time`, `banners`, `image`)
- **Top sản phẩm bán chạy:** `GET https://api.accesstrade.vn/v1/top_products?date_from=DD-MM-YYYY&date_to=DD-MM-YYYY&merchant=...`
- **Datafeeds (kho sản phẩm):** `GET https://api.accesstrade.vn/v1/datafeeds` (lọc theo `campaign`, `domain`, `price_from/to`, `discount_*`, `status_discount`, `limit` max `200`).

---

## 5. Xử lý Lỗi & Khuyến nghị Tích hợp

| HTTP Code | Nguyên nhân | Cách xử lý trong Backend |
| :--- | :--- | :--- |
| `400` | Sai định dạng ISO date, `since`–`until` > 366 ngày, `update_time` > 31 ngày, `limit`/`page` sai | Kiểm tra & validate tham số trước khi gọi; chia nhỏ khoảng ngày |
| `401` / `403` | Sai hoặc thiếu `Authorization: Token <access_key>` | Kiểm tra biến môi trường token & quyền tài khoản Publisher |
| `404` / `405` | Sai endpoint hoặc sai HTTP method | Kiểm tra lại URL & GET/POST |
| `429` | Vượt quá 10 requests / phút | Đọc `retry_after` (hoặc header `Retry-After`) và chờ trước khi gọi lại |
| `502` / `503` / `504` hoặc `success: false` | Server quá tải / Query timeout | Kiểm tra đồng thời `HTTP == 200` và `json.success !== false`; áp dụng **Exponential Backoff** (`2s -> 4s -> 8s`, tối đa 3 lần); chia nhỏ khoảng ngày (theo ngày/tuần) và giữ `limit <= 300` |

---

## 6. Ánh xạ trực tiếp vào App `hoantien` hiện tại

Hiện tại app trong repo đang dùng **Playwright** cào trực tiếp `affiliate.shopee.vn` (`src/playwright/shopeeLinkGenerator.ts` và `src/services/conversionSyncService.ts`). Khi chuyển sang dùng **ACCESSTRADE API**, bạn có thể thay/mở rộng theo cấu trúc sẵn có:

1. **Tạo link (`src/queues/linkGeneratorQueue.ts`):**
   - Thay bước mở trình duyệt Playwright bằng gọi `POST /v1/product_link/create` (hoặc `POST /v2/tiktokshop_product_feeds/create_link?minify=true` nếu là link TikTok Shop).
   - Truyền `user.sub_id_code` (vd `u1001`) vào `sub1` (hoặc `utm_content`).
   - Không còn lo hết hạn cookie Shopee hay bị Captcha (`shopeeHealthChecker.ts`).
2. **Đồng bộ đơn hàng (`src/queues/conversionSyncQueue.ts`, `src/services/conversionSyncService.ts`):**
   - Thay bước Playwright tải CSV bằng gọi `GET /v1/transactions` (hoặc `GET /v1/order-list`) theo lịch BullMQ (ví dụ mỗi 5–15 phút, đảm bảo <= 10 req/phút).
   - Đối chiếu `sub1` / `utm_content` trả về với `users.sub_id_code` trong PostgreSQL.
   - Giữ nguyên logic transaction `FOR UPDATE` + idempotency (`PENDING` -> `APPROVED` / `REJECTED`) đã viết trong database.
