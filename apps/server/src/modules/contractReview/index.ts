/**
 * 模块 4：合同审查（主页面独立板块 · 方案 B）服务目录骨架。
 * 后续开发请在本目录内新增 Service、临时项目管理与底层 DOCX XML 批注修订流水线，
 * 详细边界见 docs/architecture/modules.md。
 */
export const CONTRACT_REVIEW_MODULE = 'contract-review' as const;

export * from './contractReviewService.js';
