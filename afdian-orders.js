// 爱发电订单校验：纯函数，便于离线测试。
import { normalizeDeviceCode, parsePriceToCents } from './afdian-link.js'

const HEX32 = /^[a-f0-9]{32}$/i
const TRADE_NO = /^\d{15,40}$/

export function parseOurCustomOrderId(value) {
  const m = /^r-([a-z0-9][a-z0-9_-]{0,15})-(\d{10})-([a-f0-9]{8})$/.exec(String(value || ''))
  if (!m) return null
  return { product: m[1], deviceCode: m[2], nonce: m[3] }
}

export function matchAfdianProduct(order, products) {
  if (!order || typeof order !== 'object' || !products) return null
  const planId = String(order.plan_id || '').toLowerCase()
  if (!HEX32.test(planId)) return null
  const productType = Number(order.product_type)
  for (const [code, entry] of Object.entries(products)) {
    if (!entry || entry.planId !== planId || entry.productType !== productType) continue
    if (productType === 1) {
      const skus = Array.isArray(order.sku_detail) ? order.sku_detail : []
      const matched = skus.some(s => s && String(s.sku_id || '').toLowerCase() === entry.skuId)
      if (!matched) continue
    }
    return { code, entry }
  }
  return null
}

function validatePaidOrder(order, entry, productCode) {
  if (!order || typeof order !== 'object') return { ok: false, reason: 'invalid_order' }
  if (!entry) return { ok: false, reason: 'missing_config' }
  const outTradeNo = String(order.out_trade_no || '')
  if (!TRADE_NO.test(outTradeNo)) return { ok: false, reason: 'invalid_trade_no' }
  if (Number(order.status) !== 2) return { ok: false, reason: 'not_paid' }
  if (Number(order.product_type) !== entry.productType) return { ok: false, reason: 'product_type_mismatch' }
  if (String(order.plan_id || '').toLowerCase() !== entry.planId) return { ok: false, reason: 'plan_mismatch' }
  if (entry.productType === 1) {
    const skus = Array.isArray(order.sku_detail) ? order.sku_detail : []
    if (skus.length !== 1) return { ok: false, reason: 'sku_quantity_unsupported' }
    const sku = skus[0] || {}
    if (String(sku.sku_id || '').toLowerCase() !== entry.skuId) return { ok: false, reason: 'sku_mismatch' }
    if (Number(sku.count) !== 1) return { ok: false, reason: 'sku_quantity_unsupported' }
  }
  const totalCents = parsePriceToCents(order.total_amount)
  const showCents = parsePriceToCents(order.show_amount)
  if (totalCents === null || showCents === null) return { ok: false, reason: 'invalid_amount' }
  if (totalCents <= 0) return { ok: false, reason: 'amount_not_paid' }
  if (totalCents > showCents) return { ok: false, reason: 'amount_mismatch' }
  if (entry.priceCents != null && showCents !== entry.priceCents) return { ok: false, reason: 'amount_mismatch' }

  const buyerUserId = String(order.user_id || '').trim()
  if (!/^[A-Za-z0-9_-]{4,128}$/.test(buyerUserId)) return { ok: false, reason: 'missing_buyer' }

  return {
    ok: true,
    productCode,
    outTradeNo,
    buyerUserId,
    remarkDeviceCode: normalizeDeviceCode(order.remark)
  }
}

// 全自动流程：必须从订单 remark 里解析出 10 位设备码，并校验 custom_order_id 一致性。
export function validateAfdianOrder(order, entry, productCode) {
  const base = validatePaidOrder(order, entry, productCode)
  if (!base.ok) return base
  const deviceCode = base.remarkDeviceCode
  if (!deviceCode) return { ok: false, reason: 'invalid_remark' }
  const custom = parseOurCustomOrderId(order.custom_order_id)
  if (custom && (custom.product !== productCode || custom.deviceCode !== deviceCode)) {
    return { ok: false, reason: 'custom_order_id_mismatch' }
  }
  return { ok: true, productCode, deviceCode, outTradeNo: base.outTradeNo, buyerUserId: base.buyerUserId }
}

// 手动核验绑定：只核验这是本产品的已付款订单；设备码由买家在领取页输入，
// 不要求订单留言里一定有设备码（忘记填 / 无法填备注时仍可绑定）。
export function validateAfdianOrderForManualBind(order, entry, productCode) {
  return validatePaidOrder(order, entry, productCode)
}

export function buildDeliveryMessage({ productName, activationCode, deviceCode, outTradeNo, claimUrl }) {
  const lines = [
    `感谢购买 ${productName}！`,
    `你的 12 位激活码：${activationCode}`,
    `设备码：${deviceCode}`,
    '请打开手表解锁页，输入这 12 位激活码完成离线激活。'
  ]
  if (claimUrl) lines.push(`也可在领取页查看：${claimUrl}`)
  lines.push(`爱发电订单号：${outTradeNo}`)
  lines.push('')
  lines.push(`Thank you for purchasing ${productName}!`)
  lines.push(`Your 12-digit activation code: ${activationCode}`)
  lines.push(`Device code: ${deviceCode}`)
  lines.push('Open the watch unlock page and enter this 12-digit code to activate offline.')
  if (claimUrl) lines.push(`You can also view it at: ${claimUrl}`)
  lines.push(`Afdian order number: ${outTradeNo}`)
  return lines.join('\n')
}
