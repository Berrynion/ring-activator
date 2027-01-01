import 'dotenv/config'
import express from 'express'
import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import QRCode from 'qrcode'
import { getByTokenHash, insert, allBindings, deleteByTokenHash, countBindings, clearAllBindings, addGeneratedTokens, allGeneratedTokens, isTokenRevoked, revokeGeneratedToken, allRevokedTokens, rebindByTokenHash, stampDeviceModel, getAfdianOrder, allAfdianOrders, bindAfdianOrder, recordAfdianRejected, updateAfdianDelivery, removeRejectedAfdianOrder } from './db.js'
import { publicModels, resolveModel } from './models.js'
import { normalizeDeviceCode, parseAfdianConfig, makeCustomOrderId, buildAfdianOrderUrl } from './afdian-link.js'
import { DEFAULT_AFDIAN_API_BASE, afdianQueryOrders, afdianSendMessage } from './afdian-api.js'
import { matchAfdianProduct, validateAfdianOrder, validateAfdianOrderForManualBind, buildDeliveryMessage } from './afdian-orders.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DATA_DIR = process.env.RING_DATA_DIR ? path.resolve(process.env.RING_DATA_DIR) : path.join(__dirname, 'data')
const FILES_DIR = path.join(DATA_DIR, 'files')
try { fs.mkdirSync(FILES_DIR, { recursive: true }) } catch (e) {}
const FILE_RETENTION_HOURS = process.env.FILE_RETENTION_HOURS === undefined
  ? 1
  : Math.max(0, Number(process.env.FILE_RETENTION_HOURS) || 0)
const FILE_CLEANUP_INTERVAL_MS = Math.max(1000, parseInt(process.env.FILE_CLEANUP_INTERVAL_MS || '300000', 10) || 300000)
const UPLOAD_MAX_FILE_MB = Math.min(20, Math.max(1, parseInt(process.env.UPLOAD_MAX_FILE_MB || '20', 10) || 20))
const UPLOAD_MAX_TOTAL_MB = Math.max(1, parseInt(process.env.UPLOAD_MAX_TOTAL_MB || '4096', 10) || 4096)
const UPLOAD_MAX_PER_HOUR = Math.max(1, parseInt(process.env.UPLOAD_MAX_PER_HOUR || '5', 10) || 5)
const uploadRaw = express.raw({ type: ['application/octet-stream', 'text/plain'], limit: UPLOAD_MAX_FILE_MB + 'mb' })
function listStoredFilesByAge() {
  const files = []
  try {
    for (const name of fs.readdirSync(FILES_DIR)) {
      try {
        const st = fs.statSync(path.join(FILES_DIR, name))
        if (st.isFile()) files.push({ name, size: st.size, mtimeMs: st.mtimeMs })
      } catch (e) {}
    }
  } catch (e) {}
  files.sort((a, b) => a.mtimeMs - b.mtimeMs)
  return files
}
function enforceStorageQuota(keepBytes = 0) {
  const limit = UPLOAD_MAX_TOTAL_MB * 1024 * 1024
  const files = listStoredFilesByAge()
  let total = files.reduce((sum, f) => sum + f.size, 0)
  let removed = 0
  while (total + keepBytes > limit && files.length > 0) {
    const f = files.shift()
    try {
      fs.unlinkSync(path.join(FILES_DIR, f.name))
      total -= f.size
      removed += 1
    } catch (e) {}
  }
  return { removed, total, fits: total + keepBytes <= limit }
}
function cleanupOldFiles() {
  let expiredRemoved = 0
  if (FILE_RETENTION_HOURS > 0) {
    const cutoff = Date.now() - FILE_RETENTION_HOURS * 60 * 60 * 1000
    try {
      for (const name of fs.readdirSync(FILES_DIR)) {
        const full = path.join(FILES_DIR, name)
        try {
          const st = fs.statSync(full)
          if (st.isFile() && st.mtimeMs < cutoff) {
            fs.unlinkSync(full)
            expiredRemoved += 1
          }
        } catch (e) {}
      }
    } catch (e) {}
  }
  const quota = enforceStorageQuota(0)
  const removed = expiredRemoved + quota.removed
  if (removed > 0) {
    console.log('[files] cleanup removed ' + expiredRemoved + ' expired + ' + quota.removed + ' quota file(s)')
  }
  return { removed, expiredRemoved, quotaRemoved: quota.removed }
}
cleanupOldFiles()
const fileCleanupTimer = setInterval(cleanupOldFiles, FILE_CLEANUP_INTERVAL_MS)
fileCleanupTimer.unref?.()
const APP_VERSION = (() => {
  try { return String(JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8')).version || '') } catch (e) { return '' }
})()
const app = express()
app.disable('x-powered-by')
app.use(express.json({ limit: '16kb' }))
const GC_INTERVAL_MS = Math.max(1000, parseInt(process.env.GC_INTERVAL_MS || '300000', 10) || 300000)
const GC_IDLE_MS = Math.max(0, parseInt(process.env.GC_IDLE_MS || '30000', 10) || 30000)
let activeRequests = 0
let lastRequestEnd = Date.now()
let gcCount = 0
let lastGcAt = 0
app.use((req, res, next) => {
  activeRequests += 1
  let finished = false
  const done = () => {
    if (finished) return
    finished = true
    activeRequests = Math.max(0, activeRequests - 1)
    lastRequestEnd = Date.now()
  }
  res.on('finish', done)
  res.on('close', done)
  next()
})

// 安全响应头。领取页使用外部脚本 /claim.js，CSP 不需要放行内联脚本。
const CSP_HEADER = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'"

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=()')
  res.setHeader('Content-Security-Policy', CSP_HEADER)
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains')
  next()
})
app.use(express.static(path.join(__dirname, 'public')))

// 首页直接就是领取页；旧兑换页（14 位兑换码）已下线。旧的 /claim 地址跳转到首页。
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'public', 'claim.html')))
app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin.html')))
app.get('/claim', (req, res) => res.redirect(302, '/'))
app.get('/upload', (req, res) => res.sendFile(path.join(__dirname, 'public', 'upload.html')))

// 文件直链：把文件放到持久卷的 files/ 目录，通过 /file/<文件名> 直接下载。
app.get('/file', (req, res) => {
  res.status(400).type('text/plain; charset=utf-8').send('Usage: /file/<filename>')
})
app.get('/file/:name', (req, res) => {
  const name = String(req.params.name || '')
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/.test(name)) {
    return res.status(400).type('text/plain; charset=utf-8').send('Invalid file name')
  }
  const fullPath = path.join(FILES_DIR, name)
  if (path.dirname(fullPath) !== FILES_DIR) {
    return res.status(400).type('text/plain; charset=utf-8').send('Invalid file name')
  }
  let stat = null
  try { stat = fs.statSync(fullPath) } catch (e) {}
  if (!stat || !stat.isFile()) {
    return res.status(404).type('text/plain; charset=utf-8').send('File not found')
  }
  res.setHeader('Content-Disposition', 'inline; filename="' + name + '"')
  res.sendFile(fullPath, (err) => {
    if (err && !res.headersSent) res.status(500).type('text/plain; charset=utf-8').send('File read failed')
  })
})

