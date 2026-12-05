const assert = require('node:assert/strict');
const {createRequestDiagnostics, classifyRequestError} = require('../request-diagnostics');
(async () => {
    for (const [error, category] of [
        [{originalError: {status: 429}}, 'rate_limit'], [{status: 503}, 'server'],
        [{status: 401}, 'authentication'], [{message: 'Request timed out'}, 'timeout'],
        [{message: 'JSON parse error'}, 'invalid_json'], [{message: 'empty response'}, 'empty_response'],
        [{message: 'network connection failed'}, 'network'], [{message: 'private title secret'}, 'unknown']
    ]) assert.equal(classifyRequestError(error).category, category);
    const saved = []; let time = 1000;
    const d = createRequestDiagnostics({write: async value => saved.push(value), now: () => time});
    const meta = {provider: 'custom', mode: 'automatic-backfill', inputFingerprint: 'a'.repeat(64), timeoutMs: 60000,
        title: 'private title', key: 'private secret'};
    let release;
    const first = d.trace(meta, () => new Promise(resolve => {release = resolve;}));
    await assert.rejects(d.trace(meta, async () => {time += 150; throw Object.assign(new Error('private secret'), {status: 429});}));
    release('ok'); assert.equal(await first, 'ok');
    await d.flush();
    assert.equal(d.snapshot().failures[0].activeAtStart, 2);
    assert.equal(d.snapshot().failures[0].durationMs, 150);
    assert.equal(d.snapshot().failures[0].category, 'rate_limit');
    assert.ok(!JSON.stringify(saved).includes('private'));
    for (let i = 0; i < 50; i++) await assert.rejects(d.trace(meta, async () => {throw new Error('timeout');}));
    await d.flush();
    assert.equal(d.snapshot().events.length, 40); assert.equal(d.snapshot().failures.length, 16);
    const brokenDisk = createRequestDiagnostics({write: async () => {throw new Error('disk full');}});
    assert.equal(await brokenDisk.trace(meta, async () => 'success'), 'success'); await brokenDisk.flush();
    console.log('Bounded private request diagnostics tests passed.');
})().catch(error => {console.error(error); process.exitCode = 1;});
