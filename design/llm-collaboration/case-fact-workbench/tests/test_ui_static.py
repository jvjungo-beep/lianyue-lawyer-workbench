"""Static checks for the native workbench front end.

These tests do not need Node or a running server. They verify local-only assets,
the contract HTTP endpoints, required interaction containers and state handling.
"""

from pathlib import Path
import re
import unittest


WORKBENCH_DIR = Path(__file__).resolve().parents[1]
STATIC_DIR = WORKBENCH_DIR / "app" / "static"
INDEX_PATH = STATIC_DIR / "index.html"
CSS_PATH = STATIC_DIR / "styles.css"
JS_PATH = STATIC_DIR / "app.js"
CONTRACT_PATH = WORKBENCH_DIR.parent / "WORKBENCH_MVP_CONTRACT.md"


class UiStaticAssetsTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.index = INDEX_PATH.read_text(encoding="utf-8")
        cls.css = CSS_PATH.read_text(encoding="utf-8")
        cls.js = JS_PATH.read_text(encoding="utf-8")
        cls.all_text = "\n".join((cls.index, cls.css, cls.js))

    def test_required_static_files_exist_and_are_native(self):
        self.assertTrue(INDEX_PATH.is_file())
        self.assertTrue(CSS_PATH.is_file())
        self.assertTrue(JS_PATH.is_file())
        self.assertEqual(
            {
                path.name
                for path in STATIC_DIR.iterdir()
                if path.is_file() and not path.name.startswith(".")
            },
            {"index.html", "styles.css", "app.js"},
        )
        self.assertFalse((WORKBENCH_DIR / "package.json").exists())
        self.assertFalse((WORKBENCH_DIR / "node_modules").exists())
        self.assertNotRegex(self.js, r"\brequire\s*\(")
        self.assertNotRegex(self.js, r"(?m)^\s*import\s+")

    def test_index_uses_only_local_static_assets(self):
        self.assertIn('<html lang="zh-CN">', self.index)
        self.assertIn('<meta charset="utf-8">', self.index)
        self.assertIn('href="/static/styles.css?v=', self.index)
        self.assertIn('src="/static/app.js?v=', self.index)
        self.assertNotRegex(self.all_text, r"https?://", msg="static assets must not use remote URLs")
        self.assertNotRegex(self.all_text, r"(?i)\b(cdn|unpkg|jsdelivr|googleapis|cloudflare)\b")

        script_sources = re.findall(r'<script[^>]+src="([^"]+)"', self.index)
        self.assertTrue(script_sources)
        for source in script_sources:
            self.assertTrue(source.startswith("/static/"), source)
            self.assertTrue((WORKBENCH_DIR / "app" / source.split("?", 1)[0].lstrip("/")).is_file(), source)

        stylesheet_links = re.findall(
            r'<link[^>]+rel="stylesheet"[^>]+href="([^"]+)"', self.index
        )
        self.assertTrue(stylesheet_links)
        for href in stylesheet_links:
            self.assertTrue(href.startswith("/static/"), href)
            self.assertTrue((WORKBENCH_DIR / "app" / href.split("?", 1)[0].lstrip("/")).is_file(), href)

    def test_workbench_palette_and_layout_rules(self):
        lowered_css = self.css.lower()
        for color in ("#17243a", "#b42343", "#f9edf0", "#f7f8fa", "#ffffff"):
            self.assertIn(color, lowered_css, f"missing workbench color {color}")
        self.assertIn("--navy: #17243a", self.css)
        self.assertIn("--teal: #b42343", self.css)
        self.assertIn("--mint: #f9edf0", self.css)
        self.assertIn("连越专属律师工作台", self.index)
        self.assertIn("border-bottom: 1px solid", self.css)
        self.assertIn("@media (max-width:", self.css)
        self.assertIn("[hidden]", self.css)

    def test_search_and_inline_needed_interactions(self):
        for text in (
            "搜索案件",
            "搜索案件编号、名称或当事人",
            "案件编号 / 案件名称 / 当事人",
            "当事人",
            "已扫描案卷",
            "OCR",
            "整理状态",
            "后台任务",
            "需办",
            "未找到匹配的案件",
            "到工作台新建案件",
        ):
            self.assertIn(text, self.index + self.js, text)

        self.assertIn("search-form", self.index)
        self.assertIn('<h2>搜索案件</h2>', self.index)
        self.assertNotIn('输入案件编号、案件名称或当事人，确认案件后可直接勾选需办', self.index)
        self.assertIn('min-height: 44px', self.css)
        self.assertIn('max-width: 860px', self.css)
        self.assertIn("search-results-body", self.index)
        self.assertIn("search-loading", self.index)
        self.assertIn("search-empty", self.index)
        self.assertIn("search-error", self.index)
        self.assertIn("page-prev", self.index)
        self.assertIn("page-next", self.index)

        self.assertIn("/api/cases?", self.js)
        self.assertIn("expected_version", self.js)
        self.assertIn("state_version", self.js)
        self.assertIn("409", self.js)
        self.assertIn("并发冲突", self.js)
        self.assertIn("method: 'PUT'", self.js)
        self.assertIn("neededSaving", self.js)
        self.assertIn('id="case-suggestions"', self.index)
        self.assertIn('role="combobox"', self.index)
        self.assertIn("refreshLocalSuggestions", self.js)
        self.assertIn("localCaseSuggestions", self.js)
        self.assertIn("caseCache", self.js)
        self.assertIn("loadRemoteSuggestions", self.js)
        self.assertIn("ArrowDown", self.js)
        self.assertIn("aria-activedescendant", self.js)
        self.assertIn("window.setTimeout(() => loadRemoteSuggestions(query), 100)", self.js)
        self.assertIn("case-suggestion-scan", self.css)
        self.assertIn("window.confirm", self.js)
        self.assertIn("安全检查点", self.js)
        self.assertIn("历史修订", self.index + self.js)
        self.assertIn("不会删除或修改工作台原卷", self.index + self.js)

    def test_detail_overview_materials_and_job_controls(self):
        for text in (
            "概览",
            "案卷与批次",
            "后台处理",
            "人物关系表",
            "案情大事记",
            "复核与导出",
            "同步变更",
            "暂停",
            "继续",
            "重试",
            "后台任务",
            "当前阶段",
            "工作单元",
            "计数",
            "标记人",
            "最近推进",
        ):
            self.assertIn(text, self.index + self.js, text)

        for element_id in (
            "detail-loading",
            "detail-error",
            "detail-content",
            "detail-needed-toggle",
            "overview-cards",
            "overview-materials-body",
            "materials-loading",
            "materials-error",
            "materials-empty",
            "materials-body",
            "job-loading",
            "job-error",
            "job-empty",
            "job-metrics",
            "job-units-body",
        ):
            self.assertIn(f'id="{element_id}"', self.index, element_id)

        for endpoint in (
            "/overview",
            "/materials",
            "/sync",
            "/api/jobs/",
            "/pause",
            "/resume",
            "/retry",
        ):
            self.assertIn(endpoint, self.js, endpoint)

        # Job state, stage and counters are rendered from API responses.
        self.assertIn("job.current_stage", self.js)
        self.assertIn("job.counters", self.js)
        self.assertIn("job.current_unit", self.js)
        self.assertIn("job.last_progress_at", self.js)
        self.assertIn("job.error_summary", self.js)
        self.assertIn("job.snapshot_id", self.js)
        self.assertIn("job.state", self.js)

    def test_tables_sources_preview_and_state_handling(self):
        for text in (
            "正在加载",
            "失败",
            "待复核",
            "部分完成",
            "暂无候选人物关系记录",
            "暂无候选案情大事记",
            "原件出处预览",
            "查看原件",
            "搜索“",
        ):
            self.assertIn(text, self.index + self.js, text)

        for element_id in (
            "panel-people",
            "panel-events",
            "people-status",
            "people-loading",
            "people-error",
            "people-empty",
            "people-body",
            "events-status",
            "events-loading",
            "events-error",
            "events-empty",
            "events-body",
            "preview-panel",
            "preview-loading",
            "preview-error",
            "preview-content",
            "preview-material",
            "preview-page",
            "preview-version",
            "preview-quote",
            "preview-image",
            "preview-text",
        ):
            self.assertIn(f'id="{element_id}"', self.index, element_id)

        self.assertIn("/api/materials/", self.js)
        self.assertIn("/pages/", self.js)
        self.assertIn("preview_url", self.js)
        self.assertIn("openPreview", self.js)
        self.assertIn("renderSources", self.js)
        self.assertIn("source-chip", self.js)
        self.assertIn("material_id", self.js)
        self.assertIn("page_no", self.js)
        self.assertIn("source_version", self.js)
        self.assertIn("/tables?revision=latest", self.js)
        self.assertIn("tablesError", self.js)
        self.assertIn("tablesLoading", self.js)

    def test_review_export_and_completion_not_hardcoded(self):
        for text in (
            "复核人",
            "提交复核并定稿",
            "导出 Markdown",
            "确认定稿本批次候选",
            "已封存",
        ):
            self.assertIn(text, self.index + self.js, text)

        self.assertIn('id="reviewer-input"', self.index)
        self.assertIn('id="review-confirm"', self.index)
        self.assertIn('id="review-submit"', self.index)
        self.assertIn('id="export-button"', self.index)
        self.assertIn("/api/revisions/", self.js)
        self.assertIn("/review", self.js)
        self.assertIn("reviewer: reviewer", self.js)
        self.assertIn("confirmation: confirmation", self.js)
        self.assertIn("/export?revision=${encodeURIComponent(revisionId)}", self.js)
        self.assertIn("API.export(caseId, revisionId)", self.js)
        self.assertNotIn("/export?revision=latest", self.js)
        self.assertIn("new Blob", self.js)
        self.assertIn("text/markdown", self.js)
        self.assertIn("URL.createObjectURL", self.js)

        # Completion/sealed status must come from API state, never static markup.
        self.assertNotIn("已完成", self.index)
        self.assertNotIn("已完成", self.js)
        self.assertNotIn("已完成", self.css)
        self.assertNotIn("WB-K17", self.all_text)
        self.assertIn("result_status", self.js)
        self.assertIn("tables.status", self.js)
        self.assertIn("effective_state", self.js)
        self.assertIn("tables.sealed", self.js)

    def test_loading_empty_error_and_review_states_present(self):
        # Loading, empty and error containers exist for the main surfaces.
        for marker in (
            "state-loading",
            "state-empty",
            "state-error",
            "role=\"alert\"",
            "aria-live=\"polite\"",
        ):
            self.assertIn(marker, self.index, marker)

        self.assertIn("showStateError", self.js)
        self.assertIn("role=\"tablist\"", self.index)
        self.assertIn("role=\"tabpanel\"", self.index)
        self.assertIn("aria-selected=\"true\"", self.index)
        self.assertIn("visibilitychange", self.js)
        self.assertIn("schedulePoll", self.js)

    def test_job_resume_retry_gate_and_409_feedback(self):
        # Resume/retry controls follow pause_reason + needed and optional
        # service-provided resolvability hints; the server remains authoritative.
        for text in (
            "pause_reason",
            "needed_cancelled",
            "superseded",
            "model_task_limit",
            "paused_by_user",
            "job.resumable",
            "job.retryable",
            "job.resume_blocked_reason",
            "job.retry_blocked_reason",
            "job.last_checkpoint",
            "last_checkpoint",
            "detail.code",
            "detail.message",
            "job_not_resumable",
            "job_not_retryable",
            "needed_disabled",
            "snapshot_not_active",
            "job_not_current",
            "snapshot_conflict",
        ):
            self.assertIn(text, self.js, text)

        # A rejected resume/retry must show the conflict message and refresh,
        # never report that the action succeeded.
        resume_action = self.js[self.js.index("async function runJobAction"):self.js.index("async function runSync")]
        self.assertIn("error.status", resume_action)
        self.assertIn("409", resume_action)
        self.assertIn("loadDetail(caseId, { silent: true })", resume_action)
        self.assertNotIn("已成功继续", resume_action)
        self.assertNotIn("继续成功", resume_action)


    def test_workbench_palette_matches_contract_and_svg_previews(self):
        contract = CONTRACT_PATH.read_text(encoding="utf-8")
        lowered_css = self.css.lower()
        for color in ("#17243a", "#b42343", "#f9edf0"):
            self.assertIn(color, contract.lower(), f"contract missing brand color {color}")
            self.assertIn(color, lowered_css, f"css missing brand color {color}")
        self.assertIn("连越专属律师工作台", contract)
        self.assertIn("历史配色", contract)
        for old_color in ("#18374B", "#026965", "#E8F6EF"):
            self.assertIn(old_color, contract)
            self.assertNotIn(old_color.lower(), lowered_css, old_color)
        cases_source = (WORKBENCH_DIR / "app" / "api" / "cases.py").read_text(encoding="utf-8")
        adapter_source = (WORKBENCH_DIR / "app" / "processing" / "local_adapter.py").read_text(
            encoding="utf-8"
        )
        for source in (cases_source, adapter_source):
            self.assertNotIn("#18374B", source)
            self.assertNotIn("#026965", source)
        self.assertIn("#17243a", cases_source)
        self.assertIn("#b42343", cases_source)
        self.assertIn("#17243a", adapter_source)

    def test_needed_summary_prefers_live_job_state_and_unifies_overview(self):
        summary = self.js[
            self.js.index("function neededSummaryForCase"):
            self.js.index("function isConflictError")
        ]
        self.assertIn("const liveJobState = rawStatusText(job && job.state);", summary)
        self.assertIn(
            "const processingState = rawStatusText(caseObj && caseObj.processing_status);",
            summary,
        )
        self.assertIn(
            "const statusRaw = liveJobState || processingState || info.effective_state || '';",
            summary,
        )
        self.assertIn("status_raw: statusRaw", summary)
        self.assertIn("status_label: statusLabel", summary)
        self.assertIn("需办·已暂停", summary)
        self.assertIn("需办·需处理", summary)
        self.assertIn("需办·等待案卷", summary)
        overview = self.js[
            self.js.index("function renderOverview"):
            self.js.index("function renderMaterialsTab")
        ]
        self.assertIn(
            "neededSummary.status_raw ? `有效状态：${neededSummary.status_label}` : ''",
            overview,
        )
        self.assertIn("appendKv(neededList, '有效状态', neededSummary.status_raw", overview)
        self.assertNotIn("neededSummary.info.effective_state", overview)
        self.assertNotIn("neededInfo.effective_state", overview)

    def test_search_cancel_needed_uses_processing_status_without_new_job_field(self):
        toggle = self.js[
            self.js.index("async function toggleNeeded"):
            self.js.index("function stopPolling")
        ]
        self.assertIn(
            "const jobState = rawStatusText((job && job.state) || (caseObj && caseObj.processing_status)).toLowerCase();",
            toggle,
        )
        self.assertIn(
            "? ['queued', 'running', 'waiting_material'].includes(jobState)",
            toggle,
        )
        self.assertIn(": ['queued', 'running'].includes(jobState);", toggle)
        self.assertIn("安全检查点", toggle)
        cases_source = (WORKBENCH_DIR / "app" / "api" / "cases.py").read_text(encoding="utf-8")
        self.assertNotIn('enriched["job"]', cases_source)

    def test_case_deep_link_hash_contract_for_a_side_embedding(self):
        """A 侧 caseId 深链契约：URL hash #case=<id> 可直接进入详情，不依赖 A 数据接口。"""
        self.assertIn("const match = /^#case=(.+)$/.exec(location.hash || '');", self.js)
        self.assertIn("caseId = decodeURIComponent(caseId)", self.js)
        self.assertIn("loadDetail(caseId, { updateHash: false });", self.js)
        self.assertIn("const hash = `#case=${encodeURIComponent(caseId)}`;", self.js)
        self.assertIn("window.addEventListener('hashchange', handleRoute);", self.js)


class ApiConflictMappingStaticTest(unittest.TestCase):
    def test_jobs_api_maps_business_conflicts_to_409_and_preserves_404(self):
        source = (WORKBENCH_DIR / "app" / "api" / "jobs.py").read_text(encoding="utf-8")
        self.assertIn("ProcessingNotFound", source)
        self.assertIn("status_code=404", source)
        self.assertIn("status_code=409", source)
        self.assertIn('"code": code', source)
        self.assertIn('"message": message', source)
        self.assertIn("/api/jobs/{job_id}/resume", source)
        self.assertIn("/api/jobs/{job_id}/retry", source)


if __name__ == "__main__":
    unittest.main()