// 用户上传 TXT：POST 原始字节（Content-Type: application/octet-stream），返回 /file/<随机名>.txt。
app.post('/api/files/upload',
  (req, res, next) => {
    if (!rateLimit('upload:' + ipOf(req), UPLOAD_MAX_PER_HOUR, 60 * 60 * 1000)) {
      return res.status(429).json({ ok: false, error: 'Too many uploads, try again later' })
    }
    next()
  },
  uploadRaw,
  (req, res) => {
    const buf = req.body
    if (!Buffer.isBuffer(buf) || buf.length === 0) {
      return res.status(400).json({ ok: false, error: 'Empty file' })
    }
    if (buf.length > UPLOAD_MAX_FILE_MB * 1024 * 1024) {
      return res.status(413).json({ ok: false, error: 'File too large' })
    }
    let text = ''
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(buf)
      if (!text.trim()) throw new Error('blank')
    } catch (e) {
      return res.status(400).json({ ok: false, error: 'File must be non-empty UTF-8 text' })
    }
    const quota = enforceStorageQuota(buf.length)
    if (!quota.fits) {
      return res.status(507).json({ ok: false, error: 'Storage quota reached, try again later' })
    }
    let name = ''
    for (let i = 0; i < 5; i++) {
      const candidate = crypto.randomBytes(12).toString('hex') + '.txt'
      if (!fs.existsSync(path.join(FILES_DIR, candidate))) { name = candidate; break }
    }
    if (!name) return res.status(500).json({ ok: false, error: 'Could not allocate filename' })
    try {
      fs.writeFileSync(path.join(FILES_DIR, name), buf)
    } catch (e) {
      return res.status(500).json({ ok: false, error: 'Failed to save file' })
    }
    audit('file_upload', req, name + ':' + buf.length)
    res.json({ ok: true, url: '/file/' + name, fileName: name, bytes: buf.length, retentionHours: FILE_RETENTION_HOURS, quotaRemoved: quota.removed })
  })

const PURCHASE_SECRET = process.env.PURCHASE_SECRET || ''
const ADMIN_KEY_HASH = process.env.ADMIN_KEY_HASH || ''   // 格式：salt:scrypt_hash，不保存明文
const ADMIN_SESSION_SECRET = process.env.ADMIN_SESSION_SECRET || ''
const ADMIN_ALLOWED_IPS = (process.env.ADMIN_ALLOWED_IPS || '').split(',').map(s => s.trim()).filter(Boolean)
const PORT = parseInt(process.env.PORT || '3000', 10)
const HOST = process.env.HOST || '127.0.0.1'

// ── 限流 ──
const rateBuckets = new Map()
function rateLimit(key, limit, windowMs) {
  const now = Date.now()
  const arr = (rateBuckets.get(key) || []).filter(t => now - t < windowMs)
  if (arr.length >= limit) return false
  arr.push(now)
  rateBuckets.set(key, arr)
  return true
}
function ipOf(req) {
  const raw = String(req.socket.remoteAddress || 'unknown')
  const direct = raw.startsWith('::ffff:') ? raw.slice(7) : raw
  // 只在本机反代（Caddy）后面才读转发头，避免公网伪造 X-Forwarded-For。
  if (direct === '127.0.0.1' || direct === '::1') {
    const xff = String(req.headers['x-real-ip'] || req.headers['x-forwarded-for'] || '')
    const first = xff.split(',')[0].trim()
    if (first && first !== 'unknown') return first
  }
  return direct
}
setInterval(() => {
  const now = Date.now()
  for (const [k, arr] of rateBuckets) {
    const next = arr.filter(t => now - t < 60 * 60 * 1000)
    if (next.length) rateBuckets.set(k, next)
    else rateBuckets.delete(k)
  }
}, 10 * 60 * 1000).unref?.()
function bindLimiter(req, res, next) {
  if (!rateLimit('bind:' + ipOf(req), 10, 60 * 1000)) {
    return res.status(429).json({ ok: false, error: 'Too many requests, try again later' })
  }
  next()
}
function adminLimiter(req, res, next) {
  if (!rateLimit('admin:' + ipOf(req), 60, 60 * 1000)) {
    return res.status(429).json({ ok: false, error: 'Too many admin requests' })
  }
  next()
}
function loginLimiter(req, res, next) {
  if (!rateLimit('login:' + ipOf(req), 5, 60 * 1000)) {
    return res.status(429).json({ ok: false, error: 'Too many login attempts' })
  }
  next()
}
// 登录失败锁定：同一 IP 连续错 5 次，锁定 15 分钟。
const loginFailures = new Map()
function loginLocked(req) {
  const ip = ipOf(req)
  const rec = loginFailures.get(ip)
  if (!rec) return false
  if (rec.count >= 5 && Date.now() - rec.since < 15 * 60 * 1000) return true
  if (Date.now() - rec.since >= 15 * 60 * 1000) { loginFailures.delete(ip); return false }
  return false
}
function recordLoginFailure(req) {
  const ip = ipOf(req)
  const rec = loginFailures.get(ip) || { count: 0, since: Date.now() }
  rec.count += 1
  loginFailures.set(ip, rec)
}
function clearLoginFailures(req) {
  loginFailures.delete(ipOf(req))
}
function deviceBindAllowed(deviceCode) {
  return rateLimit('binddev:' + String(deviceCode || 'x'), 20, 60 * 60 * 1000)
}

// ── Ed25519 签名（防伪造激活码）──
const ED_PRIVATE = process.env.ED25519_PRIVATE_KEY_BASE64 || ''
const ED_PUBLIC = process.env.ED25519_PUBLIC_KEY_BASE64 || ''
let edSignKey = null
if (ED_PRIVATE) {
  try {
    edSignKey = crypto.createPrivateKey({ key: Buffer.from(ED_PRIVATE, 'base64'), format: 'der', type: 'pkcs8' })
  } catch (e) { edSignKey = null }
}
function signLicense(payload) {
  if (!edSignKey) return ''
  return crypto.sign(null, Buffer.from(payload, 'utf8'), edSignKey).toString('base64')
}

function licenseResponse(productInfo, deviceCode, activationCode) {
  const payload = [productInfo.code, deviceCode, activationCode].join(':')
  return {
    ok: true,
    product: productInfo.code,
    activationCode,
    licensePayload: payload,
    license: signLicense(payload)
  }
}

// Ring 系列产品配置：以后新增 App 只需要往 products.json 加一条
let PRODUCTS = []
try {
  let list
  if (process.env.PRODUCTS_B64) {
    list = JSON.parse(Buffer.from(process.env.PRODUCTS_B64, 'base64').toString('utf8'))
  } else if (process.env.PRODUCTS_JSON) {
    list = JSON.parse(process.env.PRODUCTS_JSON)
  } else {
    const productsFile = process.env.PRODUCTS_FILE || path.join(__dirname, 'products.json')
    list = JSON.parse(fs.readFileSync(productsFile, 'utf8'))
  }
  PRODUCTS = Array.isArray(list) ? list : []
} catch (e) {
  if (e && e.code !== 'ENOENT') console.warn('[products] config load failed: ' + e.message)
  PRODUCTS = []
}
if (PRODUCTS.length === 0) {
  PRODUCTS = [{ code: 'reader', name: 'Ring Reader', watchSecret: process.env.WATCH_SECRET || '' }]
  console.warn('[products] no product config loaded; set PRODUCTS_B64 / PRODUCTS_FILE / WATCH_SECRET')
}
const PRODUCT_MAP = Object.fromEntries(PRODUCTS.map(p => [p.code, p]))
const DEFAULT_PRODUCT = PRODUCTS[0].code

