import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { _resetAdvisor, advisorTool, postClaude, saidAfterAdvice } from '../web/advisor.js';
import { newConversation, runTurn, toolDefinitions } from '../web/agent.js';

type Row = Record<string, unknown>;
const realFetch = globalThis.fetch;
let sent: Array<{ body: Row; beta: string | null }>;
function fake(replies: Array<[number, Row]>) {
  sent = [];
  globalThis.fetch = (async (_u: unknown, init?: RequestInit) => {
    sent.push({ body: JSON.parse(String(init?.body)), beta: new Headers(init?.headers).get('anthropic-beta') });
    const [status, body] = replies.shift()!;
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
}
const has = (b: Row) => (b.tools as Row[]).some((t) => t.name === 'advisor');
const ok: [number, Row] = [200, { stop_reason: 'end_turn', content: [{ type: 'text', text: 'done' }] }];
const advice: Row[] = [
  { type: 'text', text: 'Checking.' }, { type: 'server_tool_use', id: 's1', name: 'advisor', input: {} },
  { type: 'advisor_tool_result', tool_use_id: 's1', content: { type: 'advisor_redacted_result', encrypted_content: 'x' } },
];

describe('second opinion (advisor tool)', () => {
  beforeEach(() => { process.env.ANTHROPIC_API_KEY = 'k'; process.env.SCOPE_CHECK = 'off'; _resetAdvisor(); });
  afterEach(() => { globalThis.fetch = realFetch; for (const k of ['ANTHROPIC_API_KEY', 'SCOPE_CHECK', 'ADVISOR']) delete process.env[k]; _resetAdvisor(); });

  it('is offered once per message with the beta header, and the cache mark stays on the last tool', async () => {
    fake([ok]);
    await runTurn(newConversation(), 'head gasket on a 2012 Cruze', () => {}, async () => true);
    assert.equal(sent[0].beta, 'advisor-tool-2026-03-01');
    assert.equal((sent[0].body.tools as Row[]).find((t) => t.name === 'advisor')!.max_uses, 1);
    assert.match(JSON.stringify(sent[0].body.system), /SECOND OPINION/);
    assert.ok(toolDefinitions().at(-1)!.cache_control);
  });

  it('ADVISOR=off removes the tool, the rules and the header', async () => {
    process.env.ADVISOR = 'off'; fake([ok]);
    await runTurn(newConversation(), 'head gasket', () => {}, async () => true);
    assert.equal(has(sent[0].body), false); assert.equal(sent[0].beta, null);
    assert.doesNotMatch(JSON.stringify(sent[0].body.system), /SECOND OPINION/);
  });

  it('a refusal runs the request again without it, then leaves it off', async () => {
    fake([[400, { error: { message: 'bad pair' } }], ok, ok]);
    const body = { tools: [...advisorTool(), { name: 'x' }], messages: [] };
    assert.equal((await postClaude(body)).status, 200);
    assert.deepEqual(sent.map((s) => has(s.body)), [true, false]);
    assert.equal(advisorTool().length, 0);
    await postClaude(body);
    assert.equal(has(sent[2].body), false);
  });

  it('an unrelated bad request does not switch it off', async () => {
    fake([[400, {}], [400, {}]]);
    assert.equal((await postClaude({ tools: advisorTool(), messages: [] })).status, 400);
    assert.equal(advisorTool().length, 1);
  });

  it('advice goes back unchanged on the next step, and only the text after it is the reply', async () => {
    fake([[200, { stop_reason: 'pause_turn', content: advice.slice(1) }], [200, { stop_reason: 'end_turn', content: [...advice, { type: 'text', text: 'Plan' }] }]]);
    const events: Array<[string, unknown]> = [];
    assert.equal(await runTurn(newConversation(), 'timing chain', (e, d) => events.push([e, d]), async () => true), 'Plan');
    assert.match(JSON.stringify(sent[1].body.messages), /"encrypted_content":"x"/);
    assert.equal(has(sent[1].body), true); assert.ok(sent[1].beta);
    assert.match(JSON.stringify(events), /Getting a second opinion/);
    assert.equal(saidAfterAdvice(advice), 'Checking.');
  });
});
