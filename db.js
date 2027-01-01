import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const dataDir = process.env.RING_DATA_DIR ? path.resolve(process.env.RING_DATA_DIR) : path.join(__dirname, 'data')
fs.mkdirSync(dataDir, { recursive: true })
const storeFile = path.join(dataDir, 'store.json')
const encFile = path.join(dataDir, 'store.enc')
const STORE_SECRET = process.env.STORE_SECRET || ''

function storeKey() {
  return crypto.createHash('sha256').update(STORE_SECRET || 'ring-activator-local-store').digest()
}

function tokenHashFor(token, product) {
  return crypto.createHash('sha256').update(String(token || '') + ':' + String(product || '')).digest('hex')
}

let cache = null
function load() {
  if (cache) return cache
  try {
    if (STORE_SECRET && fs.existsSync(encFile)) {
      const raw = JSON.parse(fs.readFileSync(encFile, 'utf8'))
      const iv = Buffer.from(raw.iv, 'base64')
      const tag = Buffer.from(raw.tag, 'base64')
      const decipher = crypto.createDecipheriv('aes-256-gcm', storeKey(), iv)
      decipher.setAuthTag(tag)
      const data = Buffer.concat([decipher.update(Buffer.from(raw.data, 'base64')), decipher.final()])
      cache = JSON.parse(data.toString('utf8'))
    } else if (fs.existsSync(storeFile)) {
      cache = JSON.parse(fs.readFileSync(storeFile, 'utf8'))
    } else {
      cache = { bindings: [], generated_tokens: [], revoked_tokens: [] }
    }
  } catch (e) {
    cache = { bindings: [], generated_tokens: [], revoked_tokens: [] }
  }
  if (!Array.isArray(cache.bindings)) cache.bindings = []
  if (!Array.isArray(cache.generated_tokens)) cache.generated_tokens = []
  if (!Array.isArray(cache.revoked_tokens)) cache.revoked_tokens = []
  if (!Array.isArray(cache.afdian_orders)) cache.afdian_orders = []
  // 邮箱找回/绑定已移除，历史数据里的 email 字段不再保留
  for (const b of cache.bindings) {
    if (b && typeof b === 'object' && 'email' in b) delete b.email
  }
  // 旧版 generated_tokens 没有 token_hash，启动时补齐，便于按哈希撤销/删除
  for (const t of cache.generated_tokens) {
    if (t && typeof t === 'object' && !t.token_hash && t.token && t.product) {
      t.token_hash = tokenHashFor(t.token, t.product)
    }
  }
  return cache
}

function save() {
  const data = load()
  const plain = Buffer.from(JSON.stringify(data, null, 2), 'utf8')
  if (STORE_SECRET) {
    const iv = crypto.randomBytes(12)
    const cipher = crypto.createCipheriv('aes-256-gcm', storeKey(), iv)
    const enc = Buffer.concat([cipher.update(plain), cipher.final()])
    const tag = cipher.getAuthTag()
    fs.writeFileSync(encFile, JSON.stringify({
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
      data: enc.toString('base64')
    }), 'utf8')
    if (fs.existsSync(storeFile)) fs.unlinkSync(storeFile)
  } else {
    fs.writeFileSync(storeFile, JSON.stringify(data, null, 2), 'utf8')
  }
}

export function getByTokenHash(tokenHash) {
  return load().bindings.find(b => b.token_hash === tokenHash) || null
}

export function stampDeviceModel(tokenHash, deviceModel) {
  const data = load()
  const row = data.bindings.find(b => b.token_hash === tokenHash)
  if (!row || !deviceModel) return null
  if (row.device_model) return row
  row.device_model = deviceModel
  save()
  return row
}

export function rebindByTokenHash(tokenHash, deviceCode, activationCode, deviceModel) {
  const data = load()
  const row = data.bindings.find(b => b.token_hash === tokenHash)
  if (!row) return null
  row.device_code = deviceCode
  row.activation_code = activationCode
  if (deviceModel) row.device_model = deviceModel
  row.migrated_at = Date.now()
  row.migrate_count = (row.migrate_count || 0) + 1
  save()
  return row
}

export function insert(tokenHash, deviceCode, activationCode, productCode, deviceModel) {
  const data = load()
  data.bindings.push({
    token_hash: tokenHash,
    device_code: deviceCode,
    activation_code: activationCode,
    product: productCode || 'reader',
    device_model: deviceModel || '',
    created_at: Date.now()
  })
  save()
}

function revokeHash(data, tokenHash) {
  if (!tokenHash) return
  if (!data.revoked_tokens.some(r => r.token_hash === tokenHash)) {
    data.revoked_tokens.push({ token_hash: tokenHash, revoked_at: Date.now() })
  }
}

export function isTokenRevoked(tokenHash) {
  return load().revoked_tokens.some(r => r.token_hash === tokenHash)
}

