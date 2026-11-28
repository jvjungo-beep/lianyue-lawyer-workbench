import fs from 'node:fs';
import path from 'node:path';
import { getLawFirmModelPreset } from '../packages/shared/src/modelPresets.js';
import { WORKSPACE_ROOT } from '../apps/server/src/config.js';
import {
  createModelClient,
  describeActualModel,
  getModelRequestDefaults,
  resolveVisionModel
} from '../apps/server/src/modelProvider.js';

interface ProbeResult {
  name: string;
  ok: boolean;
  understoodImage: boolean;
  status?: number;
  responseModel?: string;
  content?: string;
  finishReason?: string;
  error?: string;
}

const outDir = path.join(WORKSPACE_ROOT, '.scan-output', 'model-smoke');
const pngPath = path.join(outDir, 'qwen-vision-probe.png');
const jpgPath = path.join(outDir, 'qwen-vision-probe.jpg');
const png = fs.readFileSync(pngPath);
const jpg = fs.readFileSync(jpgPath);
const pngUrl = `data:image/png;base64,${png.toString('base64')}`;
const jpgUrl = `data:image/jpeg;base64,${jpg.toString('base64')}`;
const config = resolveVisionModel();
const client = createModelClient(config);
const results: ProbeResult[] = [];
const prompt = '请只根据实际收到的图片回答，不要猜测：图片中的两行英文/数字分别是什么？右下角圆形是什么颜色？如果确实没有收到图片，请只回答“未收到图片”。';

function understood(content: string): boolean {
  return /VISION/i.test(content) && /4827/.test(content) && !/未收到图片|没有附带|未检测到|无法判断/.test(content);
}

async function runOpenAI(
  name: string,
  payload: Record<string, unknown>
): Promise<void> {
  try {
    const response = await client.chat.completions.create(payload as never);
    const content = response.choices[0]?.message?.content || '';
    results.push({
      name,
      ok: true,
      understoodImage: understood(content),
      responseModel: response.model,
      content,
      finishReason: response.choices[0]?.finish_reason
    });
  } catch (error) {
    const candidate = error as { status?: number; message?: string };
    results.push({
      name,
      ok: false,
      understoodImage: false,
      status: candidate.status,
      error: candidate.message || String(error)
    });
  }
}

const report: Record<string, unknown> = {
  startedAt: new Date().toISOString(),
  requested: describeActualModel(config),
  note: '仅使用合成测试图，不包含案卷或个人数据；报告不保存密钥或图片 Base64。'
};

try {
  const models = await client.models.list();
  const ids: string[] = [];
  for await (const model of models) ids.push(model.id);
  report.models = ids;
} catch (error) {
  report.modelsError = error instanceof Error ? error.message : String(error);
}

await runOpenAI('openai-current-defaults', {
  ...getModelRequestDefaults(config),
  messages: [{
    role: 'user',
    content: [
      { type: 'text', text: prompt },
      { type: 'image_url', image_url: { url: pngUrl } }
    ]
  }],
  stream: false
});

await runOpenAI('openai-minimal-png', {
  model: config.model,
  max_tokens: 512,
  messages: [{
    role: 'user',
    content: [
      { type: 'text', text: prompt },
      { type: 'image_url', image_url: { url: pngUrl } }
    ]
  }],
  temperature: 0,
  stream: false
});

await runOpenAI('openai-image-first-jpg', {
  model: config.model,
  max_tokens: 512,
  messages: [{
    role: 'user',
    content: [
      { type: 'image_url', image_url: { url: jpgUrl } },
      { type: 'text', text: prompt }
    ]
  }],
  temperature: 0,
  stream: false
});

await runOpenAI('openai-response-model-name', {
  model: 'Qwen3.8-Flash-Next',
  max_tokens: 512,
  messages: [{
    role: 'user',
    content: [
      { type: 'image_url', image_url: { url: jpgUrl } },
      { type: 'text', text: prompt }
    ]
  }],
  temperature: 0,
  stream: false
});

await runOpenAI('openai-qwen38-27b', {
  model: 'qwen38-27b',
  max_tokens: 512,
  messages: [{
    role: 'user',
    content: [
      { type: 'image_url', image_url: { url: jpgUrl } },
      { type: 'text', text: prompt }
    ]
  }],
  temperature: 0,
  stream: false
});

await runOpenAI('openai-chat-image-detail', {
  model: config.model,
  max_tokens: 512,
  messages: [{
    role: 'user',
    content: [
      { type: 'image_url', image_url: { url: jpgUrl, detail: 'high' } },
      { type: 'text', text: prompt }
    ]
  }],
  temperature: 0,
  stream: false
});

async function runOpenAIStream(): Promise<void> {
  const name = 'openai-streaming-image';
  try {
    const stream = await client.chat.completions.create({
      model: config.model,
      max_tokens: 512,
      messages: [{
        role: 'user',
        content: [
          { type: 'image_url', image_url: { url: jpgUrl } },
          { type: 'text', text: prompt }
        ]
      }],
      temperature: 0,
      stream: true
    });
    let content = '';
    let responseModel = '';
    let finishReason = '';
    for await (const chunk of stream) {
      responseModel = chunk.model || responseModel;
      const choice = chunk.choices[0];
      const delta = choice?.delta?.content;
      if (typeof delta === 'string') content += delta;
      finishReason = choice?.finish_reason || finishReason;
    }
    results.push({ name, ok: true, understoodImage: understood(content), responseModel, content, finishReason });
  } catch (error) {
    const candidate = error as { status?: number; message?: string };
    results.push({ name, ok: false, understoodImage: false, status: candidate.status, error: candidate.message || String(error) });
  }
}

