'use strict'

/**
 * Dream Translate - Manifest V3 service worker entry.
 * Classic worker (no "type": "module") so importScripts shares one global
 * scope with all SDK files, just like the old MV2 background page did.
 * Event listeners are registered synchronously during importScripts.
 */

importScripts(
    'lib/md5.min.js',
    'common.js',
    'db.js',
    'translate/alibaba.js',
    'translate/baidu.js',
    'translate/bing.js',
    'translate/deepl.js',
    'translate/frdic.js',
    'translate/google.js',
    'translate/local.js',
    'translate/qq.js',
    'translate/so.js',
    'translate/sogou.js',
    'translate/youdao.js',
    'background.js'
)

ensureInit().catch(function (err) {
    debug('service worker init failed:', err)
})