// 爱发电购买链接配置（公开的方案/型号 ID，不含 API Token 等凭据）。
let AFDIAN = { site: 'https://afdian.com', products: {} }
try {
  const afdianProductsFile = process.env.AFDIAN_PRODUCTS_FILE || path.join(__dirname, 'afdian-products.json')
  AFDIAN = parseAfdianConfig(JSON.parse(fs.readFileSync(afdianProductsFile, 'utf8')))
} catch (e) {
  if (e && e.code !== 'ENOENT') console.warn('[afdian] purchase link config invalid: ' + e.message)
}
const AFDIAN_API_BASE = process.env.AFDIAN_API_BASE || DEFAULT_AFDIAN_API_BASE
const AFDIAN_API_USER_ID = String(process.env.AFDIAN_USER_ID || AFDIAN.userId || '').trim()
const AFDIAN_API_TOKEN = String(process.env.AFDIAN_API_TOKEN || '').trim()
const AFDIAN_POLL_INTERVAL_MS = Math.max(1000, parseInt(process.env.AFDIAN_POLL_INTERVAL_MS || '60000', 10) || 60000)
const AFDIAN_POLL_MAX_PAGES = Math.min(10, Math.max(1, parseInt(process.env.AFDIAN_POLL_MAX_PAGES || '3', 10) || 3))
const AFDIAN_DELIVERY_MAX_ATTEMPTS = Math.min(20, Math.max(1, parseInt(process.env.AFDIAN_DELIVERY_MAX_ATTEMPTS || '5', 10) || 5))
// 默认不发领取页链接；未绑定自定义域名时私信里只发激活码、设备码和订单号。
const PUBLIC_CLAIM_URL = process.env.PUBLIC_CLAIM_URL !== undefined ? String(process.env.PUBLIC_CLAIM_URL).trim() : ''
const AFDIAN_PERMANENT_SEND_ERRORS = new Set([400001, 400003, 400004, 400005])
const AFDIAN_SERVER_REQ = { socket: { remoteAddress: '127.0.0.1' }, headers: {} }

function getProduct(code) {
  const c = String(code || '').trim()
  if (!c) return PRODUCT_MAP[DEFAULT_PRODUCT]
  return PRODUCT_MAP[c] || null
}

// 每个产品的兑换码使用独立 HMAC 空间，避免 A 产品的兑换码拿到 B 产品用
function purchaseSecretFor(product) {
  return crypto.createHmac('sha256', PURCHASE_SECRET).update('purchase:' + product).digest('hex')
}

function purchaseCheck(prefix, product) {
  const hex = crypto.createHmac('sha256', purchaseSecretFor(product)).update(prefix).digest('hex')
  const v = parseInt(hex.substring(0, 8), 16) % 1000000
  return String(v).padStart(6, '0')
}

// 允许用户直接粘贴带前缀文案的兑换码，自动提取前 14 位数字
function normalizeToken(s) {
  const digits = String(s || '').replace(/\D/g, '')
  return digits.length >= 14 ? digits.substring(0, 14) : digits
}

function deliveryText(token, productName) {
  return `感谢你的购买!!你的${productName}兑换码:${token} 激活地址:https://ring.berrynion.online`
}
// 必须与对应手表 App utils/pro.js 的 checkForPrefixDevice 一致
function watchCheck(prefix, deviceCode, watchSecret) {
  const hex = crypto.createHmac('sha256', watchSecret).update(deviceCode + ':' + prefix).digest('hex')
  const v = parseInt(hex.substring(0, 8), 16) % 10000
  return String(v).padStart(4, '0')
}

function sha256Hex(s) {
  return crypto.createHash('sha256').update(s).digest('hex')
}

function randomDigits(n) {
  let s = ''
  for (let i = 0; i < n; i++) s += crypto.randomInt(0, 10)
  return s
}

// ── 管理员密钥：只存 scrypt 哈希，不存明文 ──
function verifyAdminKey(key) {
  try {
    if (!ADMIN_KEY_HASH || !key) return false
    const [salt, hashHex] = ADMIN_KEY_HASH.split(':')
    const hash = crypto.scryptSync(String(key), salt, 64).toString('hex')
    const a = Buffer.from(hash)
    const b = Buffer.from(hashHex)
    return a.length === b.length && crypto.timingSafeEqual(a, b)
  } catch (e) { return false }
}

function adminIpAllowed(req) {
  if (ADMIN_ALLOWED_IPS.length === 0) return true
  return ADMIN_ALLOWED_IPS.includes(ipOf(req))
}

// ── 管理员 session：绑定 IP，12 小时过期；优先 HttpOnly Cookie，兼容 curl header ──
function makeAdminSession(req) {
  const exp = Date.now() + 12 * 60 * 60 * 1000
  const ip = ipOf(req)
  const sig = crypto.createHmac('sha256', ADMIN_SESSION_SECRET).update(`admin~${exp}~${ip}`).digest('base64url')
  return Buffer.from(`${exp}~${ip}~${sig}`).toString('base64url')
}
function readCookie(req, name) {
  try {
    const header = String(req.headers.cookie || '')
    for (const part of header.split(';')) {
      const idx = part.indexOf('=')
      if (idx < 0) continue
      if (part.slice(0, idx).trim() === name) return decodeURIComponent(part.slice(idx + 1).trim())
    }
  } catch (e) {}
  return ''
}
function requestSessionToken(req) {
  return String(req.headers['x-admin-token'] || readCookie(req, 'rr_admin_session') || '')
}
function isSecureRequest(req) {
  return !!(req.secure || String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase() === 'https')
}
function validAdminSession(req) {
  try {
    const token = requestSessionToken(req)
    if (!token) return false
    const raw = Buffer.from(token, 'base64url').toString('utf8')
    const [expStr, ip, sig] = raw.split('~')
    const exp = parseInt(expStr, 10)
    if (!exp || Date.now() > exp || ip !== ipOf(req)) return false
    const expect = crypto.createHmac('sha256', ADMIN_SESSION_SECRET).update(`admin~${exp}~${ip}`).digest('base64url')
    const a = Buffer.from(sig)
    const b = Buffer.from(expect)
    return a.length === b.length && crypto.timingSafeEqual(a, b)
  } catch (e) { return false }
}

// ── 审计日志 ──
const auditFile = path.join(DATA_DIR, 'audit.log')
const AUDIT_LOG_MAX_AGE_MS = 60 * 60 * 1000   // 后台只保留最近 1 小时日志
function audit(event, req, extra) {
  try {
    const line = JSON.stringify({
      t: new Date().toISOString(),
      ip: ipOf(req),
      event,
      extra: extra || ''
    })
    fs.appendFileSync(auditFile, line + '\n', 'utf8')
  } catch (e) {}
}
function clearAuditLogFile() {
  try { fs.truncateSync(auditFile, 0) } catch (e) {}
}
function isRecentAuditLine(l) {
  try {
    const ts = new Date(l.t || '').getTime()
    return !isNaN(ts) && Date.now() - ts <= AUDIT_LOG_MAX_AGE_MS
  } catch (e) { return false }
}
// 每小时物理清空一次日志文件；接口读取时也会只返回最近 1 小时
setInterval(clearAuditLogFile, AUDIT_LOG_MAX_AGE_MS)

function requireAdmin(req, res) {
  if (adminIpAllowed(req) && validAdminSession(req)) return true
  res.status(401).json({ ok: false, error: 'Unauthorized' })
  return false
}

app.get('/api/health', (req, res) => {
  res.json({ ok: true, service: 'ring-activator', products: PRODUCTS.length, version: APP_VERSION })
})

