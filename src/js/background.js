'use strict'

/**
 * Dream Translate
 * https://github.com/ryanker/dream_translate
 * @Author Ryan <dream39999@gmail.com>
 * @license MIT License
 */

let conf, setting, sdk = {}
let searchText, searchList
let ocrToken = '', ocrExpires = 0
var textTmp = ''
var historyMax = 3000
let initPromise = null
let ocrClearRequested = false
let scribbleTmpMemory = 'off'
let lastHistory = ''
let menuUrls = {}

// MV3: service worker 没有 DOMContentLoaded，改为显式初始化，
// 每次 worker 唤醒都会重新执行（状态从 chrome.storage 恢复）
async function initBackground() {
    let languageList = '', dialogCSS = '', dictionaryCSS = {}
    await lsInit()
    await fetch(B.root + 'conf/conf.json').then(r => r.json()).then(r => {
        conf = r
    })
    await fetch(B.root + 'conf/searchText.txt').then(r => r.text()).then(str => {
        searchText = str
    })
    await fetch(B.root + 'conf/language.json').then(r => r.text()).then(s => {
        languageList += s
    })
    await fetch(B.root + 'css/dmx_dialog.css').then(r => r.text()).then(s => {
        dialogCSS += minCss(s)
    })
    for (let name of conf.dictionaryCSS) {
        await fetch(B.root + `css/${name}.css`).then(r => r.text()).then(s => {
            dictionaryCSS[name] = minCss(s)
        })
    }
    storageLocalSet({conf, languageList, dialogCSS, dictionaryCSS}).catch(err => debug(`save error: ${err}`))

    await storageSyncGet(['setting', 'searchText']).then(function (r) {
        saveSettingAll(r.setting, true) // 初始设置参数
        searchList = getSearchList(r.searchText || searchText)
        if (!r.searchText) saveSearchText('') // 如果为空，设置默认值
    })

    // 最大保存历史记录数：MV3 改从 chrome.storage 读取
    await new Promise(resolve => {
        B.storage.local.get('historyMax', r => {
            if (r && r.historyMax !== undefined) historyMax = Number(r.historyMax)
            resolve()
        })
    })

    // 翻译/词典 SDK 由 sw.js 用 importScripts 静态装载，不再注入 script 标签
    rebuildMenus()

    idb('favorite', 1, initFavorite).catch(err => debug('initFavorite error:', err))

    storageShowAll()
}

function ensureInit() {
    if (!initPromise) {
        initPromise = initBackground().catch(err => {
            initPromise = null
            throw err
        })
    }
    return initPromise
}

// 添加上下文菜单：MV3 要求 create 带 id，且必须用 onClicked 代替 onclick
function rebuildMenus() {
    if (!B.contextMenus) return
    B.contextMenus.removeAll(() => {
        B.contextMenus.create({
            id: 'dmx_translate',
            title: "梦想翻译“%s”",
            contexts: ["selection"],
        })
        ;(setting.searchMenus || []).forEach(name => {
            let url = searchList[name]
            url && addMenu(name, name, url)
        })
    })
}

B.contextMenus.onClicked.addListener(function (info, tab) {
    const mid = String(info.menuItemId || '')
    if (mid === 'dmx_translate') {
        if (!info.selectionText) return
        let msg = {action: 'contextMenus', text: info.selectionText}
        if (tab && tab.id > 0) {
            sendTabMessage(tab.id, msg)
        } else {
            getActiveTabId().then(tabId => sendTabMessage(tabId, msg))
        }
    } else if (mid.indexOf('page_') === 0) {
        let url = menuUrls[mid]
        if (url) B.tabs.create({url: (new URL(url)).origin})
    } else if (mid.indexOf('selection_') === 0) {
        let url = menuUrls[mid]
        if (url && info.selectionText) B.tabs.create({url: url.format(decodeURIComponent(info.selectionText))})
    }
})

// 监听消息：监听器在 importScripts 阶段同步注册，异步处理前先等初始化
B.onMessage.addListener(function (m, sender, sendResponse) {
    if (!m || m.to === 'offscreen') return
    if (m.action === 'bgCall') {
        ensureInit().then(() => handleBgCall(m)).then(sendResponse)
            .catch(e => sendResponse({error: String(e)}))
        return true
    }
    sendResponse()
    ensureInit().then(() => handleMessage(m, sender))
        .catch(err => debug('message handle error:', err))
})

