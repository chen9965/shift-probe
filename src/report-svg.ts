import type { ProbeReport } from './probes.js';

function esc(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function gradeColor(grade: ProbeReport['grade']): { main: string; soft: string; border: string } {
  if (grade === 'S' || grade === 'A') {
    return { main: '#34D399', soft: 'rgba(52, 211, 153, 0.16)', border: 'rgba(52, 211, 153, 0.5)' };
  }
  if (grade === 'B' || grade === 'C') {
    return { main: '#F59E0B', soft: 'rgba(245, 158, 11, 0.16)', border: 'rgba(245, 158, 11, 0.5)' };
  }
  return { main: '#F87171', soft: 'rgba(248, 113, 113, 0.16)', border: 'rgba(248, 113, 113, 0.52)' };
}

function statusColor(status: 'pass' | 'warn' | 'fail'): string {
  if (status === 'pass') return '#34D399';
  if (status === 'warn') return '#F59E0B';
  return '#F87171';
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/**
 * Generates a crisp, shareable Sanctuary Dark SVG health certificate (#0A0F15, #38BDF8, #34D399, #F59E0B, zero purple).
 */
export function renderProbeReportSvg(report: ProbeReport): string {
  const W = 1200;
  const H = 760;
  const gColor = gradeColor(report.grade);
  const reportedLabel = report.reportedModels.length
    ? report.reportedModels.join(', ')
    : report.requestedModel;
  const ttftStr = report.medianTtftMs !== null ? `${report.medianTtftMs} ms` : '—';
  const speedStr = report.medianTokPerSec !== null ? `${report.medianTokPerSec} tok/s` : '—';
  const tokStr = `${report.totalInputTokens + report.totalOutputTokens} tok`;
  const host = (() => {
    try {
      return new URL(report.baseUrl).host;
    } catch {
      return report.baseUrl;
    }
  })();

  const rowsSvg = report.probes
    .map((p, idx) => {
      const y = 344 + idx * 62;
      const barW = Math.max(8, Math.round((p.score / 100) * 260));
      const color = statusColor(p.status);
      return `
  <g transform="translate(56, ${y})">
    <rect x="0" y="0" width="1088" height="50" rx="10" fill="#101823" stroke="rgba(148,163,184,0.16)" />
    <circle cx="24" cy="25" r="6" fill="${color}" />
    <text x="44" y="23" fill="#F8FAFC" font-size="15" font-weight="700" font-family="Segoe UI, PingFang SC, sans-serif">${esc(p.name)}</text>
    <text x="44" y="41" fill="#94A3B8" font-size="12.5" font-family="Segoe UI, PingFang SC, sans-serif">${esc(truncate(p.summary, 76))}</text>
    <rect x="720" y="19" width="260" height="10" rx="5" fill="rgba(148,163,184,0.16)" />
    <rect x="720" y="19" width="${barW}" height="10" rx="5" fill="${color}" />
    <text x="1064" y="30" text-anchor="end" fill="${color}" font-size="16" font-weight="800" font-family="Cascadia Code, Consolas, monospace">${p.score}/100</text>
  </g>`;
    })
    .join('\n');

  const flagPills = report.flags
    .slice(0, 5)
    .map((flag, idx) => {
      const x = 56 + idx * 195;
      const isClean = flag === 'CLEAN_PASS';
      const fill = isClean ? 'rgba(52,211,153,0.16)' : 'rgba(248,113,113,0.16)';
      const stroke = isClean ? 'rgba(52,211,153,0.48)' : 'rgba(248,113,113,0.5)';
      const textFill = isClean ? '#34D399' : '#F87171';
      return `<g transform="translate(${x}, 292)">
      <rect x="0" y="0" width="184" height="28" rx="7" fill="${fill}" stroke="${stroke}" />
      <text x="92" y="19" text-anchor="middle" fill="${textFill}" font-size="11.5" font-weight="700" font-family="Cascadia Code, Consolas, monospace">${esc(flag)}</text>
    </g>`;
    })
    .join('\n');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <linearGradient id="topBar" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="#38BDF8" />
      <stop offset="50%" stop-color="${gColor.main}" />
      <stop offset="100%" stop-color="#34D399" />
    </linearGradient>
    <radialGradient id="topGlow" cx="50%" cy="0%" r="55%">
      <stop offset="0%" stop-color="rgba(56,189,248,0.16)" />
      <stop offset="100%" stop-color="rgba(10,15,21,0)" />
    </radialGradient>
    <pattern id="grid" width="32" height="32" patternUnits="userSpaceOnUse">
      <path d="M 32 0 L 0 0 0 32" fill="none" stroke="rgba(56,189,248,0.05)" stroke-width="1" />
    </pattern>
  </defs>

  <rect width="${W}" height="${H}" fill="#0A0F15" />
  <rect width="${W}" height="${H}" fill="url(#grid)" />
  <rect width="${W}" height="380" fill="url(#topGlow)" />
  <rect x="20" y="20" width="${W - 40}" height="${H - 40}" rx="20" fill="none" stroke="rgba(56,189,248,0.25)" stroke-width="1.5" />
  <rect x="56" y="20" width="1088" height="4" rx="2" fill="url(#topBar)" />

  <!-- Header -->
  <text x="56" y="66" fill="#38BDF8" font-size="15" font-weight="800" letter-spacing="1.4" font-family="Cascadia Code, Consolas, monospace">SHIFT-PROBE // LLM API INTEGRITY &amp; LATENCY RADAR</text>
  <text x="1144" y="66" text-anchor="end" fill="#94A3B8" font-size="13" font-family="Cascadia Code, Consolas, monospace">${esc(report.timestamp.replace('T', ' ').slice(0, 19))} UTC</text>

  <!-- Hero Summary Card -->
  <rect x="56" y="90" width="1088" height="178" rx="16" fill="#0F1722" stroke="${gColor.border}" stroke-width="1.5" />

  <text x="84" y="130" fill="#94A3B8" font-size="13" font-family="Cascadia Code, Consolas, monospace">ENDPOINT · ${esc(truncate(host, 48))} (${esc(report.protocol.toUpperCase())})</text>
  <text x="84" y="168" fill="#F8FAFC" font-size="30" font-weight="800" font-family="Segoe UI, PingFang SC, sans-serif">${esc(truncate(report.requestedModel, 38))}</text>
  <text x="84" y="198" fill="${report.modelMatched ? '#34D399' : '#F87171'}" font-size="14.5" font-weight="600" font-family="Cascadia Code, Consolas, monospace">REPORTED: ${esc(truncate(reportedLabel, 48))} · ${report.modelMatched ? 'MATCH VERIFIED' : 'MISMATCH DETECTED'}</text>

  <!-- KPI chips -->
  <g transform="translate(84, 216)">
    <rect x="0" y="0" width="170" height="34" rx="8" fill="#0A0F15" stroke="rgba(56,189,248,0.28)" />
    <text x="14" y="22" fill="#38BDF8" font-size="13" font-weight="700" font-family="Cascadia Code, Consolas, monospace">TTFT  ${esc(ttftStr)}</text>

    <rect x="184" y="0" width="196" height="34" rx="8" fill="#0A0F15" stroke="rgba(52,211,153,0.28)" />
    <text x="198" y="22" fill="#34D399" font-size="13" font-weight="700" font-family="Cascadia Code, Consolas, monospace">SPEED ${esc(speedStr)}</text>

    <rect x="394" y="0" width="168" height="34" rx="8" fill="#0A0F15" stroke="rgba(148,163,184,0.24)" />
    <text x="408" y="22" fill="#CBD5E1" font-size="13" font-weight="700" font-family="Cascadia Code, Consolas, monospace">${esc(tokStr)}</text>
  </g>

  <!-- Right Grade & Score Box -->
  <rect x="920" y="112" width="196" height="134" rx="14" fill="#0A0F15" stroke="${gColor.border}" stroke-width="1.5" />
  <text x="1018" y="176" text-anchor="middle" fill="${gColor.main}" font-size="64" font-weight="900" font-family="Cascadia Code, Consolas, monospace">${esc(report.grade)}</text>
  <text x="1018" y="210" text-anchor="middle" fill="#F8FAFC" font-size="20" font-weight="800" font-family="Cascadia Code, Consolas, monospace">${report.integrityScore} / 100</text>
  <text x="1018" y="232" text-anchor="middle" fill="#94A3B8" font-size="11" font-family="Cascadia Code, Consolas, monospace">INTEGRITY SCORE</text>

  <!-- Forensic Flags -->
  ${flagPills}

  <!-- Probe Breakdown Rows -->
  ${rowsSvg}

  <!-- Footer -->
  <rect x="56" y="668" width="1088" height="52" rx="12" fill="#0D1520" stroke="rgba(148,163,184,0.16)" />
  <text x="78" y="699" fill="#F8FAFC" font-size="14.5" font-weight="700" font-family="Segoe UI, PingFang SC, sans-serif">shift-probe · MIT Open Source</text>
  <text x="330" y="699" fill="#94A3B8" font-size="13" font-family="Segoe UI, PingFang SC, sans-serif">Detect fake model swaps, silent quantization &amp; broken tool calls in 30s</text>
  <text x="1122" y="699" text-anchor="end" fill="#38BDF8" font-size="13.5" font-weight="700" font-family="Cascadia Code, Consolas, monospace">github.com/chen9965/shift-probe</text>
</svg>`;
}

export function formatProbeTerminal(report: ProbeReport): string {
  const lines: string[] = [
    '',
    `╔══════════════════════════════════════════════════════════════════════╗`,
    `║  SHIFT-PROBE // API INTEGRITY & LATENCY RADAR                        ║`,
    `╚══════════════════════════════════════════════════════════════════════╝`,
    `  Endpoint : ${report.baseUrl} (${report.protocol})`,
    `  Model    : ${report.requestedModel}  →  Reported: ${report.reportedModels.join(', ') || report.requestedModel} (${report.modelMatched ? 'MATCH' : 'MISMATCH!'})`,
    `  Grade    : [ ${report.grade} ]  ${report.integrityScore}/100   |   TTFT: ${report.medianTtftMs ?? '—'} ms   |   Speed: ${report.medianTokPerSec ?? '—'} tok/s`,
    `  Flags    : ${report.flags.join(', ')}`,
    '',
  ];
  for (const p of report.probes) {
    const badge = p.status === 'pass' ? 'PASS' : p.status === 'warn' ? 'WARN' : 'FAIL';
    lines.push(`  [${badge}] ${p.name.padEnd(26)} ${String(p.score).padStart(3)}/100   ${p.summary}`);
  }
  lines.push('');
  return lines.join('\n');
}