// 管理员内存监控：供压测时按秒采样真实容器内存曲线（Node + cgroup）。
function readSafeFile(file) {
  try { return fs.readFileSync(file, 'utf8').trim() } catch (e) { return '' }
}
app.get('/api/admin/metrics', (req, res) => {
  if (!requireAdmin(req, res)) return
  const m = process.memoryUsage()
  const mb = b => (typeof b === 'number' && Number.isFinite(b)) ? +(b / 1048576).toFixed(1) : null
  const v2Usage = readSafeFile('/sys/fs/cgroup/memory.current')
  let cgroup = { type: 'unknown', usageBytes: null, limitBytes: null, peakBytes: null }
  if (v2Usage) {
    const lim = readSafeFile('/sys/fs/cgroup/memory.max')
    const peak = readSafeFile('/sys/fs/cgroup/memory.peak')
    cgroup = {
      type: 'v2',
      usageBytes: Number(v2Usage) || 0,
      limitBytes: /^\d+$/.test(lim) ? Number(lim) : null,
      peakBytes: /^\d+$/.test(peak) ? Number(peak) : null
    }
  } else {
    const v1Usage = readSafeFile('/sys/fs/cgroup/memory/memory.usage_in_bytes')
    if (v1Usage) {
      const lim = readSafeFile('/sys/fs/cgroup/memory/memory.limit_in_bytes')
      const peak = readSafeFile('/sys/fs/cgroup/memory/memory.max_usage_in_bytes')
      cgroup = {
        type: 'v1',
        usageBytes: Number(v1Usage) || 0,
        limitBytes: /^\d+$/.test(lim) ? Number(lim) : null,
        peakBytes: /^\d+$/.test(peak) ? Number(peak) : null
      }
    }
  }
  res.json({
    ok: true,
    version: APP_VERSION,
    timestamp: Date.now(),
    uptimeSec: Math.round(process.uptime()),
    node: {
      rssBytes: m.rss,
      heapTotalBytes: m.heapTotal,
      heapUsedBytes: m.heapUsed,
      externalBytes: m.external,
      arrayBuffersBytes: m.arrayBuffers,
      rssMB: mb(m.rss),
      heapUsedMB: mb(m.heapUsed)
    },
    gc: {
      available: typeof global.gc === 'function',
      intervalMs: GC_INTERVAL_MS,
      idleMs: GC_IDLE_MS,
      count: gcCount,
      lastGcAt
    },
    cgroup: {
      ...cgroup,
      usageMB: mb(cgroup.usageBytes),
      limitMB: mb(cgroup.limitBytes),
      peakMB: mb(cgroup.peakBytes)
    }
  })
})

// 管理员登录：密钥哈希校验 + 登录限流 + 失败锁定 + IP 白名单
app.post('/api/admin/login', loginLimiter, async (req, res) => {
  if (loginLocked(req)) {
    audit('admin_login_locked', req)
    return res.status(429).json({ ok: false, error: 'Too many failures, locked for 15 minutes' })
  }
  if (!adminIpAllowed(req)) {
    audit('admin_login_ip_denied', req)
    return res.status(403).json({ ok: false, error: 'IP not allowed' })
  }
  const key = String((req.body || {}).key || '').trim()
  const ok = verifyAdminKey(key)
  if (!ok) {
    recordLoginFailure(req)
    audit('admin_login_fail', req)
    await new Promise(r => setTimeout(r, 250))
    return res.status(401).json({ ok: false, error: 'Wrong admin key' })
  }
  clearLoginFailures(req)
  audit('admin_login_ok', req)
  const token = makeAdminSession(req)
  // HTTPS（含反代 x-forwarded-proto=https）时才加 Secure；纯 HTTP 下不加，否则浏览器不会保存 Cookie。
  // 不在 JSON 回传 session，只靠 HttpOnly Cookie。
  const secureFlag = isSecureRequest(req) ? '; Secure' : ''
  res.setHeader('Set-Cookie', `rr_admin_session=${token}; HttpOnly${secureFlag}; SameSite=Strict; Path=/; Max-Age=43200`)
  res.json({ ok: true })
})

// 管理员退出：清除 HttpOnly Cookie
app.post('/api/admin/logout', adminLimiter, (req, res) => {
  audit('admin_logout', req)
  const secureFlag = isSecureRequest(req) ? '; Secure' : ''
  res.setHeader('Set-Cookie', `rr_admin_session=; HttpOnly${secureFlag}; SameSite=Strict; Path=/; Max-Age=0`)
  res.json({ ok: true })
})

// 产品列表（不含密钥）
app.get('/api/products', (req, res) => {
  res.json({
    ok: true,
    products: PRODUCTS.map(p => ({ code: p.code, name: p.name })),
    models: publicModels()
  })
})

// 手表端验签公钥（原始 32 字节 Ed25519 public key 的 base64）
app.get('/api/license-key', (req, res) => {
  res.json({ ok: true, publicKey: ED_PUBLIC })
})

// ── 爱发电购买链接 / 二维码（后端生成，手表端后续接入）──
function purchaseLinkLimiter(req, res, next) {
  if (!rateLimit('afdianq:' + ipOf(req), 120, 60 * 1000)) {
    return res.status(429).json({ ok: false, error: 'Too many requests, try again later' })
  }
  next()
}

function resolveAfdianPurchase(req, res) {
  const src = req.query || {}
  const productInfo = getProduct(src.product)
  if (!productInfo) {
    res.status(400).json({ ok: false, error: 'Unknown product' })
    return null
  }
  const entry = AFDIAN.products[productInfo.code]
  if (!entry) {
    res.status(404).json({ ok: false, error: 'Afdian purchase link not configured for this product' })
    return null
  }
  const deviceCode = normalizeDeviceCode(src.deviceCode)
  if (!deviceCode) {
    res.status(400).json({ ok: false, error: 'Invalid device code' })
    return null
  }
  const customOrderId = makeCustomOrderId(productInfo.code, deviceCode)
  let orderUrl = ''
  try {
    orderUrl = buildAfdianOrderUrl(entry, { site: AFDIAN.site, deviceCode, customOrderId })
  } catch (e) {
    res.status(500).json({ ok: false, error: 'Afdian link configuration invalid' })
    return null
  }
  return { productInfo, deviceCode, customOrderId, orderUrl }
}

function qrSizeParam(value) {
  const n = parseInt(value, 10)
  if (!Number.isFinite(n)) return 512
  return Math.min(1024, Math.max(128, n))
}

app.get('/api/afdian/purchase-link', purchaseLinkLimiter, (req, res) => {
  const ctx = resolveAfdianPurchase(req, res)
  if (!ctx) return
  const qs = 'product=' + encodeURIComponent(ctx.productInfo.code) + '&deviceCode=' + encodeURIComponent(ctx.deviceCode)
  res.json({
    ok: true,
    product: ctx.productInfo.code,
    productName: ctx.productInfo.name,
    deviceCode: ctx.deviceCode,
    orderUrl: ctx.orderUrl,
    customOrderId: ctx.customOrderId,
    qrPngUrl: '/api/afdian/purchase-qr.png?' + qs,
    qrSvgUrl: '/api/afdian/purchase-qr.svg?' + qs
  })
})

app.get('/api/afdian/purchase-qr.png', purchaseLinkLimiter, async (req, res) => {
  const ctx = resolveAfdianPurchase(req, res)
  if (!ctx) return
  try {
    const png = await QRCode.toBuffer(ctx.orderUrl, {
      type: 'png',
      errorCorrectionLevel: 'M',
      margin: 4,
      width: qrSizeParam(req.query.size)
    })
    res.type('image/png').send(png)
  } catch (e) {
    res.status(500).json({ ok: false, error: 'QR generation failed' })
  }
})