// 替代 chrome.extension.getBackgroundPage() 的前台调用白名单
function handleBgCall(m) {
    const args = m.args || []
    switch (m.method) {
        case 'getVar':
            if (args[0] === 'textTmp') return Promise.resolve(textTmp)
            if (args[0] === 'historyMax') return Promise.resolve(historyMax)
            if (args[0] === 'audioSrc') return Promise.resolve({})
            return Promise.resolve(null)
        case 'setHistoryMax':
            return Promise.resolve(settingHistory(args[0]))
        case 'sliceStr':
            return Promise.resolve(sliceStr(args[0], args[1]))
        case 'saveSettingAll':
            saveSettingAll(args[0], args[1], args[2])
            return Promise.resolve(true)
        case 'getAudioBlob':
            return Promise.resolve(null)
        default:
            return Promise.resolve(null)
    }
}

function handleMessage(m, sender) {
    debug('request:', m)
    debug('sender:', sender && sender.url ? sender.url : sender)
    let tabId = getJSONValue(sender, 'tab.id')
    if (!tabId) tabId = 'popup'

    if (m.action === 'translate') {
        createHistory(m) // 保存历史记录
        runTranslate(tabId, m)
    } else if (m.action === 'translateTTS') {
        runTranslateTTS(tabId, m)
    } else if (m.action === 'dictionary') {
        runDictionary(tabId, m)
    } else if (m.action === 'playSound') {
        runPlaySound(tabId, m)
    } else if (m.action === 'menu') {
        changeMenu(m.name, m.isAdd)
    } else if (m.action === 'saveSetting') {
        saveSettingAll(m.setting, m.updateIcon, m.resetDialog)
    } else if (m.action === 'copy') {
        offscreenRequest({action: 'offscreen.copy', text: m.text}).catch(err => debug('copy error:', err))
    } else if (m.action === 'transWindow') {
        openTransWindow()
    } else if (m.action === 'onRecord') {
        openRecord()
    } else if (m.action === 'openUrl') {
        openTab(m.url)
    } else if (m.action === 'onAllowSelect') {
        sendAllowSelect()
    } else if (m.action === 'onCropImg') {
        cropImageSendMsg()
    } else if (m.action === 'onSaveSearchText') {
        saveSearchText(m.searchText)
    } else if (m.action === 'onCapture') {
        setTimeout(_ => capturePic(sender.tab, m), 100)
    } else if (m.action === 'img2text') {
        getOcrText(tabId, m.base64).catch()
    } else if (m.action === 'textTmp') {
        textTmp = m.text // 划词文字缓存
    } else if (m.action === 'clearOcrToken') {
        ocrClearRequested = true
        ocrExpires = 0
        ocrToken = ''
    }
}

// 监听快捷键
B.commands.onCommand.addListener(function (command) {
    command = command + ''
    if (command === 'stopPlayAudio') {
        stopAudio()
        return
    }
    ensureInit().then(() => {
        if (command === 'openWindow') {
            openTransWindow()
        } else if (command === 'cropImage') {
            cropImageSendMsg()
        } else if (command === 'clipboardTrans') {
            clipboardTrans()
        } else if (command === 'toggleScribble') {
            let scribbleTmp = scribbleTmpMemory || 'off'
            if (['direct', 'clickIcon'].includes(setting.scribble)) scribbleTmp = 'off';
            else if (setting.scribble === 'off' && scribbleTmp === 'off') scribbleTmp = 'direct';
            [setting.scribble, scribbleTmp] = [scribbleTmp, setting.scribble] // 交换
            scribbleTmpMemory = scribbleTmp
            saveSettingAll(setting, true) // 保存
        }
    }).catch(err => debug('command error:', err))
})

async function runTranslate(tabId, m) {
    let {action, text, srcLan, tarLan} = m
    if (srcLan === 'auto') {
        srcLan = await autoLang(text)
        if (srcLan === tarLan) tarLan = srcLan === 'zh' ? 'en' : 'zh'
    } else if (setting.autoLanguage) {
        if (/\p{Script=Han}/u.test(text)) srcLan = 'zh'
        if (srcLan === tarLan) tarLan = srcLan === 'zh' ? 'en' : 'zh'
    }
    setting.translateList.forEach(name => {
        sdkInit(`${name}Translate`).then(sd => {
            sd.query(text, srcLan, tarLan).then(result => {
                debug(`${name}:`, result)
                sandFgMessage(tabId, {action, name, result})
            }).catch(error => {
                sandFgMessage(tabId, {action, name, text, error})
            })

            // 链接
            let link = sd.link(text, srcLan, tarLan)
            sandFgMessage(tabId, {action: 'link', type: action, name, link})
        })
    })

    // 自动朗读：本版已裁剪语音链路
}

