---
name: shift-probe
description: 30-second forensic integrity, anti-quantization, tool-calling fidelity, and latency diagnostic for any OpenAI, Anthropic, Google, Ollama, or relay LLM API endpoint. Use when testing whether an API relay substitutes cheaper models, silently truncates context, breaks tool_calls, or degrades quality.
license: MIT
---

# Shift Probe — LLM API Truth & Latency Radar

Verify any LLM API endpoint before trusting it with production code or agent workloads.

## What It Checks (~30 seconds, < $0.005)

1. **Identity & Streaming Fidelity**: Requested vs. reported model name, real TTFT, `tok/s`, and fake buffered-stream detection.
2. **Tool-Calling Schema Fidelity**: Strict typed JSON function-call check catching relays that break `tool_calls`.
3. **Mid-Context Needle Recall**: Deterministic technical-log haystack with embedded verification code catching silent context truncation or aggressive KV-cache compression.
4. **Anti-Quantization Logic Canary**: Stateful arithmetic trace + strict negative-constraint minified JSON check.
5. **Temperature=0 Stability**: Back-to-back deterministic calls detecting mixed-model backend routing.

## Usage

### Via MCP (Recommended)
Call `probe_endpoint({ baseUrl, model, apiKeyEnv, outSvg })` or `compare_endpoints({ targets })`.

### Via CLI
```bash
npx -y https://github.com/chen9965/shift-probe/releases/download/v0.1.0/shift-probe-0.1.0.tgz \
  --url https://api.deepseek.com/v1 \
  --model deepseek-chat \
  --key-env DEEPSEEK_API_KEY \
  --out shift-probe-report.svg
```
