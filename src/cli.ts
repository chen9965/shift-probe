#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { probeEndpoint } from './probes.js';
import type { ProbeProtocol } from './protocols.js';
import { formatProbeTerminal, renderProbeReportSvg } from './report-svg.js';
import { startProbeMcpServer } from './mcp.js';

const moduleDir = path.dirname(fileURLToPath(import.meta.url));

function readVersion(): string {
  try {
    const raw = readFileSync(path.resolve(moduleDir, '../package.json'), 'utf8');
    return (JSON.parse(raw) as { version?: string }).version || '0.1.0';
  } catch {
    return '0.1.0';
  }
}

function printHelp(): void {
  console.log(`shift-probe v${readVersion()} — 30-second LLM API Truth, Anti-Quantization & Latency Radar

Usage:
  shift-probe --url <baseUrl> --model <id> [options]
  shift-probe compare --config <targets.json> [--json]
  shift-probe mcp

Options:
  -u, --url <url>           API base URL (e.g. https://api.deepseek.com/v1 or http://127.0.0.1:11434/v1)
  -m, --model <id>          Model ID to probe
  -p, --protocol <kind>     openai | anthropic | google (auto-inferred if omitted)
  -k, --key-env <VAR>       Environment variable name containing the API key (e.g. DEEPSEEK_API_KEY)
      --label <text>        Custom display label for the report card
  -o, --out <file.svg>      Write a shareable Sanctuary Dark SVG health card
      --quick               Faster probe with smaller context haystack
      --json                Output machine-readable JSON
  -v, --version             Print version and exit
  -h, --help                Show help

Examples:
  shift-probe --url https://api.deepseek.com/v1 --model deepseek-chat --key-env DEEPSEEK_API_KEY --out report.svg
  shift-probe --url http://127.0.0.1:11434/v1 --model qwen3-coder --quick`);
}

function take(argv: string[], flag: string, i: number): string {
  const v = argv[i + 1];
  if (!v || v.startsWith('-')) throw new Error(`Missing value for ${flag}`);
  return v;
}

const args = process.argv.slice(2);
const cmd = args[0];

if (cmd === 'mcp') {
  await startProbeMcpServer(readVersion());
} else if (cmd === 'compare') {
  let configPath = '';
  let jsonOut = false;
  let quick = false;
  for (let i = 1; i < args.length; i++) {
    const a = args[i]!;
    if (a === '--config' || a === '-c') {
      configPath = path.resolve(take(args, a, i));
      i++;
    } else if (a === '--json') jsonOut = true;
    else if (a === '--quick') quick = true;
    else if (a === '-h' || a === '--help') {
      printHelp();
      process.exit(0);
    } else throw new Error(`Unknown option: ${a}`);
  }
  if (!configPath) throw new Error('Missing --config <targets.json>');
  const targets = JSON.parse(await readFile(configPath, 'utf8')) as {
    label?: string;
    baseUrl: string;
    model: string;
    protocol?: ProbeProtocol;
    keyEnv?: string;
  }[];
  const reports = await Promise.all(
    targets.map((t) =>
      probeEndpoint(
        {
          label: t.label,
          baseUrl: t.baseUrl,
          model: t.model,
          protocol: t.protocol,
          apiKey: t.keyEnv ? process.env[t.keyEnv] : undefined,
        },
        { quick },
      ),
    ),
  );
  const ranked = [...reports].sort((a, b) => b.integrityScore - a.integrityScore);
  if (jsonOut) {
    console.log(JSON.stringify(ranked, null, 2));
  } else {
    console.log('\nSHIFT-PROBE COMPARE RANKING\n');
    ranked.forEach((r, idx) => {
      console.log(
        `  #${idx + 1} [${r.grade} ${String(r.integrityScore).padStart(3)}/100] ${r.label.padEnd(32)} TTFT ${String(r.medianTtftMs ?? '—').padStart(5)}ms  |  ${String(r.medianTokPerSec ?? '—').padStart(6)} tok/s  |  ${r.flags.join(', ')}`,
      );
    });
    console.log('');
  }
} else {
  let baseUrl = '';
  let model = '';
  let protocol: ProbeProtocol | undefined;
  let keyEnv = '';
  let label = '';
  let outSvg = '';
  let quick = false;
  let jsonOut = false;

  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '-h' || a === '--help') {
      printHelp();
      process.exit(0);
    } else if (a === '-v' || a === '--version') {
      console.log(readVersion());
      process.exit(0);
    } else if (a === '-u' || a === '--url') {
      baseUrl = take(args, a, i);
      i++;
    } else if (a === '-m' || a === '--model') {
      model = take(args, a, i);
      i++;
    } else if (a === '-p' || a === '--protocol') {
      protocol = take(args, a, i) as ProbeProtocol;
      i++;
    } else if (a === '-k' || a === '--key-env') {
      keyEnv = take(args, a, i);
      i++;
    } else if (a === '--label') {
      label = take(args, a, i);
      i++;
    } else if (a === '-o' || a === '--out') {
      outSvg = take(args, a, i);
      i++;
    } else if (a === '--quick') quick = true;
    else if (a === '--json') jsonOut = true;
    else throw new Error(`Unknown option: ${a} (use --help)`);
  }

  if (!baseUrl || !model) {
    printHelp();
    process.exit(1);
  }

  const apiKey = keyEnv ? process.env[keyEnv] : undefined;
  const report = await probeEndpoint({ baseUrl, model, protocol, apiKey, label: label || undefined }, { quick });

  if (outSvg) {
    const dest = path.resolve(outSvg);
    await writeFile(dest, renderProbeReportSvg(report), 'utf8');
    if (!jsonOut) console.error(`Saved Sanctuary Dark report card -> ${dest}`);
  }

  if (jsonOut) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatProbeTerminal(report));
  }

  if (report.grade === 'F') process.exitCode = 1;
}