app.get('/api/afdian/purchase-qr.svg', purchaseLinkLimiter, async (req, res) => {
  const ctx = resolveAfdianPurchase(req, res)
  if (!ctx) return
  try {
    const svg = await QRCode.toString(ctx.orderUrl, {
      type: 'svg',
      errorCorrectionLevel: 'M',
      margin: 4,
      width: qrSizeParam(req.query.size)
    })
    res.type('image/svg+xml').send(svg)
  } catch (e) {
    res.status(500).json({ ok: false, error: 'QR generation failed' })
  }
})

// ── 爱发电自动验单 / 绑定 / 领取 ──
function afdianApiConfigured() {
  return !!(AFDIAN_API_USER_ID && AFDIAN_API_TOKEN)
}

async function afdianQueryOrderPage(params) {
  return afdianQueryOrders({
    baseUrl: AFDIAN_API_BASE,
    userId: AFDIAN_API_USER_ID,
    token: AFDIAN_API_TOKEN,
    params
  })
}

async function afdianFetchOrder(outTradeNo) {
  const data = await afdianQueryOrderPage({ out_trade_no: outTradeNo })
  const list = Array.isArray(data.list) ? data.list : []
  return list.find(o => o && String(o.out_trade_no) === outTradeNo) || null
}

// 用官方 API 回查得到的订单调用；同一订单只绑定一次。
function settleAfdianOrder(order, source, options = {}) {
  const outTradeNo = String((order && order.out_trade_no) || '')
  const existing = getAfdianOrder(outTradeNo)
  if (existing) {
    return { outcome: existing.status === 'bound' ? 'already_bound' : 'already_' + existing.status, order: existing }
  }
  const match = matchAfdianProduct(order, AFDIAN.products)
  if (!match) return { outcome: 'ignored', reason: 'plan_mismatch' }
  const manualDeviceCode = Object.prototype.hasOwnProperty.call(options, 'deviceCode')
    ? normalizeDeviceCode(options.deviceCode)
    : null
  const check = manualDeviceCode
    ? validateAfdianOrderForManualBind(order, match.entry, match.code)
    : validateAfdianOrder(order, match.entry, match.code)
  if (!check.ok) {
    const row = recordAfdianRejected({
      out_trade_no: outTradeNo,
      product: match.code,
      reason: check.reason,
      source: source || 'unknown'
    })
    audit('afdian_order_rejected', AFDIAN_SERVER_REQ, match.code + ':' + check.reason)
    return { outcome: 'rejected', reason: check.reason, order: row }
  }
  const bindDeviceCode = manualDeviceCode || check.deviceCode
  if (!bindDeviceCode) {
    const row = recordAfdianRejected({
      out_trade_no: outTradeNo,
      product: match.code,
      reason: 'invalid_device_code',
      source: source || 'unknown'
    })
    audit('afdian_order_rejected', AFDIAN_SERVER_REQ, match.code + ':invalid_device_code')
    return { outcome: 'rejected', reason: 'invalid_device_code', order: row }
  }
  const productInfo = PRODUCT_MAP[match.code]
  if (!productInfo || !productInfo.watchSecret) {
    audit('afdian_order_rejected', AFDIAN_SERVER_REQ, match.code + ':product_not_configured')
    return { outcome: 'rejected', reason: 'product_not_configured' }
  }
  const prefix = randomDigits(8)
  const token = prefix + purchaseCheck(prefix, productInfo.code)
  const tokenHash = sha256Hex(token + ':' + productInfo.code)
  const actPrefix = randomDigits(8)
  const activationCode = actPrefix + watchCheck(actPrefix, bindDeviceCode, productInfo.watchSecret)
  const now = Date.now()
  const result = bindAfdianOrder({
    out_trade_no: outTradeNo,
    product: productInfo.code,
    device_code: bindDeviceCode,
    activation_code: activationCode,
    token_hash: tokenHash,
    buyer_user_id: check.buyerUserId,
    total_amount: String(order.total_amount),
    show_amount: String(order.show_amount),
    custom_order_id: String(order.custom_order_id || ''),
    source: source || 'unknown',
    delivery_status: 'pending',
    delivery_attempts: 0,
    delivery_error: '',
    created_at: now,
    verified_at: now
  })
  if (result.created) {
    audit('afdian_bind_success', AFDIAN_SERVER_REQ, productInfo.code + ':' + outTradeNo)
    return { outcome: 'bound', order: result.order }
  }
  return {
    outcome: result.order.status === 'bound' ? 'already_bound' : 'already_' + result.order.status,
    order: result.order
  }
}

const afdianDeliveryInFlight = new Set()

// 通过爱发电开放接口 /send-msg 把激活码私信给买家。失败会根据情况重试。
async function deliverAfdianOrder(outTradeNo, { force = false } = {}) {
  const row = getAfdianOrder(outTradeNo)
  if (!row || row.status !== 'bound') return { outcome: 'not_bound' }
  if (row.delivery_status === 'sent' && !force) return { outcome: 'already_sent' }
  if (afdianDeliveryInFlight.has(outTradeNo)) return { outcome: 'in_progress' }
  if (!afdianApiConfigured()) return { outcome: 'not_configured' }
  if (!row.buyer_user_id) {
    updateAfdianDelivery(outTradeNo, { delivery_status: 'failed', delivery_error: 'missing_buyer' })
    return { outcome: 'failed', error: 'missing_buyer' }
  }
  const productInfo = PRODUCT_MAP[row.product]
  const content = buildDeliveryMessage({
    productName: productInfo ? productInfo.name : row.product,
    activationCode: row.activation_code,
    deviceCode: row.device_code,
    outTradeNo: row.out_trade_no,
    claimUrl: PUBLIC_CLAIM_URL
  })
  const attempts = (row.delivery_attempts || 0) + 1
  afdianDeliveryInFlight.add(outTradeNo)
  try {
    await afdianSendMessage({
      baseUrl: AFDIAN_API_BASE,
      userId: AFDIAN_API_USER_ID,
      token: AFDIAN_API_TOKEN,
      recipient: row.buyer_user_id,
      content
    })
    updateAfdianDelivery(outTradeNo, {
      delivery_status: 'sent',
      delivery_error: '',
      delivery_attempts: attempts,
      delivered_at: Date.now()
    })
    audit('afdian_msg_sent', AFDIAN_SERVER_REQ, row.product + ':' + outTradeNo)
    return { outcome: 'sent' }
  } catch (e) {
    const ec = Number(e && e.afdianEc)
    const permanent = AFDIAN_PERMANENT_SEND_ERRORS.has(ec)
    const message = String((e && e.message) || 'send failed').slice(0, 300)
    updateAfdianDelivery(outTradeNo, {
      delivery_status: permanent ? 'failed' : 'pending',
      delivery_error: message,
      delivery_attempts: attempts
    })
    audit('afdian_msg_failed', AFDIAN_SERVER_REQ, row.product + ':' + outTradeNo + ':' + (ec || 'net') + ':' + (permanent ? 'permanent' : 'retry'))
    return { outcome: permanent ? 'failed_permanent' : 'pending', error: message }
  } finally {
    afdianDeliveryInFlight.delete(outTradeNo)
  }
}

async function retryPendingAfdianDeliveries(limit = 20) {
  const pending = allAfdianOrders().filter(o =>
    o.status === 'bound' && o.delivery_status !== 'sent' && o.delivery_status !== 'failed'
  )
  let tried = 0
  let sent = 0
  let failed = 0
  for (const row of pending.slice(0, limit)) {
    if ((row.delivery_attempts || 0) >= AFDIAN_DELIVERY_MAX_ATTEMPTS) {
      updateAfdianDelivery(row.out_trade_no, {
        delivery_status: 'failed',
        delivery_error: row.delivery_error || 'max attempts reached'
      })
      failed += 1
      continue
    }
    tried += 1
    const result = await deliverAfdianOrder(row.out_trade_no)
    if (result.outcome === 'sent') sent += 1
    else if (result.outcome === 'pending' || result.outcome === 'failed' || result.outcome === 'failed_permanent') failed += 1
  }
  return { tried, sent, failed }
}

