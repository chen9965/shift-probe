export type ProbeProtocol = 'openai' | 'anthropic' | 'google';

export interface EndpointConfig {
  label?: string;
  baseUrl: string;
  model: string;
  apiKey?: string;
  protocol?: ProbeProtocol;
  timeoutMs?: number;
}

export interface ToolDef {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ChatTurnRequest {
  system?: string;
  prompt: string;
  temperature?: number;
  maxTokens?: number;
  stream?: boolean;
  tools?: ToolDef[];
}

export interface ToolCallObserved {
  name: string;
  argumentsRaw: string;
  argumentsParsed: Record<string, unknown> | null;
}

export interface ChatTurnResult {
  text: string;
  reasoningText: string;
  reportedModel: string | null;
  systemFingerprint: string | null;
  finishReason: string | null;
  toolCalls: ToolCallObserved[];
  ttftMs: number | null;
  totalMs: number;
  streamChunks: number;
  inputTokens: number | null;
  outputTokens: number | null;
  tokensPerSec: number | null;
  httpStatus: number;
  headers: Record<string, string>;
}

export function normalizeBaseUrl(raw: string, protocol: ProbeProtocol): string {
  const clean = raw.trim().replace(/\/+$/, '');
  if (protocol === 'openai') {
    if (/\/chat\/completions$/i.test(clean)) return clean.replace(/\/chat\/completions$/i, '');
    if (/\/v\d+(?:alpha|beta)?$/i.test(clean)) return clean;
    return `${clean}/v1`;
  }
  if (protocol === 'anthropic') {
    if (/\/v1\/messages$/i.test(clean)) return clean.replace(/\/v1\/messages$/i, '');
    if (/\/v1$/i.test(clean)) return clean.replace(/\/v1$/i, '');
    return clean;
  }
  if (/\/v1beta$/i.test(clean) || /\/v1$/i.test(clean)) return clean;
  return `${clean}/v1beta`;
}

export function inferProtocol(baseUrl: string, explicit?: ProbeProtocol): ProbeProtocol {
  if (explicit) return explicit;
  const lower = baseUrl.toLowerCase();
  if (lower.includes('anthropic.com')) return 'anthropic';
  if (lower.includes('generativelanguage.googleapis.com')) return 'google';
  return 'openai';
}

function pickHeaders(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of ['server', 'x-request-id', 'openai-organization', 'anthropic-ratelimit-requests-limit', 'cf-ray', 'via', 'x-powered-by']) {
    const val = headers.get(key);
    if (val) out[key] = val;
  }
  return out;
}

