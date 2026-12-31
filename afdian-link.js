// 爱发电购买链接构造：纯函数，便于离线单测。
// 只处理公开的方案/型号 ID 与 URL 拼接；不包含任何密钥。
import crypto from 'crypto'

const HEX32 = /^[a-f0-9]{32}$/i
const PRODUCT_CODE = /^[a-z0-9][a-z0-9_-]{0,15}$/i

export function parsePriceToCents(value) {
  const s = String(value == null ? '' : value).trim()
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null
  const [whole, frac = ''] = s.split('.')
  return Number(whole) * 100 + Number((frac + '00').slice(0, 2))
}

export function normalizeDeviceCode(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return null
  const s = String(value).trim()
  return /^\d{10}$/.test(s) ? s : null
}

export function parseAfdianConfig(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('config must be a JSON object')
  }
  const site = String(raw.site || 'https://afdian.com').replace(/\/+$/, '')
  const siteUrl = new URL(site)
  if (siteUrl.protocol !== 'https:' && siteUrl.protocol !== 'http:') {
    throw new Error('site must be an http(s) URL')
  }
  if (!raw.products || typeof raw.products !== 'object' || Array.isArray(raw.products)) {
    throw new Error('products must be an object')
  }
  const userId = String(raw.userId || '').trim()
  if (userId && !HEX32.test(userId)) throw new Error('invalid Afdian userId')
  const products = {}
  for (const [code, entry] of Object.entries(raw.products)) {
    if (!PRODUCT_CODE.test(code)) throw new Error('invalid product code: ' + code)
    if (!entry || typeof entry !== 'object') throw new Error('invalid config for product: ' + code)
    const planId = String(entry.planId || '')
    const skuId = String(entry.skuId || '')
    const productType = Number(entry.productType)
    if (!HEX32.test(planId)) throw new Error('invalid planId for product: ' + code)
    if (productType !== 0 && productType !== 1) throw new Error('invalid productType for product: ' + code)
    if (productType === 1 && !HEX32.test(skuId)) throw new Error('invalid skuId for product: ' + code)
    let price = ''
    let priceCents = null
    if (entry.price != null && entry.price !== '') {
      priceCents = parsePriceToCents(entry.price)
      if (priceCents === null || priceCents <= 0) throw new Error('invalid price for product: ' + code)
      price = String(entry.price).trim()
    }
    products[code] = {
      planId: planId.toLowerCase(),
      skuId: productType === 1 ? skuId.toLowerCase() : '',
      productType,
      price,
      priceCents,
      label: String(entry.label || ''),
      itemUrl: String(entry.itemUrl || '')
    }
  }
  return { site: siteUrl.origin, userId: userId.toLowerCase(), products }
}

// 自定义订单号：r-<产品>-<10位设备码>-<8位随机hex>
// 每次生成新链接都不同，避免同一设备重复下单时自定义订单号冲突。
export function makeCustomOrderId(productCode, deviceCode, randomHex = crypto.randomBytes(4).toString('hex')) {
  if (!PRODUCT_CODE.test(String(productCode || ''))) throw new Error('invalid product code')
  const dc = normalizeDeviceCode(deviceCode)
  if (!dc) throw new Error('invalid device code')
  if (!/^[a-f0-9]{8}$/.test(randomHex)) throw new Error('invalid random hex')
  return `r-${productCode}-${dc}-${randomHex}`
}

export function buildAfdianOrderUrl(entry, { site, deviceCode, customOrderId }) {
  if (!entry || typeof entry !== 'object') throw new Error('missing Afdian product config')
  const dc = normalizeDeviceCode(deviceCode)
  if (!dc) throw new Error('invalid device code')
  if (!customOrderId || typeof customOrderId !== 'string') throw new Error('invalid custom order id')
  if (!HEX32.test(String(entry.planId || ''))) throw new Error('invalid planId')
  const productType = Number(entry.productType)
  if (productType !== 0 && productType !== 1) throw new Error('invalid productType')

  const url = new URL('/order/create', site || 'https://afdian.com')
  url.searchParams.set('product_type', String(productType))
  url.searchParams.set('plan_id', String(entry.planId).toLowerCase())
  if (productType === 1) {
    if (!HEX32.test(String(entry.skuId || ''))) throw new Error('invalid skuId')
    url.searchParams.set('sku', JSON.stringify([{ sku_id: String(entry.skuId).toLowerCase(), count: 1 }]))
  }
  // 下单页会自动把 remark 填进留言；custom_order_id 供后续关联本站订单。
  url.searchParams.set('remark', dc)
  url.searchParams.set('custom_order_id', customOrderId)
  return url.toString()
}
