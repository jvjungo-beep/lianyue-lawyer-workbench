#!/usr/bin/env python3
"""Local checkpoint ledger for case filing and stamp requests. Never submits to OA."""
import argparse
import hashlib
import json
import os
import tempfile
import uuid
from datetime import date, datetime, timezone
from decimal import Decimal, InvalidOperation
from pathlib import Path

SOURCES = ("product_ui", "approved_api")
STATUS = ("pending", "approved", "returned", "rejected", "withdrawn", "other_confirmed")
FILE_TYPES = (".pdf", ".doc", ".docx", ".wps", ".ofd")
PARTY_MATCH = ("matched", "created_and_verified")
CASE_TYPES = ("民事", "刑事", "行政", "仲裁", "非诉", "法律顾问", "其他")
SEAL_TYPES = ("纸质章", "普通电子章", "腾讯电子章")


def now():
    return datetime.now(timezone.utc).isoformat()


def text(x):
    return isinstance(x, str) and bool(x.strip())


def json_hash(x):
    return hashlib.sha256(json.dumps(x, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def file_hash(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def number(x):
    if x is None or isinstance(x, bool):
        return None
    try:
        n = Decimal(str(x))
    except (InvalidOperation, ValueError, TypeError):
        return None
    return n if n.is_finite() else None


def dict_at(d, key):
    x = d.get(key)
    return x if isinstance(x, dict) else {}


def valid_date(s):
    try:
        date.fromisoformat(s)
        return True
    except (ValueError, TypeError):
        return False


def validate(req):
    """Return blockers and artifact identity. Values are user/authorized-source supplied."""
    issues, artifact = [], {}
    def need(cond, message):
        if not cond:
            issues.append(message)

    for k in ("organization", "applicant"):
        need(text(req.get(k)), f"缺少 {k}")
    kind = req.get("kind")
    duplicate = dict_at(req, "duplicate")
    route = dict_at(req, "approval_route")
    assignee = dict_at(req, "approval_assignee")
    route_ok = route.get("status") == "confirmed" and text(route.get("summary")) and route.get("source") in SOURCES
    if kind == "case_filing":
        need(text(assignee.get("name")) and text(assignee.get("role")), "默认审批人须结构化明确姓名和角色；empId 待真实页面回读")
        for k in ("case_title", "matter", "engagement_basis", "team", "lead_lawyer"):
            need(text(req.get(k)), f"缺少 {k}")
        ct = req.get("case_type")
        need(ct in CASE_TYPES, "案件类型需核准")
        need(valid_date(req.get("accept_date")), "受理日期需明确")
        if ct in ("民事", "刑事", "行政", "仲裁"):
            need(text(req.get("stage")) and text(req.get("position")), "诉讼/仲裁须核准阶段和代理立场")
        clients, opponents = req.get("clients"), req.get("opponents")
        need(isinstance(clients, list) and len(clients) > 0, "至少一位委托人")
        need(isinstance(opponents, list), "对方当事人须为列表")
        parties = []
        for role, group in (("委托人", clients), ("对方", opponents)):
            if not isinstance(group, list):
                continue
            for p in group:
                ok = (isinstance(p, dict) and text(p.get("name")) and text(p.get("official_id"))
                      and text(p.get("match_source")) and p.get("match_status") in PARTY_MATCH
                      and text(p.get("reference"))
                      and p["name"].strip() in p["reference"] and p["official_id"].strip() in p["reference"])
                need(ok, f"{role}仍未逐人提供真实来源、官方 ID 及同时绑定该姓名和 ID 的匹配证明，或正式新增后核对")
                if isinstance(p, dict) and text(p.get("name")):
                    parties.append(p["name"].strip())
        if isinstance(opponents,list) and not opponents:
            need(text(req.get("no_opponent_reason")), "无对方的原因需明确")
        fee = dict_at(req, "fee")
        mode = fee.get("mode")
        need(mode in ("fixed","risk","mixed","hourly","per_item","free","other"), "收费方式需确认")
        amt, rate = number(fee.get("amount")), number(fee.get("risk_percent"))
        upfront = number(fee.get("upfront_amount"))
        if mode in ("fixed","mixed","hourly","per_item"):
            need(amt is not None and amt > 0, "收费金额或单价须为大于 0 的明确金额")
        if mode == "risk":
            need(upfront is not None and upfront > 0, "风险收费前期金额须大于 0；不得从旧费用表述猜测")
        if mode in ("risk","mixed"):
            need(rate is not None and 0 < rate <= 100, "风险收费比例需明确并通过现行规则核对")
        if mode in ("risk","mixed","other"):
            need(text(fee.get("terms")), "收费条款及当前系统/执业规则核对结果需记录")
        if mode in ("hourly","per_item"):
            need(text(fee.get("unit")), "计费单位需确认")
        if mode == "free":
            need(amt in (None, Decimal(0)), "免费业务金额不能为非零")
        if ct == "民事":
            # Fields observed in the authenticated civil contract-dispute form on 2026-11-29.
            category = req.get("category_path")
            need(isinstance(category,list) and len(category)>=2 and all(text(x) for x in category),
                 "民事项目需核对当前类别路径")
            stages = req.get("scope_stages")
            need(isinstance(stages,list) and bool(stages) and all(text(x) for x in stages)
                 and req.get("stage") in stages, "分别确认代理审级范围和当前审理阶段")
            flags = dict_at(req,"case_flags")
            need(type(flags.get("foreign")) is bool and type(flags.get("public_interest")) is bool,
                 "是否涉外、是否公益须有事实确认")
            need(flags.get("public_interest_kind") in ("non_public","without_subsidy","with_subsidy"),
                 "是否公益须按真实页面区分非公益、无财政补贴或有财政补贴")
            need(type(flags.get("legal_aid")) is bool or
                 (flags.get("legal_aid")=="disabled_verified" and text(flags.get("legal_aid_disabled_evidence"))),
                 "是否法援须确认；如当前表单禁用，记录真实依据")
            roles = dict_at(req,"other_roles")
            need(text(roles.get("business_supervisor")) and text(roles.get("source_originator")),
                 "分别核对业务主管及案源开拓人，不能默认与主办相同")
            subject = number(req.get("subject_amount"))
            need((subject is not None and subject >= 0) or (req.get("subject_amount") is None and text(req.get("subject_amount_reason"))),
                 "民事标的额需明确，不能用合同金额替代；确无金额须注明并核对当前表单")
        if mode=="fixed":
            need(fee.get("payment_method") in ("one_time","installments"),"定额收费须确认实际付款方式")
            plans=fee.get("receivables")
            need(isinstance(plans,list) and len(plans)>0,"定额收费须按委托合同核对应收款信息")
            if isinstance(plans,list) and plans:
                values=[]
                for plan in plans:
                    pamt=number(plan.get("amount")) if isinstance(plan,dict) else None
                    ok=(isinstance(plan,dict) and text(plan.get("category")) and text(plan.get("name"))
                        and pamt is not None and pamt>0 and
                        (valid_date(plan.get("expected_date")) or text(plan.get("condition"))))
                    need(ok,"应收款须逐期明确款项类别、名称、大于 0 的金额及约定日期或条件；空白金额不得回填或只写备注")
                    if ok:values.append(pamt)
                if len(values)==len(plans) and amt is not None:
                    need(sum(values,Decimal(0))==amt or text(fee.get("plan_difference_reason")),
                         "应收计划合计与合同金额不同；须记录核实的原因，不擅自改金额")
        allocation = req.get("allocation")
        need(isinstance(allocation, list), "分配比例需为列表")
        if isinstance(allocation, list) and allocation:
            vals = [number(p.get("percent")) if isinstance(p,dict) and text(p.get("person")) else None for p in allocation]
            need(all(v is not None and 0 <= v <= 100 for v in vals) and sum(v for v in vals if v is not None)==100, "分配比例须合计100%，且每人身份明确")
        else:
            need(text(req.get("allocation_review")), "记录关联人员与分配规则是否已按实际表单核对")
        group = dict_at(req, "group_case")
        # This is a human attestation, never a model/filename/party-count inference.
        need(group.get("status") == "confirmed_not_group_case"
             and text(group.get("confirmed_by")) and valid_date(group.get("confirmed_at"))
             and text(group.get("basis")),
             "“确认不是群体性案件”须承办人或有权人员明确确认；群体性/疑似/未知转专项审查，不走普通立案")
        review = dict_at(req, "form_review")
        need(review.get("status") in ("initial_reviewed", "reviewed") and review.get("source") in SOURCES
             and valid_date(review.get("checked_at")) and isinstance(review.get("items"), list),
             "须通过当前正式表单核对全部已出现的必填项及声明")
        if isinstance(review.get("items"), list):
            for item in review["items"]:
                ok = (isinstance(item, dict) and text(item.get("label"))
                      and item.get("kind") in ("fact", "system_check", "human_attestation")
                      and item.get("status") in ("confirmed", "not_applicable")
                      and text(item.get("evidence")))
                if ok and item.get("kind") == "human_attestation":
                    ok = text(item.get("confirmed_by"))
                need(ok, "新增必填项或人工声明未核实；不得默认勾选、填假值或跳过")
        c = dict_at(req, "conflict")
        checked = c.get("checked_parties")
        checked_set = {x.strip() for x in checked if text(x)} if isinstance(checked,list) else set()
        need(c.get("status") in ("cleared","cleared_by_authorized_review") and text(c.get("reviewer"))
             and text(c.get("evidence")) and valid_date(c.get("checked_at")) and set(parties) <= checked_set,
             "需真实利益冲突检索且覆盖全部当事人；冲突疑点须由授权风控审查解决")
        dup_ok = (duplicate.get("status") == "checked_clear" and text(duplicate.get("evidence"))) or (
            duplicate.get("status") == "resume_existing_draft" and text(duplicate.get("existing_project_id")) and text(duplicate.get("evidence")))
        need(dup_ok, "需核对重复项目；既有草稿只在明确一致时续提")
        need(route_ok or route.get("status") == "confirm_after_save", "审批链需核对，或明确保存后再核对")
    elif kind == "stamp_request":
        src, doc = dict_at(req, "source"), dict_at(req, "document")
        need(src.get("type") in ("case","case_source","office") and text(src.get("name"))
             and text(src.get("id")) and src.get("verified") is True, "来源项目/案源/行政事项需唯一核对")
        need(text(doc.get("name")) and text(doc.get("type")), "文档名称和类型需确认")
        mode = doc.get("mode")
        if src.get("type") == "office":
            need(route_ok or route.get("status") == "confirm_after_upload", "行政文书需核对专用审批流程")
        if mode == "existing":
            need(text(doc.get("id")) and text(doc.get("version")), "现有文档须核对 ID 和版本")
            need(route_ok, "已有文档提交前核对正式审批链")
        elif mode == "local":
            path = doc.get("local_path")
            try:
                p = Path(path).expanduser() if text(path) else None
                if p is None or not p.is_absolute() or not p.is_file() or p.suffix.lower() not in FILE_TYPES:
                    raise ValueError("invalid document")
                artifact = {"sha256": file_hash(p), "size": p.stat().st_size}
            except (OSError,ValueError):
                issues.append("待上传文档需存在、为绝对路径且文件类型受支持")
            need(route_ok or route.get("status") == "confirm_after_upload", "审批链需核对，或明确上传后再核对")
        else:
            need(False, "文档来源须为已上传文档或本地文件")
        need(req.get("seal_type") in SEAL_TYPES, "用章方式需确认")
        n = req.get("copies")
        need(isinstance(n,int) and not isinstance(n,bool) and n>0, "用印份数须为正整数")
        need(text(req.get("purpose")), "用途需明确")
        r = dict_at(req,"document_review")
        need(r.get("confirmed") is True and text(r.get("reviewer")), "最终文书需经承办人确认")
        need(duplicate.get("status") == "checked_clear" and text(duplicate.get("evidence")), "须核对同文档/版本在途或已完成的用印申请")
    else:
        issues.append("未知申请类型")
    return issues, artifact


def load(path):
    with Path(path).open(encoding="utf-8") as f:
        obj = json.load(f)
    if not isinstance(obj,dict):
        raise ValueError("JSON 必须是对象")
    return obj


def atomic_write(path, obj):
    path = Path(path)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=".application-")
    try:
        with os.fdopen(fd,"w",encoding="utf-8") as f:
            json.dump(obj,f,ensure_ascii=False,indent=2)
            f.write("\n")
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp,path)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


def make_state(req, revision_of=None):
    issues, artifact = validate(req)
    steps = []
    ids = {}
    if req.get("kind") == "case_filing":
        if dict_at(req,"duplicate").get("status") == "resume_existing_draft":
            ids["project"] = req["duplicate"].get("existing_project_id")
        else:
            steps.append("save_case")
        steps += ["submit_case","verify"]
    elif req.get("kind") == "stamp_request":
        if dict_at(req,"document").get("mode") == "existing":
            ids["document"] = req["document"].get("id")
            ids["document_version"] = req["document"].get("version")
        else:
            steps.append("upload_document")
        steps += ["submit_stamp","verify"]
    return {"schema":2,"run_id":uuid.uuid4().hex,"revision_of":revision_of,
            "request":req,"artifact":artifact,"fingerprint":json_hash({"request":req,"artifact":artifact}),
            "issues":issues,"status":"draft" if issues else "ready","steps":steps,
            "completed":[],"in_flight":None,"ids":ids,"route":dict_at(req,"approval_route"),
            "final_form":None,"events":[]}


def next_step(s):
    pending = next((x for x in s["steps"] if x not in s["completed"]), None)
    if pending is not None:
        return pending
    # pending/其他已确认状态的回查只是观察事件，不是生命周期终结，允许再次只读回查。
    if (s["request"].get("kind") == "case_filing" and "submit_case" in s["completed"]
            and text(s["ids"].get("workflow")) and s.get("workflow_status") in ("pending","other_confirmed")):
        return "verify"
    return None


def ensure_identity(s, fingerprint, run_id):
    if not text(run_id) or run_id != s.get("run_id") or not text(fingerprint) or fingerprint != s.get("fingerprint"):
        raise ValueError("观察指纹或 runId 与当前台账不一致；停止，重新打开当前真实表单核对")


def ensure_unchanged(s):
    issues, artifact = validate(s["request"])
    if issues or json_hash({"request":s["request"],"artifact":artifact}) != s["fingerprint"]:
        raise ValueError("申请内容或附件已变化/不完整；停止，重新生成预览并确认")


def event(s, kind, **details):
    s["events"].append({"event":kind,"at":now(),**details})


def approve(s,fingerprint):
    if s["status"] != "ready" or fingerprint != s["fingerprint"]:
        raise ValueError("只能批准完整且指纹一致的准备单")
    ensure_unchanged(s)
    s["status"]="authorized"
    event(s,"user_confirmed_preview",fingerprint=fingerprint)


def confirm_route(s,summary,source,fingerprint,approver_name="",approver_role="",approver_emp_id=""):
    is_case = s["request"].get("kind")=="case_filing"
    expected = dict_at(s["request"],"approval_assignee")
    observed = {"name":approver_name,"role":approver_role,"empId":approver_emp_id} if is_case else {}
    # 相同审批链的重复确认是幂等补记，不改变已经核对的依据。
    if (s.get("route",{}).get("status")=="confirmed" and s["route"].get("summary")==summary
            and s["route"].get("source")==source and (not is_case or s["route"].get("approver")==observed)
            and fingerprint==s["fingerprint"]):
        return
    if s["status"] != "authorized" or s["in_flight"] or next_step(s) not in ("submit_case","submit_stamp"):
        raise ValueError("仅在正式提交前、无未决写入时核对审批链")
    if not text(summary) or source not in SOURCES or fingerprint != s["fingerprint"]:
        raise ValueError("审批链须以正式界面/授权 API 核实并由用户确认原申请")
    if is_case:
        if (not text(expected.get("name")) or not text(expected.get("role"))
                or approver_name!=expected.get("name") or approver_role!=expected.get("role")
                or not text(approver_emp_id)):
            raise ValueError("默认审批人须在真实页面按姓名+角色唯一选择并回读 empId")
    ensure_unchanged(s)
    s["route"]={"status":"confirmed","summary":summary,"source":source}
    if is_case:
        s["route"]["approver"]=observed
    event(s,"user_confirmed_current_route",summary=summary,source=source)


def confirm_final_form(s,source,evidence,fingerprint):
    # 同一指纹、同一真实依据的确认可以安全重试；任何变更都必须重新核验。
    if s.get("final_form") and s["final_form"].get("fingerprint")==fingerprint and s["final_form"].get("evidence")==evidence and s["final_form"].get("source")==source:
        return
    # Agent records an observed normal-form review; user must confirm any new personal attestations.
    if (s["request"].get("kind") != "case_filing" or s["status"] != "authorized"
            or s["in_flight"] or next_step(s) != "submit_case"):
        raise ValueError("仅在正式立案提交前、无未决写入时登记最终表单核验")
    if source not in SOURCES or not text(evidence) or fingerprint != s["fingerprint"]:
        raise ValueError("最终表单核验须有当前正式来源、真实核验依据和原确认指纹")
    ensure_unchanged(s)
    s["final_form"]={"source":source,"evidence":evidence,"at":now(),"fingerprint":fingerprint}
    event(s,"final_form_reviewed",source=source,evidence=evidence)


def begin(s,step,fingerprint,run_id):
    # begin 是线上动作之前的本地未决标记；相同步骤可安全重复读取。
    ensure_identity(s,fingerprint,run_id)
    if s["in_flight"] == step and step != "verify":
        return
    if s["status"]!="authorized" or s["in_flight"] or next_step(s)!=step or step=="verify":
        raise ValueError("不满足下一步骤条件/已有未决写入；必须回查，禁止重复提交")
    ensure_unchanged(s)
    if step in ("submit_case","submit_stamp"):
        if step=="submit_case":
            final_form=s.get("final_form")
            if not isinstance(final_form,dict) or final_form.get("fingerprint")!=s["fingerprint"]:
                raise ValueError("先核对当前正式立案表单的全部必填项和真实人工声明")
        if s["route"].get("status")!="confirmed":
            raise ValueError("先核对当前审批链并确认")
        if not text(s["ids"].get("project" if step=="submit_case" else "document")):
            raise ValueError("缺少已核对的项目/文档编号")
        if step=="submit_stamp" and not text(s["ids"].get("document_version")):
            raise ValueError("缺少已核对的文档版本")
    s["in_flight"]=step
    event(s,"action_start_checkpoint",step=step)


def record(s,step,source,record_id,status,related_id,evidence,version="",fingerprint="",run_id=""):
    ensure_identity(s,fingerprint,run_id)
    if source not in SOURCES or not text(record_id) or not text(evidence):
        raise ValueError("必须记录正式来源、真实编号与回执/核对依据")
    if step=="verify":
        submit_step = "submit_case" if s["request"]["kind"]=="case_filing" else "submit_stamp"
        workflow_key = "workflow" if s["request"]["kind"]=="case_filing" else "document"
        if s["in_flight"] or submit_step not in s["completed"] or not text(s["ids"].get(workflow_key)) or status not in STATUS:
            raise ValueError("仅能在提交已记录后独立回查，状态须明确")
        if record_id!=s["ids"].get(workflow_key):
            raise ValueError("回查流程编号与提交回执不一致")
        expected=s["ids"].get("project" if s["request"]["kind"]=="case_filing" else "document")
        if related_id!=expected:
            raise ValueError("回查项目/文档编号与申请不一致")
        if s["request"]["kind"]=="stamp_request" and version!=s["ids"].get("document_version"):
            raise ValueError("回查文档版本与申请不一致")
        if status in ("returned","rejected","withdrawn"):
            s["status"]="revision_available"
        elif status in ("pending","other_confirmed"):
            s["status"]="monitoring"
        else:
            s["status"]="verified"
        s["workflow_status"]=status
    else:
        if s["status"]!="authorized" or s["in_flight"]!=step or next_step(s)!=step:
            raise ValueError("没有该步骤的待核实操作，不可伪造、重复或跳步登记")
        if step=="submit_case":
            final_form=s.get("final_form")
            if not isinstance(final_form,dict) or final_form.get("fingerprint")!=s["fingerprint"]:
                raise ValueError("补录提交回执前，须保留同一申请的最终表单核验")
            if s["route"].get("status")!="confirmed":
                raise ValueError("补录提交回执前，须保留同一申请的审批链核验")
        if step=="save_case" and status=="saved":
            if related_id != record_id:
                raise ValueError("save_case 的 related_id 必须与项目 record_id 完全一致")
            s["ids"]["project"]=record_id
        elif step=="upload_document" and status=="uploaded":
            if related_id!=s["request"]["source"]["id"] or not text(version):
                raise ValueError("上传文件须核对所属来源及实际文件版本")
            s["ids"]["document"]=record_id
            s["ids"]["document_version"]=version
        elif step in ("submit_case","submit_stamp") and status in STATUS:
            expected=s["ids"].get("project" if step=="submit_case" else "document")
            if related_id!=expected:
                raise ValueError("回执关联对象与准备单不一致")
            if step=="submit_stamp" and version!=s["ids"].get("document_version"):
                raise ValueError("回执文档版本与申请不一致")
            s["ids"]["workflow"]=record_id
            s["workflow_status"]=status
        else:
            raise ValueError("回执状态不适用于该步骤")
        s["in_flight"]=None
    if step not in s["completed"]:
        s["completed"].append(step)
    event(s,"observed_receipt",step=step,source=source,record_id=record_id,status=status,related_id=related_id,evidence=evidence,version=version,fingerprint=fingerprint,run_id=run_id)


def reconcile_absent(s,source,evidence,fingerprint):
    if not s["in_flight"] or source not in SOURCES or not text(evidence) or fingerprint!=s["fingerprint"]:
        raise ValueError("仅凭正式渠道的明确未执行证明及用户重新确认才可解除未决")
    ensure_unchanged(s)
    event(s,"absence_checked_retry_user_authorized",step=s["in_flight"],source=source,evidence=evidence)
    s["in_flight"]=None
    # A retry must re-check the current final form rather than reuse stale observations.
    if next_step(s)=="submit_case":
        s["final_form"]=None


def display(s):
    return {"status":s["status"],"fingerprint":s["fingerprint"],"run_id":s.get("run_id"),"revision_of":s.get("revision_of"),
            "issues":s["issues"],"next_step":next_step(s),
            "in_flight":s["in_flight"],"workflow_status":s.get("workflow_status"),
            "final_form_checked":bool(s.get("final_form")),"network_access":False,
            "notice":"本地记录不证明线上状态；须依据真实界面/获授权 API 回执核对。未决操作不可重复。"}


def main():
    p=argparse.ArgumentParser(description=__doc__)
    sub=p.add_subparsers(dest="cmd",required=True)
    prepare=sub.add_parser("prepare"); prepare.add_argument("input"); prepare.add_argument("run_dir"); prepare.add_argument("--revision-of")
    for name in ("status","approve","confirm-route","confirm-final-form","begin","record","reconcile-absent"):
        a=sub.add_parser(name); a.add_argument("run_dir")
        if name in ("approve","confirm-route","confirm-final-form","begin","record","reconcile-absent"): a.add_argument("--fingerprint",required=True)
        if name in ("begin","record"): a.add_argument("--run-id",required=True)
        if name=="confirm-route":
            a.add_argument("--summary",required=True)
            a.add_argument("--approver-name",default="")
            a.add_argument("--approver-role",default="")
            a.add_argument("--approver-emp-id",default="")
        if name in ("confirm-route","confirm-final-form","record","reconcile-absent"): a.add_argument("--source",required=True,choices=SOURCES)
        if name in ("begin","record"): a.add_argument("--step",required=True,choices=("save_case","upload_document","submit_case","submit_stamp","verify"))
        if name=="record":
            a.add_argument("--id",required=True); a.add_argument("--status",required=True); a.add_argument("--related-id",default=""); a.add_argument("--version",default="")
        if name in ("confirm-final-form","record","reconcile-absent"): a.add_argument("--evidence",required=True)
    a=p.parse_args()
    # Restrict private local files. Do not store real drafts inside skill or source control.
    os.umask(0o077)
    folder=Path(a.run_dir).expanduser()
    try:
        if a.cmd=="prepare":
            folder.mkdir(parents=True,exist_ok=True)
        import fcntl
        with open(folder/".lock","a",encoding="utf-8") as lock:
            fcntl.flock(lock,fcntl.LOCK_EX)
            state_path=folder/"state.json"
            if a.cmd=="prepare":
                if state_path.exists() and load(state_path)["status"] not in ("draft","ready"):
                    raise ValueError("已确认/执行的申请不可覆盖；先核查状态")
                revision_of = None
                if a.revision_of:
                    previous = load(Path(a.revision_of).expanduser()/"state.json")
                    if (previous.get("request",{}).get("kind") != "case_filing"
                            or previous.get("workflow_status") not in ("returned","rejected","withdrawn")):
                        raise ValueError("只有已退回、已拒绝或已撤回的申请可以新建关联修订")
                    revision_of = {"run_id":previous.get("run_id"),"project_id":previous.get("ids",{}).get("project"),
                                   "workflow_id":previous.get("ids",{}).get("workflow"),"workflow_status":previous.get("workflow_status")}
                    if not text(revision_of["run_id"]):
                        raise ValueError("旧台账缺少 runId，不能建立可验证的关联修订")
                s=make_state(load(a.input),revision_of)
                atomic_write(folder/"preview.json",{"request":s["request"],"document_identity":s["artifact"],"fingerprint":s["fingerprint"],"issues":s["issues"]})
            else:
                s=load(state_path)
                if a.cmd=="approve": approve(s,a.fingerprint)
                elif a.cmd=="confirm-route": confirm_route(s,a.summary,a.source,a.fingerprint,a.approver_name,a.approver_role,a.approver_emp_id)
                elif a.cmd=="confirm-final-form": confirm_final_form(s,a.source,a.evidence,a.fingerprint)
                elif a.cmd=="begin": begin(s,a.step,a.fingerprint,a.run_id)
                elif a.cmd=="record": record(s,a.step,a.source,a.id,a.status,a.related_id,a.evidence,a.version,a.fingerprint,a.run_id)
                elif a.cmd=="reconcile-absent": reconcile_absent(s,a.source,a.evidence,a.fingerprint)
            if a.cmd!="status": atomic_write(state_path,s)
            print(json.dumps(display(s),ensure_ascii=False,indent=2))
        return 0
    except (OSError,ValueError,TypeError,KeyError) as exc:
        print(json.dumps({"error":str(exc),"network_access":False},ensure_ascii=False))
        return 2


if __name__=="__main__":
    raise SystemExit(main())