function maybeDeliverInBackground(outTradeNo) {
  deliverAfdianOrder(outTradeNo).catch(e => {
    console.error('[afdian] delivery failed: ' + (e && e.message ? e.message : e))
  })
}

function afdianWebhookLimiter(req, res, next) {
  if (!rateLimit('afdianwh:' + ipOf(req), 180, 60 * 1000)) {
    return res.status(429).json({ ec: 429, em: 'too many requests' })
  }
  next()
}

// 爱发电订单回调：只取 out_trade_no，状态/金额/方案/留言全部以官方 API 回查结果为准。
app.post('/api/afdian/webhook', afdianWebhookLimiter, async (req, res) => {
  const body = req.body || {}
  const ev = body && body.data && body.data.type === 'order' ? body.data.order : null
  const outTradeNo = String((ev && ev.out_trade_no) || '')
  if (!ev || !/^\d{15,40}$/.test(outTradeNo)) {
    audit('afdian_webhook_bad', req)
    return res.status(400).json({ ec: 400, em: 'bad request' })
  }
  if (!afdianApiConfigured()) {
    audit('afdian_webhook_unconfigured', req)
    return res.status(503).json({ ec: 503, em: 'afdian api not configured' })
  }
  try {
    const verified = await afdianFetchOrder(outTradeNo)
    if (!verified) {
      audit('afdian_order_not_found', req, outTradeNo)
      return res.json({ ec: 200, em: '' })
    }
    const settled = settleAfdianOrder(verified, 'webhook')
    if (settled.order && settled.order.status === 'bound' &&
        settled.order.delivery_status !== 'sent' && settled.order.delivery_status !== 'failed') {
      maybeDeliverInBackground(outTradeNo)
    }
    return res.json({ ec: 200, em: '' })
  } catch (e) {
    console.error('[afdian] webhook verify failed: ' + (e && e.message ? e.message : e))
    return res.status(500).json({ ec: 500, em: 'temporary failure' })
  }
})

let afdianPollRunning = false
function maybeCollectMemory() {
  if (activeRequests > 0 || afdianPollRunning) return
  if (Date.now() - lastRequestEnd < GC_IDLE_MS) return
  if (typeof global.gc !== 'function') return
  try {
    global.gc()
    gcCount += 1
    lastGcAt = Date.now()
    if (process.env.GC_LOG === '1') {
      console.log('[memory] gc run rssMB=' + Math.round(process.memoryUsage().rss / 1048576) + ' heapUsedMB=' + Math.round(process.memoryUsage().heapUsed / 1048576))
    }
  } catch (e) {}
}
const gcTimer = setInterval(maybeCollectMemory, GC_INTERVAL_MS)
gcTimer.unref?.()
async function pollAfdianOrders({ maxPages = AFDIAN_POLL_MAX_PAGES } = {}) {
  if (!afdianApiConfigured()) throw new Error('Afdian API is not configured')
  if (afdianPollRunning) return { skipped: true }
  afdianPollRunning = true
  const summary = { pages: 0, queried: 0, bound: 0, rejected: 0, already: 0, ignored: 0, msgSent: 0, msgFailed: 0, msgRetried: 0 }
  try {
    for (let page = 1; page <= maxPages; page++) {
      const data = await afdianQueryOrderPage({ page })
      const list = Array.isArray(data.list) ? data.list : []
      summary.pages += 1
      if (list.length === 0) break
      let newRelevant = 0
      for (const order of list) {
        summary.queried += 1
        const outTradeNo = String((order && order.out_trade_no) || '')
        if (!outTradeNo) continue
        if (!matchAfdianProduct(order, AFDIAN.products)) { summary.ignored += 1; continue }
        if (Number(order.status) !== 2) { summary.ignored += 1; continue }
        if (getAfdianOrder(outTradeNo)) { summary.already += 1; continue }
        const result = settleAfdianOrder(order, 'poll')
        newRelevant += 1
        if (result.outcome === 'bound') {
          summary.bound += 1
          const delivery = await deliverAfdianOrder(outTradeNo)
          if (delivery.outcome === 'sent') summary.msgSent += 1
          else summary.msgFailed += 1
        }
        else if (result.outcome === 'rejected') summary.rejected += 1
        else summary.already += 1
      }
      const totalPage = Number(data.total_page || 0)
      if (totalPage > 0 && page >= totalPage) break
      if (newRelevant === 0) break
    }
    const retried = await retryPendingAfdianDeliveries()
    summary.msgRetried = retried.tried
    summary.msgSent += retried.sent
    if (summary.bound || summary.rejected) {
      console.log('[afdian] poll bound=' + summary.bound + ' rejected=' + summary.rejected + ' pages=' + summary.pages)
    }
    return summary
  } finally {
    afdianPollRunning = false
  }
}

async function safePollAfdianOrders() {
  try {
    await pollAfdianOrders()
  } catch (e) {
    console.error('[afdian] poll failed: ' + (e && e.message ? e.message : e))
  }
}

let afdianPollTimer = null
function startAfdianPolling() {
  if (!afdianApiConfigured()) {
    console.warn('[afdian] API credentials not configured; webhook verification and order polling disabled')
    return
  }
  if (afdianPollTimer) return
  console.log('[afdian] order verification + private message delivery enabled; polling every ' + AFDIAN_POLL_INTERVAL_MS + 'ms')
  const kick = setTimeout(safePollAfdianOrders, 300)
  kick.unref?.()
  afdianPollTimer = setInterval(safePollAfdianOrders, AFDIAN_POLL_INTERVAL_MS)
  afdianPollTimer.unref?.()
}

// 手动领取/校验：凭爱发电订单号 + 设备码。
// 已绑定则直接返回；未绑定或之前被拒绝则回查爱发电验单，通过后现场绑定并触发私信。
async function resolveAfdianClaimOrder(outTradeNo, deviceCode) {
  const existing = getAfdianOrder(outTradeNo)
  if (existing && existing.status === 'bound') {
    if (existing.device_code !== deviceCode) return null
    if (existing.delivery_status !== 'sent' && existing.delivery_status !== 'failed') {
      maybeDeliverInBackground(outTradeNo)
    }
    return existing
  }
  if (existing && existing.status !== 'rejected') return null
  if (!afdianApiConfigured()) return null
  let verified
  try {
    verified = await afdianFetchOrder(outTradeNo)
  } catch (e) {
    return null
  }
  if (!verified) return null
  const match = matchAfdianProduct(verified, AFDIAN.products)
  if (!match) return null
  // 手动领取：只要订单本身是已付款的本产品订单，就允许首次绑定到买家输入的设备码；
  // 不要求 remark 必须等于 deviceCode（兼容忘记填备注 / 无法填备注的订单）。
  const check = validateAfdianOrderForManualBind(verified, match.entry, match.code)
  if (!check.ok) return null
  if (existing && existing.status === 'rejected') removeRejectedAfdianOrder(outTradeNo)
  const settled = settleAfdianOrder(verified, 'manual-claim', { deviceCode })
  const row = settled.order
  if (!row || row.status !== 'bound' || row.device_code !== deviceCode) return null
  if (row.delivery_status !== 'sent' && row.delivery_status !== 'failed') {
    maybeDeliverInBackground(outTradeNo)
  }
  return row
}

