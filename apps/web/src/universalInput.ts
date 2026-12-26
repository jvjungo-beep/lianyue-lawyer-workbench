export type UniversalInputKind = 'court_sms' | 'work_log';

export interface UniversalIntakeRequest {
  kind: 'court-sms' | 'text-material';
  text: string;
  /** 收件箱确认受理法院短信后的回调：用于清空已转交的输入框并清理草稿。 */
  onAccepted?: () => void;
}

export type UniversalInputRoute =
  | { kind: 'intake'; request: UniversalIntakeRequest }
  | { kind: 'requires-author' }
  | { kind: 'work-log' };

export function routeUniversalInput(value: string, hasAuthor: boolean): UniversalInputRoute {
  const text = value.trim();
  if (classifyUniversalInput(text) === 'court_sms') {
    return { kind: 'intake', request: { kind: 'court-sms', text } };
  }
  return hasAuthor ? { kind: 'work-log' } : { kind: 'requires-author' };
}

const CASE_NUMBER = /[（(]\d{4}[）)][^\s，。；;]{1,40}号/;
const DELIVERY_NOTICE = /送达|文书|查收/;
const RECIPIENT_ACTION = /您|请|点击|查收|下载/;

/** 只识别明确的法院通知语气；律师自己记录“已完成送达”仍应留在工作日志。 */
export function classifyUniversalInput(value: string): UniversalInputKind {
  const content = value.trim();
  if (!content) return 'work_log';
  if (/zxfw\.court\.gov\.cn/i.test(content)) return 'court_sms';
  if (/(?:^|\n)\s*(?:【法院短信】|法院短信[：:])/.test(content)) return 'court_sms';
  if (/短信[：:][\s\S]*(?:人民法院|法院)[\s\S]*(?:送达|文书|查收)/.test(content)) return 'court_sms';

  const signedCourtMessage = /【[^】]*(?:人民法院|法院|诉讼服务)[^】]*】/.test(content);
  if (signedCourtMessage && DELIVERY_NOTICE.test(content)) return 'court_sms';

  const hasUrl = /https?:\/\/|www\./i.test(content);
  const courtSource = /人民法院|法院|诉讼服务/.test(content);
  if (hasUrl && courtSource && DELIVERY_NOTICE.test(content) && RECIPIENT_ACTION.test(content)) {
    return 'court_sms';
  }
  if (CASE_NUMBER.test(content) && DELIVERY_NOTICE.test(content) && RECIPIENT_ACTION.test(content)) {
    return 'court_sms';
  }
  return 'work_log';
}
