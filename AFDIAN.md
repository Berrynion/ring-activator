# 爱发电自动发码后端

状态（2026-12-25）：购买链接/二维码、Webhook 回查验单、定时轮询兜底、自动绑定、通过爱发电开放接口 `/api/open/send-msg` 自动私信发码、`/claim` 领取页兜底、管理接口均已实现；本地模拟爱发电 API 的 21 项测试全部通过。尚未用真实 API Token 联调，也未部署公网。现有 `/` 兑换页、`/admin` 与手表端未改动。

## 1. 流程

```text
手表请求 purchase-link / 二维码（deviceCode = 解锁页 10 位设备码）
  → 爱发电下单页 remark 自动填入设备码，custom_order_id 唯一
  → 用户付款成功（status=2）
  → 爱发电 Webhook → 后端只取 out_trade_no
  → 后端带签名调 query-order 回查
  → 校验 status / plan_id / sku / 金额 / remark / buyer user_id
  → 按 out_trade_no 幂等生成 14 位内部 token，并用原 watchCheck 公式生成 12 位激活码
  → 写入加密库 binding + 爱发电订单账本
  → 带签名调 /api/open/send-msg，把激活码私信发给订单买家 user_id
  → 失败自动重试；买家也可打开 /claim 输入订单号 + 设备码领取
```

没有 Webhook 时，后台每 60 秒轮询最近订单兜底（`AFDIAN_POLL_INTERVAL_MS`），同时重试待发送私信。

## 2. 配置

### 2.1 `afdian-products.json`（公开 ID，可入库）

```json
{
  "site": "https://afdian.com",
  "userId": "69cc8ddc0c1911ed8f3452540025c377",
  "products": {
    "reader": {
      "productType": 1,
      "planId": "9aaffb3a98bc11f1966a5254001e7c00",
      "skuId": "9ab8cb6698bc11f1b0615254001e7c00",
      "price": "6.88",
      "label": "ZeppOS Ring Reader 高级版",
      "itemUrl": "https://afdian.com/item/9aaffb3a98bc11f1966a5254001e7c00"
    }
  }
}
```

- 当前只配置 `reader`；`notes`、`dictionary` 返回 404，后续按同样格式添加。
- `price` 用于核对 `show_amount`（折扣前原价）；`total_amount` 可以是 0（全额兑换码/优惠订单），最多不超过 `show_amount`。
- 保留已核实的隐藏商品 `plan_id` 和唯一 `sku_id`，本地验单目标为 6.88 元。切换线上配置前，先核对爱发电真实售价、线上 `AFDIAN_PRODUCTS_FILE` 所用文件，并处理尚未发货的 8.88 元订单。

### 2.2 环境变量（只放 runtime.env，不入库）

| 变量 | 说明 |
|---|---|
| `AFDIAN_API_TOKEN` | 爱发电开发者后台生成的 API Token，**必填**（查单 + 发私信共用） |
| `AFDIAN_USER_ID` | 可选；默认读取 `afdian-products.json` 的 `userId` |
| `AFDIAN_API_BASE` | 可选，默认 `https://afdian.com/api/open`（仅测试/排障覆盖） |
| `AFDIAN_POLL_INTERVAL_MS` | 可选，默认 60000（最小 1000） |
| `AFDIAN_POLL_MAX_PAGES` | 可选，每轮最多翻页数，默认 3（最大 10） |
| `PUBLIC_CLAIM_URL` | 可选，私信里的领取页地址；不设置或留空则私信只发激活码/设备码/订单号，不带链接 |
| `AFDIAN_DELIVERY_MAX_ATTEMPTS` | 可选，临时失败最大自动尝试次数，默认 5（1–20） |
| `RING_DATA_DIR` | 可选，默认 `data/`；测试隔离用 |

未配置 `AFDIAN_API_TOKEN` 时服务仍可启动并生成购买链接，但 Webhook 验单返回 503、轮询不启动、不发私信。

## 3. 接口

### 3.1 购买链接（公开）

```text
GET /api/afdian/purchase-link?product=reader&deviceCode=0123456789
```

返回：

```json
{
  "ok": true,
  "product": "reader",
  "productName": "Ring Reader",
  "deviceCode": "0123456789",
  "orderUrl": "https://afdian.com/order/create?product_type=1&plan_id=…&sku=…&remark=0123456789&custom_order_id=r-reader-0123456789-…",
  "customOrderId": "r-reader-0123456789-…",
  "qrPngUrl": "/api/afdian/purchase-qr.png?product=reader&deviceCode=0123456789",
  "qrSvgUrl": "/api/afdian/purchase-qr.svg?product=reader&deviceCode=0123456789"
}
```

