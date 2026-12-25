// A second opinion for hard estimates: Claude can ask a stronger model mid-reply (Anthropic's advisor tool, beta).
// It is an extra, never a dependency: if the API refuses it, the same request runs again without it.
type Row = Record<string, unknown>;

const API = 'https://api.anthropic.com/v1/messages';
const BETA = 'advisor-tool-2026-03-01';
const RETRY_AFTER = 60 * 60_000;
let offUntil = 0;

export const advisorOn = (): boolean => process.env.ADVISOR !== 'off' && Date.now() >= offUntil;
export function _resetAdvisor(): void { offUntil = 0; }

/** The tool, or nothing when it is off. One question per message, and a short answer, keeps the cost down. */
export function advisorTool(): Row[] {
  return advisorOn() ? [{ type: 'advisor_20260301', name: 'advisor', model: process.env.ADVISOR_MODEL || 'claude-opus-5-6', max_uses: 1, max_tokens: 2048 }] : [];
}

export const ADVISOR_RULES = `

SECOND OPINION: the advisor tool asks a more experienced estimator model, which sees this whole conversation. (It is not the shop's service advisor.) It is slow and costs money, so use it at most once, after your research and before you settle the prices, and only when the job is hard:
- the labour sources disagree by more than about 30%, or nothing solid matched a job of 3 hours or more;
- it is unclear which repair the symptoms call for, or several big repairs overlap in labour;
- the work is a major one: engine, transmission, timing, head gasket, hybrid or EV battery.
Never use it for oil changes, tires, brakes, batteries, alignments, flat-rate or canned services, lookups, or saving. The shop's own rules, invoices and lessons always beat its advice. Don't mention it in your reply.`;

const isAdvisor = (t: Row): boolean => t.type === 'advisor_20260301';
const list = (x: unknown): Row[] => (Array.isArray(x) ? (x as Row[]) : []);
export const askedAdvisor = (content: Row[]): boolean => content.some((b) => b.type === 'server_tool_use' && b.name === 'advisor');

/** What Claude said, leaving out anything written before a second opinion came back. */
export function saidAfterAdvice(content: Row[]): string {
  const text = (bs: Row[]) => bs.filter((b) => b.type === 'text').map((b) => String(b.text ?? '')).join('').trim();
  const at = content.map((b) => b.type).lastIndexOf('advisor_tool_result');
  return (at >= 0 && text(content.slice(at + 1))) || text(content);
}

/** POST to the Messages API, with the beta header only when the advisor is involved. */
export async function postClaude(body: Row, signal?: AbortSignal): Promise<Response> {
  const send = (b: Row, beta: boolean) => fetch(API, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': String(process.env.ANTHROPIC_API_KEY), 'anthropic-version': '2023-06-01', ...(beta ? { 'anthropic-beta': BETA } : {}) },
    body: JSON.stringify(b), signal,
  });
  const tools = list(body.tools);
  if (!tools.some(isAdvisor)) return send(body, false);
  const used = list(body.messages).some((m) => askedAdvisor(list(m.content)));
  const plain = { ...body, tools: tools.filter((t) => !isAdvisor(t)) };
  // Switched off by an earlier step of this same job.
  if (!used && !advisorOn()) return send(plain, false);
  const res = await send(body, true);
  if (used || ![400, 403, 404].includes(res.status)) {
    if (res.ok) logAdvice(await res.clone().json().catch(() => ({})) as Row);
    return res;
  }
  const again = await send(plain, false);
  if (again.ok) {
    offUntil = Date.now() + RETRY_AFTER;
    const why = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
    process.stdout.write(`advisor off for an hour ${JSON.stringify({ status: res.status, message: String(why.error?.message ?? '').slice(0, 300) })}\n`);
  }
  return again;
}

function logAdvice(data: Row): void {
  for (const b of list(data.content)) if (b.type === 'advisor_tool_result') {
    const u = list((data.usage as Row | undefined)?.iterations).find((i) => i.type === 'advisor_message');
    const c = (b.content ?? {}) as Row;
    process.stdout.write(`advisor ${JSON.stringify({ result: c.error_code ?? c.type, model: u?.model, tokensIn: u?.input_tokens, tokensOut: u?.output_tokens })}\n`);
  }
}
