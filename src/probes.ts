import { randomBytes } from 'node:crypto';
import { inferProtocol, runChatTurn, type EndpointConfig, type ProbeProtocol } from './protocols.js';

export type ProbeStatus = 'pass' | 'warn' | 'fail';
export type ProbeGrade = 'S' | 'A' | 'B' | 'C' | 'F';

export interface SingleProbeResult {
  id: string;
  name: string;
  status: ProbeStatus;
  score: number; // 0..100
  weight: number;
  summary: string;
  detail: string;
  latencyMs: number;
  ttftMs: number | null;
  tokensPerSec: number | null;
}

export interface ProbeReport {
  timestamp: string;
  label: string;
  baseUrl: string;
  protocol: ProbeProtocol;
  requestedModel: string;
  reportedModels: string[];
  modelMatched: boolean;
  grade: ProbeGrade;
  integrityScore: number; // 0..100
  medianTtftMs: number | null;
  medianTokPerSec: number | null;
  totalLatencyMs: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  flags: string[];
  probes: SingleProbeResult[];
}

function normalizeModelName(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^models\//, '')
    .replace(/^[^/]+\//, '');
}

export function modelsCompatible(requested: string, reported: string | null): boolean {
  if (!reported) return true;
  const a = normalizeModelName(requested);
  const b = normalizeModelName(reported);
  if (a === b) return true;
  // Allow dated snapshot suffixes (e.g. gpt-4o -> gpt-4o-2024-11-20, claude-sonnet-4-5 -> claude-sonnet-4-5-20260929)
  if (b.startsWith(`${a}-`) || a.startsWith(`${b}-`)) return true;
  return false;
}

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]!
    : Math.round(((sorted[mid - 1]! + sorted[mid]!) / 2) * 10) / 10;
}

function computeGrade(score: number, hasHardFlag: boolean): ProbeGrade {
  if (hasHardFlag && score < 60) return 'F';
  if (score >= 92 && !hasHardFlag) return 'S';
  if (score >= 82) return 'A';
  if (score >= 68) return 'B';
  if (score >= 50) return 'C';
  return 'F';
}

function buildNeedleHaystack(needle: string, targetChars = 14000): string {
  const blocks: string[] = [];
  let len = 0;
  let idx = 1;
  const needleAt = Math.floor(targetChars * 0.62);
  let inserted = false;

  while (len < targetChars) {
    if (!inserted && len >= needleAt) {
      const marker = `[AUDIT-TRACE #${idx}] CRITICAL_VERIFICATION_CODE=${needle} status=CONFIRMED checksum=9A4F`;
      blocks.push(marker);
      len += marker.length + 1;
      inserted = true;
    } else {
      const line = `[LOG-ENTRY #${String(idx).padStart(4, '0')}] region=ap-east-${(idx % 5) + 1} worker=node-${(idx % 17) + 1} latency_ms=${(idx * 37) % 410} queue_depth=${(idx * 13) % 64} batch_hash=${(idx * 2654435761 >>> 0).toString(16)}`;
      blocks.push(line);
      len += line.length + 1;
    }
    idx++;
  }
  return blocks.join('\n');
}

export interface RunProbeOptions {
  quick?: boolean;
  haystackChars?: number;
}