- `product` 省略时用第一个产品（`reader`）；`deviceCode` 必须 10 位数字，前导零保留。
- 每次请求 `custom_order_id` 都不同：`r-<产品>-<设备码>-<8位随机hex>`。
- `remark` 已由真实浏览器验证会出现在爱发电下单页留言里。

### 3.2 二维码（公开）

```text
GET /api/afdian/purchase-qr.png?product=reader&deviceCode=0123456789&size=240
GET /api/afdian/purchase-qr.svg?product=reader&deviceCode=0123456789
```

- 二维码内容为 `orderUrl`；`size` 范围 128–1024，默认 512。
- 链接与二维码共用限流：每 IP 120 次/分钟。

### 3.3 Webhook（公开，供爱发电回调）

```text
POST /api/afdian/webhook
```

- 只取 `data.type === "order"` 时的 `out_trade_no`。
- **不信任回调里的 status/amount/remark/user_id**，一律用签名 `query-order` 回查。
- 成功、已处理、校验拒绝、查不到订单：均返回 `{"ec":200,"em":""}`，避免平台无意义重试。
- 鉴权失败/网络异常/未配置 API：返回 5xx 与非 200 的 `ec`，平台会重试，同时轮询兜底。
- 校验失败订单会记入账本 `rejected`（含原因），不会绑定、不会发私信；`/claim` 返回 404。
- 绑定成功后异步触发私信发送，不阻塞 Webhook 响应。

### 3.4 自动私信发码（后端内部调用）

```text
POST https://afdian.com/api/open/send-msg
params: {"recipient":"<订单买家 user_id>","content":"<激活码与说明>"}
```

- 与查单相同的签名算法（`user_id / params / ts / sign`）。
- recipient 使用 `query-order` 返回订单里的 `user_id`（买家），不是创作者自己的 user_id。
- 私信内容（中英双语）：产品名、12 位激活码、10 位设备码、订单号；若设置了 `PUBLIC_CLAIM_URL` 才附带领取页地址。
- 据社区 SDK 文档，平台限频约 10 次/秒、1000 次/小时；本项目逐单串行发送，量级远低于上限。
- 错误处理：
  - 网络异常 / HTTP 错误 / `400006` 限频等临时失败 → `delivery_status: pending`，轮询时自动重试，最多 `AFDIAN_DELIVERY_MAX_ATTEMPTS` 次。
  - `400001`（需要赞助关系）/ `400003`（参数）/ `400004`（token 无效）/ `400005`（签名）→ `delivery_status: failed`，不自动重试，等修复后管理员手动重发。
  - 发送成功后 `delivery_status: sent`，记录 `delivered_at`，重复 Webhook/轮询不会重复发送。

### 3.5 领取激活码（公开，兜底）

```text
GET /api/afdian/claim?outTradeNo=<爱发电订单号>&deviceCode=<10位设备码>
```

成功：

```json
{
  "ok": true,
  "product": "reader",
  "productName": "Ring Reader",
  "deviceCode": "0123456789",
  "activationCode": "123456789012",
  "boundAt": 1790000000000
}
```

- 已绑定订单：设备码匹配才返回同一个激活码，换设备码一律 404。未绑定或之前被拒绝时，会先回查爱发电 `query-order` 核验这是本产品的已付款订单；核验通过后把订单绑定到**买家输入的设备码**并返回激活码（同时触发私信），不要求订单留言里有设备码——下单时忘记填或无法填备注也能手动绑定。每个订单号只能绑定一次，首次绑定后设备码不可更换。
- 手动领取失败（未付款、设备码不匹配、方案不符等）统一 404；每 IP 60 次/分钟、每设备码 20 次/分钟。
- 限流：每 IP 60 次/分钟；每设备码 20 次/分钟。
- 领取页：`GET /` 首页直接是领取页（[public/claim.html](public/claim.html) + 外部脚本 [public/claim.js](public/claim.js)）；旧 `/claim` 302 跳转到 `/`。旧 14 位兑换码页面已下线。
- 一个 `out_trade_no` 只绑定一个设备码、只生成一个 12 位激活码；重复领取同一订单只返回同一个码，不会换设备或生成新码。
- 即使私信发送失败，只要已绑定，买家仍可在领取页拿到激活码。

### 3.6 管理接口（沿用现有管理员登录）

| 接口 | 说明 |
|---|---|
| `GET /api/afdian/orders` | 查看订单账本（status、delivery_status、delivery_error、delivery_attempts、激活码等） |
| `POST /api/afdian/rescan` | 立即触发一轮轮询 + 待发送私信重试 |
| `POST /api/afdian/orders/:outTradeNo/resend` | 重发某订单私信；默认拒绝已发送的订单（409），传 `{"force":true}` 强制重发 |

