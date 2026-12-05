/* Shared RSS/library backfill scheduling. Providers and storage stay upstream. */
(function (root) {
    'use strict';
    function createRSSBackfill(a) {
        const pending = new Map();
        const inFlight = new Set();
        const scheduledScopes = new Set();
        let active = true, generation = 0, scanGeneration = 0, observerID;
        let rateGate = Promise.resolve();
        let originalFromJSON, wrappedFromJSON;
        let ledger;
        try { ledger = JSON.parse(a.pref('rssLedger', '{}')); } catch (_) { ledger = {}; }
        if (!ledger || typeof ledger !== 'object' || Array.isArray(ledger)) ledger = {};
        ledger.failures ||= {};
        const persist = () => a.setPref('rssLedger', JSON.stringify(ledger));
        const progress = a.progress || {enqueue() {}, mark() {}, fail() {}, cancel() {}};
        const progressID = item => `title:${item.id}`;
        const enabled = () => active && !!a.pref('rssBackfillEnabled', true);
        const libraryEnabled = () => active && !!a.pref('libraryBackfillEnabled', true);
        const isFeed = item => !!item && !!a.Zotero.Libraries.get(item.libraryID)?.isFeed;
        const enabledFor = item => isFeed(item) ? enabled() : libraryEnabled();
        const supportedLibrary = library => library && !library.archived && (library.isFeed
            || (['user', 'group'].includes(library.libraryType) && library.editable));
        const limit = () => Math.max(1, Math.min(100, Number(a.pref('rssBatchLimit', 20)) || 20));
        const key = item => `${item.libraryID}/${item.key || item.id}`;
        const titleOf = item => a.core.normalizeOneLine(item.getField('title'));
        function failure(item) {
            const f = ledger.failures[key(item)];
            return f?.title === titleOf(item) ? f : null;
        }
        function eligible(item, ignoreRange = false) {
            if (!item || !supportedLibrary(a.Zotero.Libraries.get(item.libraryID)) || !a.classify([item], false).workItems.length) return false;
            if (ignoreRange) return true;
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
            if (!active || !item || inFlight.has(item.id) || (!manual && !enabledFor(item)) || !eligible(item, manual) || !canRetry(item, manual)) return;
            // Never downgrade an explicitly confirmed manual request.
            pending.set(item.id, manual || pending.get(item.id) || false);
            progress.enqueue([progressID(item)], '文库与 RSS 自动补译');
        }
        async function scan(manual = false, libraryIDs = null, scope = 'rss') {
            const token = generation;
            if (!active) return { candidates: 0, queued: 0 };
            let candidates = [];
            for (const library of a.Zotero.Libraries.getAll()) {
                if (!supportedLibrary(library) || (scope === 'rss' && !library.isFeed) || (scope === 'library' && library.isFeed)) continue;
                if (!manual && !(library.isFeed ? enabled() : libraryEnabled())) continue;
                if (libraryIDs && !libraryIDs.includes(library.id)) continue;
                const ids = await a.Zotero.Items.getAll(library.id, true, false, true);
                for (let i = 0; i < ids.length; i += 100) {
                    const items = await a.Zotero.Items.getAsync(ids.slice(i, i + 100));
                    await a.Zotero.Items.loadDataTypes(items, ['itemData']);
                    candidates.push(...items.filter(item => !inFlight.has(item.id) && eligible(item, manual) && canRetry(item, manual)));
                    await a.delay(0);
                    if (!active || token !== generation) return { cancelled: true };
                }
            }
            return submit(candidates, manual, token);
        }
        function submit(candidates, manual, token) {
            if (!active || token !== generation) return { cancelled: true };
            candidates = [...new Map(candidates.map(item => [item.id, item])).values()];
            if (manual && candidates.length && !a.confirm(candidates.length, Math.min(limit(), candidates.length))) return { cancelled: true };
            candidates.forEach(item => enqueue(item, manual));
            if (pending.size) a.wake();
            if (manual && !candidates.length) a.notice('没有符合范围的待补译条目（失败条目最多尝试 3 次）。');
            return { candidates: candidates.length, queued: candidates.length };
        }
        async function scanIDs(ids) {
            const token = generation, candidates = [];
            ids = [...new Set(ids)];
            for (let i = 0; i < ids.length; i += 100) {
                const items = await a.Zotero.Items.getAsync(ids.slice(i, i + 100));
                await a.Zotero.Items.loadDataTypes(items.filter(Boolean), ['itemData']);
                candidates.push(...items.filter(item => item && !inFlight.has(item.id) && eligible(item, true) && canRetry(item, true)));
                await a.delay(0);
                if (!active || token !== generation) return { cancelled: true };
            }
            return submit(candidates, true, token);
        }
        function scheduleScan(scope = 'rss') {
            scheduledScopes.add(scope);
            const token = ++scanGeneration;
            a.delay(3000).then(() => {
                if (active && token === scanGeneration) {
                    const scopes = [...scheduledScopes]; scheduledScopes.clear();
                    return scan(false, null, scopes.length > 1 ? 'all' : scopes[0]);
                }
            }).catch(() => a.notice('自动补译检查失败；请稍后手动重试。'));
        }
        async function drain() {
            if (!active || a.busy() || !pending.size) return;
            if (a.configurationError()) {
                pending.clear();
                progress.cancel();
                a.notice('翻译服务尚未配置完成，请在配置后手动补译。');
                return;
            }
            const token = generation;
            const entries = [...pending].slice(0, limit());
            entries.forEach(([id]) => pending.delete(id));
            const modes = new Map(entries);
            const loaded = await a.Zotero.Items.getAsync(entries.map(([id]) => id));
            await a.Zotero.Items.loadDataTypes(loaded.filter(Boolean), ['itemData']);
            const items = loaded.filter(item => item && (modes.get(item.id) || enabledFor(item)) && eligible(item, modes.get(item.id)) && canRetry(item, modes.get(item.id)));
            if (a.busy()) {
                if (active && token === generation) entries.forEach(([id, manual]) => pending.set(id, manual || pending.get(id) || false));
                return;
            }
            const classified = a.classify(items, false);
            const workIDs = new Set(classified.workItems.map(work => work.item.id));
            entries.forEach(([id]) => { if (!workIDs.has(id)) progress.mark(`title:${id}`, 'skipped'); });
            if (!classified.workItems.length) return;
            items.forEach(item => inFlight.add(item.id));
            const reported = new Set();
            function report(work, outcome, error) {
                if (reported.has(work.item.id)) return;
                reported.add(work.item.id);
                if (outcome === 'failed') {
                    const f = failure(work.item);
                    const status = Number(error?.status || error?.xmlhttp?.status || 0);
                    const permanent = status >= 400 && status < 500 && status !== 408 && status !== 429;
                    const retry = active && token === generation && enabledFor(work.item)
                        && a.pref('rssRetryEnabled', true) && f && f.attempts < 3 && !permanent;
                    progress.fail(progressID(work.item), !!retry, error?.zttDiagnostic?.summary || '');
                } else progress.mark(progressID(work.item), outcome);
            }
            let results;
            try { results = await a.run(classified, {
                rss: true,
                requestMode: work => modes.get(work.item.id) ? 'manual-backfill' : 'automatic-backfill',
                onItemResult: report,
                valid: ({ item, title }) => active && token === generation && (modes.get(item.id) || enabledFor(item))
                    && eligible(item, modes.get(item.id)) && titleOf(item) === title,
                beforeRequest: async ({ item, title }) => {
                    // Serialize starts while retaining the existing provider concurrency limit.
                    const slot = rateGate.then(() => a.delay(1000));
                    rateGate = slot.catch(() => {});
                    await slot;
                    if (!active || token !== generation || (!modes.get(item.id) && !enabledFor(item)) || !eligible(item, modes.get(item.id)) || titleOf(item) !== title) return false;
                    const previous = failure(item);
                    ledger.failures[key(item)] = { title, attempts: (previous?.attempts || 0) + 1, next: Date.now() + 60000, permanent: false };
                    persist();
                    progress.mark(progressID(item), 'running');
                    return true;
                }
            }); } finally { items.forEach(item => inFlight.delete(item.id)); }
            (results || []).forEach((result, index) => {
                const item = classified.workItems[index].item;
                report(classified.workItems[index], result.status === 'rejected' ? 'failed'
                    : a.core.readTranslation(item.getField('extra')) ? 'succeeded' : 'skipped', result.reason);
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
            if (active && token === generation && a.pref('rssRetryEnabled', true)) {
                const retry = items.filter(item => {
                    const f = failure(item);
                    return enabledFor(item) && f && !f.permanent && f.attempts < 3;
                });
                if (retry.length) a.delay(60000).then(() => {
                    if (!active || token !== generation) return;
                    retry.forEach(item => {
                        if (enabledFor(item) && eligible(item)) enqueue(item);
                        else progress.mark(progressID(item), 'skipped');
                    });
                    if (pending.size) a.wake();
                }).catch(() => {});
            }
        }
        function cancel() {
            generation++; scanGeneration++; pending.clear(); scheduledScopes.clear();
            progress.cancel();
            a.notice('已取消 RSS 与文库补译队列；正在进行的请求结束后不会写入结果。');
        }
        function resetFailures() {
            const count = Object.keys(ledger.failures).length;
            if (!count || !a.confirmReset(count)) return;
            ledger.failures = {}; persist();
            a.notice('已重置补译失败记录，可手动补译。');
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
                    if (type === 'item' && (event === 'add' || event === 'modify')) {
                        const items = await a.Zotero.Items.getAsync(ids);
                        await a.Zotero.Items.loadDataTypes(items.filter(Boolean), ['itemData']);
                        items.filter(item => item && (isFeed(item)
                            ? event === 'add' && a.pref('rssNewItems', true)
                            : true)).forEach(item => enqueue(item));
                        if (pending.size) a.wake();
                    }
                } catch (_) { a.notice('自动补译事件检查失败；请稍后手动重试。'); }
            } }, ['item', 'feed'], 'ztt-rss-backfill');
            if (enabled() && a.pref('rssOnStartup', true)) scheduleScan();
            if (libraryEnabled() && a.pref('libraryOnStartup', true)) scheduleScan('library');
        }
        function stop() {
            active = false; generation++; scanGeneration++; pending.clear(); scheduledScopes.clear();
            if (observerID) a.Zotero.Notifier.unregisterObserver(observerID);
            if (a.Zotero.FeedItem.prototype.fromJSON === wrappedFromJSON) a.Zotero.FeedItem.prototype.fromJSON = originalFromJSON;
        }
        return { start, stop, scan, scanIDs, drain, cancel, resetFailures, isFeed,
            managesTitle: item => !isFeed(item) && libraryEnabled(),
            hasWork: () => pending.size > 0 };
    }
    root.createRSSBackfill = createRSSBackfill;
    if (typeof module !== 'undefined') module.exports = { createRSSBackfill };
})(this);