function runTranslateTTS(tabId, m) {
    // 语音链路已裁剪，直接回结束状态避免界面停在"播放中"
    sandFgMessage(tabId, {action: 'playSound', nav: 'translate', name: m.name, type: m.type, status: 'end'})
}

function runDictionary(tabId, m) {
    // 词典 SDK 依赖 querySelector/innerHTML，service worker 没有 DOM，
    // 交给 offscreen document 执行后回传纯数据
    ensureInit().then(() => offscreenRequest({
        action: 'offscreen.dictionary',
        text: m.text,
        list: setting.dictionaryList || [],
        setting: Object.assign({}, setting),
    })).then(reply => {
        let items = (reply && reply.items) || []
        items.forEach(item => {
            if (item.error) {
                sandFgMessage(tabId, {action: m.action, name: item.name, text: m.text, error: item.error})
            } else {
                sandFgMessage(tabId, {action: m.action, name: item.name, result: item.result})
            }
            sandFgMessage(tabId, {action: 'link', type: m.action, name: item.name, link: item.link || ''})
        })
        if (reply && reply.error) debug('offscreen dictionary error:', reply.error)
    }).catch(err => debug('dictionary error:', err))
}

function runPlaySound(tabId, m) {
    sandFgMessage(tabId, {action: m.action, nav: m.nav, name: m.name, type: m.type, status: 'end'})
}

function cropImageSendMsg() {
    getActiveTabId().then(tabId => tabId && sendTabMessage(tabId, {action: 'onCrop'}))
}

function capturePic(tab, m) {
    B.tabs.captureVisibleTab(tab.windowId, {}, function (data) {
        if (!data) return
        offscreenRequest({
            action: 'offscreen.crop',
            dataUrl: data,
            width: m.width,
            height: m.height,
            innerHeight: m.innerHeight,
            startX: m.startX,
            startY: m.startY,
        }).then(reply => {
            if (reply && reply.ok && reply.dataUrl) getOcrText(tab.id, reply.dataUrl).catch()
            else debug('crop failed:', reply && reply.error)
        }).catch(err => debug('crop error:', err))
    })
}

// 图片文字识别
async function getOcrText(tabId, base64) {
    // 获取 token
    let access_token = ''
    await getOcrToken().then(token => {
        access_token = token
    }).catch(err => {
        sandFgMessage(tabId, {action: 'onAlert', message: err, type: 'error'})
    })
    if (!access_token) return

    // see https://cloud.baidu.com/doc/OCR/s/zk3h7xz52
    let url = 'https://aip.baidubce.com/rest/2.0/ocr/v1/general_basic?access_token=' + access_token
    let b = base64.substr(base64.indexOf(",") + 1)
    let p = new URLSearchParams(`image=${encodeURIComponent(b)}&detect_language=true&language_type=${setting.translateOCR || 'CHN_ENG'}`)
    httpPost({url, body: p.toString()}).then(r => {
        let wordsRes = getJSONValue(r, 'words_result')
        if (wordsRes && wordsRes.length > 0) {
            let text = ''
            for (let v of wordsRes) text += v.words + '\n'
            sandFgMessage(tabId, {action: 'contextMenus', text: text.trim()})
        } else {
            sandFgMessage(tabId, {action: 'onAlert', message: '百度图片识别失败', type: 'error'})
        }
    }).catch(e => {
        sandFgMessage(tabId, {action: 'onAlert', message: '百度图片识别 API 出错', type: 'error'})
        debug('baidu ocr error:', e)
    })
}

