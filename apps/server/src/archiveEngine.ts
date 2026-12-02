import crypto from 'node:crypto';
import path from 'node:path';
import {
  getAllValidFolderPaths,
  INBOX_FOLDER_PATH,
  recommendArchiveFolder,
  type ArchiveProposalItem,
  type CaseDocument,
  type CaseProfile,
  type DocumentPage
} from '@litigation/shared';
import { createModelClient, getModelRequestDefaults, resolveChatModel } from './modelProvider.js';
import { sanitizeSegment } from './caseManager.js';
import { listCaseDirectories, moveCaseDocumentSafely } from './caseFiles.js';
import { recordArchiveAction, upsertDocument } from './db.js';

interface LlmClassificationResult {
  doc_type: string;
  party_role: 'ours' | 'opponent' | 'court' | 'third_party' | 'unknown';
  doc_date: string;
  target_folder: string;
  suggested_base_name: string;
  summary: string;
  visual_notes?: string;
  confidence: number;
  reason: string;
}

function buildExcerpt(pages: DocumentPage[], maxChars = 6000): string {
  if (!pages.length) return '';
  // Include first pages + last page (where signatures/seals/dates usually appear!)
  const head = pages
    .slice(0, 3)
    .map((p) => `[第${p.pageNumber}页]\n${p.text}`)
    .join('\n\n');
  if (pages.length <= 3) return head.slice(0, maxChars);
  const tail = `[末页 第${pages[pages.length - 1].pageNumber}页]\n${pages[pages.length - 1].text}`;
  const combined = `${head.slice(0, Math.floor(maxChars * 0.72))}\n\n...\n\n${tail.slice(0, Math.floor(maxChars * 0.25))}`;
  return combined;
}