function safeJsonObject(raw: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

async function callOpenAi(endpoint: EndpointConfig, req: ChatTurnRequest): Promise<ChatTurnResult> {
  const base = normalizeBaseUrl(endpoint.baseUrl, 'openai');
  const url = `${base}/chat/completions`;
  const stream = req.stream ?? true;
  const messages: Record<string, unknown>[] = [];
  if (req.system) messages.push({ role: 'system', content: req.system });
  messages.push({ role: 'user', content: req.prompt });

  const body: Record<string, unknown> = {
    model: endpoint.model,
    messages,
    temperature: req.temperature ?? 0,
    max_tokens: req.maxTokens ?? 512,
    stream,
  };
  if (stream) {
    body.stream_options = { include_usage: true };
  }
  if (req.tools?.length) {
    body.tools = req.tools.map((t) => ({
      type: 'function',
      function: { name: t.name, description: t.description, parameters: t.parameters },
    }));
    body.tool_choice = 'auto';
  }

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (endpoint.apiKey) headers.Authorization = `Bearer ${endpoint.apiKey}`;

  const startedAt = performance.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), endpoint.timeoutMs ?? 45000);

  try {
    let res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    // Fallback cleanly if relay rejects stream_options
    if (res.status === 400 && stream && body.stream_options) {
      delete body.stream_options;
      res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    }

    const respHeaders = pickHeaders(res.headers);
    if (!res.ok) {
      const errBody = (await res.text().catch(() => '')).slice(0, 260);
      throw new Error(`HTTP ${res.status} from ${url}: ${errBody}`);
    }

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (!stream || !contentType.includes('text/event-stream')) {
      const data = (await res.json()) as Record<string, unknown>;
      const totalMs = Math.round(performance.now() - startedAt);
      const choice = Array.isArray(data.choices) ? (data.choices[0] as Record<string, unknown> | undefined) : undefined;
      const msg = (choice?.message as Record<string, unknown> | undefined) ?? {};
      const text = typeof msg.content === 'string' ? msg.content : '';
      const reasoningText = typeof msg.reasoning_content === 'string' ? msg.reasoning_content : '';
      const rawCalls = Array.isArray(msg.tool_calls) ? (msg.tool_calls as Record<string, unknown>[]) : [];
      const toolCalls: ToolCallObserved[] = rawCalls.map((c) => {
        const fn = (c.function as Record<string, unknown> | undefined) ?? {};
        const argsRaw = typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(fn.arguments ?? {});
        return {
          name: String(fn.name ?? ''),
          argumentsRaw: argsRaw,
          argumentsParsed: safeJsonObject(argsRaw),
        };
      });
      const usage = (data.usage as Record<string, unknown> | undefined) ?? {};
      const outTok = typeof usage.completion_tokens === 'number' ? usage.completion_tokens : null;
      const inTok = typeof usage.prompt_tokens === 'number' ? usage.prompt_tokens : null;
      return {
        text,
        reasoningText,
        reportedModel: typeof data.model === 'string' ? data.model : null,
        systemFingerprint: typeof data.system_fingerprint === 'string' ? data.system_fingerprint : null,
        finishReason: typeof choice?.finish_reason === 'string' ? choice.finish_reason : null,
        toolCalls,
        ttftMs: totalMs,
        totalMs,
        streamChunks: 1,
        inputTokens: inTok,
        outputTokens: outTok,
        tokensPerSec: outTok && totalMs > 0 ? Math.round((outTok / (totalMs / 1000)) * 10) / 10 : null,
        httpStatus: res.status,
        headers: respHeaders,
      };
    }

    const reader = res.body?.getReader();
    if (!reader) throw new Error('Empty streaming body');
    const decoder = new TextDecoder();
    let buffer = '';
    let text = '';
    let reasoningText = '';
    let reportedModel: string | null = null;
    let systemFingerprint: string | null = null;
    let finishReason: string | null = null;
    let ttftMs: number | null = null;
    let streamChunks = 0;
    let inputTokens: number | null = null;
    let outputTokens: number | null = null;
    const callMap = new Map<number, { name: string; args: string }>();

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const payload = trimmed.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        const parsed = safeJsonObject(payload);
        if (!parsed) continue;
        if (typeof parsed.model === 'string' && parsed.model) reportedModel = parsed.model;
        if (typeof parsed.system_fingerprint === 'string' && parsed.system_fingerprint) {
          systemFingerprint = parsed.system_fingerprint;
        }
        const usage = parsed.usage as Record<string, unknown> | undefined;
        if (usage) {
          if (typeof usage.prompt_tokens === 'number') inputTokens = usage.prompt_tokens;
          if (typeof usage.completion_tokens === 'number') outputTokens = usage.completion_tokens;
        }
        const choice = Array.isArray(parsed.choices) ? (parsed.choices[0] as Record<string, unknown> | undefined) : undefined;
        if (!choice) continue;
        if (typeof choice.finish_reason === 'string') finishReason = choice.finish_reason;
        const delta = (choice.delta as Record<string, unknown> | undefined) ?? {};
        const chunkText = typeof delta.content === 'string' ? delta.content : '';
        const chunkReason =
          typeof delta.reasoning_content === 'string'
            ? delta.reasoning_content
            : typeof delta.reasoning === 'string'
              ? delta.reasoning
              : '';
        if (chunkText || chunkReason || Array.isArray(delta.tool_calls)) {
          if (ttftMs === null) ttftMs = Math.round(performance.now() - startedAt);
          streamChunks++;
        }
        text += chunkText;
        reasoningText += chunkReason;
        if (Array.isArray(delta.tool_calls)) {
          for (const rawTc of delta.tool_calls as Record<string, unknown>[]) {
            const idx = typeof rawTc.index === 'number' ? rawTc.index : 0;
            const entry = callMap.get(idx) ?? { name: '', args: '' };
            const fn = (rawTc.function as Record<string, unknown> | undefined) ?? {};
            if (typeof fn.name === 'string') entry.name += fn.name;
            if (typeof fn.arguments === 'string') entry.args += fn.arguments;
            callMap.set(idx, entry);
          }
        }
      }
    }

    const totalMs = Math.max(1, Math.round(performance.now() - startedAt));
    const genSec = Math.max(0.05, (totalMs - (ttftMs ?? 0)) / 1000);
    const estOut = outputTokens ?? Math.max(1, Math.round((text.length + reasoningText.length) / 3.8));
    const tokensPerSec = Math.round((estOut / genSec) * 10) / 10;

    const toolCalls: ToolCallObserved[] = [...callMap.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, v]) => ({
        name: v.name,
        argumentsRaw: v.args,
        argumentsParsed: safeJsonObject(v.args),
      }));

    return {
      text,
      reasoningText,
      reportedModel,
      systemFingerprint,
      finishReason,
      toolCalls,
      ttftMs: ttftMs ?? totalMs,
      totalMs,
      streamChunks,
      inputTokens,
      outputTokens,
      tokensPerSec,
      httpStatus: res.status,
      headers: respHeaders,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function callAnthropic(endpoint: EndpointConfig, req: ChatTurnRequest): Promise<ChatTurnResult> {
  const base = normalizeBaseUrl(endpoint.baseUrl, 'anthropic');
  const url = `${base}/v1/messages`;
  const body: Record<string, unknown> = {
    model: endpoint.model,
    max_tokens: req.maxTokens ?? 512,
    temperature: req.temperature ?? 0,
    messages: [{ role: 'user', content: req.prompt }],
    stream: false,
  };
  if (req.system) body.system = req.system;
  if (req.tools?.length) {
    body.tools = req.tools.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.parameters,
    }));
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'anthropic-version': '2023-06-01',
  };
  if (endpoint.apiKey) headers['x-api-key'] = endpoint.apiKey;

  const startedAt = performance.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), endpoint.timeoutMs ?? 45000);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const respHeaders = pickHeaders(res.headers);
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} from ${url}: ${(await res.text().catch(() => '')).slice(0, 260)}`);
    }
    const data = (await res.json()) as Record<string, unknown>;
    const totalMs = Math.max(1, Math.round(performance.now() - startedAt));
    const blocks = Array.isArray(data.content) ? (data.content as Record<string, unknown>[]) : [];
    let text = '';
    let reasoningText = '';
    const toolCalls: ToolCallObserved[] = [];
    for (const b of blocks) {
      if (b.type === 'text' && typeof b.text === 'string') text += b.text;
      if (b.type === 'thinking' && typeof b.thinking === 'string') reasoningText += b.thinking;
      if (b.type === 'tool_use' && typeof b.name === 'string') {
        const inputObj = b.input && typeof b.input === 'object' ? (b.input as Record<string, unknown>) : null;
        toolCalls.push({ name: b.name, argumentsRaw: JSON.stringify(b.input ?? {}), argumentsParsed: inputObj });
      }
    }
    const usage = (data.usage as Record<string, unknown> | undefined) ?? {};
    const inTok = typeof usage.input_tokens === 'number' ? usage.input_tokens : null;
    const outTok = typeof usage.output_tokens === 'number' ? usage.output_tokens : null;
    return {
      text,
      reasoningText,
      reportedModel: typeof data.model === 'string' ? data.model : null,
      systemFingerprint: null,
      finishReason: typeof data.stop_reason === 'string' ? data.stop_reason : null,
      toolCalls,
      ttftMs: totalMs,
      totalMs,
      streamChunks: 1,
      inputTokens: inTok,
      outputTokens: outTok,
      tokensPerSec: outTok ? Math.round((outTok / (totalMs / 1000)) * 10) / 10 : null,
      httpStatus: res.status,
      headers: respHeaders,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function callGoogle(endpoint: EndpointConfig, req: ChatTurnRequest): Promise<ChatTurnResult> {
  const base = normalizeBaseUrl(endpoint.baseUrl, 'google');
  const keyParam = endpoint.apiKey ? `?key=${encodeURIComponent(endpoint.apiKey)}` : '';
  const url = `${base}/models/${encodeURIComponent(endpoint.model)}:generateContent${keyParam}`;
  const body: Record<string, unknown> = {
    contents: [{ role: 'user', parts: [{ text: req.prompt }] }],
    generationConfig: {
      temperature: req.temperature ?? 0,
      maxOutputTokens: req.maxTokens ?? 512,
    },
  };
  if (req.system) body.systemInstruction = { parts: [{ text: req.system }] };
  if (req.tools?.length) {
    body.tools = [{ functionDeclarations: req.tools.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters })) }];
  }

  const startedAt = performance.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), endpoint.timeoutMs ?? 45000);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const respHeaders = pickHeaders(res.headers);
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} from ${url}: ${(await res.text().catch(() => '')).slice(0, 260)}`);
    }
    const data = (await res.json()) as Record<string, unknown>;
    const totalMs = Math.max(1, Math.round(performance.now() - startedAt));
    const cand = Array.isArray(data.candidates) ? (data.candidates[0] as Record<string, unknown> | undefined) : undefined;
    const content = (cand?.content as Record<string, unknown> | undefined) ?? {};
    const parts = Array.isArray(content.parts) ? (content.parts as Record<string, unknown>[]) : [];
    let text = '';
    const toolCalls: ToolCallObserved[] = [];
    for (const p of parts) {
      if (typeof p.text === 'string') text += p.text;
      if (p.functionCall && typeof p.functionCall === 'object') {
        const fc = p.functionCall as Record<string, unknown>;
        const argsObj = fc.args && typeof fc.args === 'object' ? (fc.args as Record<string, unknown>) : null;
        toolCalls.push({ name: String(fc.name ?? ''), argumentsRaw: JSON.stringify(fc.args ?? {}), argumentsParsed: argsObj });
      }
    }
    const usage = (data.usageMetadata as Record<string, unknown> | undefined) ?? {};
    const inTok = typeof usage.promptTokenCount === 'number' ? usage.promptTokenCount : null;
    const outTok = typeof usage.candidatesTokenCount === 'number' ? usage.candidatesTokenCount : null;
    return {
      text,
      reasoningText: '',
      reportedModel: typeof data.modelVersion === 'string' ? data.modelVersion : null,
      systemFingerprint: null,
      finishReason: typeof cand?.finishReason === 'string' ? cand.finishReason : null,
      toolCalls,
      ttftMs: totalMs,
      totalMs,
      streamChunks: 1,
      inputTokens: inTok,
      outputTokens: outTok,
      tokensPerSec: outTok ? Math.round((outTok / (totalMs / 1000)) * 10) / 10 : null,
      httpStatus: res.status,
      headers: respHeaders,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function runChatTurn(endpoint: EndpointConfig, req: ChatTurnRequest): Promise<ChatTurnResult> {
  const protocol = inferProtocol(endpoint.baseUrl, endpoint.protocol);
  if (protocol === 'anthropic') return callAnthropic(endpoint, req);
  if (protocol === 'google') return callGoogle(endpoint, req);
  return callOpenAi(endpoint, req);
}
