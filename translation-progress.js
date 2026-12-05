/* Counts unique work items across batches; retries remain unfinished work. */
(function (root) {
    function createTranslationProgress(render = () => {}) {
        let items = new Map(), phase = 'idle', failedRequests = 0, label = '', lastError = '';
        function snapshot() {
            const counts = {queued: 0, running: 0, waiting: 0, succeeded: 0, failed: 0, skipped: 0};
            for (const state of items.values()) counts[state]++;
            const done = counts.succeeded + counts.failed + counts.skipped;
            return {phase, label, total: items.size, done, remaining: items.size - done,
                success: counts.succeeded, failed: counts.failed, failedRequests, skipped: counts.skipped,
                retrying: counts.waiting, lastError};
        }
        function emit() {
            const value = snapshot();
            if (phase === 'running' && value.done === value.total) phase = 'done';
            try { render(snapshot()); } catch (_) { /* UI must never stop translation. */ }
        }
        function enqueue(ids, scope = '翻译') {
            if (!ids.length) return;
            if (phase !== 'running') { items = new Map(); failedRequests = 0; label = scope; lastError = ''; }
            phase = 'running';
            for (const id of ids) {
                if (!items.has(id) || items.get(id) === 'waiting' || items.get(id) === 'failed') items.set(id, 'queued');
            }
            emit();
        }
        function mark(id, state) {
            if (phase !== 'running' || !items.has(id)) return;
            // A manual translation may finish an item also present in the auto queue.
            if (items.get(id) === 'succeeded' && state === 'skipped') return;
            items.set(id, state); emit();
        }
        function fail(id, willRetry, summary = '') {
            if (phase !== 'running' || !items.has(id)) return;
            lastError = String(summary);
            failedRequests++; items.set(id, willRetry ? 'waiting' : 'failed'); emit();
        }
        function cancel() { if (phase === 'running') { phase = 'cancelled'; emit(); } }
        return {enqueue, mark, fail, cancel, snapshot};
    }
    root.createTranslationProgress = createTranslationProgress;
    if (typeof module !== 'undefined') module.exports = {createTranslationProgress};
})(this);
