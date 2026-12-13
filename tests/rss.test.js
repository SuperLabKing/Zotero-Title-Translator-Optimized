'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createRSSBackfill } = require('../rss-backfill');
const { createTranslationProgress } = require('../translation-progress');
const { createRequestDiagnostics } = require('../request-diagnostics');
const {createRSSRefreshScheduler} = require('../rss-refresh-scheduler');
const core = require('../core');
function fixture(id, days = 0, extra = '', title = `English paper ${id}`, libraryID = 2) {
    const fields = { title, extra, date: '1900-01-01' };
    return { id, key: `K${id}`, libraryID, dateAdded: new Date(Date.now() - days * 86400000).toISOString(),
        isRegularItem: () => true, isEditable: () => true, deleted: false,
        getField: name => fields[name] || '', setField: (name, value) => { fields[name] = value; }, saveTx: async () => {} };
}
function harness(items, prefs = {}, sharedPrefs = null) {
    prefs = sharedPrefs || prefs;
    let observer, requests = 0, confirmations = [], notices = [], wake = 0;
    const timers = [];
    function FeedItem() { this.extra = ''; }
    FeedItem.prototype.getField = function () { return this.extra; };
    FeedItem.prototype.fromJSON = function (json) { this.extra = json.extra || ''; return 'original'; };
    const original = FeedItem.prototype.fromJSON;
    const feeds = [{ id: 2, updating: false }];
    const libraries = [{id: 1, libraryType: 'user', editable: true}, {id: 2, isFeed: true},
        {id: 3, libraryType: 'group', editable: true}, {id: 4, libraryType: 'group', editable: false},
        {id: 5, libraryType: 'group', editable: true, archived: true}];
    const Zotero = { FeedItem, Feeds: { getAll: () => feeds, get: id => feeds.find(f => f.id === id) },
        Libraries: { get: id => libraries.find(l => l.id === id), getAll: () => libraries }, Date: { sqlToDate: v => new Date(v) },
        Items: { loadDataTypes: async () => {}, getAll: async id => items.filter(i => i.libraryID === id).map(i => i.id), getAsync: async ids => ids.map(id => items.find(i => i.id === id)).filter(Boolean) },
        Notifier: { registerObserver: o => { observer = o; return 1; }, unregisterObserver: () => { observer = null; } } };
    const classify = list => ({ workItems: list.filter(i => !i.deleted && i.isRegularItem() && i.isEditable() && i.getField('title') && !core.readTranslation(i.getField('extra')) && !core.isMostlyChinese(i.getField('title'))).map(item => ({ item, title: item.getField('title') })) });
    let fail = false, status = 0, cancelDuringRequest = false;
    const progress = createTranslationProgress();
    const adapter = { Zotero, core, pref: (n, d) => prefs[n] ?? d, setPref: (n, v) => prefs[n] = v,
        progress,
        delay: ms => ms <= 1000 ? Promise.resolve() : new Promise(resolve => timers.push({ ms, resolve })),
        classify, busy: () => false, configurationError: () => '', wake: () => wake++,
        notice: s => notices.push(s), confirmReset: () => true, confirm: (count, cap) => { confirmations.push([count, cap]); return prefs.confirm !== false; },
        run: async (c, opts) => Promise.all(c.workItems.map(async work => {
            try {
                if (!opts.valid(work) || !await opts.beforeRequest(work)) return { status: 'fulfilled', value: null };
                requests++;
                if (cancelDuringRequest) rss.cancel();
                if (typeof fail === 'function' ? fail(work) : fail) throw Object.assign(new Error('test failure'), { status });
                if (opts.valid(work)) work.item.setField('extra', core.writeTranslation(work.item.getField('extra'), '测试译文'));
                return { status: 'fulfilled', value: '测试译文' };
            } catch (reason) { return { status: 'rejected', reason }; }
        })) };
    const rss = createRSSBackfill(adapter);
    return { rss, prefs, Zotero, adapter, timers, original, notices, confirmations, progress,
        get requests() { return requests; }, get wake() { return wake; }, get observer() { return observer; },
        set fail(v) { fail = v; }, set status(v) { status = v; }, set cancelDuringRequest(v) { cancelDuringRequest = v; } };
}
async function test() {
    const items = [fixture(1), fixture(2, 7), fixture(3, 30), fixture(4, 90, 'titleTranslation: 旧译文'), fixture(5, 0, '', '中文文献标题'), fixture(6, 0, '', '', 2), fixture(7, 0, '', 'Ordinary', 1)];
    const h = harness(items);
    h.rss.start();
    // New article publication age must never filter a new receipt.
    await h.observer.notify('add', 'item', [1]);
    await Promise.all([h.rss.scan(), h.rss.scan(), h.observer.notify('add', 'item', [1, 2, 3])]);
    await h.rss.drain();
    assert.equal(h.requests, 3);
    assert.equal(items[3].getField('extra'), 'titleTranslation: 旧译文');
    await h.rss.scan(); await h.rss.drain(); assert.equal(h.requests, 3);
    const f = new h.Zotero.FeedItem(); f.id = 1000; f.extra = 'titleTranslation: 保留译题\nabstractTranslation: 保留摘要';
    assert.equal(f.fromJSON({ extra: 'DOI: 10/test', title: 'Updated' }), 'original');
    assert.ok(f.extra.includes('DOI: 10/test')); assert.ok(f.extra.includes('保留译题')); assert.ok(f.extra.includes('保留摘要'));
    const fresh = new h.Zotero.FeedItem(); fresh.getField = () => { throw new Error('Not initialized yet'); };
    assert.equal(fresh.fromJSON({ title: 'Fresh RSS item' }), 'original');
    h.rss.stop(); assert.equal(h.Zotero.FeedItem.prototype.fromJSON, h.original); assert.equal(h.observer, null);

    for (const days of [1, 3, 7, 14, 30]) {
        const ranged = harness([fixture(10, 0), fixture(11, days + 1)], { rssRangeDays: days });
        await ranged.rss.scan(); await ranged.rss.drain(); assert.equal(ranged.requests, 1);
    }
    const unlimited = harness(Array.from({ length: 45 }, (_, i) => fixture(i + 200)), { rssDailyLimit: 2, rssBatchLimit: 20,
        rssLedger: JSON.stringify({day: '2026-12-05', used: 9999, failures: {}}) });
    await unlimited.rss.scan();
    for (let batch = 0; batch < 3; batch++) await unlimited.rss.drain();
    assert.equal(unlimited.requests, 45); assert.equal(unlimited.rss.hasWork(), false);
    assert.equal(unlimited.progress.snapshot().total, 45); assert.equal(unlimited.progress.snapshot().success, 45);
    const restarted = harness([fixture(40)], {}, unlimited.prefs);
    await restarted.rss.scan(); await restarted.rss.drain(); assert.equal(restarted.requests, 1);

    const ordinaryItems = [fixture(300, 30, '', 'Old personal', 1), fixture(301, 7, '', 'Old group', 3),
        fixture(302, 0, '', 'Read only group', 4), fixture(303, 0, 'titleTranslation: Existing', 'Existing', 1),
        fixture(304, 0, '', '中文文献标题', 1), fixture(305, 0, '', '', 1), fixture(306, 0, '', 'Deleted', 1)];
    ordinaryItems[6].deleted = true;
    ordinaryItems.push(fixture(309, 0, '', 'Archived group', 5));
    const ordinaryBackfill = harness(ordinaryItems);
    await ordinaryBackfill.rss.scan(false, null, 'library'); await ordinaryBackfill.rss.drain();
    assert.equal(ordinaryBackfill.requests, 2);
    ordinaryBackfill.rss.start();
    const later = fixture(307, 0, '', '', 1); ordinaryItems.push(later);
    await ordinaryBackfill.observer.notify('add', 'item', [307]); await ordinaryBackfill.rss.drain();
    assert.equal(ordinaryBackfill.requests, 2);
    later.setField('title', 'Metadata completed later');
    await Promise.all([ordinaryBackfill.observer.notify('modify', 'item', [307]), ordinaryBackfill.rss.scan(false, null, 'all')]);
    await ordinaryBackfill.rss.drain(); assert.equal(ordinaryBackfill.requests, 3);
    ordinaryBackfill.prefs.libraryBackfillEnabled = false;
    ordinaryItems.push(fixture(308, 0, '', 'Disabled ordinary backfill', 1));
    await ordinaryBackfill.observer.notify('add', 'item', [308]); await ordinaryBackfill.rss.drain();
    assert.equal(ordinaryBackfill.requests, 3);

    const manualItems = [fixture(50), fixture(51)];
    const manual = harness(manualItems, { rssBackfillEnabled: false, rssBatchLimit: 1 });
    await manual.rss.scan(); assert.equal(manual.rss.hasWork(), false);
    await manual.rss.scan(true); await manual.rss.drain();
    await manual.rss.drain();
    assert.deepEqual(manual.confirmations, [[2, 1]]); assert.equal(manual.requests, 2);
    manualItems.push(fixture(52));
    manual.prefs.confirm = false; await manual.rss.scan(true); await manual.rss.drain(); assert.equal(manual.requests, 2);

    const cancelled = harness([fixture(60)]);
    await cancelled.rss.scan(); cancelled.rss.cancel(); await cancelled.rss.drain(); assert.equal(cancelled.requests, 0);
    await cancelled.rss.scan(); cancelled.cancelDuringRequest = true; await cancelled.rss.drain();
    assert.equal(cancelled.requests, 1);
    assert.ok(JSON.parse(cancelled.prefs.rssLedger).failures['2/K60']);

    const retryItems = [fixture(70), fixture(71)]; const retry = harness(retryItems); retry.fail = true;
    for (let attempt = 0; attempt < 5; attempt++) { await retry.rss.scan(true); await retry.rss.drain(); }
    assert.equal(retry.requests, 6); // three per item, including manual and restarts
    const used = JSON.parse(retry.prefs.rssLedger).used;
    retry.rss.resetFailures(); assert.equal(JSON.parse(retry.prefs.rssLedger).used, used);
    assert.equal(Object.keys(JSON.parse(retry.prefs.rssLedger).failures).length, 0);
    const auth = harness([fixture(80)]); auth.fail = true; auth.status = 401;
    await auth.rss.scan(); await auth.rss.drain(); await auth.rss.scan(); await auth.rss.drain(); assert.equal(auth.requests, 1);
    const off = harness([fixture(90)], { rssRetryEnabled: false }); off.fail = true;
    await off.rss.scan(); await off.rss.drain(); await off.rss.scan(); await off.rss.drain(); assert.equal(off.requests, 1);
    const automaticRetry = harness([fixture(93), fixture(94)]);
    automaticRetry.fail = work => work.item.id === 93;
    await automaticRetry.rss.scan(); await automaticRetry.rss.drain();
    assert.equal(automaticRetry.requests, 2);
    await automaticRetry.rss.scan(); await automaticRetry.rss.drain(); assert.equal(automaticRetry.requests, 2);
    const realNow = Date.now;
    Date.now = () => realNow() + 61000;
    try {
        automaticRetry.fail = false;
        automaticRetry.timers.find(t => t.ms === 60000).resolve();
        await new Promise(resolve => setImmediate(resolve)); await automaticRetry.rss.drain();
        assert.equal(automaticRetry.requests, 3); // retries only the failed item
    } finally { Date.now = realNow; }
    const disable = harness([fixture(91)]); await disable.rss.scan(); disable.prefs.rssBackfillEnabled = false; await disable.rss.drain(); assert.equal(disable.requests, 0);

    // Refresh completion, including no item changes, schedules a scan; start does not.
    const event = harness([fixture(92)], { rssOnStartup: false, libraryOnStartup: false }); event.rss.start();
    event.Zotero.Feeds.get(2).updating = true; await event.observer.notify('statusChanged', 'feed', [2]); assert.equal(event.timers.length, 0);
    event.Zotero.Feeds.get(2).updating = false; await event.observer.notify('statusChanged', 'feed', [2]); assert.equal(event.timers.length, 1);
    event.timers[0].resolve(); await new Promise(resolve => setImmediate(resolve)); await event.rss.drain(); assert.equal(event.requests, 1);

    // Exercise the actual upstream batch integration, including stale writes/cancel.
    let source = fs.readFileSync('bootstrap.js', 'utf8');
    source = source.replace('backfillRSS: () => rss.scan(true),', 'test: { rss, enhanceHTTPError, postJSON, scopeFromRows, scopeIsEditable, scopeMenuLabel, getScopeRegularItems, registerOfficialMenus, translateScope, classifyItems, executeTranslationBatch, processAutomaticTranslationQueue, queueAutomaticTranslation, setRequest: f => { requestTranslation = f; } }, backfillRSS: () => rss.scan(true),');
    const ordinary = fixture(101, 0, '', 'Ordinary paper', 1);
    const integrationItems = [ordinary, fixture(102)];
    const integration = harness(integrationItems);
    const context = { ZoteroTitleTranslatorCore: core, createRSSBackfill, createTranslationProgress, createRequestDiagnostics, createRSSRefreshScheduler, Services: { prompt: { confirm: () => true } },
        Zotero: { ...integration.Zotero, Prefs: { get: n => n.endsWith('sourceLanguageCode') ? 'en' : n.endsWith('autoTranslateOnAdd') ? true : n.endsWith('showCompletionNotification') || n.endsWith('libraryBackfillEnabled') ? false : undefined, set: () => {} },
            Promise: { delay: ms => ms === 0 ? Promise.resolve() : new Promise(() => {}) }, getMainWindow: () => null, getMainWindows: () => [], debug: () => {}, logError: e => { throw e; }, ItemTreeManager: { refreshColumns: () => {} } } };
    vm.createContext(context); vm.runInContext(source, context);
    context.ZoteroTitleTranslatorCore = core;
    const plugin = context.createTitleTranslator('file:///test/');
    const api = plugin.test;
    const jsonXHR = {status: 401, response: {error: {message: 'mock authentication error'}}};
    Object.defineProperty(jsonXHR, 'responseText', {get() {throw new Error('InvalidStateError');}});
    const enhanced = api.enhanceHTTPError({status: 401, xmlhttp: jsonXHR});
    assert.equal(enhanced.status, 401);
    assert.ok(enhanced.message.includes('mock authentication error'));
    let httpOptions;
    context.Zotero.HTTP = {request: async (_method, _url, options) => {httpOptions = options; throw {status: 500, xmlhttp: jsonXHR};}};
    await assert.rejects(api.postJSON('http://local.test', {}, {}, 60000), error => error.status === 500);
    assert.equal(httpOptions.errorDelayMax, 0);
    assert.equal(httpOptions.noRetryOnThrottle, true);

    let actualRequests = 0;
    api.setRequest(async () => { actualRequests++; return '集成测试译文'; });
    api.queueAutomaticTranslation([101, 101, 102]); await api.processAutomaticTranslationQueue();
    assert.equal(actualRequests, 1); assert.ok(ordinary.getField('extra').includes('集成测试译文'));
    assert.equal(integration.Zotero.Items.getAsync ? true : false, true);
    const stale = fixture(103); api.setRequest(async () => { stale.setField('extra', 'titleTranslation: 用户编辑'); return '不应覆盖'; });
    await api.executeTranslationBatch(null, api.classifyItems([stale], false), 'test', { rss: true, valid: work => !core.readTranslation(work.item.getField('extra')) });
    assert.equal(stale.getField('extra'), 'titleTranslation: 用户编辑');
    const forceItem = fixture(105, 0, 'DOI: 10/local\ntitleTranslation: 原有译题');
    let forceRequests = 0; api.setRequest(async () => {forceRequests++; return '主动重新翻译';});
    await api.executeTranslationBatch(null, api.classifyItems([forceItem], false), 'test');
    assert.equal(forceRequests, 0); assert.ok(forceItem.getField('extra').includes('原有译题'));
    await api.executeTranslationBatch(null, api.classifyItems([forceItem], true), 'test');
    assert.equal(forceRequests, 1); assert.ok(forceItem.getField('extra').includes('主动重新翻译'));
    assert.ok(forceItem.getField('extra').includes('DOI: 10/local'));
    const originalLogError = context.Zotero.logError;
    const rejectedTitles = [];
    context.Zotero.logError = error => rejectedTitles.push(error);
    for (const [content, finish_reason] of [['<think>模拟分析</think>', 'stop'], ['部分中文译文', 'length'], ['思考过程：模拟分析', 'stop']]) {
        const before = forceItem.getField('extra');
        api.setRequest(async () => core.extractGenericChatTranslation({choices: [{message: {content}, finish_reason}]}));
        await api.executeTranslationBatch(null, api.classifyItems([forceItem], true), 'test');
        assert.equal(forceItem.getField('extra'), before, 'failed force translation must preserve the entire Extra field');
    }
    context.Zotero.logError = originalLogError;
    assert.equal(rejectedTitles.length, 3);
    const cancelledManual = fixture(106);
    let release;
    api.setRequest(() => new Promise(resolve => {release = resolve;}));
    const runningManual = api.executeTranslationBatch(null, api.classifyItems([cancelledManual], false), 'test');
    assert.equal(plugin.getTranslationProgress().total, 1);
    plugin.cancelRSS(); release('不可保存的取消结果'); await runningManual;
    assert.equal(cancelledManual.getField('extra'), '');
    assert.equal(plugin.getTranslationProgress().phase, 'cancelled');
    assert.equal(plugin.getTranslationProgress().remaining, 1);
    const importWithAbstract = fixture(110, 0, '', 'Cancelled import title', 1);
    importWithAbstract.setField('abstractNote', 'An English abstract that should not start after cancellation.');
    integrationItems.push(importWithAbstract);
    const oldGet = context.Zotero.Prefs.get;
    context.Zotero.Prefs.get = name => name.endsWith('autoTranslateAbstractOnAdd') ? true : oldGet(name);
    const requestedKinds = [];
    api.setRequest(async (text, kind) => {requestedKinds.push(kind); plugin.cancelRSS(); return 'Cancelled';});
    api.queueAutomaticTranslation([110]); await api.processAutomaticTranslationQueue();
    assert.deepEqual(requestedKinds, ['title']); assert.equal(importWithAbstract.getField('extra'), '');
    // Use the real collection-tree menu callbacks, including a read-only feed row.
    const window = { ZoteroPane: {} }, feedRow = { ref: {libraryID: 2}, editable: false, isFeed: () => true };
    const feedScope = api.scopeFromRows(window, [feedRow]);
    assert.equal(feedScope.type, 'feed'); assert.equal(api.scopeIsEditable(feedScope), true);
    assert.equal(api.scopeMenuLabel(feedScope), '翻译此订阅中的未翻译标题');
    const rootScope = api.scopeFromRows(window, [{isFeeds: () => true}]);
    assert.equal(rootScope.type, 'feeds'); assert.equal(api.scopeIsEditable(rootScope), true);
    const menus = []; context.Zotero.MenuManager = {registerMenu: config => {menus.push(config); return config.menuID;}};
    api.registerOfficialMenus();
    const entry = menus.find(m => m.target === 'main/library/collection').menus[0];
    let visible, enabled, label, routed;
    const menuContext = { collectionTreeRows: [feedRow], menuElem: {ownerGlobal: window, setAttribute: (key, value) => label = value},
        setVisible: value => visible = value, setEnabled: value => enabled = value };
    entry.onShowing({}, menuContext); assert.equal(visible, true); assert.equal(enabled, true); assert.equal(label, '翻译此订阅中的未翻译标题');
    api.rss.scan = async (...args) => {routed = args;};
    await api.translateScope(window, feedScope);
    assert.equal(routed[0], true); assert.deepEqual(Array.from(routed[1]), [2]); assert.equal(routed[2], 'rss');
    await api.translateScope(window, rootScope); assert.equal(routed[1], null);
    const outside = fixture(104, 0, '', 'Outside selected collection', 1);
    const child = {id: 11, libraryID: 1, getChildItems: () => [ordinary], getChildCollections: () => []};
    const parent = {id: 10, libraryID: 1, name: 'Parent', getChildItems: () => [ordinary], getChildCollections: () => [child]};
    context.Zotero.Collections = {loadDataTypes: async () => {}};
    const scope = api.scopeFromRows(window, [{ref: parent}]);
    const collected = await api.getScopeRegularItems(scope); assert.deepEqual(Array.from(collected, item => item.id), [101]);
    api.rss.scanIDs = async ids => {routed = ids;}; await api.translateScope(window, scope);
    assert.deepEqual(Array.from(routed), [101]); assert.ok(!routed.includes(outside.id));
    console.log('RSS behavioral and actual batch integration tests passed.');
}
test().catch(error => { console.error(error); process.exitCode = 1; });
