const assert = require('node:assert/strict');
const {createRSSRefreshScheduler, refreshSlots} = require('../rss-refresh-scheduler');
const time = value => Date.parse(value + '+08:00');
function harness(prefs = {}, initial = '2026-12-08T11:00:00') {
    let clock = time(initial), calls = 0, nativeSchedules = 0, nativePauses = 0;
    const timers = new Map(), observers = new Map(), errors = [];
    const feed = {refreshInterval: 1440, lastCheckError: null,
        waitForDataLoad: async () => {}, updateFeed: async () => {calls++;}};
    const Feeds = {getAll: () => [feed], updateFeeds: async () => {throw new Error('Native automatic updater must be intercepted');},
        scheduleNextFeedCheck: async () => {nativeSchedules++;}, pause: async () => {
            nativePauses++;
            let resumed = false;
            return {resume() {if (resumed) return; resumed = true; if (!--nativePauses) Feeds.scheduleNextFeedCheck();}};
        }};
    const originals = {...Feeds};
    const scheduler = createRSSRefreshScheduler({Feeds, pref: (key, fallback) => prefs[key] ?? fallback,
        setPref: (key, value) => {prefs[key] = value;}, now: () => clock,
        setTimer: (callback, delay) => {const id = Symbol(); timers.set(id, {callback, delay}); return id;},
        clearTimer: id => timers.delete(id),
        observers: {addObserver: (value, topic) => observers.set(topic, value), removeObserver: (_, topic) => observers.delete(topic)},
        onError: error => errors.push(error.message)});
    return {scheduler, Feeds, feed, originals, prefs, timers, observers, errors,
        at: value => {clock = time(value);}, calls: () => calls, nativeSchedules: () => nativeSchedules};
}
(async () => {
    assert.deepEqual(refreshSlots(time('2026-12-08T11:59:59')), {latest: time('2026-12-07T18:00:00'), next: time('2026-12-08T12:00:00')});
    assert.deepEqual(refreshSlots(time('2026-12-08T12:00:00')), {latest: time('2026-12-08T12:00:00'), next: time('2026-12-08T18:00:00')});
    assert.deepEqual(refreshSlots(time('2026-12-08T18:00:00')), {latest: time('2026-12-08T18:00:00'), next: time('2026-12-09T12:00:00')});
    const h = harness(); await h.scheduler.start();
    assert.equal(h.calls(), 1); // Missing history: one catch-up, not one per missed slot.
    await h.Feeds.updateFeeds(); assert.equal(h.calls(), 1);
    assert.equal(h.feed.refreshInterval, 1440);
    assert.equal(h.nativeSchedules(), 0);
    h.at('2026-12-08T12:00:00'); await h.Feeds.updateFeeds(); assert.equal(h.calls(), 2);
    h.at('2026-12-08T19:00:00'); h.observers.get('wake_notification').observe();
    await h.scheduler.check(); assert.equal(h.calls(), 3);
    await h.scheduler.check(); assert.equal(h.calls(), 3);
    // Manual refresh stays callable and does not move the fixed schedule.
    const slot = h.prefs.rssRefreshLastSlot;
    await h.feed.updateFeed(); assert.equal(h.prefs.rssRefreshLastSlot, slot);
    h.scheduler.stop();
    for (const name of ['pause','updateFeeds','scheduleNextFeedCheck']) assert.equal(h.Feeds[name], h.originals[name]);
    assert.equal(h.timers.size, 0); assert.equal(h.observers.size, 0); assert.equal(h.nativeSchedules(), 1);
    const restart = harness(h.prefs, '2026-12-08T20:00:00'); await restart.scheduler.start(); assert.equal(restart.calls(), 0); restart.scheduler.stop();
    const days = harness(h.prefs, '2026-12-12T19:00:00'); await days.scheduler.start(); assert.equal(days.calls(), 1); days.scheduler.stop();
    const disabled = harness({rssFixedRefreshEnabled: false}); await disabled.scheduler.start();
    assert.equal(disabled.calls(), 0); assert.equal(disabled.Feeds.updateFeeds, disabled.originals.updateFeeds);
    const asleep = harness({rssRefreshLastSlot: String(time('2026-12-07T18:00:00'))});
    await asleep.scheduler.start(); asleep.at('2026-12-08T19:00:00');
    await asleep.scheduler.check('wake'); assert.equal(asleep.calls(), 1); // Missed noon and evening collapse to one.
    asleep.scheduler.stop();
    const heartbeat = harness({rssRefreshLastSlot: String(time('2026-12-07T18:00:00'))});
    await heartbeat.scheduler.start(); heartbeat.at('2026-12-08T19:00:00');
    const pendingTimer = [...heartbeat.timers.values()][0];
    assert.ok(pendingTimer.delay <= 60000);
    pendingTimer.callback(); await heartbeat.scheduler.check(); assert.equal(heartbeat.calls(), 1);
    heartbeat.scheduler.stop();
    const empty = harness(); empty.Feeds.getAll = () => [];
    await empty.scheduler.start(); assert.equal(empty.prefs.rssRefreshLastSlot, undefined); empty.scheduler.stop();
    const blocked = harness(); await blocked.scheduler.start();
    const pauser = await blocked.Feeds.pause(); blocked.at('2026-12-08T12:00:00');
    await blocked.scheduler.check(); assert.equal(blocked.calls(), 1);
    pauser.resume(); pauser.resume(); await blocked.scheduler.check(); assert.equal(blocked.calls(), 2);
    blocked.scheduler.stop();
    const previouslyPaused = harness(); const oldPauser = await previouslyPaused.Feeds.pause();
    await previouslyPaused.scheduler.start(); assert.equal(previouslyPaused.calls(), 0);
    oldPauser.resume(); await previouslyPaused.scheduler.check(); assert.equal(previouslyPaused.calls(), 1);
    previouslyPaused.scheduler.stop();
    const fail = harness();
    fail.feed.updateFeed = async () => {throw new Error('private feed URL');};
    let remaining = 0;
    fail.Feeds.getAll = () => [fail.feed, {waitForDataLoad: async () => {}, updateFeed: async () => {remaining++;}}];
    await fail.scheduler.start(); assert.equal(remaining, 1); assert.equal(fail.scheduler.snapshot().lastResult.failed, 1);
    assert.ok(!fail.errors.join().includes('private')); await fail.scheduler.check(); assert.equal(remaining, 1); fail.scheduler.stop();
    const inFlight = harness(); let release;
    inFlight.feed.updateFeed = () => new Promise(resolve => {release = resolve;});
    const starting = inFlight.scheduler.start();
    for (let i = 0; i < 5; i++) await Promise.resolve();
    const concurrent = inFlight.scheduler.check(); assert.equal(inFlight.scheduler.snapshot().running, true);
    inFlight.scheduler.stop(); release(); await Promise.all([starting, concurrent]);
    assert.equal(inFlight.prefs.rssRefreshLastSlot, undefined); assert.equal(inFlight.timers.size, 0);
    console.log('Fixed Beijing RSS slots, missed-slot catch-up, pause, dedup and restoration tests passed.');
})().catch(error => {console.error(error); process.exitCode = 1;});