管理员认证：先 `POST /api/admin/login` 获取 HttpOnly Cookie，或使用现有 `x-admin-token` 方式。

内存监控：`GET /api/admin/metrics`（管理员）返回 Node 的 `rssBytes/heapUsedBytes/externalBytes/arrayBuffersBytes`，并尝试读取容器 cgroup v2/v1 的 `memory.current/limit/peak`，用于压测时按秒采样真实容器内存曲线。

管理员登录 Cookie：HttpOnly + SameSite=Strict；仅在 HTTPS（或反代 `x-forwarded-proto: https`）时带 `Secure`，纯 HTTP 访问后台时不带 `Secure` 以便浏览器保存会话（HTTP 明文传输有被嗅探风险，正式环境建议 HTTPS）。

安全定时 GC：镜像用 `node --expose-gc server.js` 启动；每 `GC_INTERVAL_MS`（默认 300000 毫秒 = 5 分钟）检查一次，仅当没有正在处理的请求、没有在轮询爱发电、且距离上次请求结束已超过 `GC_IDLE_MS`（默认 30000 毫秒）时才调用 `global.gc()`，避免请求中途停顿。`GC_LOG=1` 可输出每次 GC 前后的内存日志。注意：Node/V8 本身会自动回收，强制 GC 只释放 V8 堆/已无引用的缓冲区；RSS/cgroup 不一定完全回落到基线，若需彻底释放可重启容器，高并发大文件上传仍建议限制并发或升内存。

## 4. 订单校验规则

1. `out_trade_no` 为 15–40 位纯数字。
2. `status === 2`（交易成功）。
3. `product_type`、`plan_id` 与配置完全一致。
4. `product_type === 1` 时：`sku_detail` 必须恰有 1 项，`sku_id` 一致且 `count === 1`。
5. `total_amount >= 0`、`total_amount <= show_amount`，且 `show_amount` 等于配置 `price`（6.88）；允许平台优惠券/兑换码（`total_amount` 可能为 0）。
6. 自动流程：`remark` 去空格后必须严格为 10 位数字设备码。手动领取绑定流程：不要求 remark 是设备码，以买家在领取页输入并通过校验的设备码为准（`status`、`plan_id`、`sku_id`、金额、买家 `user_id` 仍必须全部通过）。
7. 订单必须带有效的买家 `user_id`（4–128 位字母数字/下划线/连字符，实际为 32 位十六进制），用于发私信。
8. 若 `custom_order_id` 形如 `r-<产品>-<设备码>-<hex>`，则产品与设备码必须和订单一致；为空或其它格式时按 `plan_id/sku_id` + `remark` 处理（兼容手动下单）。

## 5. 存储与幂等

- 继续使用加密 `store.enc`；新增 `afdian_orders` 账本与带 `source: "afdian"` 的 binding 记录。
- `out_trade_no` 是唯一键：binding 与账本在同一次 `save()` 落盘；重复 Webhook/轮询返回同一激活码且不重复发私信。
- 私信发送有进程内并发保护，Webhook 与轮询同时处理同一订单不会重复发送。
- 极端情况（平台已发送成功但本地写入前进程崩溃）可能重发一次；`/claim` 始终返回同一激活码。
- 管理员删除/撤销绑定或清空全部时，对应爱发电账本标记为 `revoked`，旧激活码不再可领取，也不会被轮询重新绑定。
- 激活码生成完全复用原 `randomDigits(8) + watchCheck(prefix, deviceCode, watchSecret)`，未改 HMAC 公式、未改手表协议。

## 5.1 文件直链 `/file/<文件名>`

