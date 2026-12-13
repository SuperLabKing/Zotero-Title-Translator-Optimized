/* Local bounded diagnostics: no titles, prompts, keys, URLs or response bodies. */
(function (root) {
    function classifyRequestError(error) {
        const chain = []; let current = error;
        for (let i = 0; current && i < 4; i++, current = current.originalError || current.cause) chain.push(current);
        let status = 0;
        for (const e of chain) {
            const value = Number(e.status || e.statusCode || e.xmlhttp?.status || e.xmlHttpRequest?.status || e.response?.status || 0);
            if (Number.isInteger(value) && value >= 100 && value <= 599) {status = value; break;}
        }
        const text = chain.map(e => `${e.name || ''} ${e.message || ''}`).join(' ');
        let category = 'unknown', summary = '未分类错误';
        if (/翻译输出被截断/.test(text)) {category = 'incomplete'; summary = '译文被截断或未正常结束，未保存';}
        else if (/未取得可信的最终译题/.test(text)) {category = 'invalid_title'; summary = '疑似思考内容或缺少中文译题，未保存';}
        else if (status === 429) {category = 'rate_limit'; summary = '服务限流（HTTP 429）';}
        else if (status === 401 || status === 403) {category = 'authentication'; summary = `鉴权或权限错误（HTTP ${status}）`;}
        else if (status === 402) {category = 'quota'; summary = '账户额度不足（HTTP 402）';}
        else if (status >= 500) {category = 'server'; summary = `服务端错误（HTTP ${status}）`;}
        else if (status >= 400) {category = 'request'; summary = `请求被拒绝（HTTP ${status}）`;}
        else if (/timed?\s*out|timeout|超时/i.test(text)) {category = 'timeout'; summary = '请求超时';}
        else if (/JSON|SyntaxError|解析/.test(text)) {category = 'invalid_json'; summary = '返回内容无法解析';}
        else if (/没有返回|为空|empty|no.*content|无效.*译|未返回/i.test(text)) {category = 'empty_response'; summary = '服务没有返回有效译文';}
        else if (/network|connection|连接|网络|NS_ERROR_NET|NS_ERROR_CONNECTION/i.test(text)) {category = 'network'; summary = '网络连接错误';}
        return {status, category, summary};
    }
    function createRequestDiagnostics({write = async () => {}, now = () => Date.now()} = {}) {
        const events = [], failures = []; let active = 0, sequence = 0, writes = Promise.resolve();
        function snapshot() {return {schemaVersion: 1, events: events.slice(), failures: failures.slice()};}
        function record(event) {
            events.push(event); if (events.length > 40) events.shift();
            if (event.outcome === 'failure') {failures.push(event); if (failures.length > 16) failures.shift();}
            const value = snapshot(); writes = writes.catch(() => {}).then(() => write(value)).catch(() => {});
        }
        async function trace(meta, operation) {
            const started = now(), concurrency = ++active;
            // Strict field allowlist; never serialize errors or caller metadata.
            const base = {sequence: ++sequence, at: new Date(started).toISOString(),
                provider: String(meta.provider || '').replace(/[^a-z]/g, '').slice(0, 24),
                mode: ['automatic-backfill','manual-backfill','automatic-import','manual-title','manual-abstract'].includes(meta.mode) ? meta.mode : 'unknown',
                kind: meta.kind === 'abstract' ? 'abstract' : 'title',
                inputFingerprint: /^[a-f0-9]{64}$/.test(meta.inputFingerprint || '') ? meta.inputFingerprint : '',
                timeoutMs: Math.max(0, Number(meta.timeoutMs) || 0), activeAtStart: concurrency};
            try {
                const value = await operation();
                record({...base, durationMs: Math.max(0, now() - started), outcome: 'success'});
                return value;
            } catch (error) {
                const event = {...base, durationMs: Math.max(0, now() - started), outcome: 'failure', ...classifyRequestError(error)};
                record(event);
                try {error.zttDiagnostic = event;} catch (_) {}
                throw error;
            } finally {active--;}
        }
        return {trace, snapshot, flush: () => writes};
    }
    root.createRequestDiagnostics = createRequestDiagnostics;
    if (typeof module !== 'undefined') module.exports = {createRequestDiagnostics, classifyRequestError};
})(this);
