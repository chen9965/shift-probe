# shift-probe

**30 秒开源大模型 API 验真 · 降智体检 · 掺水雷达**  
零运行时依赖 · CLI + stdio MCP + 便携 Skill · 自动输出 Sanctuary Dark 高清体检报告卡。

[English](README.md) · **简体中文**

---

## 它能抓出什么问题？

买中转站 API 怕商家拿便宜模型偷梁换柱？用本地量化/云端接口怀疑暗中降智或阉割工具调用？30 秒跑完 5 维盲测探针，立刻出带证据的体检报告：

1. **身份与真流式取证** — 核对请求模型与服务端实际返回 `reportedModel`，实测 TTFT 首字延迟与 `tok/s`，识别假流式整包缓冲中转（`MODEL_MISMATCH`、`BUFFERED_STREAM`）。
2. **Tool Call 保真度** — 发送严格强类型 JSON Schema 工具调用，秒抓把 `tool_calls` 吃掉或篡改类型的劣质代理（`TOOL_CALL_BROKEN`、`TOOL_SCHEMA_DEGRADED`）。
3. **中段上下文大海捞针** — 在 14 KB 技术日志的 62% 深度埋入随机验证码，抓出暗中截断上下文或激进 KV 压缩（`CONTEXT_TRUNCATED`）。
4. **反量化 / 反降智逻辑金丝雀** — 确定性多步状态推演 + 强负向格式约束（严禁 Markdown 代码块与多余字段），重度量化或偷换小模型极易露馅（`PRECISION_DEGRADED`）。
5. **Temperature=0 一致性检测** — 连续两次确定性探测，识别在多个底层模型间随机乱切的混路由中转（`MIXED_BACKEND_SUSPECTED`）。
6. **高清可晒图体检战报卡** — `--out report.svg` 零依赖直出 1200×760 暗黑科技风 SVG 报告卡。

---

## 快速开始

需要 **Node.js 22+**，无任何第三方运行时依赖：

```bash
# 体检任意 OpenAI 兼容 / Anthropic / Google / 本地 Ollama 端点
npx -y https://github.com/chen9965/shift-probe/releases/download/v0.1.0/shift-probe-0.1.0.tgz \
  --url https://api.deepseek.com/v1 \
  --model deepseek-chat \
  --key-env DEEPSEEK_API_KEY \
  --out report.svg

# 横向对比多个中转站 / 官方 API / 本地模型
npx -y https://github.com/chen9965/shift-probe/releases/download/v0.1.0/shift-probe-0.1.0.tgz \
  compare --config targets.json
```

### 一行接入 Claude Code / Codex / Cursor / OpenCode / Antigravity

```bash
# 安装便携 Skill
npx skills add chen9965/shift-probe

# 接入 stdio MCP 服务端
claude mcp add shift-probe -- npx -y https://github.com/chen9965/shift-probe/releases/download/v0.1.0/shift-probe-0.1.0.tgz mcp
```

### 本地源码测试

```bash
git clone https://github.com/chen9965/shift-probe.git
cd shift-probe
npm ci
npm test
```

## 许可证

MIT（[LICENSE](LICENSE)）· [Shift](https://github.com/chen9965/shift) 开源生态独立组件。
