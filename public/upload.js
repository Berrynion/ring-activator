(function () {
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
          throw new Error('上传失败，请稍后重试。')
        }
        var fullUrl = window.location.origin + data.url
        linkOut.textContent = fullUrl
        linkOut.href = fullUrl
        result.hidden = false
        showMessage('上传成功，直链已生成。', 'ok')
      })
    }).catch(function (err) {
      showMessage(err && err.message ? err.message : '网络异常，请检查网络后重试。')
    }).then(function () { setBusy(false) })
  })

  copyBtn.addEventListener('click', function () {
    var url = linkOut.textContent
    if (!url) return
    function done() {
      copyBtn.textContent = '已复制 ✓'
      setTimeout(function () { copyBtn.textContent = '复制直链' }, 1800)
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).then(done).catch(fallback)
    } else {
      fallback()
    }
    function fallback() {
      try {
        var area = document.createElement('textarea')
        area.value = url
        area.setAttribute('readonly', '')
        area.style.position = 'fixed'
        area.style.opacity = '0'
        document.body.appendChild(area)
        area.select()
        document.execCommand('copy')
        document.body.removeChild(area)
        done()
      } catch (e) {
        showMessage('复制失败，请长按直链手动复制。', 'ok')
      }
    }
  })
})()
