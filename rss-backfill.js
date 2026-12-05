/* RSS scheduling only. Providers, terminology, storage and concurrency stay upstream. */
(function (root) {
    'use strict';
    function createRSSBackfill(a) {
        const pending = new Map();
        let active = true, generation = 0, scanGeneration = 0, observerID;
        let rateGate = Promise.resolve();
        let originalFromJSON, wrappedFromJSON;
        let ledger;
        try { ledger = JSON.parse(a.pref('rssLedger', '{}')); } catch (_) { ledger = {}; }
        if (!ledger || typeof ledger !== 'object' || Array.isArray(ledger)) ledger = {};
        ledger.failures ||= {};
        const persist = () => a.setPref('rssLedger', JSON.stringify(ledger));
        const enabled = () => active && !!a.pref('rssBackfillEnabled', true);
        const isFeed = item => !!item && !!a.Zotero.Libraries.get(item.libraryID)?.isFeed;
        const limit = () => Math.max(1, Math.min(100, Number(a.pref('rssBatchLimit', 20)) || 20));
        function dayBudget() {
            const day = new Date().toLocaleDateString('sv-SE');
            if (ledger.day !== day) { ledger.day = day; ledger.used = 0; }
            const configured = Number(a.pref('rssDailyLimit', 20));
            const cap = Number.isFinite(configured) ? Math.min(1000, Math.max(1, configured || 20)) : 20;
            return Math.max(0, cap - (Number(ledger.used) || 0));
        }
        const key = item => `${item.libraryID}/${item.key || item.id}`;
        const titleOf = item => a.core.normalizeOneLine(item.getField('title'));
        function failure(item) {
            const f = ledger.failures[key(item)];
            return f?.title === titleOf(item) ? f : null;
        }
        function eligible(item) {
            if (!isFeed(item) || !a.classify([item], false).workItems.length) return false;
            const days = Number(a.pref('rssRangeDays', 0));
            // Receipt time, deliberately independent of publication date.
            if (days > 0) {
                const added = a.Zotero.Date.sqlToDate(item.dateAdded, true)?.getTime();
                if (!Number.isFinite(added) || added < Date.now() - days * 86400000) return false;
            }
            return true;
        }
        function canRetry(item, manual = false) {
            const f = failure(item);
            if (!f) return true;
            return f.attempts < 3 && (manual || (a.pref('rssRetryEnabled', true) && !f.permanent && Date.now() >= f.next));
        }
        function enqueue(item, manual = false) {
            if (!active || (!manual && !enabled()) || !eligible(item) || !canRetry(item, manual)) return;
            // Never downgrade an explicitly confirmed manual request.
            pending.set(item.id, manual || pending.get(item.id) || false);
        }
        async function scan(manual = false, feedIDs = null) {
            const token = generation;
            if (!active || (!manual && !enabled())) return { candidates: 0, queued: 0 };
            let candidates = [];
            for (const feed of a.Zotero.Feeds.getAll()) {
                if (feedIDs && !feedIDs.includes(feed.id)) continue;
                const ids = await a.Zotero.Items.getAll(feed.id, true, false, true);
                for (let i = 0; i < ids.length; i += 100) {
                    const items = await a.Zotero.Items.getAsync(ids.slice(i, i + 100));
                    await a.Zotero.Items.loadDataTypes(items, ['itemData']);
                    candidates.push(...items.filter(item => eligible(item) && canRetry(item, manual)));
                    await a.delay(0);
                    if (!active || token !== generation || (!manual && !enabled())) return { cancelled: true };
                }
            }
            const cap = manual ? limit() : Math.min(limit(), dayBudget());
            if (manual && candidates.length && !a.confirm(candidates.length, Math.min(cap, candidates.length))) return { cancelled: true };
            candidates.slice(0, cap).forEach(item => enqueue(item, manual));
            if (candidates.length > cap) a.notice(`RSS 待补译 ${candidates.length} 条，本次最多 ${cap} 条。可调整限额或手动继续。`);
            if (pending.size) a.wake();
            if (manual && !candidates.length) a.notice('RSS 没有符合范围的待补译条目（失败条目最多尝试 3 次）。');
            return { candidates: candidates.length, queued: Math.min(cap, candidates.length) };
        }
        function scheduleScan(feedIDs = null) {
            const token = ++scanGeneration;
            a.delay(3000).then(() => {
                if (active && token === scanGeneration) return scan(false, feedIDs);
            }).catch(() => a.notice('RSS 检查失败；请稍后手动重试。'));
        }
        async function drain() {
            if (!active || a.busy() || !pending.size) return;
            if (a.configurationError()) {
                pending.clear();
                a.notice('翻译服务尚未配置完成，请在配置后手动补译。');
                return;
            }
            const token = generation;
            const entries = [...pending].slice(0, limit());
            entries.forEach(([id]) => pending.delete(id));
            const modes = new Map(entries);
            const loaded = await a.Zotero.Items.getAsync(entries.map(([id]) => id));
            await a.Zotero.Items.loadDataTypes(loaded.filter(Boolean), ['itemData']);
            const items = loaded.filter(item => item && (modes.get(item.id) || enabled()) && eligible(item) && canRetry(item, modes.get(item.id)));
            if (a.busy()) {
                if (active && token === generation) entries.forEach(([id, manual]) => pending.set(id, manual || pending.get(id) || false));
                return;
            }
            const classified = a.classify(items, false);
            const results = await a.run(classified, {
                rss: true,
                valid: ({ item, title }) => active && token === generation && (modes.get(item.id) || enabled())
                    && eligible(item) && titleOf(item) === title,
                beforeRequest: async ({ item, title }) => {
                    // Serialize starts while retaining the existing provider concurrency limit.
                    const slot = rateGate.then(() => a.delay(1000));
                    rateGate = slot.catch(() => {});
                    await slot;
                    if (!active || token !== generation || (!modes.get(item.id) && !enabled()) || !eligible(item) || titleOf(item) !== title) return false;
                    if (!modes.get(item.id) && dayBudget() <= 0) return false;
                    dayBudget();
                    ledger.used++;
                    const previous = failure(item);
                    ledger.failures[key(item)] = { title, attempts: (previous?.attempts || 0) + 1, next: Date.now() + 60000, permanent: false };
                    persist();
                    return true;
                }
            });
            (results || []).forEach((result, index) => {
                const item = classified.workItems[index].item;
                if (a.core.readTranslation(item.getField('extra'))) delete ledger.failures[key(item)];
                else if (result.status === 'rejected') {
                    const f = failure(item);
                    if (f) {
                        const status = Number(result.reason?.status || result.reason?.xmlhttp?.status || 0);
                        f.permanent = status >= 400 && status < 500 && status !== 408 && status !== 429;
                    }
                }
            });
            persist();
            if (active && token === generation && enabled() && a.pref('rssRetryEnabled', true) && dayBudget() > 0) {
                const retry = items.filter(item => {
                    const f = failure(item);
                    return f && !f.permanent && f.attempts < 3;
                });
                if (retry.length) a.delay(60000).then(() => {
                    if (!active || token !== generation || !enabled()) return;
                    retry.forEach(item => enqueue(item));
                    if (pending.size) a.wake();
                }).catch(() => {});
            }
        }
        function cancel() {
            generation++; scanGeneration++; pending.clear();
            a.notice('已取消 RSS 队列；正在进行的请求结束后不会写入结果。');
        }
        function resetFailures() {
            const count = Object.keys(ledger.failures).length;
            if (!count || !a.confirmReset(count)) return;
            ledger.failures = {}; persist();
            a.notice('已重置 RSS 失败记录；每日已用额度不变。可手动补译。');
        }
        function protectTranslations() {
            const proto = a.Zotero.FeedItem.prototype;
            originalFromJSON = proto.fromJSON;
            wrappedFromJSON = function (json, ...args) {
                // Feed refresh replaces Extra. Preserve only existing translation keys,
                // leaving upstream metadata and the feed's isTranslated flag untouched.
                let extra = json.extra || '';
                let old = '';
                // New FeedItem instances have no item type/data before fromJSON.
                // Do not read fields on these partially initialized objects.
                if (this.id) {
                    try { old = this.getField('extra') || ''; }
                    catch (_) { /* External callers may supply an unloaded item. */ }
                }
                const title = a.core.readTranslation(old);
                const abstract = a.core.readAbstractTranslation(old);
                if (title) extra = a.core.writeTranslation(extra, title);
                if (abstract) extra = a.core.writeAbstractTranslation(extra, abstract);
                return originalFromJSON.call(this, title || abstract ? { ...json, extra } : json, ...args);
            };
            proto.fromJSON = wrappedFromJSON;
        }
        function start() {
            protectTranslations();
            observerID = a.Zotero.Notifier.registerObserver({ async notify(event, type, ids) {
                try {
                    if (!active) return;
                    if (type === 'feed' && event === 'statusChanged') {
                        // The start event is awaited by Zotero before metadata parsing.
                        // Load Extra first so the synchronous fromJSON guard can preserve it.
                        for (const id of ids) {
                            if (!a.Zotero.Feeds.get(id)?.updating) continue;
                            const itemIDs = await a.Zotero.Items.getAll(id, true, false, true);
                            for (let i = 0; i < itemIDs.length; i += 100) {
                                const items = await a.Zotero.Items.getAsync(itemIDs.slice(i, i + 100));
                                await a.Zotero.Items.loadDataTypes(items, ['itemData']);
                                await a.delay(0);
                            }
                        }
                    }
                    if (type === 'feed' && event === 'statusChanged' && enabled() && a.pref('rssAfterRefresh', true)) {
                        // Zotero emits this twice: only the second event has updating=false.
                        if (ids.some(id => !a.Zotero.Feeds.get(id)?.updating)) scheduleScan();
                    }
                    if (type === 'item' && event === 'add' && enabled() && a.pref('rssNewItems', true)) {
                        const items = await a.Zotero.Items.getAsync(ids);
                        await a.Zotero.Items.loadDataTypes(items.filter(Boolean), ['itemData']);
                        items.forEach(item => enqueue(item));
                        if (pending.size) a.wake();
                    }
                } catch (_) { a.notice('RSS 事件检查失败；请稍后手动重试。'); }
            } }, ['item', 'feed'], 'ztt-rss-backfill');
            if (enabled() && a.pref('rssOnStartup', true)) scheduleScan();
        }
        function stop() {
            active = false; generation++; scanGeneration++; pending.clear();
            if (observerID) a.Zotero.Notifier.unregisterObserver(observerID);
            if (a.Zotero.FeedItem.prototype.fromJSON === wrappedFromJSON) a.Zotero.FeedItem.prototype.fromJSON = originalFromJSON;
        }
        return { start, stop, scan, drain, cancel, resetFailures, isFeed, hasWork: () => pending.size > 0 };
    }
    root.createRSSBackfill = createRSSBackfill;
    if (typeof module !== 'undefined') module.exports = { createRSSBackfill };
})(this);