app.get('/api/afdian/claim', async (req, res) => {
  if (!rateLimit('claimip:' + ipOf(req), 60, 60 * 1000)) {
    return res.status(429).json({ ok: false, error: 'Too many attempts, try again later' })
  }
  const outTradeNo = String(req.query.outTradeNo || req.query.out_trade_no || '').trim()
  const deviceCode = normalizeDeviceCode(req.query.deviceCode)
  if (!/^\d{15,40}$/.test(outTradeNo) || !deviceCode) {
    return res.status(400).json({ ok: false, error: 'Invalid order number or device code' })
  }
  if (!rateLimit('claimdev:' + deviceCode, 20, 60 * 1000)) {
    return res.status(429).json({ ok: false, error: 'Too many attempts, try again later' })
  }
  let row = null
  try {
    row = await resolveAfdianClaimOrder(outTradeNo, deviceCode)
  } catch (e) {
    console.error('[afdian] claim verify failed: ' + (e && e.message ? e.message : e))
    return res.status(502).json({ ok: false, error: 'Afdian order verification failed, try again later' })
  }
  if (!row || row.status !== 'bound' || row.device_code !== deviceCode) {
    return res.status(404).json({ ok: false, error: 'Order not found or not bound to this device' })
  }
  const productInfo = getProduct(row.product)
  audit('afdian_claim_ok', req, row.product)
  res.json({
    ok: true,
    product: row.product,
    productName: productInfo ? productInfo.name : row.product,
    deviceCode: row.device_code,
    activationCode: row.activation_code,
    boundAt: row.created_at || row.verified_at || 0
  })
})

app.get('/api/afdian/orders', adminLimiter, (req, res) => {
  if (!requireAdmin(req, res)) return
  const rows = allAfdianOrders().map(o => ({
    ...o,
    product_name: (PRODUCT_MAP[o.product] && PRODUCT_MAP[o.product].name) || o.product
  }))
  res.json({ ok: true, count: rows.length, orders: rows })
})

app.post('/api/afdian/rescan', adminLimiter, async (req, res) => {
  if (!requireAdmin(req, res)) return
  if (!afdianApiConfigured()) return res.status(503).json({ ok: false, error: 'Afdian API is not configured' })
  try {
    const summary = await pollAfdianOrders()
    if (summary.skipped) return res.json({ ok: true, skipped: true })
    audit('admin_afdian_rescan', req, 'bound:' + summary.bound + ':rejected:' + summary.rejected + ':msg:' + summary.msgSent)
    res.json({ ok: true, ...summary })
  } catch (e) {
    res.status(502).json({ ok: false, error: 'Afdian order rescan failed' })
  }
})

app.post('/api/afdian/orders/:outTradeNo/resend', adminLimiter, async (req, res) => {
  if (!requireAdmin(req, res)) return
  if (!afdianApiConfigured()) return res.status(503).json({ ok: false, error: 'Afdian API is not configured' })
  const outTradeNo = String(req.params.outTradeNo || '')
  if (!/^\d{15,40}$/.test(outTradeNo)) return res.status(400).json({ ok: false, error: 'Invalid order number' })
  const row = getAfdianOrder(outTradeNo)
  if (!row || row.status !== 'bound') return res.status(404).json({ ok: false, error: 'Bound order not found' })
  const force = !!(req.body && req.body.force)
  if (row.delivery_status === 'sent' && !force) {
    return res.status(409).json({ ok: false, error: 'Already sent; pass force=true to resend' })
  }
  try {
    const result = await deliverAfdianOrder(outTradeNo, { force })
    audit('admin_afdian_resend', req, outTradeNo + ':' + result.outcome)
    res.json({ ok: result.outcome === 'sent', outcome: result.outcome, error: result.error || '' })
  } catch (e) {
    res.status(502).json({ ok: false, error: 'Afdian message resend failed' })
  }
})

function handleGenTokens(req, res) {
  if (!requireAdmin(req, res)) return
  const src = req.method === 'POST' ? (req.body || {}) : (req.query || {})
  const product = getProduct(src.product)
  if (!product) return res.status(400).json({ ok: false, error: 'Unknown product' })
  const count = Math.min(Math.max(1, parseInt(src.count || '100', 10) || 100), 10000)
  const tokens = []
  for (let i = 0; i < count; i++) {
    const prefix = randomDigits(8)
    tokens.push(prefix + purchaseCheck(prefix, product.code))
  }
  addGeneratedTokens(tokens, product.code, product.name)
  res.json({
    ok: true,
    product: product.code,
    productName: product.name,
    count: tokens.length,
    tokens,
    deliveryTexts: tokens.map(t => deliveryText(t, product.name))
  })
  audit('admin_gen_tokens', req, product.code + ':' + tokens.length)
}
app.get('/api/gen-tokens', adminLimiter, handleGenTokens)
app.post('/api/gen-tokens', adminLimiter, handleGenTokens)

// 历史兑换码查询（管理员，支持 status=all|bound|unbound 筛选）
app.get('/api/tokens', adminLimiter, (req, res) => {
  if (!requireAdmin(req, res)) return
  const product = String(req.query.product || '').trim()
  const q = String(req.query.q || '').trim()
  const status = String(req.query.status || 'all').trim()
  let rows = allGeneratedTokens()
  if (product) rows = rows.filter(t => t.product === product)
  if (q) rows = rows.filter(t => t.token.includes(q))
  if (status === 'bound' || status === 'unbound') {
    rows = rows.filter(t => {
      const hash = t.token_hash || sha256Hex(t.token + ':' + t.product)
      return (status === 'bound') === !!getByTokenHash(hash)
    })
  }
  const total = rows.length
  const limit = Math.min(Math.max(1, parseInt(req.query.limit || '500', 10) || 500), 5000)
  const list = rows.slice(0, limit).map(t => {
    const hash = t.token_hash || sha256Hex(t.token + ':' + t.product)
    return {
      ...t,
      token_hash: hash,
      bound: !!getByTokenHash(hash)
    }
  })
  res.json({ ok: true, total, count: list.length, tokens: list })
})

// 删除/撤销单个兑换码（管理员）：历史移除 + 已绑定记录移除 + 以后无法再绑定
app.delete('/api/tokens/:tokenHash', adminLimiter, (req, res) => {
  if (!requireAdmin(req, res)) return
  const tokenHash = String(req.params.tokenHash || '')
  if (!/^[a-f0-9]{64}$/i.test(tokenHash)) {
    return res.status(400).json({ ok: false, error: 'Invalid token hash' })
  }
  const result = revokeGeneratedToken(tokenHash)
  audit('admin_revoke_token', req, tokenHash.substring(0, 12) + ':' + result.removed + ':' + result.bindingRemoved)
  res.json({ ok: true, removed: result.removed, bindingRemoved: result.bindingRemoved })
})

// 后台审计日志查询（管理员，只显示最近 1 小时）
app.get('/api/logs', adminLimiter, (req, res) => {
  if (!requireAdmin(req, res)) return
  const eventFilter = String(req.query.event || '').trim()
  const limit = Math.min(Math.max(1, parseInt(req.query.limit || '200', 10) || 200), 2000)
  let logs = []
  try {
    const raw = fs.readFileSync(auditFile, 'utf8')
    logs = raw.split('\n').filter(Boolean).map(line => {
      try { return JSON.parse(line) } catch (e) { return { t: '', ip: '', event: 'raw', extra: line } }
    }).filter(isRecentAuditLine)
  } catch (e) {}
  logs.reverse()
  if (eventFilter) logs = logs.filter(l => l.event === eventFilter)
  res.json({ ok: true, count: logs.length, logs: logs.slice(0, limit) })
})

