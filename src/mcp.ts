import readline from 'node:readline';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { probeEndpoint } from './probes.js';
import type { ProbeProtocol } from './protocols.js';
import { formatProbeTerminal, renderProbeReportSvg } from './report-svg.js';

interface JsonRpcReq {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

const TOOLS = [
  {
    name: 'probe_endpoint',
    description:
      'Run a 30-second forensic integrity, anti-quantization, tool-calling fidelity, context-recall, and latency probe on any OpenAI, Anthropic, Google, or relay LLM endpoint. Optionally writes a shareable Sanctuary Dark SVG report card.',
    inputSchema: {
      type: 'object',
      properties: {
        baseUrl: { type: 'string', description: 'API base URL (e.g. https://api.deepseek.com/v1 or http://127.0.0.1:11434/v1).' },
        model: { type: 'string', description: 'Model ID to probe.' },
        protocol: { type: 'string', enum: ['openai', 'anthropic', 'google'], description: 'Optional protocol override.' },
        apiKeyEnv: { type: 'string', description: 'Environment variable name holding the API key (e.g. DEEPSEEK_API_KEY).' },
        quick: { type: 'boolean', description: 'Use a smaller context haystack for ultra-fast probing.' },
        outSvg: { type: 'string', description: 'Optional output path to write a Sanctuary Dark SVG health card.' },
      },
      required: ['baseUrl', 'model'],
    },
  },
  {
    name: 'compare_endpoints',
    description: 'Run shift-probe across multiple LLM endpoints in parallel and rank them by Integrity Score, TTFT, and tok/s.',
    inputSchema: {
      type: 'object',
      properties: {
        targets: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              label: { type: 'string' },
              baseUrl: { type: 'string' },
              model: { type: 'string' },
              protocol: { type: 'string', enum: ['openai', 'anthropic', 'google'] },
              apiKeyEnv: { type: 'string' },
            },
            required: ['baseUrl', 'model'],
          },
        },
        quick: { type: 'boolean' },
      },
      required: ['targets'],
    },
  },
] as const;

export function createProbeMcpHandler(version: string) {
  return async function handle(msg: JsonRpcReq) {
    const id = msg.id ?? null;
    const isNotification = msg.id === undefined;

    try {
      if (msg.method === 'initialize') {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: typeof msg.params?.protocolVersion === 'string' ? msg.params.protocolVersion : '2024-11-05',
            capabilities: { tools: {} },
            serverInfo: { name: 'shift-probe', version },
          },
        };
      }
      if (msg.method === 'notifications/initialized' || msg.method === 'notifications/cancelled') return null;
      if (msg.method === 'ping') return isNotification ? null : { jsonrpc: '2.0', id, result: {} };
      if (msg.method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools: TOOLS } };

      if (msg.method === 'tools/call') {
        const name = String(msg.params?.name ?? '');
        const args = (msg.params?.arguments as Record<string, unknown> | undefined) ?? {};

        if (name === 'probe_endpoint') {
          const baseUrl = String(args.baseUrl ?? '').trim();
          const model = String(args.model ?? '').trim();
          const keyEnv = typeof args.apiKeyEnv === 'string' ? args.apiKeyEnv.trim() : '';
          const apiKey = keyEnv ? process.env[keyEnv] : undefined;
          const report = await probeEndpoint(
            {
              baseUrl,
              model,
              apiKey,
              protocol: args.protocol as ProbeProtocol | undefined,
            },
            { quick: Boolean(args.quick) },
          );
          if (typeof args.outSvg === 'string' && args.outSvg.trim()) {
            const outPath = path.resolve(args.outSvg.trim());
            await writeFile(outPath, renderProbeReportSvg(report), 'utf8');
          }
          return {
            jsonrpc: '2.0',
            id,
            result: {
              content: [{ type: 'text', text: formatProbeTerminal(report) }],
              structuredContent: report,
            },
          };
        }

        if (name === 'compare_endpoints') {
          const rawTargets = Array.isArray(args.targets) ? (args.targets as Record<string, unknown>[]) : [];
          const reports = await Promise.all(
            rawTargets.map((item) => {
              const keyEnv = typeof item.apiKeyEnv === 'string' ? item.apiKeyEnv.trim() : '';
              return probeEndpoint(
                {
                  label: typeof item.label === 'string' ? item.label : undefined,
                  baseUrl: String(item.baseUrl ?? ''),
                  model: String(item.model ?? ''),
                  protocol: item.protocol as ProbeProtocol | undefined,
                  apiKey: keyEnv ? process.env[keyEnv] : undefined,
                },
                { quick: Boolean(args.quick) },
              );
            }),
          );
          const ranked = [...reports].sort((a, b) => b.integrityScore - a.integrityScore);
          const text = ranked
            .map(
              (r, i) =>
                `${i + 1}. [${r.grade} ${r.integrityScore}/100] ${r.label} — TTFT ${r.medianTtftMs ?? '—'}ms · ${r.medianTokPerSec ?? '—'} tok/s · ${r.flags.join(', ')}`,
            )
            .join('\n');
          return {
            jsonrpc: '2.0',
            id,
            result: {
              content: [{ type: 'text', text }],
              structuredContent: { ranked },
            },
          };
        }

        return { jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown tool: ${name}` } };
      }

      if (isNotification) return null;
      return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${msg.method}` } };
    } catch (err) {
      if (isNotification) return null;
      return {
        jsonrpc: '2.0',
        id,
        result: {
          isError: true,
          content: [{ type: 'text', text: `Error: ${err instanceof Error ? err.message : String(err)}` }],
        },
      };
    }
  };
}

export async function startProbeMcpServer(version: string): Promise<void> {
  const handle = createProbeMcpHandler(version);
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', (raw) => {
    const line = raw.trim();
    if (!line) return;
    void (async () => {
      try {
        const resp = await handle(JSON.parse(line) as JsonRpcReq);
        if (resp) process.stdout.write(JSON.stringify(resp) + '\n');
      } catch {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) + '\n');
      }
    })();
  });
}
