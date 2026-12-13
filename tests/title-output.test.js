const assert = require('node:assert/strict');
const {extractGenericChatTranslation: extract} = require('../core');
const response = (content, finish_reason = 'stop') => ({choices: [{message: {content, reasoning_content: '模拟推理'}, finish_reason}]});
const valid = 'CRISPR 筛选揭示细胞命运';
assert.equal(extract(response(valid)), valid);
assert.equal(extract(response('<think>\n模拟推理\n</think>\n' + valid)), valid);
assert.equal(extract(response([{type: 'reasoning', text: '思考'}, {type: 'text', text: valid}])), valid);
assert.equal(extract({output_text: valid}), valid);
assert.equal(extract(response('Non-Chinese abstract'), 'abstract'), 'Non-Chinese abstract');
for (const reason of ['length', 'max_tokens', 'content_filter', 'tool_calls', null]) {
    assert.throws(() => extract(response(valid, reason)), /截断/);
}
for (const value of [null, '', '<think>分析', '分析</think>', '<thinking>思考</thinking>',
    '思考过程：推理', 'I need to translate 细胞', '用户要求翻译标题', 'Reasoning: 中文',
    [{type: 'thinking', text: '推理'}], '原文\n分析：解释', 'English reasoning only']) {
    assert.throws(() => extract(response(value)));
}
assert.throws(() => extract({status: 'incomplete', output_text: valid}));
assert.throws(() => extract({output_text: valid, usage: {completion_tokens: 256}}));
console.log('Reasoning and truncated title safeguards passed.');
