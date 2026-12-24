export {
  ApiError,
  CaseActivationEpoch,
  CHAT_CANCEL_CONFIRMED,
  CHAT_CANCEL_REQUEST_FAILED,
  CHAT_CASE_ACTIVATION_ABORT,
  selectCurrentCaseDocument,
  StaleCaseResponseError,
  type CaseActivationToken,
  type LedgerStatus
} from './api/client';
import { systemApi } from './api/system';
import { intakeApi } from './api/intake';
import { casesAndDashboardApi } from './api/casesAndDashboard';
import { teamCollabApi } from './api/teamCollab';
import { contractReviewApi } from './api/contractReview';
import { retainerApi } from './api/retainer';
import { caseAnalysisApi } from './api/caseAnalysis';
import { factChronologyApi } from './api/factChronology';

/**
 * 统一向后兼容导出：各业务模块 API 已按 8+1 架构拆分至 apps/web/src/api/*.ts，
 * 新增接口请直接写入所属模块文件，避免多人并行修改冲突。
 */
export const api = {
  ...systemApi,
  ...intakeApi,
  ...casesAndDashboardApi,
  ...teamCollabApi,
  ...contractReviewApi,
  ...retainerApi,
  ...caseAnalysisApi,
  ...factChronologyApi
};
export { draftingApi } from './api/drafting';
export {templateCenter} from './api/templateCenter';
export {styleApi} from './api/personalStyle';
