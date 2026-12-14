/* Preference-pane actions for terminology import/export. */
(function (root) {
    "use strict";

    const PREF_PREFIX =
        "extensions.zotero.titleTranslator.";
    const TERMINOLOGY_PREF =
        PREF_PREFIX + "terminologyEntries";
    const ENABLED_PREF =
        PREF_PREFIX + "terminologyEnabled";

    let initialized = false;
    let observer = null;

    function element(id) {
        return document.getElementById(id);
    }

    function fileName(path) {
        return String(path ?? "")
            .split(/[\\/]/)
            .pop() || String(path ?? "");
    }

    function extension(path) {
        const match = String(path ?? "")
            .toLocaleLowerCase()
            .match(/\.([a-z0-9]+)$/);
        return match ? match[1] : "";
    }

    function updateBoundField(id, value) {
        const field = element(id);
        if (!field) {
            return;
        }
        field.value = value;
        field.dispatchEvent(new Event(
            "input",
            { bubbles: true }
        ));
        field.dispatchEvent(new Event(
            "change",
            { bubbles: true }
        ));
    }

    function saveTerminologyText(value) {
        Zotero.Prefs.set(
            TERMINOLOGY_PREF,
            String(value ?? ""),
            true
        );
        updateBoundField(
            "ztt-terminology-entries",
            String(value ?? "")
        );
    }

    function enableTerminology() {
        Zotero.Prefs.set(ENABLED_PREF, true, true);
        const checkbox = element(
            "ztt-terminology-enabled"
        );
        if (checkbox) {
            checkbox.checked = true;
            checkbox.dispatchEvent(new Event(
                "change",
                { bubbles: true }
            ));
        }
    }

    function setStatus(message, isError = false) {
        const status = element(
            "ztt-terminology-import-status"
        );
        if (!status) {
            return;
        }
        status.textContent = String(message ?? "");
        status.dataset.error = isError ? "true" : "false";
    }

    function alertUser(title, message) {
        Services.prompt.alert(
            window,
            title,
            String(message ?? "")
        );
    }

    async function selectImportFiles() {
        const { FilePicker } =
            ChromeUtils.importESModule(
                "chrome://zotero/content/modules/"
                + "filePicker.mjs"
            );
        const picker = new FilePicker();
        picker.init(
            window,
            "导入术语集合",
            picker.modeOpenMultiple
        );
        picker.appendFilter(
            "术语文件（TXT、CSV、TSV、JSON）",
            "*.txt; *.terms; *.glossary; "
            + "*.csv; *.tsv; *.json"
        );
        picker.appendFilters(picker.filterAll);

        const result = await picker.show();
        if (result !== picker.returnOK) {
            return [];
        }
        return picker.files || [];
    }

    function chooseImportMode(
        fileCount,
        importedCount,
        duplicateCount,
        failedFiles
    ) {
        const ps = Services.prompt;
        const flags =
            ps.BUTTON_POS_0 * ps.BUTTON_TITLE_IS_STRING
            + ps.BUTTON_POS_1 * ps.BUTTON_TITLE_IS_STRING
            + ps.BUTTON_POS_2 * ps.BUTTON_TITLE_CANCEL;

        const failedText = failedFiles.length
            ? (
                "\n\n以下文件未导入：\n"
                + failedFiles.map(
                    value => `- ${value}`
                ).join("\n")
            )
            : "";

        return ps.confirmEx(
            window,
            "导入术语集合",
            `已读取 ${fileCount} 个文件，识别到 `
            + `${importedCount} 条有效术语。\n`
            + `其中 ${duplicateCount} 条与当前术语表`
            + `使用相同源术语。\n\n`
            + "“合并导入”会保留现有术语；"
            + "同源术语以导入文件中的规则为准。\n"
            + "“替换全部”会清空当前术语表后导入。"
            + failedText,
            flags,
            "合并导入",
            "替换全部",
            null,
            null,
            {}
        );
    }

    async function importTerminologyFiles() {
        setStatus("正在选择术语文件…");

        try {
            const paths = await selectImportFiles();
            if (!paths.length) {
                setStatus("");
                return;
            }

            const core = root.ZoteroTitleTranslatorCore;
            if (!core) {
                throw new Error("术语解析组件未加载。");
            }

            let importedEntries = [];
            const failedFiles = [];
            let validFileCount = 0;

            for (const path of paths) {
                try {
                    const content =
                        await Zotero.File.getContentsAsync(
                            path
                        );
                    const entries =
                        core.parseTerminologyDocument(
                            content,
                            path
                        );
                    if (!entries.length) {
                        throw new Error("没有识别到有效术语");
                    }
                    importedEntries =
                        core.mergeTerminologyEntries(
                            importedEntries,
                            entries
                        );
                    validFileCount++;
                }
                catch (error) {
                    failedFiles.push(
                        `${fileName(path)}：`
                        + `${error?.message || error}`
                    );
                }
            }

            if (!importedEntries.length) {
                throw new Error(
                    "所选文件中没有可导入的有效术语。\n"
                    + failedFiles.join("\n")
                );
            }

            const currentText = String(
                Zotero.Prefs.get(
                    TERMINOLOGY_PREF,
                    true
                ) ?? ""
            );
            const currentEntries =
                core.parseTerminology(currentText);
            const currentKeys = new Set(
                currentEntries.map(
                    entry => entry.source
                        .toLocaleLowerCase()
                )
            );
            const duplicateCount =
                importedEntries.filter(
                    entry => currentKeys.has(
                        entry.source.toLocaleLowerCase()
                    )
                ).length;

            const choice = chooseImportMode(
                validFileCount,
                importedEntries.length,
                duplicateCount,
                failedFiles
            );
            if (choice === 2) {
                setStatus("已取消导入。");
                return;
            }

            const finalEntries = choice === 1
                ? importedEntries
                : core.mergeTerminologyEntries(
                    currentEntries,
                    importedEntries
                );
            const finalText =
                core.formatTerminology(finalEntries);

            saveTerminologyText(finalText);
            enableTerminology();

            const action = choice === 1
                ? "替换"
                : "合并";
            const message =
                `已${action}导入 `
                + `${importedEntries.length} 条术语；`
                + `当前术语表共 ${finalEntries.length} 条。`;
            setStatus(message);
            alertUser("术语集合导入完成", message);
        }
        catch (error) {
            const message =
                error?.message || String(error);
            setStatus(message, true);
            alertUser("术语集合导入失败", message);
        }
    }

    async function selectExportPath(
        title,
        defaultString,
        defaultExtension
    ) {
        const { FilePicker } =
            ChromeUtils.importESModule(
                "chrome://zotero/content/modules/"
                + "filePicker.mjs"
            );
        const picker = new FilePicker();
        picker.init(window, title, picker.modeSave);
        picker.defaultString = defaultString;
        picker.defaultExtension = defaultExtension;
        picker.appendFilter(
            "文本术语表",
            "*.txt; *.terms; *.glossary"
        );
        picker.appendFilter("CSV", "*.csv");
        picker.appendFilter("TSV", "*.tsv");
        picker.appendFilter("JSON", "*.json");
        picker.appendFilters(picker.filterAll);

        const result = await picker.show();
        if (
            result !== picker.returnOK
            && result !== picker.returnReplace
        ) {
            return "";
        }
        return picker.file || "";
    }

    async function exportTerminologyFile() {
        try {
            const core = root.ZoteroTitleTranslatorCore;
            const entries = core.parseTerminology(
                Zotero.Prefs.get(
                    TERMINOLOGY_PREF,
                    true
                ) ?? ""
            );
            if (!entries.length) {
                throw new Error("当前术语表为空。");
            }

            let path = await selectExportPath(
                "导出当前术语表",
                "zotero-title-terminology.txt",
                "txt"
            );
            if (!path) {
                return;
            }

            let format = extension(path);
            if (![
                "txt",
                "terms",
                "glossary",
                "csv",
                "tsv",
                "json"
            ].includes(format)) {
                path += ".txt";
                format = "txt";
            }

            const content =
                core.exportTerminologyDocument(
                    entries,
                    format
                );
            await Zotero.File.putContentsAsync(
                path,
                content
            );

            const message =
                `已导出 ${entries.length} 条术语到 `
                + `${fileName(path)}。`;
            setStatus(message);
            alertUser("术语表导出完成", message);
        }
        catch (error) {
            const message =
                error?.message || String(error);
            setStatus(message, true);
            alertUser("术语表导出失败", message);
        }
    }

    async function saveCSVTemplate() {
        try {
            let path = await selectExportPath(
                "保存术语 CSV 模板",
                "terminology-template.csv",
                "csv"
            );
            if (!path) {
                return;
            }
            if (extension(path) !== "csv") {
                path += ".csv";
            }

            const template = [
                "source,target,aliases",
                '"case-control study",病例对照研究,'
                + '"病例控制研究 | 个案对照研究"',
                "cholera,霍乱,",
                '"airway organoid",气道类器官,'
            ].join("\n") + "\n";

            await Zotero.File.putContentsAsync(
                path,
                template
            );
            const message =
                `CSV 模板已保存到 ${fileName(path)}。`;
            setStatus(message);
            alertUser("模板已保存", message);
        }
        catch (error) {
            const message =
                error?.message || String(error);
            setStatus(message, true);
            alertUser("保存模板失败", message);
        }
    }


    function bridgeAPI() {
        const api = Zotero.ZoteroTitleTranslator;
        if (!api) {
            throw new Error(
                "标题翻译插件桥接接口尚未加载。"
            );
        }
        return api;
    }

    function setBridgeStatus(message, isError = false) {
        const status = element("ztt-pdf2zh-bridge-status");
        if (!status) {
            return;
        }
        status.textContent = String(message ?? "");
        status.dataset.error = isError ? "true" : "false";
    }

    async function selectPdf2zhServerFolder() {
        try {
            const { FilePicker } =
                ChromeUtils.importESModule(
                    "chrome://zotero/content/modules/"
                    + "filePicker.mjs"
                );
            const picker = new FilePicker();
            picker.init(
                window,
                "选择 PDF2zh Server 文件夹",
                picker.modeGetFolder
            );
            const result = await picker.show();
            if (result !== picker.returnOK) {
                return;
            }
            const path = picker.file || "";
            if (!path) {
                return;
            }
            Zotero.Prefs.set(
                PREF_PREFIX + "pdf2zhServerPath",
                path,
                true
            );
            updateBoundField(
                "ztt-pdf2zh-server-path",
                path
            );
            await refreshPdf2zhBridgeStatus();
        }
        catch (error) {
            const message = error?.message || String(error);
            setBridgeStatus(message, true);
            alertUser("选择 PDF2zh 文件夹失败", message);
        }
    }

    async function refreshPdf2zhBridgeStatus() {
        try {
            const api = bridgeAPI();
            api.installPdf2zhBridgeHook();
            const status = await api.getPdf2zhBridgeStatus();
            const lines = [
                `桥接开关：${status.enabled ? "已开启" : "已关闭"}`,
                `PDF2zh 插件：${status.pdf2zhDetected ? "已检测到" : "未检测到"}`,
                `翻译入口：${status.hookInstalled ? "已接管同步前置步骤" : "尚未安装桥接"}`,
                `当前引擎：${status.engine}`,
                `可用术语：${status.terminologyCount} 条`
            ];
            if (status.configPath) {
                lines.push(`配置文件：${status.configPath}`);
                lines.push(
                    `server.py：${status.serverScriptFound ? "已找到" : "未确认"}`
                );
                lines.push(
                    `术语 CSV：${status.glossaryFileExists ? "已生成" : "未生成"}`
                );
                lines.push(
                    `配置引用术语：${status.verification?.glossaryConfigured ? "是" : "否"}`
                );
                lines.push(
                    `忽略旧缓存：${status.verification?.ignoreCache ? "已启用" : "未启用"}`
                );
                lines.push(
                    `自动术语提取：${status.verification?.noAutoExtractGlossary ? "已关闭" : "仍启用"}`
                );
                if (status.lastSyncedAt) {
                    lines.push(
                        `最近同步：${status.lastSyncedAt}`
                    );
                }
            }
            if (status.error) {
                lines.push(`配置检查：${status.error}`);
            }
            setBridgeStatus(
                lines.join("\n"),
                Boolean(status.error)
            );
            return status;
        }
        catch (error) {
            const message = error?.message || String(error);
            setBridgeStatus(message, true);
            return null;
        }
    }

    async function syncPdf2zhGlossary() {
        try {
            setBridgeStatus("正在同步 PDF2zh 术语…");
            const result = await bridgeAPI()
                .syncPdf2zhGlossary({ interactive: true });
            const message =
                `已同步 ${result.termCount} 条术语。\n`
                + `术语文件：${result.glossaryPath}\n`
                + `配置文件：${result.configPath}\n`
                + `配置引用术语：${result.verification?.glossaryConfigured ? "是" : "否"}\n`
                + `忽略旧缓存：${result.verification?.ignoreCache ? "已启用" : "未启用"}`;
            setBridgeStatus(message);
            alertUser("PDF2zh 术语同步完成", message);
        }
        catch (error) {
            const message = error?.message || String(error);
            setBridgeStatus(message, true);
            alertUser("PDF2zh 术语同步失败", message);
        }
    }

    async function restorePdf2zhConfig() {
        const accepted = Services.prompt.confirm(
            window,
            "恢复 PDF2zh 配置",
            "将移除本插件生成的术语路径和状态文件，"
            + "并恢复首次桥接前记录的相关配置。继续吗？"
        );
        if (!accepted) {
            return;
        }

        try {
            const result = await bridgeAPI()
                .restorePdf2zhBridge();
            const message =
                `已恢复配置：${result.configPath}`;
            setBridgeStatus(message);
            alertUser("PDF2zh 配置已恢复", message);
        }
        catch (error) {
            const message = error?.message || String(error);
            setBridgeStatus(message, true);
            alertUser("恢复 PDF2zh 配置失败", message);
        }
    }

    function bindButton(id, listener) {
        const button = element(id);
        if (!button || button.dataset.zttBound === "true") {
            return false;
        }
        button.dataset.zttBound = "true";
        button.addEventListener("click", listener);
        return true;
    }

    function bindPairs(kind, field, persist) {
        const core = root.ZoteroTitleTranslatorCore;
        const terms = kind === "terms";
        const panel = element("ztt-" + kind + "-editor");
        const rows = panel.querySelector("[data-rows]");
        const search = panel.querySelector("input");
        const status = panel.querySelector("[data-message]");
        const prev = panel.querySelector("[data-prev]");
        const next = panel.querySelector("[data-next]");
        const size = 20;
        let records = [];
        let page = 0;
        let snapshot = "";

        function message(text, error = false) {
            status.textContent = text;
            status.dataset.error = String(error);
        }
        function node(parent, tag, text = "") {
            const el = document.createElementNS("http://www.w3.org/1999/xhtml", tag);
            if (text) el.textContent = text;
            parent.appendChild(el);
            return el;
        }
        function button(parent, label, fn) {
            const el = node(parent, "button", label);
            el.type = "button";
            el.addEventListener("click", fn);
            return el;
        }
        function reload() {
            snapshot = field.value;
            records = [];
            message("");
            if (terms) {
                for (const raw of snapshot.split(/\r?\n/)) {
                    const entry = core.parseTerminology(raw)[0];
                    records.push(entry ? { ...entry, raw } : { raw });
                }
            }
            else {
                const groups = snapshot.trim() ? snapshot.trim().split(/\n\s*\n/) : [];
                for (const raw of groups) {
                    const pair = raw.split("\n");
                    if (pair.length !== 2 || pair.some(line => !line.trim())) {
                        panel.hidden = true;
                        element("ztt-legacy-examples").hidden = false;
                        return;
                    }
                    records.push({ source: pair[0], target: pair[1], raw });
                }
                panel.hidden = false;
                element("ztt-legacy-examples").hidden = true;
            }
            search.value = "";
            page = 0;
            render();
        }
        function serialize(entry) {
            const source = core.normalizeOneLine(entry.source);
            const target = core.normalizeOneLine(entry.target);
            if (!source || !target) throw new Error("请填完整英文和中文，当前行尚未保存。");
            if (!terms) return source + "\n" + target;
            const aliases = entry.aliases || [];
            const raw = core.formatTerminology([{source, target, aliases}]);
            const parsed = core.parseTerminology(raw)[0];
            if (!parsed || parsed.source !== source || parsed.target !== target
                || aliases.some(alias => alias !== target && !parsed.aliases.includes(alias))) {
                throw new Error("术语含有与原始规则冲突的分隔符，请检查等号或竖线。");
            }
            return raw;
        }
        function commit(updated) {
            if (field.value !== snapshot) throw new Error("内容已在其他位置更新，请重新打开设置。");
            const text = updated.filter(r => r.raw !== undefined).map(r => r.raw)
                .join(terms ? "\n" : "\n\n");
            persist(text);
            snapshot = field.value;
            records = updated;
            message("已保存");
        }
        function saveEntries(entries, current) {
            try {
                const keys = new Set(records.filter(r => r !== current && r.raw && r.source)
                    .map(r => core.normalizeOneLine(r.source).toLowerCase()));
                for (const item of entries) {
                    item.raw = serialize(item);
                    const key = core.normalizeOneLine(item.source).toLowerCase();
                    if (keys.has(key)) throw new Error("英文重复，请搜索并修改已有行。本次更改未保存。");
                    keys.add(key);
                }
                if (current) {
                    commit(records.map(r => r === current ? entries[0] : r));
                }
                else {
                    commit([...entries, ...records.filter(r => r.raw !== undefined || r.draft?.some(Boolean))]);
                }
                return true;
            }
            catch (error) {
                message(error.message, true);
                return false;
            }
        }
        function resize(el) {
            if (!el.clientWidth) return;
            el.style.height = "auto";
            el.style.height = (el.scrollHeight + 4) + "px";
        }
        function add() {
            let record = records.find(r => r.raw === undefined);
            if (!record) {
                record = {source: "", target: "", aliases: []};
                records.unshift(record);
            }
            search.value = "";
            page = 0;
            render();
            rows.querySelector("textarea")?.focus();
        }
        function draw(record) {
            const row = node(rows, "div");
            row.className = "ztt-pair";
            const source = node(row, "textarea");
            const target = node(row, "textarea");
            const actions = node(row, "div");
            const fields = [source, target];
            if (terms) {
                const label = node(row, "label", "需要纠正的旧译法（每行一种）");
                label.hidden = true;
                const aliases = node(label, "textarea");
                fields.push(aliases);
                button(actions, record.aliases?.length ? "更多 •" : "更多", () => {
                    label.hidden = !label.hidden;
                    resize(aliases);
                    if (!label.hidden) aliases.focus();
                });
            }
            button(actions, "删除", () => {
                if (record.raw && !window.confirm("删除这组中英文对照？\n" + record.source)) return;
                try {
                    commit(records.filter(r => r !== record));
                    render();
                }
                catch (error) { message(error.message, true); }
            });
            function save() {
                if (!record.draft) return true;
                const [en, cn, other = ""] = record.draft;
                const item = { source: core.normalizeOneLine(en), target: core.normalizeOneLine(cn),
                    aliases: other.split("\n").map(core.normalizeOneLine).filter(Boolean) };
                if (!saveEntries([item], record)) return false;
                record = item;
                source.value = item.source;
                target.value = item.target;
                return true;
            }
            function paste(event) {
                const text = event.clipboardData?.getData("text/plain");
                if (!text?.includes("\t")) return;
                event.preventDefault();
                const cells = core.parseDelimitedRows(text, "\t").filter(pair => pair.some(v => v.trim()));
                if (!cells.length || cells.some(pair => pair.length !== 2)) {
                    message("请仅复制英文和中文两列，不含表头。", true);
                    return;
                }
                if (saveEntries(cells.map(([en, cn]) => ({source: en, target: cn})))) {
                    search.value = "";
                    page = 0;
                    render();
                    message("已新增 " + cells.length + " 组");
                }
            }
            const values = record.draft || [record.source, record.target, record.aliases?.join("\n") || ""];
            fields.forEach((el, i) => {
                el.value = values[i];
                el.rows = 1;
                el.placeholder = ["输入英文", "输入中文译文", "可选"][i];
                el.setAttribute("aria-label", ["英文", "中文译文", "旧译法"][i]);
                el.addEventListener("input", () => {
                    record.draft = fields.map(f => f.value);
                    resize(el);
                });
                el.addEventListener("blur", () => {
                    if (el === source && !target.value.trim()) return;
                    save();
                });
                if (i === 2) return;
                el.addEventListener("paste", paste);
                el.addEventListener("keydown", event => {
                    if (event.key !== "Enter" || event.isComposing) return;
                    event.preventDefault();
                    if (!source.value.trim()) source.focus();
                    else if (!target.value.trim()) target.focus();
                    else if (save()) add();
                });
            });
        }
        function fit() {
            for (const el of rows.querySelectorAll("textarea")) resize(el);
        }
        function render() {
            const query = search.value.trim().toLowerCase();
            const list = records.filter(r => r.source !== undefined &&
                (!query || (r.draft || [r.raw]).join(" ").toLowerCase().includes(query)));
            page = Math.min(page, Math.max(0, Math.ceil(list.length / size) - 1));
            rows.replaceChildren();
            list.slice(page * size, (page + 1) * size).forEach(draw);
            panel.querySelector("[data-count]").textContent = list.length + " 组"
                + (list.length > size ? " · 第 " + (page + 1) + " 页" : "");
            prev.hidden = page === 0;
            next.hidden = (page + 1) * size >= list.length;
            fit();
        }
        panel.querySelector("[data-add]").addEventListener("click", add);
        search.addEventListener("input", () => { page = 0; render(); });
        prev.addEventListener("click", () => { page--; render(); });
        next.addEventListener("click", () => { page++; render(); });
        panel.closest("details").addEventListener("toggle", fit);
        field.addEventListener("change", reload);
        reload();
        return { reload, fit };
    }

    function bindPrompt(kind, key) {
        const core = root.ZoteroTitleTranslatorCore;
        const field = element("ztt-" + kind + "-prompt");
        const status = element("ztt-" + kind + "-status");
        const natural = core.defaultAIPrompt(kind);
        const original = core.academicTranslationInstruction([], kind);
        const saved = String(Zotero.Prefs.get(PREF_PREFIX + key, true) || "");
        const isTitle = kind === "title";
        const examplesKey = PREF_PREFIX + "aiTitleExamples";
        const examples = element("ztt-title-examples");
        const examplesStatus = element("ztt-examples-status");
        let pendingSplit = false;
        if (isTitle) {
            const stored = Zotero.Prefs.get(examplesKey, true) ?? "@auto";
            const parts = core.titlePromptParts(saved, stored);
            field.value = parts.prompt;
            examples.value = parts.examples;
            pendingSplit = stored === "@auto";
            examplesStatus.textContent = parts.examples ? "" : "未启用";
            examples.addEventListener("input", () => save(true));
            const editor = bindPairs("examples", examples, text => {
                const previous = examples.value;
                examples.value = text;
                if (!save(true)) {
                    examples.value = previous;
                    throw new Error("示例保存失败，请检查长度。");
                }
            });
            bindButton("ztt-examples-default", () => {
                if (examples.value.trim() && examples.value !== core.defaultTitleExamples()
                    && !window.confirm("用三组默认示例替换当前示例？")) return;
                examples.value = core.defaultTitleExamples();
                if (save(true)) editor.reload();
            });
        }
        else {
            field.value = saved.trim() ? saved : natural;
        }

        function describe() {
            const text = field.value.trim();
            status.textContent = !text ? "留空将使用中文默认"
                : text === natural ? "中文默认" : text === original ? "原版英文" : "自定义";
        }
        function save(editingExamples = false) {
            try {
                // Preserve the other field on the first edit of a legacy combined prompt.
                if (isTitle && (editingExamples || pendingSplit)) {
                    Zotero.Prefs.set(examplesKey, examples.value.trim(), true);
                }
                if (!editingExamples || pendingSplit) {
                    const text = field.value.trim();
                    Zotero.Prefs.set(PREF_PREFIX + key, text === natural ? "" : text, true);
                }
                pendingSplit = false;
                if (editingExamples) {
                    examplesStatus.textContent = examples.value.trim() ? "已保存" : "未启用 · 已保存";
                }
                else {
                    describe();
                    status.textContent += " · 已保存";
                }
            }
            catch {
                const target = editingExamples ? examplesStatus : status;
                target.textContent = "保存失败，请检查文本长度";
                return false;
            }
            return true;
        }
        function use(text) {
            field.value = text;
            save();
        }
        describe();
        field.addEventListener("input", () => save());
        field.addEventListener("blur", () => {
            if (!field.value.trim()) use(natural);
        });
        bindButton("ztt-" + kind + "-default", () => use(natural));
        bindButton("ztt-" + kind + "-original", () => use(original));
    }

    function bindSettings() {
        const pane = element("ztt-settings");
        if (!pane || pane.dataset.zttBound) return;
        const buttons = pane.querySelectorAll(".ztt-nav button");
        for (const button of buttons) {
            button.addEventListener("click", () => {
                for (const tab of buttons) {
                    tab.setAttribute("aria-pressed", String(tab === button));
                    element(tab.getAttribute("aria-controls")).hidden = tab !== button;
                }
                if (button.getAttribute("aria-controls") === "ztt-page-prompts") {
                    for (const panel of pane.querySelectorAll(".ztt-pairs")) panel.closest("details").dispatchEvent(new Event("toggle"));
                }
            });
        }
        const provider = element("ztt-provider");
        function showProvider(value) {
            for (const card of pane.querySelectorAll("[data-provider]")) {
                card.hidden = card.dataset.provider !== value;
                card.open = !card.hidden;
            }
            element("ztt-prompt-scope").textContent =
                ["google", "deepl", "microsoft", "libretranslate", "mymemory"].includes(value)
                    ? "当前服务为传统机器翻译。切换到 AI 对话模型后才会使用这些提示词。"
                    : value === "qwen" ? "Qwen-MT 使用专用翻译参数。仅对话模型使用下方提示词。"
                    : "当前服务使用下方提示词。请勿填写 API 密钥或隐私信息。";
        }
        provider.addEventListener("change", () => showProvider(provider.value));
        showProvider(Zotero.Prefs.get(PREF_PREFIX + "provider", true) || provider.value);
        bindPrompt("title", "aiTitlePrompt");
        bindPrompt("abstract", "aiAbstractPrompt");
        const terms = element("ztt-terminology-entries");
        terms.value = Zotero.Prefs.get(TERMINOLOGY_PREF, true) || "";
        bindPairs("terms", terms, text => {
            Zotero.Prefs.set(TERMINOLOGY_PREF, text, true);
            terms.value = text;
        });
        pane.dataset.zttBound = "true";
    }

    function init() {
        const found = [
            bindButton("ztt-rss-now", () => Zotero.ZoteroTitleTranslator.backfillRSS()),
            bindButton("ztt-library-now", () => Zotero.ZoteroTitleTranslator.backfillLibrary()),
            bindButton("ztt-rss-cancel", () => Zotero.ZoteroTitleTranslator.cancelRSS()),
            bindButton("ztt-rss-reset", () => Zotero.ZoteroTitleTranslator.resetRSSFailures()),
            bindButton(
                "ztt-import-terminology",
                () => importTerminologyFiles()
            ),
            bindButton(
                "ztt-export-terminology",
                () => exportTerminologyFile()
            ),
            bindButton(
                "ztt-save-terminology-template",
                () => saveCSVTemplate()
            ),
            bindButton(
                "ztt-select-pdf2zh-server",
                () => selectPdf2zhServerFolder()
            ),
            bindButton(
                "ztt-detect-pdf2zh-bridge",
                () => refreshPdf2zhBridgeStatus()
            ),
            bindButton(
                "ztt-sync-pdf2zh-glossary",
                () => syncPdf2zhGlossary()
            ),
            bindButton(
                "ztt-restore-pdf2zh-config",
                () => restorePdf2zhConfig()
            )
        ].some(Boolean);

        if (found || element("ztt-import-terminology")) {
            initialized = true;
            observer?.disconnect();
            observer = null;
            bindSettings();
            if (element("ztt-pdf2zh-bridge-status")) {
                refreshPdf2zhBridgeStatus();
            }
        }
    }

    root.ZoteroTitleTranslatorPreferences = {
        init,
        importTerminologyFiles,
        exportTerminologyFile,
        saveCSVTemplate,
        selectPdf2zhServerFolder,
        refreshPdf2zhBridgeStatus,
        syncPdf2zhGlossary,
        restorePdf2zhConfig
    };

    if (document.documentElement) {
        observer = new MutationObserver(init);
        observer.observe(
            document.documentElement,
            {
                childList: true,
                subtree: true
            }
        );
    }

    setTimeout(init, 0);
})(globalThis);
