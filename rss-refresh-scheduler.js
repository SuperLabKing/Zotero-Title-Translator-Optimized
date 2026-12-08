/* Fixed Beijing-time RSS refreshes. Native feed settings are never rewritten. */
(function (root) {
    'use strict';
    const DAY = 86400000, OFFSET = 8 * 3600000;
    function refreshSlots(time) {
        const day = Math.floor((time + OFFSET) / DAY) * DAY - OFFSET;
        const noon = day + 12 * 3600000, evening = day + 18 * 3600000;
        return time < noon ? {latest: evening - DAY, next: noon}
            : time < evening ? {latest: noon, next: evening}
                : {latest: evening, next: noon + DAY};
    }
    function createRSSRefreshScheduler(a) {
        const now = a.now || Date.now;
        const feeds = a.Feeds;
        let active = false, installed = false, timer = null, running = null, paused = 0;
        let originals, wrappers, observerRegistered = false, nativeReady = false;
        let lastSlot = Number(a.pref('rssRefreshLastSlot', '0')) || 0;
        let lastResult = null;
        const snapshot = () => ({enabled: active, running: !!running, paused: active && (paused > 0 || !nativeReady),
            lastSlot, nextSlot: refreshSlots(now()).next, lastResult});
        function arm() {
            if (timer !== null) a.clearTimer(timer);
            timer = null;
            if (!active || !installed) return;
            // A heartbeat also catches resume/clock changes when no wake notification arrives.
            const delay = Math.max(100, Math.min(60000, refreshSlots(now()).next - now()));
            timer = a.setTimer(() => {timer = null; check('timer').catch(a.onError);}, delay);
        }
        async function refresh(slot, reason) {
            const result = {slot, reason, checked: 0, failed: 0};
            for (const feed of feeds.getAll()) {
                if (!active || paused || !nativeReady) return;
                try {
                    await feed.waitForDataLoad('item');
                    if (!active || paused || !nativeReady) return;
                    // updateFeed deduplicates an already running refresh of the same feed.
                    await feed.updateFeed();
                    result.checked++;
                    if (feed.lastCheckError) result.failed++;
                } catch (_) {result.checked++; result.failed++;}
            }
            if (!active || paused || !nativeReady || !result.checked) return;
            // Mark the latest missed slot once, even if individual feeds failed.
            // Retrying a failed RSS source remains an explicit manual action/next round.
            lastSlot = Math.max(lastSlot, slot);
            lastResult = result;
            a.setPref('rssRefreshLastSlot', String(lastSlot));
            if (result.failed) a.onError(new Error(`RSS 定时刷新完成：${result.failed} 个订阅未能成功更新，可手动刷新重试。`));
        }
        function check(reason = 'check') {
            if (!active || !installed) return Promise.resolve();
            if (running) return running;
            const slot = refreshSlots(now()).latest;
            if (paused || !nativeReady || slot <= lastSlot) {arm(); return Promise.resolve();}
            // Install the lock before executing any feed callback.
            running = Promise.resolve().then(() => refresh(slot, reason))
                .finally(() => {running = null; arm();});
            return running;
        }
        const wakeObserver = {observe: () => {check('wake').catch(a.onError);}};
        async function start() {
            if (active || !a.pref('rssFixedRefreshEnabled', true)) return;
            if (!feeds?.pause || !feeds.updateFeeds || !feeds.scheduleNextFeedCheck) {
                a.onError(new Error('当前 Zotero 不支持固定 RSS 调度，保留原生刷新方式。'));
                return;
            }
            active = true;
            originals = {pause: feeds.pause, updateFeeds: feeds.updateFeeds,
                scheduleNextFeedCheck: feeds.scheduleNextFeedCheck};
            // Clear a native timer that may already have been armed before add-on startup.
            let token;
            try {token = await originals.pause.call(feeds);}
            catch (error) {active = false; throw error;}
            if (!active) {token.resume(); return;}
            wrappers = {
                updateFeeds: () => check('native'),
                // Native resume calls this only after its pause tokens are released.
                scheduleNextFeedCheck: async () => {nativeReady = true; arm();},
                pause: async function (...args) {
                    paused++;
                    try {
                        const token = await originals.pause.apply(this, args);
                        let resumed = false;
                        return {resume() {
                            if (resumed) return;
                            resumed = true;
                            try {token.resume();} finally {
                                paused--;
                                if (active) check('resume').catch(a.onError);
                            }
                        }};
                    } catch (error) {paused--; throw error;}
                }
            };
            Object.assign(feeds, wrappers);
            installed = true;
            try {
                token.resume();
                a.observers.addObserver(wakeObserver, 'wake_notification');
                observerRegistered = true;
                await check('startup');
            } catch (error) {stop(); throw error;}
        }
        function stop() {
            active = false;
            if (timer !== null) a.clearTimer(timer);
            timer = null;
            if (observerRegistered) a.observers.removeObserver(wakeObserver, 'wake_notification');
            observerRegistered = false;
            if (installed) {
                for (const name of Object.keys(originals)) {
                    if (feeds[name] === wrappers[name]) feeds[name] = originals[name];
                }
                installed = false;
                Promise.resolve(feeds.scheduleNextFeedCheck()).catch(a.onError);
            }
        }
        return {start, stop, check, snapshot};
    }
    root.createRSSRefreshScheduler = createRSSRefreshScheduler;
    if (typeof module !== 'undefined') module.exports = {createRSSRefreshScheduler, refreshSlots};
})(this);