async function runOpenAIResponses(): Promise<void> {
  const name = 'openai-responses-input-image';
  try {
    const response = await fetch(`${config.baseUrl.replace(/\/$/, '')}/responses`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${config.apiKey}`
      },
      body: JSON.stringify({
        model: config.model,
        max_output_tokens: 512,
        input: [{
          role: 'user',
          content: [
            { type: 'input_image', image_url: jpgUrl, detail: 'auto' },
            { type: 'input_text', text: prompt }
          ]
        }]
      })
    });
    const raw = await response.text();
    let body: Record<string, unknown> = {};
    try { body = JSON.parse(raw) as Record<string, unknown>; } catch { body = { raw }; }
    let content = typeof body.output_text === 'string' ? body.output_text : '';
    if (!content && Array.isArray(body.output)) {
      for (const item of body.output) {
        if (!item || typeof item !== 'object' || !('content' in item) || !Array.isArray(item.content)) continue;
        for (const block of item.content) {
          if (block && typeof block === 'object' && 'text' in block) content += String(block.text);
        }
      }
    }
    results.push({
      name,
      ok: response.ok,
      understoodImage: response.ok && understood(content),
      status: response.status,
      responseModel: typeof body.model === 'string' ? body.model : undefined,
      content: response.ok ? content : undefined,
      error: response.ok ? undefined : (typeof body.error === 'string' ? body.error : JSON.stringify(body.error || body)).slice(0, 1200)
    });
  } catch (error) {
    results.push({ name, ok: false, understoodImage: false, error: error instanceof Error ? error.message : String(error) });
  }
}

async function runOpenAIDirectFetch(): Promise<void> {
  const name = 'openai-direct-fetch';
  try {
    const response = await fetch(`${config.baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${config.apiKey}`
      },
      body: JSON.stringify({
        model: config.model,
        max_tokens: 512,
        messages: [{
          role: 'user',
          content: [
            { type: 'image_url', image_url: { url: jpgUrl } },
            { type: 'text', text: prompt }
          ]
        }],
        temperature: 0,
        stream: false
      })
    });
    const raw = await response.text();
    let body: Record<string, unknown> = {};
    try { body = JSON.parse(raw) as Record<string, unknown>; } catch { body = { raw }; }
    const choices = Array.isArray(body.choices) ? body.choices : [];
    const first = choices[0] as { message?: { content?: unknown }; finish_reason?: string } | undefined;
    const content = typeof first?.message?.content === 'string' ? first.message.content : '';
    results.push({
      name,
      ok: response.ok,
      understoodImage: response.ok && understood(content),
      status: response.status,
      responseModel: typeof body.model === 'string' ? body.model : undefined,
      content: response.ok ? content : undefined,
      finishReason: first?.finish_reason,
      error: response.ok ? undefined : (typeof body.error === 'string' ? body.error : JSON.stringify(body.error || body)).slice(0, 1200)
    });
  } catch (error) {
    results.push({ name, ok: false, understoodImage: false, error: error instanceof Error ? error.message : String(error) });
  }
}

await runOpenAIStream();
await runOpenAIResponses();
await runOpenAIDirectFetch();

const preset = getLawFirmModelPreset(config.provider);
if (preset) {
  try {
    const response = await fetch(`${preset.anthropicBaseUrl}/v1/messages`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': config.apiKey,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify({
        model: config.model,
        max_tokens: 512,
        messages: [{
          role: 'user',
          content: [
            {
              type: 'image',
              source: {
                type: 'base64',
                media_type: 'image/jpeg',
                data: jpg.toString('base64')
              }
            },
            { type: 'text', text: prompt }
          ]
        }]
      })
    });
    const raw = await response.text();
    let body: Record<string, unknown> = {};
    try { body = JSON.parse(raw) as Record<string, unknown>; } catch { body = { raw }; }
    const contentBlocks = Array.isArray(body.content) ? body.content : [];
    const content = contentBlocks
      .map((block) => typeof block === 'object' && block && 'text' in block ? String(block.text) : '')
      .join('\n');
    const errorBody = typeof body.error === 'object' && body.error
      ? JSON.stringify(body.error)
      : String(body.error || raw).slice(0, 1200);
    results.push({
      name: 'anthropic-messages-base64',
      ok: response.ok,
      understoodImage: response.ok && understood(content),
      status: response.status,
      responseModel: typeof body.model === 'string' ? body.model : undefined,
      content: response.ok ? content : undefined,
      error: response.ok ? undefined : errorBody
    });
  } catch (error) {
    results.push({ name: 'anthropic-messages-base64', ok: false, understoodImage: false, error: error instanceof Error ? error.message : String(error) });
  }
}

report.results = results;
report.passed = results.filter((item) => item.understoodImage).map((item) => item.name);
report.finishedAt = new Date().toISOString();
const reportPath = path.join(outDir, 'qwen-vision-diagnosis.json');
fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
