(function () {
  var form = document.getElementById('claimForm')
  var orderInput = document.getElementById('outTradeNo')
  var deviceInput = document.getElementById('deviceCode')
  var button = document.getElementById('claimBtn')
  var message = document.getElementById('message')
  var result = document.getElementById('result')
  var resultCode = document.getElementById('resultCode')
  var resultDevice = document.getElementById('resultDevice')
  var resultProduct = document.getElementById('resultProduct')
  var resultProduct2 = document.getElementById('resultProduct2')
  var copyBtn = document.getElementById('copyBtn')
  var rawCode = ''
  var busy = false

  function showMessage(text, kind) {
    message.textContent = text
    message.className = 'message' + (kind === 'ok' ? ' ok' : '')
    message.hidden = false
  }

  function hideMessage() {
    message.hidden = true
    message.textContent = ''
  }

  function formatCode(code) {
    return String(code || '').replace(/(\d{4})(?=\d)/g, '$1 ')
  }

  function setBusy(value) {
    busy = value
    button.disabled = value
    button.textContent = value ? '正在查询…' : '查询我的激活码'
  }

  function showResult(data) {
    rawCode = String(data.activationCode || '')
    resultCode.textContent = formatCode(rawCode)
    resultDevice.textContent = data.deviceCode || deviceInput.value.trim()
    resultProduct.textContent = data.productName || data.product || ''
    resultProduct2.textContent = data.productName || data.product || '---'
    result.hidden = false
    showMessage('已找到这笔订单：激活码已生成并绑定到当前设备码。', 'ok')
    try { result.scrollIntoView({ behavior: 'smooth', block: 'nearest' }) } catch (e) {}
  }

  function failureText(status) {
    if (status === 404) {
      return '未找到或无法核验这笔订单。请检查爱发电订单号与 10 位设备码是否正确、订单是否已付款并属于本商品；如果订单已经绑定其他设备码也无法领取。刚付款时可以稍等几秒后再试。'
    }
    if (status === 429) return '查询次数过多，请稍等一分钟后再试。'
    if (status === 400) return '订单号或设备码格式不正确，请核对后重试。'
    return '查询失败，请稍后重试；若已付款仍未查到，请联系管理员。'
  }

  form.addEventListener('submit', function (event) {
    event.preventDefault()
    if (busy) return
    var outTradeNo = orderInput.value.replace(/\s+/g, '')
    var deviceCode = deviceInput.value.replace(/\s+/g, '')
    result.hidden = true
    if (!/^\d{15,40}$/.test(outTradeNo)) {
      showMessage('请输入正确的爱发电订单号（纯数字，在订单详情中查看）。')
      orderInput.focus()
      return
    }
    if (!/^\d{10}$/.test(deviceCode)) {
      showMessage('设备码应为 10 位数字，请核对手表解锁页显示的内容。')
      deviceInput.focus()
      return
    }
    hideMessage()
    setBusy(true)
    fetch('/api/afdian/claim?outTradeNo=' + encodeURIComponent(outTradeNo) + '&deviceCode=' + encodeURIComponent(deviceCode))
      .then(function (res) {
        return res.json().catch(function () { return {} }).then(function (data) {
          return { res: res, data: data }
        })
      })
      .then(function (r) {
        if (!r.res.ok || !r.data.ok) {
          showMessage(failureText(r.res.status))
          return
        }
        showResult(r.data)
      })
      .catch(function () {
        showMessage('网络异常，请检查网络后重试。')
      })
      .then(function () { setBusy(false) })
  })

  copyBtn.addEventListener('click', function () {
    if (!rawCode) return
    function done() {
      copyBtn.textContent = '已复制 ✓'
      setTimeout(function () { copyBtn.textContent = '复制 12 位激活码' }, 1800)
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(rawCode).then(done).catch(fallbackCopy)
    } else {
      fallbackCopy()
    }
    function fallbackCopy() {
      try {
        var area = document.createElement('textarea')
        area.value = rawCode
        area.setAttribute('readonly', '')
        area.style.position = 'fixed'
        area.style.opacity = '0'
        document.body.appendChild(area)
        area.select()
        document.execCommand('copy')
        document.body.removeChild(area)
        done()
      } catch (e) {
        showMessage('复制失败，请长按激活码手动复制。', 'ok')
      }
    }
  })
})()