function getOcrToken() {
    return new Promise((resolve, reject) => {
        if (ocrClearRequested) {
            ocrClearRequested = false
            ocrExpires = 0
            ocrToken = ''
        }
        if (ocrExpires - 10 > getTimestamp()) return resolve(ocrToken)
        if (setting.ocrType === 'baidu') {
            let url = `https://aip.baidubce.com/oauth/2.0/token?grant_type=client_credentials&client_id=${setting.baidu_orc_ak}&client_secret=${setting.baidu_orc_sk}`
            httpGet(url, 'json').then(r => {
                if (r.expires_in > 0 && r.access_token) {
                    ocrExpires = getTimestamp() + r.expires_in
                    ocrToken = r.access_token
                    resolve(ocrToken)
                } else if (r.error_description) {
                    reject(r.error_description)
                } else {
                    reject('请求百度接口网路错误')
                }
            }).catch(e => {
                debug('aip.baidubce.com api error!', e)
                reject('百度获取 TOKEN 接口错误')
            })
        } else {
            httpGet('https://mengxiang.net/api/getBaiduOcrToken.json', 'json').then(r => {
                if (r.expires > 0 && r.token) {
                    ocrExpires = r.expires
                    ocrToken = r.token
                    resolve(ocrToken)
                } else {
                    reject('请求官方接口网路错误')
                }
            }).catch(e => {
                debug('mengxiang.net api error!', e)
                reject('获取免费 TOKEN 接口错误')
            })
        }
    })
}

function saveSearchText(s) {
    if (!s) s = searchText
    storageSyncSet({searchText: s})
    searchList = getSearchList(s)
}

function saveSettingAll(data, updateIcon, resetDialog) {
    setting = Object.assign({}, conf.setting, data)
    updateIcon && changeBrowserIcon(setting.scribble) // 是否显示关闭划词图标
    let options = resetDialog ? {setting, dialogConf: {}} : {setting}
    if (resetDialog) saveSearchText('')
    storageSyncSet(options)
}

function changeBrowserIcon(scribble) {
    B.action.setIcon({path: `icon/128${scribble === 'off' ? '_off' : ''}.png`})
}

function setBrowserAction(text) {
    B.action.setBadgeText({text: text || ''})
    B.action.setBadgeBackgroundColor({color: 'red'})
    isFirefox && B.action.setBadgeTextColor({color: 'white'})
}

function changeMenu(name, isAdd) {
    let url = searchList[name]
    if (url) isAdd ? addMenu(name, name, url) : removeMenu(name)
}

function addMenu(name, title, url) {
    let mid = md5(name)
    let pageId = 'page_' + mid
    let selId = 'selection_' + mid
    menuUrls[pageId] = url
    menuUrls[selId] = url
    B.contextMenus.create({
        id: pageId,
        title: title + '首页',
        contexts: ["page"],
    })
    B.contextMenus.create({
        id: selId,
        title: title + "“%s”",
        contexts: ["selection"],
    })
}

function removeMenu(name) {
    let mid = md5(name)
    B.contextMenus.remove('page_' + mid)
    B.contextMenus.remove('selection_' + mid)
}

function openTransWindow() {
    openWindow('trans', 600, 520, B.root + 'html/popup.html?fullscreen=1')
}

function clipboardTrans() {
    openWindow('trans', 600, 520, B.root + 'html/popup.html?fullscreen=1&clipboardRead=1', true)
}

function openRecord() {
    openWindow('record', 600, 520, B.root + 'html/record.html', true)
}

function openWindow(wid, width, height, url, reopen) {
    let name = `_window_${wid}`
    let openFn = function (width, height, left, top) {
        let o = {type: 'popup', width, height, url}
        // MV3: service worker 没有 window.screen，位置交给浏览器决定
        if (left > 0) o.left = Math.floor(left)
        if (top > 0) o.top = Math.floor(top)
        B.windows.create(o, w => G[name] = w.id)
    }
    let id = G[name]
    if (id) {
        B.windows.get(id, function (w) {
            if (!B.runtime.lastError && w && w.id) {
                if (reopen) {
                    B.windows.remove(w.id)
                    setTimeout(() => openFn(w.width, w.height, w.left, w.top), 100)
                } else {
                    B.windows.update(w.id, {focused: true})
                }
            } else {
                openFn(width, height)
            }
        })
    } else {
        openFn(width, height)
    }
}

function openTab(url) {
    B.tabs.create({url})
}

function sendAllowSelect() {
    getActiveTabId().then(tabId => {
        tabId && sendTabMessage(tabId, {action: 'allowSelect'})
    })
}

