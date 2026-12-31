# 雨云云应用（RCA）香港区域部署说明

目标：把 Ring Activator 后端部署到雨云云应用（RCA）的**香港区域**，继续使用 `https://ring.berrynion.online`，无需 ICP 备案。

> 注意：雨云 RCA 部署的是**预先构建好的公开 Docker 镜像**，不是直接上传源码。镜像通过应用模板（App Template）创建并按小时计费。

## 1. 容器镜像

项目已提供 [Dockerfile](Dockerfile) 和 [.dockerignore](.dockerignore)：

- 基础镜像 `node:24-bookworm-slim`；
- 只复制运行代码与 `public/`；
- **不包含** `products.json`、`data/`、`.env`、测试文件；
- 默认 `HOST=0.0.0.0`、`PORT=3000`、`RING_DATA_DIR=/app/data`；
- 启动命令 `node server.js`。

### 方式 A：GitHub Actions 自动构建（推荐）

项目已包含工作流 [.github/workflows/docker-publish.yml](.github/workflows/docker-publish.yml)：

1. 在 GitHub 新建一个仓库（建议 Private），只推送 `selfhost-server` 目录里的源码，**不要提交本地的 `products.json`、`data/`、`.env`**（`.gitignore` 已忽略它们）。
2. 把代码推到 `main` 或 `master` 分支，GitHub Actions 会自动构建并推送到 GHCR：
   ```text
   ghcr.io/<你的GitHub用户名小写>/ring-activator:latest
   ```
3. 进入仓库 → Packages → `ring-activator` → Package settings → 把可见性改成 **Public**，否则雨云无法匿名拉取。
4. 雨云应用模板的镜像填 `ghcr.io/<你的GitHub用户名小写>/ring-activator:latest`。

也可以在 Actions 页面手动点 “Run workflow”。首次运行需要允许仓库的 `GITHUB_TOKEN` 写 Packages（工作流已声明权限）。

### 方式 B：本地构建推送（示例用 Docker Hub）

在有 Docker 的机器上：

```bash
cd selfhost-server
docker build -t <dockerhub用户名>/ring-activator:latest .
docker push <dockerhub用户名>/ring-activator:latest
```

当前这台 Windows 机器没有安装 Docker，所以用方式 A 的 GitHub Actions 最省事。

## 2. 雨云云应用模板

入口：`https://app.rainyun.com/apps/rca/app-template` → 新建模板 → 创建应用版本。

### 基本信息

- 镜像：`ghcr.io/<GitHub用户名小写>/ring-activator:latest`（方式 A）或 `docker.io/<dockerhub用户名>/ring-activator:latest`（方式 B）
- 最小 CPU / 内存：1 核 / 512MB 或 1G 即可
- Command / Args：留空，使用镜像默认 `CMD`

### 环境变量

必填：

| 变量 | 值 |
|---|---|
| `HOST` | `0.0.0.0` |
| `PORT` | `3000` |
| `RING_DATA_DIR` | `/app/data` |
| `AFDIAN_API_TOKEN` | 爱发电开发者后台生成的 API Token |
| `PURCHASE_SECRET` | 原服务器值；没有备份则重新生成 |
| `STORE_SECRET` | 原服务器值；**丢失则旧 `store.enc` 无法解密** |
| `ADMIN_KEY_HASH` | `salt:scrypt_hash`，沿用原值或重新生成 |
| `ADMIN_SESSION_SECRET` | 原值或重新生成 |
| `ED25519_PRIVATE_KEY_BASE64` | 原值或重新生成 |
| `ED25519_PUBLIC_KEY_BASE64` | 同上，对应公钥 |
| `PRODUCTS_B64` | `products.json` 的 base64（含 watchSecret），见下方生成命令 |
| `PUBLIC_CLAIM_URL` | `https://ring.berrynion.online/claim` |

可选：`AFDIAN_USER_ID`（默认读取 `afdian-products.json` 里的 `userId`）、`AFDIAN_POLL_INTERVAL_MS`、`AFDIAN_DELIVERY_MAX_ATTEMPTS`。

生成 `PRODUCTS_B64`：

```powershell
[Convert]::ToBase64String([IO.File]::ReadAllBytes('products.json'))
```

```bash
base64 -w0 products.json
```

也可以不用 `PRODUCTS_B64`，改用 `PRODUCTS_FILE=/app/config/products.json` 并把文件挂载进容器。

### 持久化卷 VolumeMounts

| 名称 | 容器内路径 | 持久卷内路径 | 内容类型 |
|---|---|---|---|
| `data` | `/app/data` | `data` | 目录 |

必须挂载，否则容器重启 / 重新部署后 `store.enc`、订单账本和审计日志会丢失。

### 服务 Services

| 服务名 | 类型 | 内部端口 | 外部端口 | 协议 |
|---|---|---|---|---|
| `http` | 外部访问 | `3000` | `3000` | tcp |

部署后可在应用「服务 → HTTPS 网站」绑定自定义域名，平台会自动申请/续期证书。

## 3. 区域、域名与 DNS

1. 安装应用时区域选择 **中国香港**（不需要 ICP 备案）。
2. 应用运行后，在「服务 → HTTPS 网站」添加 `ring.berrynion.online`，按平台提示添加 DNS 记录（通常是 CNAME 到平台给出的目标）。
3. 把原 DNS 指向旧 VPS `103.24.218.65` 的 A 记录改成平台要求的记录。
4. HTTPS 生效后验收：

```bash
curl -fsS https://ring.berrynion.online/api/health
curl -I https://ring.berrynion.online/claim
```

## 4. 上线后验收

1. 浏览器打开 `https://ring.berrynion.online/api/afdian/purchase-link?product=reader&deviceCode=0123456789`，确认返回购买链接、二维码地址正常。
2. 爱发电开发者后台 Webhook 填 `https://ring.berrynion.online/api/afdian/webhook`。
3. 用一笔小额真实订单验收：付款 → 爱发电私信收到 12 位激活码 → `/claim` 输入订单号+设备码返回同一个码 → 手表离线验证通过。
4. 容器终端里确认能访问 `https://afdian.com`（出站 API）。

## 5. 注意事项

- 雨云 RCA 按小时扣雨点（CPU、内存、IP、存储、流量），停止容器可能仍计费，以控制台为准。
- 镜像为公开镜像，因此**不要把 `products.json` 或任何 Token 打进镜像**；本项目已通过 `.dockerignore` 排除，并在运行时用 `PRODUCTS_B64` 等注入。
- 旧 VPS 的 `store.enc` 与 `runtime.env` 若没有备份，换到 RCA 就是从零开始：旧绑定记录不可恢复。
- 应用更新时保留数据卷，只替换镜像版本。
