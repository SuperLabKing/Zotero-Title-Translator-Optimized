const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const core = require('../core');
const source = fs.readFileSync('bootstrap.js', 'utf8');
const context = {
    createRSSBackfill: require('../rss-backfill').createRSSBackfill,
    createRSSRefreshScheduler: require('../rss-refresh-scheduler').createRSSRefreshScheduler,
    createRequestDiagnostics: require('../request-diagnostics').createRequestDiagnostics,
    createTranslationProgress: require('../translation-progress').createTranslationProgress,
    Services: {prompt: {confirmEx: () => 1}},
    Zotero: {Prefs: {get: () => undefined}, getMainWindow: () => null,
        ItemTreeManager: {refreshColumns() {}},
        ItemPaneManager: {registerInfoRow(option) {rows.push(option); return 'own';}, refreshInfoRow() {}}}
};
const rows = [];
vm.runInNewContext(source.replace('backfillRSS: () => rss.scan(true),',
    'registerTitleInfoRow, saveTitleInfoRow, backfillRSS: () => rss.scan(true),'), context);
context.ZoteroTitleTranslatorCore = core;
const api = context.createTitleTranslator('file:///fixture/');
(async () => {
    api.registerTitleInfoRow(); api.registerTitleInfoRow();
    assert.equal(rows.length, 1);
    const row = rows[0];
    assert.equal(row.pluginID, 'zotero-title-translator@zhouyi654.github.io');
    assert.equal(row.position, 'start');
    let extra = 'ZoteroTitleTranslation: 原有译文\nabstractTranslation: 原有摘要', saves = 0;
    const item = {isRegularItem: () => true, isEditable: () => true,
        getField: () => extra, setField(key, val) {assert.equal(key, 'extra'); extra = val;},
        async saveTx() {saves++;}};
    assert.equal(row.onGetData({item}), '原有译文');
    row.onSetData({item, editable: false, value: '只读'});
    await api.saveTitleInfoRow(item, '');
    assert.equal(saves, 0);
    await api.saveTitleInfoRow(item, '修订译题');
    assert.equal(core.readTranslation(extra), '修订译题');
    assert.equal(core.readAbstractTranslation(extra), '原有摘要');
    const saved = extra;
    await assert.rejects(api.saveTitleInfoRow({...item, saveTx: async () => {throw Error('failure');}}, '失败'));
    assert.equal(extra, saved);
    let enabled, editable;
    row.onItemChange({item: {...item, isEditable: () => false}, editable: true,
        setEnabled: v => enabled = v, setEditable: v => editable = v});
    assert.ok(enabled && !editable);
    context.Services.prompt.confirmEx = () => 0;
    await api.saveTitleInfoRow(item, '');
    assert.equal(core.readTranslation(extra), '');
    assert.equal(core.readAbstractTranslation(extra), '原有摘要');
    console.log('Built-in title info row editing, cancellation, read-only and rollback passed.');
})().catch(e => {console.error(e); process.exitCode = 1;});
