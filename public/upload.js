(function () {
  var HISTORY_KEY = 'ring_upload_history_v1'
  var HISTORY_MAX = 30
  var form = document.getElementById('uploadForm')
  var fileInput = document.getElementById('fileInput')
  var dropZone = document.getElementById('dropZone')
  var dropTitle = document.getElementById('dropTitle')
  var fileName = document.getElementById('fileName')
  var button = document.getElementById('uploadBtn')
  var message = document.getElementById('message')
  var result = document.getElementById('result')
  var linkOut = document.getElementById('linkOut')
  var copyBtn = document.getElementById('copyBtn')
  var historySection = document.getElementById('historySection')
  var historyList = document.getElementById('historyList')
  var clearHistoryBtn = document.getElementById('clearHistory')
  var busy = false

  function showMessage(text, kind) {
    message.textContent = text
    message.className = 'message' + (kind === 'ok' ? ' ok' : '')
    message.hidden = false
  }

  function setBusy(value) {
    busy = value
    button.disabled = value
    button.textContent = value ? '正在上传…' : '上传并生成直链'
  }

  function fullUrl(relativeUrl) {
    if (!relativeUrl) return ''
    if (/^https?:\/\//i.test(relativeUrl)) return relativeUrl
    return window.location.origin + relativeUrl
  }

  function copyText(text, onDone) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(onDone).catch(fallback)
    } else {
      fallback()
    }
    function fallback() {
      try {
        var area = document.createElement('textarea')
        area.value = text
        area.setAttribute('readonly', '')
        area.style.position = 'fixed'
        area.style.opacity = '0'
        document.body.appendChild(area)
        area.select()
        document.execCommand('copy')
        document.body.removeChild(area)
        onDone()
      } catch (e) {
        showMessage('复制失败，请长按链接手动复制。', 'ok')
      }
    }
  }

  function loadHistory() {
    var list = []
    try {
      var raw = localStorage.getItem(HISTORY_KEY)
      var parsed = raw ? JSON.parse(raw) : []
      if (Array.isArray(parsed)) list = parsed
    } catch (e) { list = [] }
    var now = Date.now()
    var active = []
    var seen = {}
    for (var i = 0; i < list.length; i++) {
      var item = list[i]
      if (!item || typeof item.url !== 'string' || typeof item.uploadedAt !== 'number') continue
      if (item.expiresAt && item.expiresAt <= now) continue
      if (seen[item.url]) continue
      seen[item.url] = true
      active.push(item)
      if (active.length >= HISTORY_MAX) break
    }
    if (active.length !== list.length) saveHistory(active)
    return active
  }

  function saveHistory(list) {
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(list.slice(0, HISTORY_MAX))) } catch (e) {}
  }

  function addHistory(entry) {
    var list = loadHistory()
    var next = [entry]
    for (var i = 0; i < list.length; i++) {
      if (list[i].url !== entry.url) next.push(list[i])
    }
    saveHistory(next)
    renderHistory()
  }

  function remainingText(expiresAt) {
    if (!expiresAt) return '不会自动过期'
    var ms = expiresAt - Date.now()
    if (ms <= 0) return '已过期'
    var totalMin = Math.ceil(ms / 60000)
    var hours = Math.floor(totalMin / 60)
    var mins = totalMin % 60
    if (hours > 0) return '剩余 ' + hours + ' 小时 ' + mins + ' 分钟'
    return '剩余 ' + mins + ' 分钟'
  }

  function formatTime(ts) {
    try {
      var d = new Date(ts)
      var p = function (n) { return String(n).padStart(2, '0') }
      return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
    } catch (e) { return '' }
  }

  function renderHistory() {
    var list = loadHistory()
    historyList.textContent = ''
    if (!list.length) {
      historySection.hidden = true
      return
    }
    historySection.hidden = false
    list.forEach(function (item) {
      var li = document.createElement('li')
      li.className = 'history-item'
      var a = document.createElement('a')
      a.href = fullUrl(item.url)
      a.target = '_blank'
      a.rel = 'noopener'
      a.textContent = fullUrl(item.url)
      var meta = document.createElement('div')
      meta.className = 'history-meta'
      var size = item.bytes ? Math.max(1, Math.round(item.bytes / 1024)) + ' KB · ' : ''
      var expiry = item.expiresAt ? '到期 ' + formatTime(item.expiresAt) + '（' + remainingText(item.expiresAt) + '）' : '不会自动过期'
      meta.textContent = size + '上传于 ' + formatTime(item.uploadedAt) + ' · ' + expiry
      var actions = document.createElement('div')
      actions.className = 'history-actions'
      var copy = document.createElement('button')
      copy.type = 'button'
      copy.className = 'mini-btn'
      copy.textContent = '复制直链'
      copy.addEventListener('click', function () {
        copyText(fullUrl(item.url), function () {
          copy.textContent = '已复制 ✓'
          setTimeout(function () { copy.textContent = '复制直链' }, 1500)
        })
      })
      var remove = document.createElement('button')
      remove.type = 'button'
      remove.className = 'mini-btn'
      remove.textContent = '移除记录'
      remove.addEventListener('click', function () {
        var latest = loadHistory().filter(function (x) { return x.url !== item.url })
        saveHistory(latest)
        renderHistory()
      })
      actions.appendChild(copy)
      actions.appendChild(remove)
      li.appendChild(a)
      li.appendChild(meta)
      li.appendChild(actions)
      historyList.appendChild(li)
    })
  }

  function showSelectedFile() {
    var file = fileInput.files && fileInput.files[0]
    if (!file) {
      dropZone.classList.remove('has-file')
      dropTitle.textContent = '点击选择 TXT 文件'
      fileName.textContent = '也可以把 TXT 拖到这里 · 最大 20 MiB'
      return
    }
    dropZone.classList.add('has-file')
    dropTitle.textContent = '已选择文件，点击可更换'
    var kb = Math.max(1, Math.round(file.size / 1024))
    fileName.textContent = file.name + ' · ' + kb + ' KB'
  }

  fileInput.addEventListener('change', showSelectedFile)
  ;['dragenter', 'dragover'].forEach(function (evt) {
    dropZone.addEventListener(evt, function (e) {
      e.preventDefault()
      dropZone.classList.add('dragover')
    })
  })
  ;['dragleave', 'drop'].forEach(function (evt) {
    dropZone.addEventListener(evt, function (e) {
      e.preventDefault()
      dropZone.classList.remove('dragover')
    })
  })
  dropZone.addEventListener('drop', function (e) {
    var files = e.dataTransfer && e.dataTransfer.files
    if (files && files[0]) {
      fileInput.files = files
      showSelectedFile()
    }
  })

  form.addEventListener('submit', function (event) {
    event.preventDefault()
    if (busy) return
    var file = fileInput.files && fileInput.files[0]
    result.hidden = true
    if (!file) {
      showMessage('请先选择要上传的 TXT 文件。')
      return
    }
    if (!/\.txt$/i.test(file.name)) {
      showMessage('只支持上传 .txt 文件。')
      return
    }
    if (file.size === 0) {
      showMessage('文件是空的，请选择有内容的 TXT 文件。')
      return
    }
    if (file.size > 20 * 1024 * 1024) {
      showMessage('文件超过 20 MiB，无法上传。')
      return
    }
    setBusy(true)
    message.hidden = true
    file.arrayBuffer().then(function (buffer) {
      try {
        new TextDecoder('utf-8', { fatal: true }).decode(buffer)
      } catch (e) {
        throw new Error('文件不是有效的 UTF-8 编码 TXT。')
      }
      return fetch('/api/files/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: buffer
      })
    }).then(function (res) {
      return res.json().catch(function () { return { ok: false } }).then(function (data) {
        if (!res.ok || !data.ok) {
          if (res.status === 413) throw new Error('文件超过 20 MiB，无法上传。')
          if (res.status === 429) throw new Error('上传次数太频繁，请稍再试。')
          if (res.status === 507) throw new Error('服务器文件存储空间已满，请稍后再试。')
          throw new Error('上传失败，请稍后重试。')
        }
        var url = fullUrl(data.url)
        linkOut.textContent = url
        linkOut.href = url
        result.hidden = false
        showMessage('上传成功，直链已生成。', 'ok')
        var now = Date.now()
        var expiresAt = data.retentionHours > 0 ? now + data.retentionHours * 60 * 60 * 1000 : null
        addHistory({
          url: data.url,
          fileName: data.fileName || '',
          bytes: data.bytes || 0,
          uploadedAt: now,
          expiresAt: expiresAt
        })
      })
    }).catch(function (err) {
      showMessage(err && err.message ? err.message : '网络异常，请检查网络后重试。')
    }).then(function () { setBusy(false) })
  })

  copyBtn.addEventListener('click', function () {
    var url = linkOut.textContent
    if (!url) return
    copyText(url, function () {
      copyBtn.textContent = '已复制 ✓'
      setTimeout(function () { copyBtn.textContent = '复制直链' }, 1800)
    })
  })

  clearHistoryBtn.addEventListener('click', function () {
    saveHistory([])
    renderHistory()
  })

  renderHistory()
  setInterval(function () {
    if (!historySection.hidden || localStorage.getItem(HISTORY_KEY)) renderHistory()
  }, 30000)
})()