export function clearAllBindings() {
  const data = load()
  const now = Date.now()
  const beforeBindings = data.bindings.length
  const beforeTokens = data.generated_tokens.length
  for (const b of data.bindings) revokeHash(data, b.token_hash)
  for (const t of data.generated_tokens) revokeHash(data, t.token_hash || tokenHashFor(t.token, t.product))
  for (const o of data.afdian_orders) {
    if (o && o.status === 'bound') { o.status = 'revoked'; o.revoked_at = now }
  }
  data.bindings = []
  data.generated_tokens = []
  save()
  return { bindings: beforeBindings, tokens: beforeTokens }
}

export function allBindings() {
  return load().bindings.slice().sort((a, b) => b.created_at - a.created_at)
}

export function addGeneratedTokens(tokens, productCode, productName) {
  const data = load()
  const now = Date.now()
  for (const token of tokens) {
    data.generated_tokens.push({
      token,
      token_hash: tokenHashFor(token, productCode),
      product: productCode || '',
      productName: productName || productCode || '',
      created_at: now
    })
  }
  save()
  return tokens.length
}

export function allGeneratedTokens() {
  return load().generated_tokens.slice().sort((a, b) => b.created_at - a.created_at)
}

// 删除/撤销单个兑换码：历史记录移除、已绑定记录移除、加入撤销名单，以后无法再绑定
export function revokeGeneratedToken(tokenHash) {
  const data = load()
  const beforeTokens = data.generated_tokens.length
  const beforeBindings = data.bindings.length
  revokeHash(data, tokenHash)
  for (const o of data.afdian_orders) {
    if (o && o.token_hash === tokenHash && o.status === 'bound') { o.status = 'revoked'; o.revoked_at = Date.now() }
  }
  data.generated_tokens = data.generated_tokens.filter(t => t.token_hash !== tokenHash)
  data.bindings = data.bindings.filter(b => b.token_hash !== tokenHash)
  save()
  return {
    removed: beforeTokens - data.generated_tokens.length,
    bindingRemoved: beforeBindings - data.bindings.length
  }
}

// 删除单条绑定：同时撤销对应兑换码，避免“删了还能用”
export function deleteByTokenHash(tokenHash) {
  const data = load()
  const before = data.bindings.length
  revokeHash(data, tokenHash)
  for (const o of data.afdian_orders) {
    if (o && o.token_hash === tokenHash && o.status === 'bound') { o.status = 'revoked'; o.revoked_at = Date.now() }
  }
  data.bindings = data.bindings.filter(b => b.token_hash !== tokenHash)
  data.generated_tokens = data.generated_tokens.filter(t => t.token_hash !== tokenHash)
  save()
  return data.bindings.length !== before
}

export function countBindings() {
  return load().bindings.length
}

export function allRevokedTokens() {
  return load().revoked_tokens.slice().sort((a, b) => (b.revoked_at || 0) - (a.revoked_at || 0))
}

// ── 爱发电自动订单账本 ──
export function getAfdianOrder(outTradeNo) {
  return load().afdian_orders.find(o => o.out_trade_no === outTradeNo) || null
}

export function allAfdianOrders() {
  return load().afdian_orders.slice().sort((a, b) => (b.created_at || 0) - (a.created_at || 0))
}

// 同一订单只绑定一次：binding 与订单账本在同一次 save 中落盘。
export function bindAfdianOrder(record) {
  const data = load()
  const existing = data.afdian_orders.find(o => o.out_trade_no === record.out_trade_no)
  if (existing) return { created: false, order: existing }
  const now = record.created_at || Date.now()
  const row = {
    ...record,
    status: 'bound',
    created_at: now,
    verified_at: record.verified_at || now
  }
  data.bindings.push({
    token_hash: row.token_hash,
    device_code: row.device_code,
    activation_code: row.activation_code,
    product: row.product,
    device_model: '',
    created_at: now,
    source: 'afdian',
    afdian_order: row.out_trade_no
  })
  data.afdian_orders.push(row)
  save()
  return { created: true, order: row }
}

export function recordAfdianRejected(record) {
  const data = load()
  const existing = data.afdian_orders.find(o => o.out_trade_no === record.out_trade_no)
  if (existing) return existing
  const now = record.created_at || Date.now()
  const row = { ...record, status: 'rejected', created_at: now }
  data.afdian_orders.push(row)
  save()
  return row
}

export function removeRejectedAfdianOrder(outTradeNo) {
  const data = load()
  const index = data.afdian_orders.findIndex(o => o.out_trade_no === outTradeNo && o.status === 'rejected')
  if (index < 0) return false
  data.afdian_orders.splice(index, 1)
  save()
  return true
}

export function updateAfdianDelivery(outTradeNo, patch) {
  const data = load()
  const row = data.afdian_orders.find(o => o.out_trade_no === outTradeNo)
  if (!row) return null
  const allowed = ['delivery_status', 'delivery_error', 'delivery_attempts', 'delivered_at']
  for (const key of allowed) {
    if (Object.prototype.hasOwnProperty.call(patch, key)) row[key] = patch[key]
  }
  save()
  return row
}
