/* Loaded only as a separate test add-on in an isolated, credential-free profile. */
var testTask;
async function startup() {
    testTask = run().catch(async error => {
        await IOUtils.writeJSON(Zotero.Prefs.get('extensions.zttTest.output', true), { passed: false, error: String(error), stack: error.stack });
    });
}
function shutdown() {}
function install() {}
function uninstall() {}
async function run() {
    await Zotero.initializationPromise;
    const output = Zotero.Prefs.get('extensions.zttTest.output', true);
    await IOUtils.writeJSON(output, { stage: 'initialized', version: Zotero.version });
    const prefix = 'extensions.zotero.titleTranslator.';
    const set = (name, value) => Zotero.Prefs.set(prefix + name, value, true);
    const base = Zotero.Prefs.get('extensions.zttTest.base', true);
    const report = { version: Zotero.version, checks: [] };
    const check = (name, ok, detail = null) => {
        report.checks.push({ name, passed: !!ok, detail });
        if (!ok) throw new Error(name + ': ' + JSON.stringify(detail));
    };
    const wait = async predicate => {
        for (let i = 0; i < 320; i++) { if (await predicate()) return; await Zotero.Promise.delay(250); }
        throw new Error('Timed out waiting for translation');
    };
    const state = async changes => JSON.parse((await Zotero.HTTP.request(changes ? 'POST' : 'GET', base + '/control', changes ? { body: JSON.stringify(changes), headers: { 'Content-Type': 'application/json' } } : {})).responseText);
    const count = async () => (await state()).calls;
    await wait(() => Zotero.ZoteroTitleTranslator);
    const { AddonManager } = ChromeUtils.importESModule('resource://gre/modules/AddonManager.sys.mjs');
    const addon = await AddonManager.getAddonByID('zotero-title-translator@zhouyi654.github.io');
    check('installed custom XPI', addon.version === '0.3.12.11', addon.version);
    set('showCompletionNotification', false);
    const feeds = Zotero.Feeds.getAll();
    if (Zotero.Prefs.get('extensions.zttTest.phase', true) === 2) {
        const items = await Zotero.Items.getAll(feeds[0].id, true, false);
        await Zotero.Items.loadDataTypes(items, ['itemData']);
        const last = items.find(i => i.getField('title').includes('restart-fixture'));
        await wait(() => /titleTranslation:/.test(last.getField('extra')));
        check('full Zotero restart startup backfill', true);
        const regular = await Zotero.Items.getAll(Zotero.Libraries.userLibraryID, true, false);
        await Zotero.Items.loadDataTypes(regular, ['itemData']);
        const savedSidebar = regular.find(i => i.getField('title') === 'Sidebar fixture');
        check('native edit persists after full restart', savedSidebar?.getField('extra').includes('人工校正译题'));
        const libraryLast = regular.find(i => i.getField('title').includes('library-restart-fixture'));
        await wait(() => /titleTranslation:/.test(libraryLast.getField('extra')));
        check('full restart backfills ordinary library history', true);
        const preserved = items.find(i => i.getField('title').includes('fixture-5 '));
        await feeds[0].updateFeed();
        check('refresh after full restart preserves old translations', preserved.getField('extra').includes('原有标题译文'));
        check('fixed refresh enabled after full restart', Zotero.ZoteroTitleTranslator.getRSSRefreshSchedule().enabled);
        report.passed = true; report.calls = await count();
        await IOUtils.writeJSON(output, report);
        return;
    }
    set('provider', 'custom'); set('customBaseURL', base + '/v1'); set('customModel', 'mock');
    set('sourceLanguageCode', 'en'); set('rssBackfillEnabled', false);
    set('libraryBackfillEnabled', false);
    set('rssDailyLimit', 100); set('rssBatchLimit', 20); set('autoTranslateOnAdd', true);
    set('autoTranslateDelaySeconds', 1);
    set('autoTranslateOnAdd', false);
    const sidebarItem = new Zotero.Item('journalArticle');
    sidebarItem.setField('title', 'Sidebar fixture');
    sidebarItem.setField('extra', 'titleTranslation: 历史译题\nabstractTranslation: 保留摘要\nDOI: 10/local');
    await sidebarItem.saveTx();
    const win = Zotero.getMainWindow();
    {
        set('terminologyEntries', '# annotation\nRNA => 核糖核酸 | 旧译法');
        const uri = path => addon.getResourceURI(path).spec;
        const markup = Zotero.File.getContentsFromURL(uri('content/preferences.xhtml'));
        const doc = new win.DOMParser().parseFromString(markup, 'application/xhtml+xml');
        const scope = new Cu.Sandbox(win, {sandboxPrototype: win, sameZoneAs: win});
        Object.defineProperty(scope, 'document', {value: doc});
        Services.scriptloader.loadSubScript(uri('core.js'), scope);
        Services.scriptloader.loadSubScript(uri('content/preferences.js'), scope);
        scope.ZoteroTitleTranslatorPreferences.init();
        const get = id => doc.getElementById('ztt-' + id);
        const event = (node, name) => node.dispatchEvent(new win.Event(name));
        const provider = get('provider');
        check('only current provider visible', doc.querySelector('[data-provider]:not([hidden])')?.dataset.provider === 'custom');
        for (const option of provider.options) {
            provider.value = option.value;
            event(provider, 'change');
            const visible = doc.querySelectorAll('[data-provider]:not([hidden])');
            if (visible.length !== 1 || visible[0].dataset.provider !== option.value) throw new Error('provider mismatch');
        }
        check('all provider panels switch', provider.options.length === 13);
        event(doc.querySelector('[aria-controls="ztt-page-prompts"]'), 'click');
        check('prompt tab visible alone', !get('page-prompts').hidden && get('page-common').hidden);
        const table = get('terms-editor');
        const sampleTable = get('examples-editor');
        const readPref = name => Zotero.Prefs.get(prefix + name, true);
        const cells = panel => panel.querySelectorAll('[data-rows] textarea');
        const fill = (el, text) => { el.value = text; event(el, 'input'); };
        const paste = (el, text) => {
            const e = new win.Event('paste', {cancelable:true});
            Object.defineProperty(e, 'clipboardData', {value:{getData: () => text}});
            el.dispatchEvent(e);
        };
        check('one settings page for prompts and pairs', get('page-prompts').contains(table)
            && get('page-prompts').contains(sampleTable) && !get('page-terms'));
        check('legacy aliases and default examples parsed', cells(table)[2].value === '旧译法'
            && cells(sampleTable).length === 6);
        fill(cells(table)[1], '标准名称');
        event(cells(table)[1], 'blur');
        check('term edit retains comments and aliases', readPref('terminologyEntries') === '# annotation\nRNA = 标准名称 | 旧译法');
        event(table.querySelector('[data-add]'), 'click');
        fill(cells(table)[0], 'rna');
        fill(cells(table)[1], '重复');
        event(cells(table)[1], 'blur');
        check('duplicate source rejected', !readPref('terminologyEntries').includes('重复'));
        fill(cells(table)[0], 'DNA');
        fill(cells(table)[1], '脱氧核糖核酸');
        cells(table)[1].dispatchEvent(new win.KeyboardEvent('keydown', {key: 'Enter'}));
        check('enter saves and adds blank row', cells(table).length === 9 && readPref('terminologyEntries').includes('DNA = 脱氧核糖核酸'));
        paste(cells(table)[0], 'ABC\t新词\nrna\t重复');
        check('duplicate paste rejected atomically', !readPref('terminologyEntries').includes('ABC'));
        paste(cells(table)[0], 'ABC\t新词\r\nDEF\t另一词\r\n');
        check('two column paste', readPref('terminologyEntries').includes('ABC = 新词\nDEF = 另一词'));
        fill(table.querySelector('input'), '旧译法');
        check('alias search', cells(table).length === 3 && cells(table)[0].value === 'RNA');
        set('terminologyEntries', '');
        get('terminology-entries').value = '';
        event(get('terminology-entries'), 'change');
        check('raw/import change refreshes table', cells(table).length === 0);
        event(sampleTable.querySelector('[data-add]'), 'click');
        const prior = readPref('aiTitleExamples');
        fill(cells(sampleTable)[0], 'Example');
        event(cells(sampleTable)[0], 'blur');
        check('partial example not stored', readPref('aiTitleExamples') === prior);
        fill(cells(sampleTable)[1], '新示例');
        event(cells(sampleTable)[1], 'blur');
        check('paired example saved', readPref('aiTitleExamples').startsWith('Example\n新示例\n\n'));
        const examples = get('title-examples');
        examples.value = 'Unpaired legacy example';
        event(examples, 'input');
        event(examples, 'change');
        check('legacy unpaired text preserved', !get('legacy-examples').hidden
            && readPref('aiTitleExamples') === 'Unpaired legacy example');
        examples.value = scope.ZoteroTitleTranslatorCore.defaultTitleExamples();
        event(examples, 'input');
        event(examples, 'change');
        check('examples separate from prompt', examples.value.includes('调控基因组学')
            && !get('title-prompt').value.includes('调控基因组学'));
        examples.value = 'TEST_EXAMPLE\n示例';
        event(examples, 'input');
        get('abstract-prompt').value = 'TEST_ABSTRACT';
        event(get('abstract-prompt'), 'input');
        event(get('title-original'), 'click');
        check('independent prompt preferences', Zotero.Prefs.get(prefix + 'aiTitlePrompt', true).startsWith('Translate the academic')
            && Zotero.Prefs.get(prefix + 'aiAbstractPrompt', true) === 'TEST_ABSTRACT');
        event(get('title-default'), 'click');
        check('prompt reset preserves custom examples', Zotero.Prefs.get(prefix + 'aiTitleExamples', true) === examples.value);
        examples.value = '';
        event(examples, 'input');
        check('blank examples stay disabled', Zotero.Prefs.get(prefix + 'aiTitleExamples', true) === '');
        event(get('title-original'), 'click');
        event(get('examples-default'), 'click');
        check('example reset preserves prompt', examples.value.includes('调控基因组学')
            && get('title-prompt').value.startsWith('Translate the academic'));
        event(get('title-default'), 'click');
        event(get('abstract-default'), 'click');
        check('reset restores editable defaults', get('title-prompt').value.includes('中文学术标题')
            && !Zotero.Prefs.get(prefix + 'aiTitlePrompt', true) && !Zotero.Prefs.get(prefix + 'aiAbstractPrompt', true));
    }
    await win.ZoteroPane.selectItem(sidebarItem.id);
    const box = win.document.querySelector('info-box');
    const row = () => box.querySelector('[data-custom-row-id^="zotero-title-translator"][data-custom-row-id$="-titleTranslation"]');
    await wait(() => box.item?.id === sidebarItem.id);
    box._section.open = true;
    box.render();
    box.renderCustomRows();
    check('built-in title row renders without peer', !!row(), [...box.querySelectorAll('[data-custom-row-id]')].map(n => n.dataset.customRowId));
    const value = row().querySelector('.value');
    check('existing translation visible in native editor', value.value === '历史译题', value.value);
    const label = row().querySelector('[data-l10n-id]');
    await win.document.l10n.translateElements([label]);
    check('native row label localized', /标题翻译|Title Translation/.test(label.textContent), label.textContent);
    const peer = Zotero.ItemPaneManager.registerInfoRow({
        pluginID: 'zoteropdftranslate@euclpts.com', rowID: 'titleTranslation',
        label: {l10nID: 'ztt-info-title-translation'}, position: 'start', editable: true,
        onGetData: () => 'peer'
    });
    box.renderCustomRows();
    const peerNode = box.querySelector('[data-custom-row-id="' + win.CSS.escape(peer) + '"]');
    check('duplicate peer hidden while native title remains visible', !!peerNode && win.getComputedStyle(peerNode).display === 'none' && win.getComputedStyle(row()).display !== 'none', peer);
    const abstractPeer = Zotero.ItemPaneManager.registerInfoRow({
        pluginID: 'zoteropdftranslate@euclpts.com', rowID: 'abstractTranslation',
        label: {l10nID: 'ztt-info-title-translation'}, position: 'afterCreators',
        onGetData: () => 'abstract'
    });
    box.renderCustomRows();
    const abstractNode = box.querySelector('[data-custom-row-id="' + win.CSS.escape(abstractPeer) + '"]');
    check('peer abstract remains visible after built-in title', win.getComputedStyle(abstractNode).display !== 'none'
        && win.getComputedStyle(abstractNode).order === '-1' && win.getComputedStyle(row()).order === '-2');
    Zotero.ItemPaneManager.unregisterInfoRow(abstractPeer);
    Zotero.ItemPaneManager.unregisterInfoRow(peer);
    value.value = '人工校正译题';
    await box.hideEditor(value);
    await wait(() => sidebarItem.getField('extra').includes('人工校正译题'));
    await Zotero.DB.waitForTransaction();
    check('native edit preserves other fields', sidebarItem.getField('extra').includes('保留摘要') && sidebarItem.getField('extra').includes('10/local') && sidebarItem.getField('title') === 'Sidebar fixture');
    set('autoTranslateOnAdd', true);
    const feed = new Zotero.Feed({ name: 'RSS isolated test', url: base + '/feed', refreshInterval: 1440, cleanupReadAfter: 365, cleanupUnreadAfter: 365 });
    await feed.saveTx(); await feed.updateFeed();
    let items = await Zotero.Items.getAll(feed.id, true, false);
    const find = n => items.find(i => i.getField('title').includes(`fixture-${n} `));
    check('feed fixture creation', items.length === 6, items.length);
    for (const n of [3, 4]) { find(n).setField('dateAdded', Zotero.Date.dateToSQL(new Date(Date.now() - (n === 3 ? 7 : 30) * 86400000), true)); await find(n).saveTx(); }
    find(5).setField('extra', 'titleTranslation: 原有标题译文\nabstractTranslation: 原有摘要译文\nDOI: 10/local'); await find(5).saveTx();
    set('rssBackfillEnabled', true);
    await addon.disable();
    check('built-in row and style removed on disable', !win.document.getElementById('ztt-title-info-style') && !Zotero.ItemPaneManager.customInfoRowData.options.some(o => o.rowID.startsWith('zotero-title-translator')));
    await addon.enable(); await wait(() => Zotero.ZoteroTitleTranslator);
    await wait(() => Zotero.ZoteroTitleTranslator.getTranslationProgress().total >= 4);
    const liveProgress = Zotero.ZoteroTitleTranslator.getTranslationProgress();
    const progressWindow = Zotero.getMainWindow();
    const progressPanel = progressWindow.document.getElementById('ztt-translation-progress');
    check('live auto progress shows the full queue without taking focus', liveProgress.phase === 'running' && liveProgress.total === 4
        && progressPanel && !progressPanel.contains(progressWindow.document.activeElement));
    await wait(() => [1, 2, 3, 4].every(n => /titleTranslation:/.test(find(n).getField('extra'))));
    await wait(() => Zotero.ZoteroTitleTranslator.getTranslationProgress().phase === 'done');
    check('completed auto progress matches saved translations', Zotero.ZoteroTitleTranslator.getTranslationProgress().success === 4
        && progressPanel.querySelector('[data-role="detail"]').textContent.includes('4 / 4'));
    check('startup: new/day-3 publication and receipt-day-7/day-30', await count() === 4, await count());
    check('Chinese and existing translations skipped', !/titleTranslation:/.test(find(6).getField('extra')) && find(5).getField('extra').includes('原有标题译文'));
    const beforeRefresh = await count(); await feed.updateFeed(); await Zotero.Promise.delay(5000);
    check('refresh preserves title and abstract translations', find(5).getField('extra').includes('原有标题译文') && find(5).getField('extra').includes('原有摘要译文'));
    check('refresh does not duplicate API requests', await count() === beforeRefresh);
    check('RSS metadata flag untouched', !find(5).isTranslated);
    async function add(n, automatic = true) {
        set('rssBackfillEnabled', automatic);
        await state({ total: n }); await feed.updateFeed();
        items = await Zotero.Items.getAll(feed.id, true, false);
        return find(n);
    }
    check('default Chinese title prompt with three examples', (await state()).natural);
    set('aiTitleExamples', '');
    set('aiTitlePrompt', 'TEST_TITLE_ONLY');
    set('aiAbstractPrompt', 'TEST_ABSTRACT_ONLY');
    const seventh = await add(7);
    await wait(() => /titleTranslation:/.test(seventh.getField('extra')));
    check('manual refresh new item auto translation', await count() === beforeRefresh + 1);
    check('custom title prompt independent of abstract and without injected examples', (await state()).custom);
    set('aiTitleExamples', '@auto');
    set('aiTitlePrompt', '');
    set('aiAbstractPrompt', '');
    set('rssNewItems', false);
    const eighth = await add(8);
    await wait(() => /titleTranslation:/.test(eighth.getField('extra')));
    check('restored default prompt', (await state()).natural);
    check('refresh completion backfill without add trigger', await count() === beforeRefresh + 2);
    set('rssNewItems', true);
    set('aiTitleExamples', 'TEST_EXAMPLE');
    await state({ total: 9 }); await feed._updateFeed(); items = await Zotero.Items.getAll(feed.id, true, false);
    await wait(() => /titleTranslation:/.test(find(9).getField('extra')));
    check('scheduled refresh implementation and event dedup', await count() === beforeRefresh + 3);
    check('independent examples sent once', (await state()).example);
    set('aiTitleExamples', '@auto');
    const tenth = await add(10, false);
    await Zotero.Promise.delay(2000); const beforeManual = await count();
    check('disabled master prevents automatic requests', !/titleTranslation:/.test(tenth.getField('extra')));
    const pluginScope = Components.utils.getGlobalForObject(Zotero.ZoteroTitleTranslator.backfillRSS);
    const oldServices = pluginScope.Services;
    pluginScope.Services = new Proxy(oldServices, { get(target, property) {
        if (property === 'prompt') return { confirm: () => true };
        return target[property];
    } });
    try {
        await Zotero.ZoteroTitleTranslator.backfillRSS();
        await wait(() => /titleTranslation:/.test(tenth.getField('extra')));
        check('manual button with master disabled', await count() === beforeManual + 1);
        const eleventh = await add(11, false);
        const beforeCancel = await count();
        await Zotero.ZoteroTitleTranslator.backfillRSS();
        Zotero.getMainWindow().document.getElementById('ztt-translation-progress').querySelector('[data-role="cancel"]').click();
        check('progress panel cancel button cancels the queue', Zotero.ZoteroTitleTranslator.getTranslationProgress().phase === 'cancelled');
        await Zotero.Promise.delay(2500);
        check('cancel queued requests', await count() === beforeCancel && !/titleTranslation:/.test(eleventh.getField('extra')));
        await state({ failNext: 1 }); await Zotero.ZoteroTitleTranslator.backfillRSS();
        await wait(async () => await count() === beforeCancel + 1);
        await Zotero.Promise.delay(1000);
        check('HTTP failure leaves source intact', !/titleTranslation:/.test(eleventh.getField('extra')));
        check('progress shows actual failure reason', Zotero.ZoteroTitleTranslator.getTranslationProgress().lastError.includes('500'));
        check('custom thinking parameter omitted by default', (await state()).thinking === null);
        set('customDisableThinking', true);
        await state({truncateNext: true});
        await Zotero.ZoteroTitleTranslator.backfillRSS();
        await wait(() => Zotero.ZoteroTitleTranslator.getRequestDiagnostics().failures.some(e => e.category === 'incomplete'));
        check('truncated Chinese title not saved', !/titleTranslation:/.test(eleventh.getField('extra')));
        check('custom opt-in sends disabled thinking', (await state()).thinking?.type === 'disabled');
        await state({mixedNext: true});
        await Zotero.ZoteroTitleTranslator.backfillRSS();
        await wait(() => /titleTranslation:/.test(eleventh.getField('extra')));
        check('only final title saved without thinking', eleventh.getField('extra').includes('有效中文译题') && !eleventh.getField('extra').includes('模拟思考'));
        check('manual finite retry succeeds', await count() === beforeCancel + 3);
        set('customDisableThinking', false);
        await Zotero.ZoteroTitleTranslator.flushRequestDiagnostics();
        const diagnostics = Zotero.ZoteroTitleTranslator.getRequestDiagnostics();
        const failed = diagnostics.failures.find(e => e.status === 500);
        check('diagnostics classify actual HTTP error and manual mode', failed?.category === 'server' && failed.mode === 'manual-backfill', failed);
        check('diagnostics correlate failed and successful title without storing text', /^[a-f0-9]{64}$/.test(failed.inputFingerprint)
            && diagnostics.events.some(e => e.outcome === 'success' && e.inputFingerprint === failed.inputFingerprint)
            && !JSON.stringify(diagnostics).includes(eleventh.getField('title')));
        const disk = await IOUtils.readJSON(PathUtils.join(Services.dirsvc.get('ProfD', Components.interfaces.nsIFile).path, 'title-translator-diagnostics.json'));
        check('bounded diagnostics written only to isolated profile', disk.schemaVersion === 1 && disk.failures.some(e => e.status === 500));

    } finally { pluginScope.Services = oldServices; }
    const normal = new Zotero.Item('journalArticle'); normal.setField('title', 'Ordinary import fixture'); await normal.saveTx();
    await wait(() => /titleTranslation:/.test(normal.getField('extra')));
    check('ordinary import automation preserved', true);
    set('autoTranslateOnAdd', false);
    const ordinary = [];
    for (let n = 0; n < 7; n++) {
        const item = new Zotero.Item('journalArticle'); item.setField('title', `library-history-${n} English research`);
        item.setField('dateAdded', Zotero.Date.dateToSQL(new Date(Date.now() - 30 * 86400000), true));
        await item.saveTx(); ordinary.push(item);
    }
    const preservedNormal = new Zotero.Item('journalArticle'); preservedNormal.setField('title', 'Existing library title');
    preservedNormal.setField('extra', 'titleTranslation: 保留文库旧译文'); await preservedNormal.saveTx();
    const beforeLibrary = await count();
    set('rssDailyLimit', 2); set('rssBatchLimit', 3); set('libraryBackfillEnabled', true);
    await addon.disable(); await addon.enable(); await wait(() => Zotero.ZoteroTitleTranslator);
    await wait(() => Zotero.ZoteroTitleTranslator.getTranslationProgress().total >= 7);
    check('ordinary history progress total spans all batches', Zotero.ZoteroTitleTranslator.getTranslationProgress().total >= 7);
    await wait(() => ordinary.every(item => /titleTranslation:/.test(item.getField('extra'))));
    await wait(() => Zotero.ZoteroTitleTranslator.getTranslationProgress().phase === 'done');
    check('multi-batch progress reaches completion', Zotero.ZoteroTitleTranslator.getTranslationProgress().done === Zotero.ZoteroTitleTranslator.getTranslationProgress().total);
    check('ordinary history across automatic batches, ignoring old daily limit 2', await count() >= beforeLibrary + 7);
    check('existing ordinary translation preserved', preservedNormal.getField('extra').includes('保留文库旧译文'));
    set('autoTranslateOnAdd', true);
    const beforeNew = await count();
    const newNormal = new Zotero.Item('journalArticle'); newNormal.setField('title', 'library-new-dedup English paper'); await newNormal.saveTx();
    await wait(() => /titleTranslation:/.test(newNormal.getField('extra')));
    await Zotero.Promise.delay(1500);
    check('new ordinary title uses one shared queue with old auto enabled', await count() === beforeNew + 1);
    const delayed = new Zotero.Item('journalArticle'); await delayed.saveTx();
    delayed.setField('title', 'library-metadata-completed-later'); await delayed.saveTx();
    await wait(() => /titleTranslation:/.test(delayed.getField('extra')));
    check('ordinary modify event catches late metadata', true);
    set('libraryBackfillEnabled', false); set('autoTranslateOnAdd', false);
    // Exercise the real left-tree menu registration and command callbacks in
    // the isolated app, without opening a popup or controlling mouse/keyboard.
    const menuScope = Components.utils.getGlobalForObject(Zotero.ZoteroTitleTranslator.backfillRSS);
    const menuServices = menuScope.Services;
    menuScope.Services = new Proxy(menuServices, {get(target, property) {
        if (property === 'prompt') return {confirm: () => true};
        return target[property];
    }});
    const mainWindow = Zotero.getMainWindow();
    async function menuFor(row, label) {
        const popup = mainWindow.document.createXULElement('menupopup');
        mainWindow.document.documentElement.appendChild(popup);
        let node;
        await wait(() => {
        Zotero.MenuManager.updateMenuPopup(popup, 'main/library/collection', {
            event: {target: popup, currentTarget: popup}, getContext: () => ({collectionTreeRows: [row]})
        });
        node = [...popup.querySelectorAll('menuitem')].find(n => n.getAttribute('label') === label);
        return node && !node.hidden && !node.disabled;
        });
        check('left-tree menu visible: ' + label, node && !node.hidden && !node.disabled);
        return {popup, node};
    }
    try {
        const parent = new Zotero.Collection(); parent.name = 'Tree parent fixture'; await parent.saveTx();
        const child = new Zotero.Collection(); child.name = 'Tree child fixture'; child.parentID = parent.id; await child.saveTx();
        const treeItems = [];
        for (let n = 0; n < 3; n++) {
            const item = new Zotero.Item('journalArticle'); item.setField('title', `tree-collection-${n} English paper`);
            item.setCollections(n === 0 ? [parent.id, child.id] : n === 1 ? [child.id] : []);
            await item.saveTx(); treeItems.push(item);
        }
        const beforeTree = await count();
        await Zotero.Promise.delay(1000);
        const collectionMenu = await menuFor(new Zotero.CollectionTreeRow(null, 'collection', parent), '翻译此分类中的未翻译标题（含子分类）');
        collectionMenu.node.dispatchEvent(new mainWindow.Event('command'));
        await wait(() => treeItems.slice(0, 2).every(item => /titleTranslation:/.test(item.getField('extra'))));
        check('collection command includes descendants, deduplicates and excludes outside items', await count() === beforeTree + 2 && !/titleTranslation:/.test(treeItems[2].getField('extra')));
        collectionMenu.popup.remove();
        const twelfth = await add(12, false);
        const otherFeed = new Zotero.Feed({name: 'Other isolated feed', url: base + '/other-feed', refreshInterval: 1440, cleanupReadAfter: 365, cleanupUnreadAfter: 365});
        await otherFeed.saveTx();
        const otherItem = new Zotero.FeedItem('journalArticle'); otherItem.libraryID = otherFeed.id;
        otherItem.guid = 'urn:test:other-feed'; otherItem.setField('title', 'Other feed only English paper'); await otherItem.saveTx();
        const beforeFeedMenu = await count();
        const feedMenu = await menuFor(new Zotero.CollectionTreeRow(null, 'feed', feed), '翻译此订阅中的未翻译标题');
        feedMenu.node.dispatchEvent(new mainWindow.Event('command'));
        await wait(() => /titleTranslation:/.test(twelfth.getField('extra')));
        check('subscription command translates only the right-clicked feed', await count() === beforeFeedMenu + 1 && !/titleTranslation:/.test(otherItem.getField('extra')));
        feedMenu.popup.remove();
        const feedsMenu = await menuFor(new Zotero.CollectionTreeRow(null, 'feeds', null), '翻译全部 RSS 订阅中的未翻译标题');
        feedsMenu.node.dispatchEvent(new mainWindow.Event('command'));
        await wait(() => /titleTranslation:/.test(otherItem.getField('extra')));
        check('subscriptions header command translates all feed candidates', await count() === beforeFeedMenu + 2);
        feedsMenu.popup.remove();
        check('original item translate and force-retranslate menus retained', !!mainWindow.document.getElementById('ztt-translate-title') && !!mainWindow.document.getElementById('ztt-force-translate-title'));
    } finally { menuScope.Services = menuServices; }
    // Actual Feed updates and real native method hooks, with an injected clock only.
    const refreshScope = Components.utils.getGlobalForObject(Zotero.ZoteroTitleTranslator.backfillRSS);
    let refreshClock = Date.parse('2026-12-08T11:00:00+08:00');
    const schedulePrefs = {rssFixedRefreshEnabled: true, rssRefreshLastSlot: String(Date.parse('2026-12-07T18:00:00+08:00'))};
    const nativeMethods = {pause: Zotero.Feeds.pause, updateFeeds: Zotero.Feeds.updateFeeds, scheduleNextFeedCheck: Zotero.Feeds.scheduleNextFeedCheck};
    const oldIntervals = Zotero.Feeds.getAll().map(f => [f.id, f.refreshInterval]);
    const refreshTimers = new Map();
    const refreshErrors = [];
    const testScheduler = refreshScope.createRSSRefreshScheduler({Feeds: Zotero.Feeds,
        now: () => refreshClock, pref: (key, fallback) => schedulePrefs[key] ?? fallback,
        setPref: (key, value) => {schedulePrefs[key] = value;}, observers: Services.obs,
        setTimer: (callback, ms) => {const id = Symbol(); refreshTimers.set(id, {callback, ms}); return id;},
        clearTimer: id => refreshTimers.delete(id), onError: error => refreshErrors.push(error.message)});
    try {
        const beforeSchedule = (await state()).feedChecks;
        await testScheduler.start(); await Zotero.Feeds.updateFeeds();
        check('native auto refresh suppressed between fixed slots', (await state()).feedChecks === beforeSchedule);
        set('rssBackfillEnabled', true);
        await state({total: 13}); refreshClock = Date.parse('2026-12-08T12:00:00+08:00');
        await Promise.all([testScheduler.check('timer'), testScheduler.check('timer'), Zotero.Feeds.updateFeeds()]);
        items = await Zotero.Items.getAll(feed.id, true, false);
        await wait(() => /titleTranslation:/.test(find(13).getField('extra')));
        check('noon fixed round fetches and auto translates new RSS exactly once', (await state()).feedChecks === beforeSchedule + 1);
        check('one failed subscription does not block the others', testScheduler.snapshot().lastResult.failed === 1 && testScheduler.snapshot().lastResult.checked === 2);
        check('scheduled refresh preserves existing title and abstract translations', find(5).getField('extra').includes('原有标题译文') && find(5).getField('extra').includes('原有摘要译文'));
        const noonSlot = schedulePrefs.rssRefreshLastSlot;
        refreshClock = Date.parse('2026-12-08T15:00:00+08:00');
        await state({total: 14}); await feed.updateFeed();
        items = await Zotero.Items.getAll(feed.id, true, false);
        await wait(() => /titleTranslation:/.test(find(14).getField('extra')));
        check('manual peak-time refresh translates new items immediately without moving fixed slots', schedulePrefs.rssRefreshLastSlot === noonSlot);
        set('libraryBackfillEnabled', true);
        const duringSchedule = new Zotero.Item('journalArticle'); duringSchedule.setField('title', 'schedule-normal-import English paper'); await duringSchedule.saveTx();
        await wait(() => /titleTranslation:/.test(duringSchedule.getField('extra')));
        check('ordinary imports still auto translate while fixed RSS scheduling is active', true);
        set('libraryBackfillEnabled', false);

        refreshClock = Date.parse('2026-12-08T19:00:00+08:00');
        const beforeWake = (await state()).feedChecks;
        await testScheduler.check('wake'); await testScheduler.check('wake');
        check('missed evening slot catch-up executes once', (await state()).feedChecks === beforeWake + 1);
        check('native feed intervals remain unchanged', JSON.stringify(oldIntervals) === JSON.stringify(Zotero.Feeds.getAll().map(f => [f.id, f.refreshInterval])));
    } finally {testScheduler.stop();}
    check('scheduler unload restores native methods and cancels timers', Object.keys(nativeMethods).every(key => Zotero.Feeds[key] === nativeMethods[key]) && refreshTimers.size === 0);
    set('rssBackfillEnabled', false);
    set('rssFixedRefreshEnabled', true);
    const beijing = Date.now() + 8 * 3600000;
    const midnight = Math.floor(beijing / 86400000) * 86400000 - 8 * 3600000;
    set('rssRefreshLastSlot', String(Date.now() >= midnight + 18 * 3600000 ? midnight + 18 * 3600000
        : Date.now() >= midnight + 12 * 3600000 ? midnight + 12 * 3600000 : midnight - 6 * 3600000));
    const libraryRestart = new Zotero.Item('journalArticle'); libraryRestart.setField('title', 'library-restart-fixture English paper'); await libraryRestart.saveTx();
    set('libraryBackfillEnabled', true);
    const restart = new Zotero.FeedItem('journalArticle'); restart.libraryID = feed.id;
    restart.guid = 'urn:test:restart'; restart.setField('title', 'restart-fixture English paper'); await restart.saveTx();
    set('rssBackfillEnabled', true);
    Zotero.Prefs.set('extensions.zttTest.phase', 2, true);
    Services.prefs.savePrefFile(null);
    report.passed = true; report.calls = await count();
    await IOUtils.writeJSON(output, report);
}
