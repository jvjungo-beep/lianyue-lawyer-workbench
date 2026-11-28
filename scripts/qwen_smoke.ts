import fs from 'node:fs';
import path from 'node:path';
import {
  createModelClient,
  describeActualModel,
  getModelRequestDefaults,
  resolveChatModel,
  resolveVisionModel
} from '../apps/server/src/modelProvider.js';
import { WORKSPACE_ROOT } from '../apps/server/src/config.js';

const reportPath = path.join(WORKSPACE_ROOT, '.scan-output', 'model-smoke', 'qwen-smoke.json');
const report: Record<string, unknown> = { startedAt: new Date().toISOString() };

try {
  const chat = resolveChatModel();
  const client = createModelClient(chat);
  const response = await client.chat.completions.create({
    ...getModelRequestDefaults(chat),
    messages: [{ role: 'user', content: '这是工作台文本连通测试。只回复 OK。' }],
    stream: false
  });
  report.chat = {
    ok: true,
    requested: describeActualModel(chat),
    responseModel: response.model,
    content: response.choices[0]?.message?.content || ''
  };
} catch (error) {
  report.chat = { ok: false, error: error instanceof Error ? error.message : String(error) };
}

try {
  const vision = resolveVisionModel();
  const client = createModelClient(vision);
  const imagePath = path.join(WORKSPACE_ROOT, '.scan-output', 'model-smoke', 'red-64.png');
  const dataUrl = `data:image/png;base64,${fs.readFileSync(imagePath).toString('base64')}`;
  const response = await client.chat.completions.create({
    ...getModelRequestDefaults(vision),
    messages: [{
      role: 'user',
      content: [
        { type: 'text', text: '请只根据实际图片回答：这张图片的主要颜色是什么？如果未收到图片，请明确说未收到。' },
        { type: 'image_url', image_url: { url: dataUrl } }
      ]
    }],
    stream: false
  });
  report.vision = {
    ok: true,
    requested: describeActualModel(vision),
    responseModel: response.model,
    content: response.choices[0]?.message?.content || ''
  };
} catch (error) {
  report.vision = { ok: false, error: error instanceof Error ? error.message : String(error) };
}

report.finishedAt = new Date().toISOString();
fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
console.log(JSON.stringify(report));
