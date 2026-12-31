// 爱发电开放 API 客户端：签名规则见 https://guide.afdian.com/creator/developer.md
// sign = md5(token + "params" + params + "ts" + ts + "user_id" + user_id)
import crypto from 'crypto'

export const DEFAULT_AFDIAN_API_BASE = 'https://afdian.com/api/open'
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'

export function signAfdianParams({ token, userId, params, ts }) {
  const paramsStr = typeof params === 'string' ? params : JSON.stringify(params)
  return crypto
    .createHash('md5')
    .update(String(token) + 'params' + paramsStr + 'ts' + ts + 'user_id' + userId)
    .digest('hex')
}

export function makeAfdianRequest({ token, userId, params, ts = Math.floor(Date.now() / 1000) }) {
  const paramsStr = typeof params === 'string' ? params : JSON.stringify(params)
  return {
    user_id: String(userId),
    params: paramsStr,
    ts,
    sign: signAfdianParams({ token, userId: String(userId), params: paramsStr, ts })
  }
}

export async function afdianPost({ baseUrl, path, token, userId, params, fetchImpl = fetch, timeoutMs = 10000 }) {
  if (!userId || !token) throw new Error('Afdian API credentials are not configured')
  const body = makeAfdianRequest({ token, userId, params })
  const url = String(baseUrl || DEFAULT_AFDIAN_API_BASE).replace(/\/+$/, '') + path
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Accept': 'application/json',
      'User-Agent': BROWSER_UA
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs)
  })
  let data = null
  try { data = await res.json() } catch (e) {}
  if (!res.ok) throw new Error('Afdian API HTTP ' + res.status)
  if (!data || Number(data.ec) !== 200) {
    const err = new Error('Afdian API error: ' + ((data && data.ec) || 'bad response') + ' ' + ((data && data.em) || ''))
    err.afdianEc = data ? data.ec : undefined
    err.afdianEm = data ? data.em : ''
    throw err
  }
  return data.data || {}
}

export async function afdianQueryOrders({ baseUrl, token, userId, params, fetchImpl, timeoutMs }) {
  return afdianPost({
    baseUrl,
    path: '/query-order',
    token,
    userId,
    params,
    fetchImpl,
    timeoutMs
  })
}

// 通过爱发电开放接口发送私信（recipient = 订单里的买家 user_id）。
export async function afdianSendMessage({ baseUrl, token, userId, recipient, content, fetchImpl, timeoutMs }) {
  if (!recipient || typeof recipient !== 'string') throw new Error('missing message recipient')
  if (!content || typeof content !== 'string') throw new Error('missing message content')
  return afdianPost({
    baseUrl,
    path: '/send-msg',
    token,
    userId,
    params: { recipient, content },
    fetchImpl,
    timeoutMs
  })
}