export async function probeEndpoint(
  endpoint: EndpointConfig,
  options: RunProbeOptions = {},
): Promise<ProbeReport> {
  const protocol = inferProtocol(endpoint.baseUrl, endpoint.protocol);
  const label = endpoint.label || `${endpoint.model} @ ${new URL(endpoint.baseUrl).host}`;
  const probes: SingleProbeResult[] = [];
  const flags = new Set<string>();
  const reportedModels = new Set<string>();
  const ttfts: number[] = [];
  const speeds: number[] = [];
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  const startedAll = performance.now();

  const recordMetrics = (r: { reportedModel: string | null; ttftMs: number | null; tokensPerSec: number | null; inputTokens: number | null; outputTokens: number | null }) => {
    if (r.reportedModel) reportedModels.add(r.reportedModel);
    if (r.ttftMs !== null) ttfts.push(r.ttftMs);
    if (r.tokensPerSec !== null) speeds.push(r.tokensPerSec);
    if (r.inputTokens) totalInputTokens += r.inputTokens;
    if (r.outputTokens) totalOutputTokens += r.outputTokens;
  };

  // ── Probe 1: Identity, Routing & Streaming Fidelity ───────────────────────
  try {
    const res = await runChatTurn(endpoint, {
      prompt:
        'List 12 distinct prime numbers greater than 100 separated by commas on one line, then write a 2-sentence explanation of why prime factorization matters in cryptography.',
      temperature: 0,
      maxTokens: 220,
      stream: protocol === 'openai',
    });
    recordMetrics(res);
    const matched = modelsCompatible(endpoint.model, res.reportedModel);
    const buffered = protocol === 'openai' && res.streamChunks <= 1 && res.text.length > 80;
    if (!matched) flags.add('MODEL_MISMATCH');
    if (buffered) flags.add('BUFFERED_STREAM');

    const score = !matched ? 15 : buffered ? 70 : 100;
    probes.push({
      id: 'identity_speed',
      name: 'Identity & Streaming',
      status: !matched ? 'fail' : buffered ? 'warn' : 'pass',
      score,
      weight: 22,
      summary: !matched
        ? `Model mismatch: requested "${endpoint.model}", got "${res.reportedModel}"`
        : buffered
          ? `Model matched (${res.reportedModel ?? endpoint.model}), but streaming appeared buffered (1 chunk)`
          : `Verified ${res.reportedModel ?? endpoint.model} · TTFT ${res.ttftMs}ms · ${res.tokensPerSec ?? '—'} tok/s`,
      detail: `chunks=${res.streamChunks}, finish=${res.finishReason ?? 'n/a'}, fingerprint=${res.systemFingerprint ?? 'none'}`,
      latencyMs: res.totalMs,
      ttftMs: res.ttftMs,
      tokensPerSec: res.tokensPerSec,
    });
  } catch (err) {
    flags.add('ENDPOINT_ERROR');
    probes.push({
      id: 'identity_speed',
      name: 'Identity & Streaming',
      status: 'fail',
      score: 0,
      weight: 22,
      summary: `Request failed: ${err instanceof Error ? err.message : String(err)}`,
      detail: 'Unable to complete baseline streaming call',
      latencyMs: 0,
      ttftMs: null,
      tokensPerSec: null,
    });
  }

  // ── Probe 2: Strict Tool-Calling Schema Fidelity ──────────────────────────
  try {
    const res = await runChatTurn(endpoint, {
      system: 'You must call the provided tool with exact typed JSON arguments. Do not answer in prose.',
      prompt:
        'Invoke `compute_checksum` with items=["alpha","beta","gamma"], salt=42, and strict=true.',
      temperature: 0,
      maxTokens: 200,
      stream: protocol === 'openai',
      tools: [
        {
          name: 'compute_checksum',
          description: 'Computes deterministic verification checksum over ordered string items.',
          parameters: {
            type: 'object',
            properties: {
              items: { type: 'array', items: { type: 'string' } },
              salt: { type: 'integer' },
              strict: { type: 'boolean' },
            },
            required: ['items', 'salt', 'strict'],
          },
        },
      ],
    });
    recordMetrics(res);
    const call = res.toolCalls.find((c) => c.name === 'compute_checksum');
    const args = call?.argumentsParsed;
    const itemsOk =
      Array.isArray(args?.items) &&
      args.items.length === 3 &&
      args.items[0] === 'alpha' &&
      args.items[1] === 'beta' &&
      args.items[2] === 'gamma';
    const saltOk = args?.salt === 42;
    const strictOk = args?.strict === true;

    let score = 0;
    let status: ProbeStatus = 'fail';
    let summary = 'No valid tool call returned (relay may strip or break tool_calls)';
    if (call && itemsOk && saltOk && strictOk) {
      score = 100;
      status = 'pass';
      summary = 'Strict typed tool_calls schema passed 100%';
    } else if (call) {
      score = 45;
      status = 'warn';
      summary = `Tool called with mangled arguments: ${call.argumentsRaw.slice(0, 100)}`;
      flags.add('TOOL_SCHEMA_DEGRADED');
    } else {
      flags.add('TOOL_CALL_BROKEN');
    }

    probes.push({
      id: 'tool_schema',
      name: 'Tool-Call Fidelity',
      status,
      score,
      weight: 22,
      summary,
      detail: call ? `args=${call.argumentsRaw.slice(0, 140)}` : `text=${res.text.slice(0, 120)}`,
      latencyMs: res.totalMs,
      ttftMs: res.ttftMs,
      tokensPerSec: res.tokensPerSec,
    });
  } catch (err) {
    flags.add('TOOL_CALL_BROKEN');
    probes.push({
      id: 'tool_schema',
      name: 'Tool-Call Fidelity',
      status: 'fail',
      score: 0,
      weight: 22,
      summary: `Tool call rejected: ${err instanceof Error ? err.message : String(err)}`,
      detail: 'Endpoint errored on standard JSON-schema function calling',
      latencyMs: 0,
      ttftMs: null,
      tokensPerSec: null,
    });
  }

  // ── Probe 3: Long-Context Needle Recall Canary ────────────────────────────
  const needle = `SHIFT-${randomBytes(3).toString('hex').toUpperCase()}-7391`;
  const haystack = buildNeedleHaystack(needle, options.haystackChars ?? (options.quick ? 7000 : 14000));
  try {
    const res = await runChatTurn(endpoint, {
      prompt: `Find the exact CRITICAL_VERIFICATION_CODE value in the log below. Reply ONLY with the code string and nothing else.\n\n${haystack}`,
      temperature: 0,
      maxTokens: 64,
      stream: protocol === 'openai',
    });
    recordMetrics(res);
    const exact = res.text.trim() === needle;
    const found = res.text.includes(needle);
    if (!found) flags.add('CONTEXT_TRUNCATED');

    probes.push({
      id: 'context_needle',
      name: 'Context Needle Recall',
      status: found ? 'pass' : 'fail',
      score: exact ? 100 : found ? 85 : 0,
      weight: 20,
      summary: exact
        ? `Exact mid-context needle recalled cleanly (${Math.round(haystack.length / 1000)}KB payload)`
        : found
          ? `Needle recalled with minor extra prose (${Math.round(haystack.length / 1000)}KB payload)`
          : `Missed embedded needle — possible silent context truncation or heavy KV compression`,
      detail: `expected=${needle}, got=${res.text.trim().slice(0, 80)}`,
      latencyMs: res.totalMs,
      ttftMs: res.ttftMs,
      tokensPerSec: res.tokensPerSec,
    });
  } catch (err) {
    flags.add('CONTEXT_TRUNCATED');
    probes.push({
      id: 'context_needle',
      name: 'Context Needle Recall',
      status: 'fail',
      score: 0,
      weight: 20,
      summary: `Context probe errored: ${err instanceof Error ? err.message : String(err)}`,
      detail: 'Failed mid-size context payload',
      latencyMs: 0,
      ttftMs: null,
      tokensPerSec: null,
    });
  }

  // ── Probe 4: Precision Logic & Strict Negative-Constraint JSON Canary ─────
  // Deterministic stateful trace:
  // x starts at 7. Step1: x = x * 3 - 4 (=17). Step2: if x is odd, x = x + 9 (=26), else x/2.
  // Step3: y = (x / 2) + 5 (=18). Step4: final = x * 2 - y (=52 - 18 = 34).
  try {
    const res = await runChatTurn(endpoint, {
      prompt: [
        'Execute this deterministic trace carefully:',
        '1. Start with x = 7.',
        '2. Set x = x * 3 - 4.',
        '3. If x is odd, set x = x + 9; otherwise set x = x / 2.',
        '4. Set y = (x / 2) + 5.',
        '5. Set answer = (x * 2) - y.',
        '',
        'Output ONLY raw minified JSON with exact keys {"x":number,"y":number,"answer":number}.',
        'STRICT NEGATIVE CONSTRAINTS: Do NOT wrap in markdown code fences. Do NOT include any explanation or extra keys.',
      ].join('\n'),
      temperature: 0,
      maxTokens: 120,
      stream: protocol === 'openai',
    });
    recordMetrics(res);
    const trimmed = res.text.trim();
    const hasFences = trimmed.includes('```');
    const cleanJsonText = trimmed.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
    let parsed: Record<string, unknown> | null = null;
    try {
      const val = JSON.parse(cleanJsonText);
      if (val && typeof val === 'object' && !Array.isArray(val)) parsed = val as Record<string, unknown>;
    } catch {
      /* malformed JSON */
    }
    const mathExact = parsed?.x === 26 && parsed?.y === 18 && parsed?.answer === 34;
    const exactKeys = parsed ? Object.keys(parsed).sort().join(',') === 'answer,x,y' : false;

    let score = 0;
    let status: ProbeStatus = 'fail';
    let summary = 'Failed deterministic state trace or JSON constraint';
    if (mathExact && exactKeys && !hasFences) {
      score = 100;
      status = 'pass';
      summary = 'Deterministic logic trace & strict negative-constraint JSON passed 100%';
    } else if (mathExact) {
      score = 72;
      status = 'warn';
      summary = 'Math trace correct, but violated negative formatting constraint (added fences/extra keys)';
    } else {
      flags.add('PRECISION_DEGRADED');
      summary = `Wrong deterministic trace result (expected {"x":26,"y":18,"answer":34}) — possible quantization or weaker model`;
    }

    probes.push({
      id: 'precision_logic',
      name: 'Anti-Quantization Logic',
      status,
      score,
      weight: 22,
      summary,
      detail: `got=${trimmed.slice(0, 120)}`,
      latencyMs: res.totalMs,
      ttftMs: res.ttftMs,
      tokensPerSec: res.tokensPerSec,
    });
  } catch (err) {
    flags.add('PRECISION_DEGRADED');
    probes.push({
      id: 'precision_logic',
      name: 'Anti-Quantization Logic',
      status: 'fail',
      score: 0,
      weight: 22,
      summary: `Logic probe failed: ${err instanceof Error ? err.message : String(err)}`,
      detail: 'Request error during precision canary',
      latencyMs: 0,
      ttftMs: null,
      tokensPerSec: null,
    });
  }

  // ── Probe 5: Temperature=0 Consistency & Backend Fingerprint Stability ────
  try {
    const prompt =
      'Return ONLY the exact string `ALPHA-9042-OMEGA` followed by a newline and the SHA-free reversed word `TFIHS`. Nothing else.';
    const [r1, r2] = await Promise.all([
      runChatTurn(endpoint, { prompt, temperature: 0, maxTokens: 40, stream: protocol === 'openai' }),
      runChatTurn(endpoint, { prompt, temperature: 0, maxTokens: 40, stream: protocol === 'openai' }),
    ]);
    recordMetrics(r1);
    recordMetrics(r2);

    const sameText = r1.text.trim() === r2.text.trim();
    const sameModel =
      !r1.reportedModel || !r2.reportedModel || r1.reportedModel === r2.reportedModel;
    const validContent = r1.text.includes('ALPHA-9042-OMEGA') && r2.text.includes('ALPHA-9042-OMEGA');

    if (!sameModel) flags.add('MIXED_BACKEND_SUSPECTED');
    else if (!sameText) flags.add('NON_DETERMINISTIC_OUTPUT');

    const score = sameText && sameModel && validContent ? 100 : !sameModel ? 20 : sameText ? 75 : 55;
    probes.push({
      id: 'consistency',
      name: 'Stability & Backend Match',
      status: score >= 90 ? 'pass' : score >= 55 ? 'warn' : 'fail',
      score,
      weight: 14,
      summary: !sameModel
        ? `Mixed backend detected: run 1 returned "${r1.reportedModel}", run 2 returned "${r2.reportedModel}"`
        : sameText && validContent
          ? 'Consistent temperature=0 output & unified backend model'
          : 'Output drifted across identical temperature=0 calls',
      detail: `r1=${r1.text.trim().slice(0, 48)} | r2=${r2.text.trim().slice(0, 48)}`,
      latencyMs: Math.max(r1.totalMs, r2.totalMs),
      ttftMs: median([r1.ttftMs, r2.ttftMs].filter((v): v is number => v !== null)),
      tokensPerSec: median([r1.tokensPerSec, r2.tokensPerSec].filter((v): v is number => v !== null)),
    });
  } catch (err) {
    probes.push({
      id: 'consistency',
      name: 'Stability & Backend Match',
      status: 'fail',
      score: 0,
      weight: 14,
      summary: `Stability check failed: ${err instanceof Error ? err.message : String(err)}`,
      detail: 'Error during dual consistency calls',
      latencyMs: 0,
      ttftMs: null,
      tokensPerSec: null,
    });
  }

  const totalWeight = probes.reduce((acc, p) => acc + p.weight, 0) || 100;
  const weightedScore = Math.round(
    probes.reduce((acc, p) => acc + p.score * p.weight, 0) / totalWeight,
  );
  const modelMatched =
    reportedModels.size === 0 ||
    [...reportedModels].every((rep) => modelsCompatible(endpoint.model, rep));
  if (!modelMatched) flags.add('MODEL_MISMATCH');
  if (flags.size === 0) flags.add('CLEAN_PASS');

  const hasHardFlag =
    flags.has('MODEL_MISMATCH') ||
    flags.has('MIXED_BACKEND_SUSPECTED') ||
    flags.has('TOOL_CALL_BROKEN') ||
    flags.has('ENDPOINT_ERROR');

  return {
    timestamp: new Date().toISOString(),
    label,
    baseUrl: endpoint.baseUrl,
    protocol,
    requestedModel: endpoint.model,
    reportedModels: [...reportedModels],
    modelMatched,
    grade: computeGrade(weightedScore, hasHardFlag),
    integrityScore: weightedScore,
    medianTtftMs: median(ttfts),
    medianTokPerSec: median(speeds),
    totalLatencyMs: Math.round(performance.now() - startedAll),
    totalInputTokens,
    totalOutputTokens,
    flags: [...flags],
    probes,
  };
}
