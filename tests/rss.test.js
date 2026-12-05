'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createRSSBackfill } = require('../rss-backfill');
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
    const Zotero = { FeedItem, Feeds: { getAll: () => feeds, get: id => feeds.find(f => f.id === id) },
        Libraries: { get: id => ({ isFeed: id === 2 }) }, Date: { sqlToDate: v => new Date(v) },
        Items: { loadDataTypes: async () => {}, getAll: async () => items.filter(i => i.libraryID === 2).map(i => i.id), getAsync: async ids => ids.map(id => items.find(i => i.id === id)).filter(Boolean) },
        Notifier: { registerObserver: o => { observer = o; return 1; }, unregisterObserver: () => { observer = null; } } };
    const classify = list => ({ workItems: list.filter(i => !i.deleted && i.isRegularItem() && i.isEditable() && i.getField('title') && !core.readTranslation(i.getField('extra')) && !core.isMostlyChinese(i.getField('title'))).map(item => ({ item, title: item.getField('title') })) });
    let fail = false, status = 0, cancelDuringRequest = false;
    const adapter = { Zotero, core, pref: (n, d) => prefs[n] ?? d, setPref: (n, v) => prefs[n] = v,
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
    return { rss, prefs, Zotero, adapter, timers, original, notices, confirmations,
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
    const limited = harness(Array.from({ length: 12 }, (_, i) => fixture(i + 20)), { rssDailyLimit: 2 });
    await limited.rss.scan(); await limited.rss.drain(); await limited.rss.scan(); await limited.rss.drain();
    assert.equal(limited.requests, 2);
    const restarted = harness(Array.from({ length: 3 }, (_, i) => fixture(i + 40)), {}, limited.prefs);
    await restarted.rss.scan(); await restarted.rss.drain(); assert.equal(restarted.requests, 0);

    const manual = harness([fixture(50), fixture(51)], { rssBackfillEnabled: false, rssBatchLimit: 1 });
    await manual.rss.scan(); assert.equal(manual.rss.hasWork(), false);
    await manual.rss.scan(true); await manual.rss.drain();
    assert.deepEqual(manual.confirmations, [[2, 1]]); assert.equal(manual.requests, 1);
    manual.prefs.confirm = false; await manual.rss.scan(true); await manual.rss.drain(); assert.equal(manual.requests, 1);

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
    const event = harness([fixture(92)], { rssOnStartup: false }); event.rss.start();
    event.Zotero.Feeds.get(2).updating = true; await event.observer.notify('statusChanged', 'feed', [2]); assert.equal(event.timers.length, 0);
    event.Zotero.Feeds.get(2).updating = false; await event.observer.notify('statusChanged', 'feed', [2]); assert.equal(event.timers.length, 1);
    event.timers[0].resolve(); await new Promise(resolve => setImmediate(resolve)); await event.rss.drain(); assert.equal(event.requests, 1);

    // Exercise the actual upstream batch integration, including stale writes/cancel.
    let source = fs.readFileSync('bootstrap.js', 'utf8');
    source = source.replace('backfillRSS: () => rss.scan(true),', 'test: { rss, classifyItems, executeTranslationBatch, processAutomaticTranslationQueue, queueAutomaticTranslation, setRequest: f => { requestTranslation = f; } }, backfillRSS: () => rss.scan(true),');
    const ordinary = fixture(101, 0, '', 'Ordinary paper', 1);
    const integration = harness([ordinary, fixture(102)]);
    const context = { ZoteroTitleTranslatorCore: core, createRSSBackfill, Services: { prompt: { confirm: () => true } },
        Zotero: { ...integration.Zotero, Prefs: { get: n => n.endsWith('sourceLanguageCode') ? 'en' : n.endsWith('autoTranslateOnAdd') ? true : n.endsWith('showCompletionNotification') ? false : undefined, set: () => {} },
            Promise: { delay: ms => new Promise(() => {}) }, getMainWindow: () => null, getMainWindows: () => [], debug: () => {}, logError: e => { throw e; }, ItemTreeManager: { refreshColumns: () => {} } } };
    vm.createContext(context); vm.runInContext(source, context);
    context.ZoteroTitleTranslatorCore = core;
    const api = context.createTitleTranslator('file:///test/').test;
    let actualRequests = 0;
    api.setRequest(async () => { actualRequests++; return '集成测试译文'; });
    api.queueAutomaticTranslation([101, 101, 102]); await api.processAutomaticTranslationQueue();
    assert.equal(actualRequests, 1); assert.ok(ordinary.getField('extra').includes('集成测试译文'));
    assert.equal(integration.Zotero.Items.getAsync ? true : false, true);
    const stale = fixture(103); api.setRequest(async () => { stale.setField('extra', 'titleTranslation: 用户编辑'); return '不应覆盖'; });
    await api.executeTranslationBatch(null, api.classifyItems([stale], false), 'test', { rss: true, valid: work => !core.readTranslation(work.item.getField('extra')) });
    assert.equal(stale.getField('extra'), 'titleTranslation: 用户编辑');
    console.log('RSS behavioral and actual batch integration tests passed.');
}
test().catch(error => { console.error(error); process.exitCode = 1; });
