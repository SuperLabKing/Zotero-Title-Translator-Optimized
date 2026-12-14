const assert = require("node:assert/strict");
const core = require("../core.js");
const terms = [{ source: "RNA", target: "核糖核酸" }];
const prompt = "测试提示词";
const source = "RNA structure";
for (const kind of ["title", "abstract"]) {
    const args = [source, {}, terms, kind, prompt];
    const expected = core.academicTranslationInstruction(terms, kind, prompt);
    assert.ok(expected.startsWith(prompt));
    assert.ok(expected.includes("RNA => 核糖核酸"));
    for (const payload of [
        core.buildGenericChatPayload("mock", ...args),
        core.buildQwenPayload("qwen-plus", ...args),
        core.buildOllamaPayload({model: "mock", title: source, terminologyEntries: terms, contentKind: kind, prompt})
    ]) {
        assert.equal(payload.messages[0].content, expected);
        assert.equal(payload.messages[1].content, source);
    }
    const gemini = core.buildGeminiPayload(source, terms, kind, prompt);
    assert.equal(gemini.system_instruction.parts[0].text, expected);
    assert.equal(gemini.contents[0].parts[0].text, source);
    const mt = core.buildQwenPayload("qwen-mt-plus", ...args);
    assert.equal(mt.messages.length, 1);
    assert.ok(!mt.translation_options.domains.includes(prompt));
    const local = core.buildOllamaPayload({model: "translategemma", title: source, contentKind: kind, prompt});
    assert.ok(local.messages[0].content.includes(prompt));
    assert.ok(local.messages[0].content.endsWith(source));
    assert.ok(core.defaultAIPrompt(kind).includes(kind === "abstract" ? "统计量" : "中文学术标题"));
}
const titlePrompt = core.composeTitlePrompt("");
const plain = core.defaultAIPrompt("title");
const examples = core.defaultTitleExamples();
assert.deepEqual(core.titlePromptParts(titlePrompt), {prompt: plain, examples});
assert.equal(core.composeTitlePrompt(titlePrompt), titlePrompt);
assert.equal(core.composeTitlePrompt("legacy custom"), "legacy custom");
assert.equal(core.composeTitlePrompt("", ""), plain);
assert.equal(core.composeTitlePrompt("custom", "sample").endsWith("sample"), true);
assert.equal(core.composeTitlePrompt("custom", "sample").startsWith("custom"), true);
const abstractPrompt = core.defaultAIPrompt("abstract");
for (const sample of ["调控基因组学", "药物反应预测框架", "组织再生的细胞起源"]) {
    assert.ok(titlePrompt.includes(sample));
    assert.ok(!plain.includes(sample));
    assert.ok(!abstractPrompt.includes(sample));
}
const system = core.buildGenericChatPayload("mock", source, {}, terms, "title", titlePrompt).messages[0].content;
assert.ok(system.startsWith(titlePrompt));
assert.ok(system.endsWith("RNA => 核糖核酸"));
console.log("AI prompt routing and terminology tests passed.");