export async function classifyAndArchiveDocument(params: {
  batchId: string;
  profile: CaseProfile;
  doc: CaseDocument;
  pages: DocumentPage[];
  autoApply?: boolean;
  forcedTargetFolderPath?: string;
}): Promise<ArchiveProposalItem> {
  const { batchId, profile, doc, pages, autoApply = true, forcedTargetFolderPath } = params;
  const validFolders = getAllValidFolderPaths(profile.templateKey);
  const validPathSet = new Set(validFolders.map((f) => f.path));

  const excerpt = buildExcerpt(pages);
  let llmRes: LlmClassificationResult;

  const chatModel = resolveChatModel();
  if (!chatModel.apiKey && !chatModel.isLocal) {
    llmRes = {
      doc_type: '待分类材料',
      party_role: 'unknown',
      doc_date: new Date().toISOString().slice(0, 10).replace(/-/g, ''),
      target_folder: INBOX_FOLDER_PATH,
      suggested_base_name: path.basename(doc.originalFileName, doc.ext),
      summary: '未配置文本模型，暂存待确认收件箱',
      confidence: 0.2,
      reason: '缺少模型 API Key，跳过自动分类'
    };
  } else {
    const client = createModelClient(chatModel);

    const folderCatalogText = validFolders
      .map((f) => `- "${f.path}"（${f.description}）`)
      .join('\n');

    const systemPrompt = `你是服务于中国诉讼律师的资深诉讼案卷归档专家。
请根据【案件画像】与【文件正文节选】，准确判断该文件应归入哪个诉讼标准目录，并按规范给出建议文件名。

【案件画像】
- 案件名称：${profile.caseName}
- 案号：${profile.caseNumber || '暂未立案/未填'}
- 案由：${profile.causeOfAction || '未填'}
- 管辖法院：${profile.court || '未填'}
- 审理阶段：${profile.stage}
- 我方诉讼地位：${profile.ourPosition}
- 我方当事人及别名：${profile.ourParties.map((p) => `${p.name}(别名:${p.aliases.join('/')})`).join('；') || '暂未填'}
- 对方当事人及别名：${profile.opponentParties.map((p) => `${p.name}(别名:${p.aliases.join('/')})`).join('；') || '暂未填'}
- 第三人：${profile.thirdParties.map((p) => p.name).join('；') || '无'}

【允许的目标目录（target_folder 必须严格等于以下引号中的路径之一）】
${folderCatalogText}

【归档纪律】
1. 法院出具的传票、受理通知、举证通知、笔录、裁定书、判决书、送达回证/缴费票据 → 归入 04_法院程序文件 对应子目录。
2. 对照案件画像判断提交主体：
   - 我方起草的起诉状/答辩状/代理词/质证意见/保全申请 → 02_我方提交材料 对应子目录；
   - 对方提交的诉状/答辩状/证据/质证意见 → 03_对方提交材料 对应子目录；
   - 合同、银行回单、结算单、催款函、聊天记录等事实证据：若能明确为我方举证材料归入 02_我方提交材料/02_我方证据材料；若落款标明“被告证据/对方提交”归入 03_对方提交材料/02_对方证据材料；
   - 授权委托书、营业执照、身份证明 → 01_基础信息与代理手续 对应子目录；
   - 内部草稿、证据目录草稿、时间线、案件分析底稿与庭审准备材料 → 05_办案工作底稿 对应子目录。
3. 严禁盲猜：如果内容太短、OCR 严重模糊、或微信截图无法确认主体归属，请把 confidence 设为 <= 0.75，target_folder 设为 "${INBOX_FOLDER_PATH}"，并在 reason 中写明需律师核实什么。
4. suggested_base_name 不要带文件后缀，也不要带方括号。格式示例：20260501_开庭传票_徐汇法院（日期不详时省略日期前缀）。

请只输出合法 JSON：
{
  "doc_type": "如：民事起诉状 / 建设工程施工合同 / 银行回单 / 微信聊天记录 / 开庭传票",
  "party_role": "ours | opponent | court | third_party | unknown",
  "doc_date": "YYYYMMDD 或 空字符串",
  "target_folder": "必须严格命中上方目录路径列表",
  "suggested_base_name": "不含扩展名的规范文件名",
  "summary": "30-60字核心事实要点摘要",
  "visual_notes": "印章/签字/清晰度/形式瑕疵提醒（若无则留空）",
  "confidence": 0.92,
  "reason": "一句话说明归入该目录的判断依据"
}`;

    const completion = await client.chat.completions.create({
      ...getModelRequestDefaults(chatModel),
      messages: [
        { role: 'system', content: systemPrompt },
        {
          role: 'user',
          content: `原文件名：${doc.originalFileName}\n文件扩展名：${doc.ext}\n总页数：${doc.pageCount}\n解析方式：${doc.parseMethod || 'unknown'}\n既有视觉提示：${doc.visualNotes || '无'}\n\n【正文节选】\n${excerpt || '(未提取到正文，请根据文件名谨慎判断并降低置信度)'}`
        }
      ],
      response_format: { type: 'json_object' },
      temperature: 0.1
    });

    const raw = completion.choices[0]?.message?.content || '{}';
    try {
      llmRes = JSON.parse(raw) as LlmClassificationResult;
    } catch {
      llmRes = {
        doc_type: '未识别文档',
        party_role: 'unknown',
        doc_date: '',
        target_folder: INBOX_FOLDER_PATH,
        suggested_base_name: path.basename(doc.originalFileName, doc.ext),
        summary: '模型返回非标准 JSON，暂存收件箱',
        confidence: 0.4,
        reason: '分类解析异常，请人工确认目录'
      };
    }
  }

  // The upload route validates forced targets against the real case directory, not only the template.
  const hasForcedFolder = Boolean(forcedTargetFolderPath);
  const confidence = hasForcedFolder ? 1 : Math.max(0, Math.min(1, Number(llmRes.confidence) || 0.5));
  let targetFolder = hasForcedFolder
    ? (forcedTargetFolderPath as string)
    : validPathSet.has(llmRes.target_folder)
      ? llmRes.target_folder
      : INBOX_FOLDER_PATH;
  const threshold = profile.autoArchiveThreshold ?? 0.85;
  const readingIncomplete = doc.parseStatus !== 'ready';
  const needsReview = readingIncomplete || (hasForcedFolder ? false : (confidence < threshold || targetFolder === INBOX_FOLDER_PATH));

  if (needsReview) {
    targetFolder = INBOX_FOLDER_PATH;
  } else if (!hasForcedFolder) {
    // 模型给的是标准目录；本案若已有自定义目录（如「法院文件」），落到真实目录，
    // 法院文书缺目录时建议新建「法院文件」，不能沿用 04_ 标准路径硬造目录。
    const suggestion = recommendArchiveFolder({
      targetFolderPath: targetFolder,
      docType: llmRes.doc_type,
      fileName: doc.originalFileName,
      realDirs: listCaseDirectories(doc.caseId)
    });
    targetFolder = suggestion.folderPath;
  }

  const cleanBase = sanitizeSegment(
    llmRes.suggested_base_name || path.basename(doc.originalFileName, doc.ext),
    path.basename(doc.originalFileName, doc.ext)
  );
  const suggestedFileName = `${cleanBase}${doc.ext}`;
  const combinedVisualNotes = [doc.visualNotes, llmRes.visual_notes].filter(Boolean).join(' · ');
  const finalReason = hasForcedFolder
    ? `律师手动拖入指定目录（${llmRes.doc_type || '已解析'}）`
    : (llmRes.reason || '');

  let autoApplied = false;
  let currentFolderPath = doc.folderPath;

  if (!readingIncomplete && ((autoApply && !needsReview) || hasForcedFolder)) {
    const prevFolder = doc.folderPath;
    const prevName = doc.fileName;
    const moved = moveCaseDocumentSafely(doc.id, targetFolder, suggestedFileName, {
      docType: llmRes.doc_type,
      partyRole: llmRes.party_role,
      docDate: llmRes.doc_date,
      summary: llmRes.summary,
      visualNotes: combinedVisualNotes || undefined,
      confidence,
      archiveReason: finalReason,
      needsReview: false
    });
    recordArchiveAction({
      id: `ah_${crypto.randomUUID().slice(0, 8)}`,
      caseId: doc.caseId,
      batchId,
      docId: doc.id,
      fromFolder: prevFolder,
      fromFileName: prevName,
      toFolder: moved.folderPath,
      toFileName: moved.fileName
    });
    autoApplied = true;
    currentFolderPath = moved.folderPath;
  } else {
    // Keep in inbox with full classification metadata so user can confirm with 1 click
    upsertDocument({
      ...doc,
      docType: llmRes.doc_type,
      partyRole: llmRes.party_role,
      docDate: llmRes.doc_date,
      summary: llmRes.summary,
      visualNotes: combinedVisualNotes || undefined,
      confidence,
      archiveReason: finalReason,
      needsReview: true,
      updatedAt: new Date().toISOString()
    });
  }

  return {
    docId: doc.id,
    originalFileName: doc.originalFileName,
    suggestedFileName,
    currentFolderPath,
    targetFolderPath: hasForcedFolder
      ? (forcedTargetFolderPath as string)
      : targetFolder,
    docType: llmRes.doc_type || '未分类',
    partyRole: llmRes.party_role || 'unknown',
    docDate: llmRes.doc_date || '',
    summary: llmRes.summary || '',
    visualNotes: combinedVisualNotes || undefined,
    confidence,
    reason: finalReason,
    autoApplied,
    needsReview,
    status: autoApplied ? 'confirmed' : 'pending'
  };
}
