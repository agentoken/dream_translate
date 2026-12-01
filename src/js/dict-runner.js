'use strict'

/**
 * Dictionary runner for the offscreen document.
 * All dictionary SDKs parse HTML with querySelector/innerHTML, which the
 * service worker cannot do. They run here, in a real (hidden) document,
 * and only plain data is sent back to the service worker.
 */

var setting = {}
var conf = {}
var sdk = {}

function invertObject(obj) {
    let r = {}
    for (const [key, value] of Object.entries(obj)) r[value] = key
    return r
}

function cleanAttr(el, attrs) {
    el.querySelectorAll('*').forEach(e => {
        for (let i = e.attributes.length - 1; i >= 0; i--) {
            let v = e.attributes[i]
            if (typeof attrs === 'object') {
                if (!attrs.includes(v.name)) e.removeAttribute(v.name)
            } else {
                e.removeAttribute(v.name)
            }
        }
    })
}

function sdkInit(name) {
    return new Promise((resolve, reject) => {
        if (sdk[name]) return resolve(sdk[name])
        if (typeof G[name] === 'function') {
            sdk[name] = new G[name]().init()
            resolve(sdk[name])
        } else {
            reject(name + ' not exist!')
        }
    })
}

async function checkRetry(callback, times) {
    times = times || 3
    let isOk = false
    let p
    for (let i = 0; i < times; i++) {
        p = callback(i)
        await p.then(r => {
            if (r && r.data && r.data.length > 0) isOk = true
        }).catch(() => null)
        if (isOk) return p
        await sleep(300)
    }
    return p
}

async function dmxDictionaryQuery(text, list, settingData) {
    setting = settingData || {}
    if (!Array.isArray(list)) list = []
    const items = await Promise.all(list.map(async function (name) {
        const item = {name: name, link: ''}
        try {
            const sd = await sdkInit(name + 'Dictionary')
            if (typeof sd.link === 'function') item.link = sd.link(text)
            item.result = await sd.query(text)
        } catch (e) {
            item.error = String((e && e.message) || e)
        }
        return item
    }))
    return {items: items}
}
