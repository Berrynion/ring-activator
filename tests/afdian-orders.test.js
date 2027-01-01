import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseAfdianConfig } from '../afdian-link.js'
import { matchAfdianProduct, validateAfdianOrder, validateAfdianOrderForManualBind, parseOurCustomOrderId, buildDeliveryMessage } from '../afdian-orders.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.join(__dirname, '..')
const cfg = parseAfdianConfig(JSON.parse(fs.readFileSync(path.join(rootDir, 'afdian-products.json'), 'utf8')))
const PLAN_ID = '9aaffb3a98bc11f1966a5254001e7c00'
const SKU_ID = '9ab8cb6698bc11f1b0615254001e7c00'
const ORDER_NO = '202612250000000000000000001'
const BUYER_ID = 'adf397fe8374811eaacee52540025c377'

function makeOrder(overrides = {}) {
  return {
    out_trade_no: ORDER_NO,
    user_id: BUYER_ID,
    plan_id: PLAN_ID,
    month: 1,
    total_amount: '6.88',
    show_amount: '6.88',
    status: 2,
    remark: '0001234567',
    redeem_id: '',
    product_type: 1,
    discount: '0.00',
    sku_detail: [{ sku_id: SKU_ID, count: 1, name: 'Ring Reader 高级版' }],
    custom_order_id: 'r-reader-0001234567-deadbeef',
    ...overrides
  }
}

test('valid paid order binds the remark device code (leading zeros kept)', () => {
  const order = makeOrder()
  const match = matchAfdianProduct(order, cfg.products)
  assert.equal(match.code, 'reader')
  const check = validateAfdianOrder(order, match.entry, match.code)
  assert.deepEqual(check, { ok: true, productCode: 'reader', deviceCode: '0001234567', outTradeNo: ORDER_NO, buyerUserId: BUYER_ID })
})

test('coupon-discounted order with matching original price is accepted', () => {
  const order = makeOrder({ total_amount: '4.44', show_amount: '6.88' })
  assert.equal(validateAfdianOrder(order, cfg.products.reader, 'reader').ok, true)
})

test('unpaid, wrong plan, wrong sku, wrong amount and bad remark are rejected', () => {
  const cases = [
    [{ status: 1 }, 'not_paid'],
    [{ plan_id: 'ffffffffffffffffffffffffffffffff' }, 'plan_mismatch'],
    [{ product_type: 0 }, 'product_type_mismatch'],
    [{ sku_detail: [{ sku_id: 'ffffffffffffffffffffffffffffffff', count: 1 }] }, 'sku_mismatch'],
    [{ sku_detail: [{ sku_id: SKU_ID, count: 2 }] }, 'sku_quantity_unsupported'],
    [{ sku_detail: [] }, 'sku_quantity_unsupported'],
    [{ total_amount: '9.00', show_amount: '9.00' }, 'amount_mismatch'],
    [{ total_amount: '8.88', show_amount: '8.88' }, 'amount_mismatch'],
    [{ show_amount: '6.87' }, 'amount_mismatch'],
    [{ remark: 'abc' }, 'invalid_remark'],
    [{ remark: '0123456789 备注' }, 'invalid_remark'],
    [{ remark: '' }, 'invalid_remark'],
    [{ total_amount: '6.88.8' }, 'invalid_amount'],
    [{ custom_order_id: 'r-reader-9999999999-deadbeef' }, 'custom_order_id_mismatch'],
    [{ custom_order_id: 'r-notes-0001234567-deadbeef' }, 'custom_order_id_mismatch'],
    [{ out_trade_no: 'not-a-number' }, 'invalid_trade_no'],
    [{ user_id: '' }, 'missing_buyer'],
    [{ user_id: 'a' }, 'missing_buyer']
  ]
  for (const [overrides, reason] of cases) {
    const check = validateAfdianOrder(makeOrder(overrides), cfg.products.reader, 'reader')
    assert.equal(check.ok, false, JSON.stringify(overrides))
    assert.equal(check.reason, reason, JSON.stringify(overrides))
  }
})

test('an unrelated order is ignored and a foreign custom_order_id is tolerated', () => {
  assert.equal(matchAfdianProduct(makeOrder({ plan_id: 'ffffffffffffffffffffffffffffffff' }), cfg.products), null)
  assert.equal(matchAfdianProduct(makeOrder({ product_type: 0 }), cfg.products), null)
  assert.equal(matchAfdianProduct(makeOrder({ sku_detail: [{ sku_id: 'ffffffffffffffffffffffffffffffff', count: 1 }] }), cfg.products), null)
  const check = validateAfdianOrder(makeOrder({ custom_order_id: 'other-system-id' }), cfg.products.reader, 'reader')
  assert.equal(check.ok, true)
  assert.deepEqual(parseOurCustomOrderId('r-reader-0001234567-deadbeef'), { product: 'reader', deviceCode: '0001234567', nonce: 'deadbeef' })
  assert.equal(parseOurCustomOrderId('other-system-id'), null)
})

test('manual bind validation accepts a paid order without a valid remark, auto flow still rejects it', () => {
  const emptyRemark = makeOrder({ remark: '', custom_order_id: '' })
  const manual = validateAfdianOrderForManualBind(emptyRemark, cfg.products.reader, 'reader')
  assert.equal(manual.ok, true)
  assert.equal(manual.remarkDeviceCode, null)
  assert.equal(validateAfdianOrder(emptyRemark, cfg.products.reader, 'reader').reason, 'invalid_remark')
  assert.equal(validateAfdianOrderForManualBind(makeOrder({ status: 1 }), cfg.products.reader, 'reader').reason, 'not_paid')
  assert.equal(validateAfdianOrderForManualBind(makeOrder({ plan_id: 'ffffffffffffffffffffffffffffffff' }), cfg.products.reader, 'reader').reason, 'plan_mismatch')
})

test('zero-yuan coupon/redeem-code order is accepted when status=2 and plan/sku/price match', () => {
  const order = makeOrder({ total_amount: '0.00', show_amount: '6.88' })
  assert.equal(validateAfdianOrder(order, cfg.products.reader, 'reader').ok, true)
  const manual = validateAfdianOrderForManualBind(makeOrder({ total_amount: '0.00', show_amount: '6.88', remark: '', custom_order_id: '' }), cfg.products.reader, 'reader')
  assert.equal(manual.ok, true)
})

test('delivery message contains activation code, device code, product and order number', () => {
  const text = buildDeliveryMessage({
    productName: 'Ring Reader',
    activationCode: '123456789012',
    deviceCode: '0001234567',
    outTradeNo: ORDER_NO,
    claimUrl: 'https://ring.berrynion.online/claim'
  })
  assert.match(text, /Ring Reader/)
  assert.match(text, /123456789012/)
  assert.match(text, /0001234567/)
  assert.match(text, new RegExp(ORDER_NO))
  assert.match(text, /https:\/\/ring\.berrynion\.online\/claim/)
  assert.match(text, /Thank you for purchasing Ring Reader/)
  assert.match(text, /Your 12-digit activation code: 123456789012/)
  assert.match(text, /Device code: 0001234567/)
  assert.match(text, /Afdian order number: /)

  const noLink = buildDeliveryMessage({
    productName: 'Ring Reader',
    activationCode: '123456789012',
    deviceCode: '0001234567',
    outTradeNo: ORDER_NO,
    claimUrl: ''
  })
  assert.ok(noLink.includes('123456789012'))
  assert.equal(noLink.includes('领取页'), false)
  assert.equal(noLink.includes('view it at'), false)
})
