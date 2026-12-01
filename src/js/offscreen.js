'use strict'

/**
 * Offscreen document message handler.
 * Only chrome.runtime is available here. Everything else is plain DOM.
 * Requests carry to:'offscreen' so other extension contexts ignore them.
 */

chrome.runtime.onMessage.addListener(function (m, sender, sendResponse) {
    if (!m || m.to !== 'offscreen') return

    if (m.action === 'offscreen.crop') {
        cropImage(m).then(dataUrl => sendResponse({ok: true, dataUrl: dataUrl}))
            .catch(e => sendResponse({ok: false, error: String(e)}))
        return true
    }
    if (m.action === 'offscreen.copy') {
        copyText(m.text).then(() => sendResponse({ok: true}))
            .catch(e => sendResponse({ok: false, error: String(e)}))
        return true
    }
    if (m.action === 'offscreen.iframe') {
        openFrame(m.id, m.url)
        sendResponse({ok: true})
        return
    }
    if (m.action === 'offscreen.removeIframe') {
        removeFrame(m.id)
        sendResponse({ok: true})
        return
    }
    if (m.action === 'offscreen.dictionary') {
        dmxDictionaryQuery(m.text, m.list, m.setting)
            .then(sendResponse)
            .catch(e => sendResponse({items: [], error: String(e)}))
        return true
    }
})

function cropImage(m) {
    return new Promise((resolve, reject) => {
        let im = new Image()
        im.onload = function () {
            let ca = document.createElement('canvas')
            ca.width = m.width
            ca.height = m.height
            let ca2d = ca.getContext('2d')
            let t = im.height / m.innerHeight
            ca2d.drawImage(im, m.startX * t, m.startY * t, m.width * t, m.height * t, 0, 0, m.width, m.height)
            resolve(ca.toDataURL('image/jpeg'))
        }
        im.onerror = function () {
            reject('capture image load error')
        }
        im.src = m.dataUrl
    })
}

function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
        return navigator.clipboard.writeText(text).catch(() => copyTextFallback(text))
    }
    return copyTextFallback(text)
}

function copyTextFallback(text) {
    return new Promise((resolve, reject) => {
        let t = document.createElement('textarea')
        t.value = text
        t.style.position = 'fixed'
        t.style.top = '-200%'
        document.body.appendChild(t)
        t.select()
        let ok = document.execCommand('copy')
        document.body.removeChild(t)
        ok ? resolve() : reject('copy failed')
    })
}

function openFrame(id, url) {
    let frameId = '_iframe_' + (id || 'one')
    let el = document.getElementById(frameId)
    if (!el) {
        el = document.createElement('iframe')
        el.id = frameId
        document.body.appendChild(el)
    }
    el.src = url
}

function removeFrame(id) {
    let el = document.getElementById('_iframe_' + (id || 'one'))
    el && el.remove()
}