- 用户上传页：`GET /upload`（首页底部有“上传 TXT 生成直链”入口）。用户选择 TXT 后由浏览器把原始字节 POST 到 `/api/files/upload`（`Content-Type: application/octet-stream`），服务端校验非空、UTF-8、大小 ≤ `UPLOAD_MAX_FILE_MB`（默认 20 MiB，上限 20 MiB），保存为随机文件名并返回 `{"ok":true,"url":"/file/<24位hex>.txt",...}`。
- 上传页会在浏览器 `localStorage` 缓存最近 30 条上传记录，只展示未过期的直链（含剩余时间、复制、打开、移除/清空）；记录仅存在当前浏览器，不跨设备，清空记录不会删除服务器上的文件。
- 上传限制：每 IP 每小时最多 `UPLOAD_MAX_PER_HOUR`（默认 5）次；`files/` 目录总容量上限 `UPLOAD_MAX_TOTAL_MB` 默认 **4096 MiB（4GB）**。当上传会超过上限时，自动按修改时间从旧到新删除已有文件直到放得下，并在响应里返回 `quotaRemoved`（删了几个旧文件）；只有删除后仍放不下才返回 HTTP 507。每 5 分钟的定时清理也会在过期清理后再次执行这个容量限制。也就是说空间满 4GB 时老文件可能早于 1 小时被清理。
- 文件放在持久卷目录 `/app/data/files/`（对应雨云持久卷 `data/files/`）。
- 访问 `http://ring.berrynion.online/file/<文件名>`（HTTPS 配好后用 `https://`）直接返回文件，`Content-Disposition: inline`，支持手机/Zepp 直接下载。
- 文件名只允许字母、数字、`.`、`_`、`-`，首字符必须是字母或数字，最长 120 字符；不接受目录分隔符，不做目录列表。
- 在雨云应用「文件管理」里进入持久卷的 `files` 目录上传即可；不需要重新构建镜像。若卷未挂载，重新部署后文件会丢失。
- 当前不使用中国移动云盘挂载；移动云盘个人云依赖非公开 Cookie 接口且直链有效期很短，不适合作为稳定存储。
- 定时清理：服务启动时及之后每隔 `FILE_CLEANUP_INTERVAL_MS`（默认 300000 毫秒 = 5 分钟）扫描一次 `files/`，先删除修改时间超过 `FILE_RETENTION_HOURS`（默认 1 小时）的普通文件，再把总量压到 `UPLOAD_MAX_TOTAL_MB` 以内（超了按最旧优先删除）；`FILE_RETENTION_HOURS=0` 只关闭按时间清理，4GB 容量兜底仍生效。清理只针对 `/app/data/files`，不会动 `store.enc`、订单账本等数据。

## 6. 本地运行与测试

```bash
cd D:\ring\ring-activator\selfhost-server
$env:AFDIAN_API_TOKEN = '<从安全处取得，勿写入仓库>'
npm test
npm start
```

测试覆盖（21 项）：

- 官方签名向量、请求体签名一致性、缺少凭据/API 错误、`send-msg` 参数与错误码保留。
- 设备码前导零、配置映射、购买 URL 参数、PNG/SVG 与 `/claim` 页面加载。
- 模拟爱发电 API：Webhook 伪造字段无效（以回查为准）、绑定、幂等、重启恢复、自动私信内容/收件人正确、错误设备码/订单号 404、非法/未付款/错方案/未知订单不绑定也不发信、无 Webhook 时轮询兜底绑定并发私信。
- 私信限频失败后经 `rescan` 自动重试成功；已发送订单默认拒绝重发、`force` 可重发；永久失败不自动重试、修复后管理员可手动重发。
- 激活码通过产品 watchSecret 独立复算校验。

## 7. 上线前待办（未完成）

1. 在服务器 `/etc/ring-activator/live/runtime.env` 中通过受控方式加入 `AFDIAN_API_TOKEN`，重启 `ring-activator.service`。同一个 Token 同时用于查单和发私信，无需 Cookie。
2. 域名恢复后，在爱发电开发者后台把 Webhook 地址设为 `https://ring.berrynion.online/api/afdian/webhook`；若暂不配 Webhook，轮询仍会自动验单并发私信。
3. 用一笔真实小额订单验收：付款 → 账本 `bound` → 爱发电私信收到 12 位激活码 → `/claim` 返回同一激活码 → 手表离线验证通过。
4. 手表端后续接入：显示 `qrPngUrl`/`qrSvgUrl`（或返回的 `orderUrl`）；付款后买家默认在爱发电私信里收到激活码，`/claim` 作为兜底。
5. 爱发电商品详情目前仍写“前往 ring.berrynion.online 绑定”，建议改成“付款后激活码会私信发送；没收到可到首页手动领取”。
6. `notes`、`dictionary` 尚未配置爱发电商品；如共用同一商品需另行设计产品判定。

参考实现与接口来源：

- [爱发电开发者 API 和 Webhook 文档](https://guide.afdian.com/creator/developer.md)（基础签名、Webhook、query-order）
- [duncanpanic/afdian-key-manager](https://github.com/duncanpanic/afdian-key-manager)（8★，2026-10，使用 `/api/open/send-msg` 发私信、重试与永久错误区分）
- [Skrepy0/AIhub-Afadian](https://github.com/Skrepy0/AIhub-Afadian)（FastAPI，Webhook 后调用 `/api/open/send-msg`）
- `nonebot-adapter-afdian` 文档：`send_msg(recipient, content)`、`query-plan`、`update-plan-reply`、`query-random-reply`