// 保存历史记录
function createHistory(m) {
    if (historyMax < 1) return // 如果为 0，则不再保存历史记录
    let {text, formUrl, formTitle} = m

    // 空内容不保存
    text = text.trim()
    if (!text) return

    // 排除和最后一次记录相同内容
    if (lastHistory === text) return
    lastHistory = text

    // 排除扩展内查询
    if (formUrl) {
        if (formUrl.indexOf(B.root + 'html/favorite.html') === 0) return
        if (formUrl.indexOf(B.root + 'html/history.html') === 0) return
    }

    idb('history', 1, initHistory).then(db => {
        db.create('history', {
            content: text,
            formTitle: formTitle || '',
            formUrl: formUrl || '',
            createDate: new Date().toJSON(),
        }).then(() => {
            // 清理早期数据
            db.count('history').then(n => {
                if (n <= historyMax) return
                db.find('history', {direction: 'prev', offset: historyMax}).then(arr => {
                    for (let v of arr) db.delete('history', v.id)
                })
            })
        }).catch(e => {
            debug('history create error:', e)
        })
    })
}

// 历史记录设置
function settingHistory(n) {
    historyMax = Number(n)
    B.storage.local.set({historyMax: historyMax})
}

function minCss(s) {
    s = s.replace(/\/\*.*?\*\//g, '')
    s = s.replace(/\s+/g, ' ')
    s = s.replace(/\s*([:;{}!,])\s*/g, '$1')
    s = s.replace(/;}/g, '}')
    s = s.replace(/;}/g, '}')
    return s
}

async function autoLang(text) {
    let lang = 'en' // 默认值
    await httpPost({
        url: `https://fanyi.baidu.com/langdetect`,
        body: `query=${encodeURI(text)}`
    }).then(r => {
        if (r && r.lan) lang = r.lan
    }).catch(err => {
        debug(err)
    })
    return lang
}

/* 语音 / 朗读 / 发音 / 跟读链路：本版暂不实现。
   MV3 的 service worker 没有 Audio 与 DOM，保留同名 no-op，
   避免旧页面与快捷键调用时报错。 */
async function autoPlayTTS(tabId, text, lang) {
    return
}

function playTTS(name, text, lang) {
    return Promise.resolve()
}

async function autoPlayAudio(tabId, text) {
    return
}

function getSoundUrl(arr, type) {
    return ''
}

function stopAudio() {
    if (B.tts && B.tts.stop) B.tts.stop()
}

function playAudio(url) {
    return Promise.resolve()
}

async function getAudioBlob(url, retry) {
    return null
}

function sdkInit(name) {
    return new Promise((resolve, reject) => {
        if (sdk[name]) return resolve(sdk[name])
        if (typeof G[name] === 'function') {
            sdk[name] = new G[name]().init()
            resolve(sdk[name])
        } else {
            let err = name + ' not exist!'
            debug('sdkInit error:', err)
            reject(err)
        }
    })
}

// MV3: 禁止动态注入 script 标签，SDK 由 sw.js 用 importScripts 静态装载

function invertObject(obj) {
    let r = {}
    for (const [key, value] of Object.entries(obj)) {
        r[value] = key
    }
    return r
}

// 清理元素属性
function cleanAttr(el, attrs) {
    el.querySelectorAll('*').forEach(e => {
        for (let i = e.attributes.length - 1; i >= 0; i--) {
            let v = e.attributes[i]
            if (typeof attrs === 'object') {
                if (!attrs.includes(v.name)) e.removeAttribute(v.name) // 过滤白名单
            } else {
                e.removeAttribute(v.name) // 全部删除
            }
        }
    })
}

// 检测返回结果是否正确，如果不正确，则重试
async function checkRetry(callback, times) {
    times = times || 3 // 默认 3 次
    let isOk = false
    let p
    for (let i = 0; i < times; i++) {
        p = callback(i)
        await p.then(r => {
            if (r.data && r.data.length > 0) isOk = true
        }).catch(_ => null)
        if (isOk) return p
        await sleep(300)
    }
    return p
}

