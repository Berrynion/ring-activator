# Ring Activator 激活服务器（Ring 系列通用，Node + JSON 存储）

自己服务器版，不依赖 Vercel / app-side。

## 启动

```bash
cd selfhost-server
npm install
cp .env.example .env
node server.js
```

默认监听 `http://127.0.0.1:3000`（只允许本机访问，公网走 Caddy 反代）。

要求：Node.js **18 或更高**（JSON 文件存储，无原生模块，面板云直接跑）。


## Web UI

启动后直接访问：

- 用户兑换页：`https://ring.berrynion.online/`
- 管理后台：`https://ring.berrynion.online/admin`

管理后台登录：输入 `ADMIN_KEY` 即可，登录态 24 小时。

管理后台功能：
- 激活量看板：总激活 / 今日 / 昨日 / 近 7 天 / 各产品激活量
- 批量生成兑换码
- 查看绑定记录
- 删除绑定记录
- 清空全部兑换码（必须输入 `DELETE ALL` 二次确认）
- 历史兑换码查询（查看曾经生成的兑换码、产品、时间和是否已绑定）
- 后台日志查询（查看 `data/audit.log` 审计日志）

新功能：
- 生成兑换码同时输出“原始码”和“发货文案”，发货文案自动带产品名和激活地址：`感谢你的购买!!你的Ring Reader兑换码:XXXX 激活地址:https://ring.berrynion.online`
- 管理后台支持清空全部兑换码（必须输入 `DELETE ALL` 二次确认）
- 管理后台支持历史兑换码与后台日志查询（2026-08-16 起记录生成历史）
- 用户兑换页为游戏官网风格单文件页面（内联 CSS/JS），带爱发电购买入口、联系邮箱和 QQ
- 二次元背景图：`public/bg-a.jpg` 和 `public/bg-b.jpg`，激活页与管理后台共用，每次刷新随机切换；换图时保持文件名即可



## 多产品支持

`products.json` 是产品配置，一个服务器可以服务所有 Ring App：

```json
[
  { "code": "reader", "name": "Ring Reader", "watchSecret": "reader 的手表密钥" },
  { "code": "notes", "name": "Ring Notes", "watchSecret": "notes 的手表密钥" },
  { "code": "dictionary", "name": "Ring Dictionary", "watchSecret": "dictionary 的手表密钥" }
]
```

新增 App 只需要：
1. 在 `products.json` 加一行；
2. 该 App 的 `utils/pro.js` 里把 `LICENSE_CONFIG.product` 和 `secret` 改成对应值；
3. 重启服务器：`pm2 restart ring-activator`。


## 接口

### 健康检查

```bash
curl http://127.0.0.1:3000/api/health
```

### 生成兑换码

```bash
curl -H "x-admin-key: 你的ADMIN_KEY" \
  "http://127.0.0.1:3000/api/gen-tokens?count=100&product=reader"
```

### 历史兑换码查询（管理员）

```bash
# status = all | bound | unbound
curl -H "x-admin-key: 你的ADMIN_KEY" \
  "http://127.0.0.1:3000/api/tokens?limit=200&product=reader&q=123456&status=unbound"
```

### 删除/撤销单个兑换码（管理员）

```bash
# tokenHash = 兑换码列表返回的 token_hash
curl -X DELETE -H "x-admin-key: 你的ADMIN_KEY" \
  "http://127.0.0.1:3000/api/tokens/<tokenHash>"
```

删除后该兑换码会进入撤销名单，即使再次调用 `/api/bind` 也无法激活。

### 后台日志查询（管理员）

```bash
curl -H "x-admin-key: 你的ADMIN_KEY" \
  "http://127.0.0.1:3000/api/logs?limit=200&event=admin_login_ok"
```

### 用户激活

```bash
curl -X POST http://127.0.0.1:3000/api/bind \
  -H "Content-Type: application/json" \
  -d '{"product":"reader","token":"14位兑换码","deviceCode":"10位设备码"}'
```

成功：

```json
{ "ok": true, "activationCode": "12位激活码" }
```

同 token 同设备返回同一个激活码；换设备返回 409。

## 生产部署（PM2）

```bash
npm install -g pm2
pm2 start server.js --name ring-activator
pm2 save
pm2 startup
```

## HTTPS（Caddy）

```text
ring.berrynion.online {
    encode zstd gzip
    reverse_proxy 127.0.0.1:3000
}
```

```bash
systemctl enable caddy
systemctl start caddy
```

## 数据备份

数据在 `data/store.json`，备份：

```bash
cp data/store.json "/backup/ring-activator-$(date +%F).json"
```

## 与手表的关系

- 每个 App 的 `utils/pro.js` 顶部有 `LICENSE_CONFIG`，其中 `product` / `secret` / `server` 必须与 `products.json` 对应。
- 服务器生成的激活码绑定设备码，手表本地校验。
- 手表解锁页可以输入 12 位最终激活码；如果手表端网络可用，也可以输入 14 位兑换码直接调用本服务。
