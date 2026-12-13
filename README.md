# shift-probe

**30-second open-source LLM API truth, anti-quantization & latency radar.**  
Zero runtime dependencies · CLI + stdio MCP + Portable Skill · Shareable Sanctuary Dark SVG Scorecard.

English · [简体中文](README.zh-CN.md)

---

## Why `shift-probe`?

Using third-party relays, routers, local quantizations, or fast-moving cloud APIs? Catch hidden problems in 30 seconds before trusting them with real agent workloads:

1. **Identity & Streaming Forensics** — compares requested vs. reported model ID, measures real TTFT & `tok/s`, and detects fake non-streaming buffered proxies (`MODEL_MISMATCH`, `BUFFERED_STREAM`).
2. **Tool-Calling Schema Fidelity** — verifies strict typed `tool_calls` JSON adherence (`TOOL_CALL_BROKEN`, `TOOL_SCHEMA_DEGRADED`).
3. **Mid-Context Needle Recall** — embeds a randomized verification token at 62% depth inside a 14 KB technical log haystack to catch silent context truncation (`CONTEXT_TRUNCATED`).
4. **Anti-Quantization Logic Canary** — deterministic multi-step stateful trace + strict negative-constraint minified JSON (`PRECISION_DEGRADED`).
5. **Temperature=0 Backend Stability** — back-to-back deterministic runs catching mixed-model load balancers (`MIXED_BACKEND_SUSPECTED`).
6. **Shareable Sanctuary Dark Health Certificate** — exports a crisp 1200×760 vector SVG scorecard (`--out report.svg`).

---

## Quickstart

Requires **Node.js 22+**. Zero runtime dependencies.

```bash
# Probe any OpenAI-compatible, Anthropic, Google, or local Ollama endpoint
npx -y https://github.com/chen9965/shift-probe/releases/download/v0.1.0/shift-probe-0.1.0.tgz \
  --url https://api.deepseek.com/v1 \
  --model deepseek-chat \
  --key-env DEEPSEEK_API_KEY \
  --out report.svg

# Compare multiple relays or local models side-by-side
npx -y https://github.com/chen9965/shift-probe/releases/download/v0.1.0/shift-probe-0.1.0.tgz \
  compare --config targets.json
```

### Plug into Claude Code / Codex / Cursor / OpenCode / Antigravity

```bash
# Install portable skill
npx skills add chen9965/shift-probe

# Attach stdio MCP server
claude mcp add shift-probe -- npx -y https://github.com/chen9965/shift-probe/releases/download/v0.1.0/shift-probe-0.1.0.tgz mcp
```

### Build & Test from Source

```bash
git clone https://github.com/chen9965/shift-probe.git
cd shift-probe
npm ci
npm test
```

## License

MIT ([LICENSE](LICENSE)) · Part of the [Shift](https://github.com/chen9965/shift) open-source ecosystem.