/*function openBgPage(id, url, timeout) {
    isFirefox ? openIframe(id, url, timeout) : openPopup(id, url, timeout)
}

function removeBgPage(id) {
    isFirefox ? removeIframe(id) : removePopup(id)
}

// 打开一个几乎不可见的 popup (此方法只在 macOS 下有用，在 windows 系统下无效，firefox 浏览器也无效)
function openPopup(id, url, timeout) {
    timeout = timeout || 20 * 1000 // 默认 20 秒
    removePopup(id)
    let popupId = `_popup_${id || 'one'}`
    B.windows.create({type: 'popup', focused: false, width: 1, height: 1, url}, w => window[popupId] = w.id)

    // 定时关闭窗口，减少内存占用
    _setTimeout(id, () => {
        removePopup(id)
        cleanPopup(url)  // 清理所有小窗口
    }, timeout)
}

function removePopup(id) {
    let popupId = `_popup_${id || 'one'}`
    let wid = window[popupId]
    if (!wid) return
    B.windows.remove(wid, () => B.runtime.lastError) // 关闭
    window[popupId] = null
}

function cleanPopup(url) {
    B.windows.getAll({populate: true}, function (windows) {
        let curOri = new URL(url).origin
        windows.forEach(w => {
            if (w.type === 'popup' && w.width === 1 && w.tabs.length === 1) {
                // console.log('url:', w.tabs[0].url)
                if (!w.tabs[0].url || new URL(w.tabs[0].url).origin === curOri) {
                    B.windows.remove(w.id, () => B.runtime.lastError) // 关闭
                }
            }
        })
    })
}*/

// 创建一个临时标签
function createTmpTab(id, url, timeout) {
    let tabName = `_tmp_tab_${id || 'one'}`
    removeTmpTab(id) // 关闭
    B.tabs.create({active: false, url}, tab => G[tabName] = tab.id)
    if (timeout > 1000) _setTimeout(id, () => removeTmpTab(id), timeout)  // 定时关闭窗口，减少内存占用
}

// 关闭临时标签
function removeTmpTab(id) {
    let tabName = `_tmp_tab_${id || 'one'}`
    let tabId = G[tabName]
    if (!tabId) return
    B.tabs.remove(tabId, () => B.runtime.lastError) // 关闭
    G[tabName] = null
}

// 强制刷新临时标签
function reloadTmpTab(id) {
    let tabName = `_tmp_tab_${id || 'one'}`
    let tabId = G[tabName]
    if (tabId) B.tabs.reload(tabId, {bypassCache: true}, () => B.runtime.lastError) // 重新加载
}

function openIframe(id, url, timeout) {
    timeout = timeout || 20 * 1000 // 默认 20 秒
    // MV3: iframe 属于 DOM 能力，改在 offscreen document 中创建
    offscreenRequest({action: 'offscreen.iframe', id: id, url: url})
        .catch(err => debug('openIframe error:', err))
    _setTimeout(id, () => removeIframe(id), timeout)
    return null
}

function removeIframe(id) {
    offscreenRequest({action: 'offscreen.removeIframe', id: id})
        .catch(err => debug('removeIframe error:', err))
}

function sliceStr(text, maxLen) {
    let r = []
    if (text.length <= maxLen) {
        r.push(text)
    } else {
        // 根据优先级截取字符串，详细符号见：https://zh.wikipedia.org/wiki/%E6%A0%87%E7%82%B9%E7%AC%A6%E5%8F%B7
        let separators = `?!;.-…,/"`
        separators += `？！；。－－＿～﹏·，：、`
        separators += `“”﹃﹄「」﹁﹂『』﹃﹄（）［］〔〕【】《》〈〉()[]{}`
        let separatorArr = [...separators]
        let arr = text.split('\n')
        arr.forEach(s => {
            s = s.trim()
            if (!s) return

            if (s.length <= maxLen) {
                r.push(s)
            } else {
                do {
                    if (s.length <= maxLen) {
                        r.push(s)
                        break
                    }
                    let end = false
                    for (let i = 0; i < separatorArr.length; i++) {
                        if (i + 1 === separatorArr.length) end = true
                        let symbol = separatorArr[i]
                        let n = s.indexOf(symbol)
                        if (n === -1) continue
                        if (n > maxLen) continue
                        let s2 = s.substring(0, n).trim()
                        s2 && r.push(s2)
                        s = s.substring(n + 1).trim()
                        break
                    }
                    if (!end) continue
                    if (!s) break
                    if (s.length <= maxLen) {
                        r.push(s)
                        break
                    }

                    let s1 = s.substring(0, maxLen)
                    let s2 = s.substring(maxLen)
                    let n = s1.lastIndexOf(' ')
                    if (n !== -1) {
                        // 处理英文
                        let s3 = s1.substring(0, n)
                        let s4 = s1.substring(n)
                        r.push(s3)
                        s = (s4 + s2).trim()
                    } else {
                        // 没有空格，就硬切（这种情况一般是中文）
                        r.push(s1)
                        s = s2
                    }
                } while (s)
            }
        })
    }
    return r
}
