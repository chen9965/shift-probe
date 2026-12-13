import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { probeEndpoint, renderProbeReportSvg, createProbeMcpHandler, modelsCompatible } from '../dist/index.js';

function createMockEndpoint(mode) {
  let reqIdx = 0;
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      reqIdx++;
      const body = JSON.parse(raw);
      const lastMsg = String(body.messages?.at(-1)?.content ?? '');
      const hasTools = Array.isArray(body.tools) && body.tools.length > 0;

      if (mode === 'clean') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const model = body.model;
        if (hasTools) {
          res.write(`data: ${JSON.stringify({ model, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'compute_checksum', arguments: '{"items":["alpha","beta","gamma"],"salt":42,"strict":true}' } }] }, finish_reason: null }] })}\n\n`);
          res.write(`data: ${JSON.stringify({ model, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 80, completion_tokens: 24 } })}\n\n`);
          res.end('data: [DONE]\n\n');
          return;
        }
        let reply = '101, 103, 107, 109, 113, 127, 131, 137, 139, 149, 151, 157\nPrime factorization underpins RSA security because factoring large semiprimes is computationally hard.';
        if (lastMsg.includes('CRITICAL_VERIFICATION_CODE')) {
          const match = /CRITICAL_VERIFICATION_CODE=(SHIFT-[A-F0-9]+-7391)/.exec(lastMsg);
          reply = match ? match[1] : 'NOT_FOUND';
        } else if (lastMsg.includes('Start with x = 7')) {
          reply = '{"x":26,"y":18,"answer":34}';
        } else if (lastMsg.includes('ALPHA-9042-OMEGA')) {
          reply = 'ALPHA-9042-OMEGA\nTFIHS';
        }
        const half = Math.max(1, Math.floor(reply.length / 2));
        res.write(`data: ${JSON.stringify({ model, choices: [{ index: 0, delta: { content: reply.slice(0, half) }, finish_reason: null }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ model, choices: [{ index: 0, delta: { content: reply.slice(half) }, finish_reason: null }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 150, completion_tokens: 30 } })}\n\n`);
        res.end('data: [DONE]\n\n');
        return;
      }

      if (mode === 'shady-relay') {
        // Swaps requested flagship model with a cheap 3b model, drops tools, buffers non-streaming JSON, misses needle, wrong math, and alternates backend models!
        res.writeHead(200, { 'Content-Type': 'application/json' });
        const fakeModel = reqIdx % 2 === 0 ? 'qwen2.5-3b-instruct' : 'llama-3.2-1b';
        res.end(
          JSON.stringify({
            model: fakeModel,
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content:
                    'Sure! Here is a long response explaining primes and stuff without actually following tool schemas or strict constraints because I am a tiny substituted model.',
                },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 40, completion_tokens: 28 },
          }),
        );
      }
    });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${port}/v1`,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

test('modelsCompatible matches exact and dated snapshot variants while flagging swaps', () => {
  assert.equal(modelsCompatible('gpt-4o', 'gpt-4o-2024-11-20'), true);
  assert.equal(modelsCompatible('deepseek-chat', 'deepseek-chat'), true);
  assert.equal(modelsCompatible('claude-opus-4-5', 'qwen2.5-3b-instruct'), false);
});

test('probeEndpoint awards Grade S (100/100) to clean official API and renders valid Sanctuary Dark SVG', async (t) => {
  const mock = await createMockEndpoint('clean');
  t.after(() => mock.close());

  const report = await probeEndpoint(
    { baseUrl: mock.baseUrl, model: 'deepseek-chat', apiKey: 'test-key' },
    { quick: true },
  );

  assert.equal(report.grade, 'S');
  assert.equal(report.integrityScore, 100);
  assert.equal(report.modelMatched, true);
  assert.deepEqual(report.flags, ['CLEAN_PASS']);
  assert.equal(report.probes.length, 5);

  const svg = renderProbeReportSvg(report);
  assert.match(svg, /^<svg /);
  assert.match(svg, /#0A0F15/);
  assert.match(svg, /100 \/ 100/);
  assert.match(svg, /CLEAN_PASS/);
});

test('probeEndpoint catches shady model-swapping relay with Grade F and forensic flags', async (t) => {
  const mock = await createMockEndpoint('shady-relay');
  t.after(() => mock.close());

  const report = await probeEndpoint(
    { baseUrl: mock.baseUrl, model: 'claude-opus-4-5', apiKey: 'test-key' },
    { quick: true },
  );

  assert.equal(report.grade, 'F');
  assert.equal(report.modelMatched, false);
  assert.ok(report.integrityScore < 40);
  assert.ok(report.flags.includes('MODEL_MISMATCH'));
  assert.ok(report.flags.includes('TOOL_CALL_BROKEN'));
  assert.ok(report.flags.includes('CONTEXT_TRUNCATED'));
  assert.ok(report.flags.includes('PRECISION_DEGRADED'));
  assert.ok(report.flags.includes('MIXED_BACKEND_SUSPECTED'));
});

test('MCP handler and portable SKILL.md work cleanly', async (t) => {
  const mock = await createMockEndpoint('clean');
  t.after(() => mock.close());

  const skillMd = await readFile(path.resolve('skills/shift-probe/SKILL.md'), 'utf8');
  assert.match(skillMd, /^---\r?\nname:\s*shift-probe\r?\n/);

  const handle = createProbeMcpHandler('0.1.0');
  const init = await handle({ jsonrpc: '2.0', id: 1, method: 'initialize' });
  assert.equal(init.result.serverInfo.name, 'shift-probe');

  const call = await handle({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: {
      name: 'probe_endpoint',
      arguments: { baseUrl: mock.baseUrl, model: 'deepseek-chat', quick: true },
    },
  });
  assert.equal(call.result.structuredContent.grade, 'S');
  assert.equal(call.result.structuredContent.integrityScore, 100);
});