// 手动清空后台日志（管理员）
app.post('/api/logs/clear', adminLimiter, (req, res) => {
  if (!requireAdmin(req, res)) return
  clearAuditLogFile()
  audit('admin_clear_logs', req, 'manual')
  res.json({ ok: true, cleared: true })
})

app.post('/api/bind', bindLimiter, (req, res) => {
  const { token, deviceCode, product } = req.body || {}
  const productInfo = getProduct(product)
  if (!productInfo) return res.status(400).json({ ok: false, error: 'Unknown product' })
  const cleanToken = normalizeToken(token)
  const model = resolveModel((req.body || {}).model || (req.body || {}).deviceSource)

  if (!/^\d{14}$/.test(cleanToken)) {
    return res.status(400).json({ ok: false, error: 'Invalid token' })
  }
  if (!/^\d{10}$/.test(deviceCode || '')) {
    return res.status(400).json({ ok: false, error: 'Invalid device code' })
  }
  if (!model) {
    return res.status(400).json({ ok: false, error: 'Watch model required' })
  }
  if (!deviceBindAllowed(deviceCode)) {
    return res.status(429).json({ ok: false, error: 'Too many attempts for this device' })
  }

  const tokenPrefix = cleanToken.substring(0, 8)
  if (cleanToken.substring(8) !== purchaseCheck(tokenPrefix, productInfo.code)) {
    return res.status(400).json({ ok: false, error: 'Invalid token for this product' })
  }

  const tokenHash = sha256Hex(cleanToken + ':' + productInfo.code)
  if (isTokenRevoked(tokenHash)) {
    return res.status(400).json({ ok: false, error: 'Token has been revoked' })
  }
  const row = getByTokenHash(tokenHash)

  if (row) {
    if (row.device_code === deviceCode) {
      if (!row.device_model) stampDeviceModel(tokenHash, model.id)
      return res.json(licenseResponse(productInfo, deviceCode, row.activation_code))
    }
    const boundModel = resolveModel(row.device_model)
    const sameModel = !boundModel || boundModel.id === model.id
    const used = (row.migrate_count || 0) >= 1
    const migrate = !!(req.body || {}).migrate
    if (!migrate) {
      return res.status(409).json({
        ok: false,
        error: used ? 'Rebind already used' : (sameModel ? 'Token already bound to another device' : 'Token bound to a different model'),
        canMigrate: sameModel && !used,
        boundModel: boundModel ? boundModel.id : '',
        boundModelName: boundModel ? boundModel.name : ''
      })
    }
    if (!sameModel) {
      return res.status(409).json({
        ok: false,
        error: 'Token bound to a different model',
        canMigrate: false,
        boundModel: boundModel ? boundModel.id : '',
        boundModelName: boundModel ? boundModel.name : ''
      })
    }
    if (used) {
      return res.status(429).json({ ok: false, error: 'Rebind already used' })
    }
    const prefix = randomDigits(8)
    const activationCode = prefix + watchCheck(prefix, deviceCode, productInfo.watchSecret)
    rebindByTokenHash(tokenHash, deviceCode, activationCode, model.id)
    audit('bind_rebind', req, productInfo.code + ':' + model.id + ':' + deviceCode)
    return res.json(licenseResponse(productInfo, deviceCode, activationCode))
  }

  const prefix = randomDigits(8)
  const activationCode = prefix + watchCheck(prefix, deviceCode, productInfo.watchSecret)

  insert(tokenHash, deviceCode, activationCode, productInfo.code, model.id)
  audit('bind_success', req, productInfo.code + ':' + model.id + ':' + deviceCode)

  res.json(licenseResponse(productInfo, deviceCode, activationCode))
})

app.get('/api/bindings', adminLimiter, (req, res) => {
  if (!requireAdmin(req, res)) return
  const rows = allBindings().map(b => ({
    ...b,
    product_name: (PRODUCT_MAP[b.product] && PRODUCT_MAP[b.product].name) || b.product
  }))
  res.json({ ok: true, count: rows.length, bindings: rows })
})

// 清空全部兑换码（管理员 + 必须输入确认口令）
app.post('/api/clear-bindings', adminLimiter, (req, res) => {
  if (!requireAdmin(req, res)) return
  const confirm = String((req.body || {}).confirm || '')
  if (confirm !== 'DELETE ALL') {
    return res.status(400).json({ ok: false, error: 'Type DELETE ALL to confirm' })
  }
  const removed = clearAllBindings()
  audit('admin_clear_all', req, 'bindings:' + removed.bindings + ':tokens:' + removed.tokens)
  res.json({
    ok: true,
    removed: removed.bindings + removed.tokens,
    removedBindings: removed.bindings,
    removedTokens: removed.tokens
  })
})
app.delete('/api/bindings/:tokenHash', adminLimiter, (req, res) => {
  if (!requireAdmin(req, res)) return
  const tokenHash = String(req.params.tokenHash || '')
  if (!/^[a-f0-9]{64}$/i.test(tokenHash)) {
    return res.status(400).json({ ok: false, error: 'Invalid token hash' })
  }
  const deleted = deleteByTokenHash(tokenHash)
  audit('admin_delete_binding', req, tokenHash.substring(0, 12))
  res.json({ ok: true, deleted })
})

function localDayKey(ts) {
  const d = new Date(ts)
  const p = n => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
}

app.get('/api/revoked', adminLimiter, (req, res) => {
  if (!requireAdmin(req, res)) return
  const rows = allRevokedTokens().map(r => ({
    token_hash: r.token_hash || '',
    revoked_at: r.revoked_at || 0
  }))
  res.json({ ok: true, count: rows.length, revoked: rows })
})

app.get('/api/stats', adminLimiter, (req, res) => {
  if (!requireAdmin(req, res)) return
  const rows = allBindings()
  const total = rows.length

  const todayKey = localDayKey(Date.now())
  const yesterday = new Date(); yesterday.setDate(yesterday.getDate() - 1)
  const yesterdayKey = localDayKey(yesterday.getTime())

  const today = rows.filter(b => localDayKey(b.created_at) === todayKey).length
  const yesterdayCount = rows.filter(b => localDayKey(b.created_at) === yesterdayKey).length

  const byProduct = {}
  for (const p of PRODUCTS) byProduct[p.code] = 0
  rows.forEach(b => {
    const productCode = b.product || DEFAULT_PRODUCT
    byProduct[productCode] = (byProduct[productCode] || 0) + 1
  })

  const days = []
  for (let i = 6; i >= 0; i--) {
    const d = new Date(); d.setDate(d.getDate() - i)
    const key = localDayKey(d.getTime())
    days.push({ date: key, count: rows.filter(b => localDayKey(b.created_at) === key).length })
  }

  const generatedRows = allGeneratedTokens()
  let unbound = 0
  generatedRows.forEach(t => {
    const hash = t.token_hash || sha256Hex(t.token + ':' + t.product)
    if (!getByTokenHash(hash)) unbound += 1
  })

  res.json({
    ok: true,
    total,
    today,
    yesterday: yesterdayCount,
    generated: generatedRows.length,
    unbound,
    revoked: allRevokedTokens().length,
    days,
    byProduct: PRODUCTS.map(p => ({ code: p.code, name: p.name, count: byProduct[p.code] || 0 }))
  })
})

// 只监听本机：公网统一走 Caddy 反代（HTTPS），不直接暴露 3000
app.listen(PORT, HOST, () => {
  console.log('Ring Activator running on http://' + HOST + ':' + PORT + ', products: ' + PRODUCTS.map(p => p.code).join(','))
  startAfdianPolling()
})
