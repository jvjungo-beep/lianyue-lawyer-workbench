import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

function readSource(relPath: string): string {
  return readFileSync(fileURLToPath(new URL(relPath, import.meta.url)), 'utf8');
}

test('4 处就地深度思考开关：日常默认关闭，刑事阅卷/复杂合同深度审查/复杂文书起草默认高档', () => {
  const commandBar = readSource('./components/CaseCommandBar.tsx');
  assert.match(commandBar, /const \[deepThinking, setDeepThinking\] = useState\(false\)/);
  assert.match(commandBar, /data-testid="chat-deep-thinking-toggle"/);
  assert.match(commandBar, /reasoningEffort/);

  const criminalPanel = readSource('./components/CriminalReviewPanel.tsx');
  assert.match(criminalPanel, /const \[deepThinking, setDeepThinking\] = useState\(true\)/);
  assert.match(criminalPanel, /data-testid="criminal-review-deep-thinking-toggle"/);
  assert.match(criminalPanel, /onStartReadable\(selectedReasoningEffort\)/);
  assert.match(criminalPanel, /onResume\(selectedReasoningEffort\)/);

  const contractReview = readSource('./components/ContractReviewView.tsx');
  assert.match(contractReview, /const \[deepThinking, setDeepThinking\] = useState\(false\)/);
  assert.match(contractReview, /setDeepThinking\(next === 'deep'\)/);
  assert.match(contractReview, /data-testid="contract-review-deep-thinking-toggle"/);
  assert.match(contractReview, /reasoningEffort: deepThinking \? 'high' : 'off'/);

  const templateCenter = readSource('./components/drafting/TemplateCenter.tsx');
  assert.match(templateCenter, /data-testid="template-rewrite-deep-thinking"/);

  const evidencePanel = readSource('./components/drafting/EvidencePanel.tsx');
  assert.match(evidencePanel, /\[groundsDeepThinking, setGroundsDeepThinking\] = useState\(true\)/);
  assert.match(evidencePanel, /data-testid="grounds-deep-thinking"/);

  const letterWorkspace = readSource('./components/drafting/LetterWorkspace.tsx');
  assert.match(letterWorkspace, /const \[composeDeepThinking, setComposeDeepThinking\] = useState\(true\)/);
  assert.match(letterWorkspace, /data-testid="letter-compose-deep-thinking"/);
  assert.match(letterWorkspace, /data-testid="letter-rewrite-deep-thinking"/);
});
