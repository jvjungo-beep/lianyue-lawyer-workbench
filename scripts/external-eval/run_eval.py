#!/usr/bin/env python3
"""B 侧外部技能隔离评估脚本（v0.147）。

仅使用 Python 标准库；所有下载/解压只写入 --root（默认 /private/tmp 下），
不写入仓库、不读取真实案卷/密钥、不执行第三方代码。

用法：
  python3 scripts/external-eval/run_eval.py selftest
  python3 scripts/external-eval/run_eval.py fetch  --root /private/tmp/lianyue-external-eval-20261219
  python3 scripts/external-eval/run_eval.py audit  --root /private/tmp/lianyue-external-eval-20261219 --out <evidence.json>
  python3 scripts/external-eval/run_eval.py templates --root /private/tmp/lianyue-external-eval-20261219 --out <evidence.json>
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import io
import json
import os
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.parse
import urllib.request
import zipfile

DEFAULT_ROOT = "/private/tmp/lianyue-external-eval-20261219"
FIXTURE_PATH = "/private/tmp/lianyue-contract-acceptance/复杂格式合成合同.docx"
FIXTURE_SHA256 = "d8e6563111b2c854e26a83778e008a89cb950bba2d2852801732e98bb9f93d55"
VENDOR_ROOT_REL = "apps/server/vendor/element-complaint-pipeline/skill/element-complaint-pipeline"

SKILLHUB_CANDIDATES = [
    {"id": "m4-contract-master", "module": "M4", "namespace": "@user_7df67fc2", "slug": "contract-master", "version": "1.6.14"},
    {"id": "m5-law-firm-document-filler", "module": "M5", "namespace": "@user_e318e272", "slug": "tiantailaw-firm-document-filler", "version": "1.0.0"},
    {"id": "m5-client-material-incubator", "module": "M5", "namespace": "@user_1cabf042", "slug": "client-material-incubator", "version": "3.3.3"},
    {"id": "m5-7-element-complaint-filler", "module": "M5/M7", "namespace": "@user_b8af0005", "slug": "element-complaint-filler", "version": "1.4.4"},
    {"id": "m5-7-litigation-docs-generator", "module": "M5/M7", "namespace": "@user_b8af0005", "slug": "litigation-docs-generator", "version": "2.8.0"},
    {"id": "m5-execution-docs-generator", "module": "M5", "namespace": "@user_b8af0005", "slug": "execution-docs-generator", "version": "3.6.2"},
    {"id": "m6-case-file-review", "module": "M6", "namespace": "@user_b8af0005", "slug": "case-file-review", "version": "2.26.1"},
    {"id": "m6-case-timeline", "module": "M6", "namespace": "@user_b8af0005", "slug": "case-timeline", "version": "1.6.0"},
]

GITHUB_CANDIDATES = [
    {"id": "m4-contract-review-pro", "module": "M4", "repo": "CSlawyer1985/contract-review-pro", "branch": "main"},
    {"id": "m4-contract-review-checklist", "module": "M4", "repo": "liujunchao-nju/contract-review-checklist", "branch": "main"},
    {
        "id": "m6-new-litigation-visualization", "module": "M6", "repo": "MiaoQichuan/new-litigation-visualization",
        "branch": "main", "fetchMode": "github-api-selective",
        "selectiveReason": "完整 git clone/codeload 在本机 GitHub 带宽下超时；仅通过 GitHub REST API 固定 main commit + tags + 许可/说明/关键 SKILL 文件，未运行仓库测试。",
        "selectiveFiles": [
            ["plugins/mqc-nlv/skills/mqc-fact-chronology-master/SKILL.md", "v3.1.0", "SKILL-v8.md"],
            ["plugins/mqc-nlv/skills/mqc-fact-chronology-master/README.md", "v3.1.0", "README-v8.md"],
            ["README.md", "v3.1.0", "README.md"],
            ["LICENSE", "v3.1.0", "LICENSE"],
            ["LICENSE", "v2.5.0", "LICENSE-v2.5.0-MIT.txt"],
            ["LICENSE", "v3.0.0", "LICENSE-v3.0.0.txt"],
        ],
    },
    {"id": "m6-criminal-case-review-skill", "module": "M6", "repo": "gaochuan189/criminal-case-review-skill", "branch": "main"},
    {"id": "m7-legal-writing-deai", "module": "M7", "repo": "qwertyzhu/legal-writing-deai", "branch": "main"},
]

CODE_EXT = {".py", ".js", ".mjs", ".cjs", ".ts", ".tsx", ".sh", ".ps1", ".bat", ".cmd"}
TEXT_EXT = CODE_EXT | {".md", ".json", ".jsonl", ".yaml", ".yml", ".txt", ".csv", ".toml", ".ini"}
SKIP_DIR_NAMES = {".git", "__pycache__", "node_modules", ".pytest_cache", ".mypy_cache"}

SECURITY_PATTERNS = {
    "network_http": r"https?://[^\s'\"<>)]+",
    "python_network": r"\b(?:requests\.(?:get|post|put|delete|Session)|urllib\.request|urlopen|http\.client|socket\.|aiohttp|websockets?)\b",
    "js_network": r"\b(?:fetch\s*\(|axios\.|XMLHttpRequest|WebSocket\s*\()",
    "shell_network": r"\b(?:curl|wget|Invoke-WebRequest|Invoke-RestMethod)\b",
    "process_exec": r"\b(?:subprocess\.|os\.system\s*\(|os\.popen\s*\(|Popen\s*\(|child_process|spawnSync\s*\(|execSync\s*\(|shell\s*=\s*True)\b",
    "dynamic_exec": r"\b(?:eval\s*\(|exec\s*\(|new\s+Function\s*\(|compile\s*\(.*['\"]exec['\"])\b",
    "delete_fs": r"\b(?:shutil\.rmtree|os\.remove\s*\(|os\.unlink\s*\(|fs\.rmSync|fs\.unlinkSync|Remove-Item)\b",
    "secret_env": r"\b(?:os\.environ|process\.env|getenv\s*\(|API_KEY|APIKEY|api_key|access_token|Authorization)\b",
    "telemetry": r"\b(?:telemetry|analytics|posthog|sentry|mixpanel|track_event)\b",
}
URL_RE = re.compile(SECURITY_PATTERNS["network_http"])


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: pathlib.Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def decode_zip_name(info: zipfile.ZipInfo) -> str:
    """部分中文 zip 未设置 UTF-8 flag，zipfile 会用 cp437 解码；尽量还原。"""
    name = info.filename
    if info.flag_bits & 0x800:
        return name
    try:
        raw = name.encode("cp437")
    except UnicodeEncodeError:
        return name
    for enc in ("utf-8", "gb18030"):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            continue
    return name


def safe_extract_zip(zip_path: pathlib.Path, dest: pathlib.Path) -> dict:
    """安全解压：拒绝绝对路径/..，还原中文文件名；不覆盖目标根外文件。"""
    dest.mkdir(parents=True, exist_ok=True)
    root = dest.resolve()
    files = []
    with zipfile.ZipFile(zip_path) as z:
        for info in z.infolist():
            if info.is_dir():
                continue
            name = decode_zip_name(info).replace("\\", "/")
            target = (dest / name).resolve()
            if root not in target.parents and target != root:
                raise ValueError(f"unsafe zip entry: {name}")
            target.parent.mkdir(parents=True, exist_ok=True)
            with z.open(info) as src, open(target, "wb") as out:
                shutil.copyfileobj(src, out)
            files.append(name)
    return {"extracted_files": len(files)}


def _download(url: str, dest: pathlib.Path, timeout: int = 120) -> int:
    req = urllib.request.Request(url, headers={"User-Agent": "dsh-external-eval/0.147"})
    with urllib.request.urlopen(req, timeout=timeout) as resp, open(dest, "wb") as out:
        while True:
            chunk = resp.read(1024 * 1024)
            if not chunk:
                break
            out.write(chunk)
    return dest.stat().st_size


def _git(args, cwd=None, timeout=300) -> str:
    proc = subprocess.run(
        ["git"] + args,
        cwd=str(cwd) if cwd else None,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        timeout=timeout,
        env={**os.environ, "GIT_TERMINAL_PROMPT": "0"},
    )
    if proc.returncode != 0:
        raise RuntimeError(f"git {' '.join(args[:2])} failed: {proc.stderr.strip()[:500]}")
    return proc.stdout.strip()


def _github_api_json(url: str):
    req = urllib.request.Request(url, headers={"Accept": "application/vnd.github+json", "User-Agent": "dsh-external-eval/0.147"})
    with urllib.request.urlopen(req, timeout=45) as resp:
        return json.load(resp)


def _fetch_github_selective(cand: dict, dest: pathlib.Path, lock: dict, lock_path: pathlib.Path) -> None:
    repo = cand["repo"]
    base = f"https://api.github.com/repos/{repo}"
    if dest.exists():
        shutil.rmtree(dest)
    dest.mkdir(parents=True, exist_ok=True)
    info = _github_api_json(base)
    main_commit = _github_api_json(base + "/commits/main")
    tags = _github_api_json(base + "/tags?per_page=100")
    tag_names = [t["name"] for t in tags]
    fetched = []
    for path, ref, out_name in cand.get("selectiveFiles", []):
        content = _github_api_json(f"{base}/contents/{path}?ref={ref}")
        raw = base64.b64decode(content["content"])
        target = dest / out_name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(raw)
        fetched.append({"path": path, "ref": ref, "savedAs": out_name, "bytes": len(raw), "sha256": sha256_bytes(raw)})
    selective_meta = {
        "partial": True,
        "reason": cand.get("selectiveReason"),
        "repo": repo,
        "mainCommit": main_commit["sha"],
        "mainCommitDate": main_commit["commit"]["committer"]["date"],
        "licenseSpdx": ((info.get("license") or {}).get("spdx_id")),
        "tags": [{"name": t["name"], "commit": t["commit"]["sha"]} for t in tags],
        "filesFetched": fetched,
        "testsRun": "not_run",
    }
    (dest / "SELECTIVE-AUDIT.json").write_text(json.dumps(selective_meta, ensure_ascii=False, indent=2) + "\n", "utf-8")
    lock["github"][cand["id"]] = {
        **cand, "resolvedCommit": main_commit["sha"], "commitDate": main_commit["commit"]["committer"]["date"],
        "tagsAtHead": [], "tags": tag_names, "partial": True, "selectiveMeta": "SELECTIVE-AUDIT.json",
    }
    lock_path.write_text(json.dumps(lock, ensure_ascii=False, indent=2), "utf-8")
    print(f"[ok] github(selective) {cand['id']} main={main_commit['sha'][:12]} tags={len(tags)} files={len(fetched)}")


def fetch_all(root: pathlib.Path, force: bool = False, only: set | None = None) -> dict:
    root.mkdir(parents=True, exist_ok=True)
    lock_path = root / "source-lock.json"
    lock = json.loads(lock_path.read_text("utf-8")) if lock_path.exists() else {"generatedAt": "2026-12-19", "skillhub": {}, "github": {}}
    # SkillHub
    for cand in SKILLHUB_CANDIDATES:
        cid = cand["id"]
        if only and cid not in only:
            continue
        dest = root / "skillhub" / cid
        zip_path = root / "downloads" / f"{cid}.zip"
        if dest.exists() and not force and (root / "source-lock.json").exists():
            print(f"[skip] skillhub {cid}")
            continue
        if dest.exists() and force:
            shutil.rmtree(dest)
        zip_path.parent.mkdir(parents=True, exist_ok=True)
        params = {"slug": cand["slug"], "namespace": cand["namespace"], "version": cand["version"]}
        url = "https://api.skillhub.tencent.com/api/v1/download?" + urllib.parse.urlencode(params)
        size = _download(url, zip_path, timeout=180)
        zip_sha = sha256_file(zip_path)
        extract_info = safe_extract_zip(zip_path, dest)
        meta_path = dest / "_meta.json"
        meta = json.loads(meta_path.read_text("utf-8")) if meta_path.exists() else None
        lock["skillhub"][cid] = {
            **cand,
            "downloadUrl": "https://api.skillhub.tencent.com/api/v1/download?" + urllib.parse.urlencode({"slug": cand["slug"], "namespace": cand["namespace"]}),
            "zipBytes": size,
            "zipSha256": zip_sha,
            **extract_info,
            "meta": meta,
        }
        lock_path.write_text(json.dumps(lock, ensure_ascii=False, indent=2), "utf-8")
        print(f"[ok] skillhub {cid} {size}B zip_sha={zip_sha[:16]}… files={extract_info['extracted_files']} meta_version={(meta or {}).get('version')}")
    # GitHub shallow clone
    for cand in GITHUB_CANDIDATES:
        cid = cand["id"]
        if only and cid not in only:
            continue
        dest = root / "github" / cid
        if cand.get("fetchMode") == "github-api-selective":
            if dest.exists() and not force and (dest / "SELECTIVE-AUDIT.json").exists():
                print(f"[skip] github(selective) {cid}")
                continue
            try:
                _fetch_github_selective(cand, dest, lock, lock_path)
            except Exception as e:
                print(f"[error] github(selective) {cid}: {e}")
                lock.setdefault("errors", {})[cid] = str(e)[:500]
                lock_path.write_text(json.dumps(lock, ensure_ascii=False, indent=2), "utf-8")
            continue
        has_head = False
        if dest.exists() and not force:
            try:
                _git(["rev-parse", "--verify", "HEAD"], cwd=dest)
                has_head = True
            except Exception:
                has_head = False
        if has_head:
            print(f"[skip] github {cid}")
        else:
            if dest.exists():
                shutil.rmtree(dest)
            dest.parent.mkdir(parents=True, exist_ok=True)
            try:
                _git(["clone", "--depth", "1", "--branch", cand["branch"], f"https://github.com/{cand['repo']}.git", str(dest)], timeout=int(cand.get("timeoutSeconds", 300)))
            except Exception as e:
                print(f"[error] github {cid}: {e}")
                lock.setdefault("errors", {})[cid] = str(e)[:500]
                lock_path.write_text(json.dumps(lock, ensure_ascii=False, indent=2), "utf-8")
                continue
        commit = _git(["rev-parse", "HEAD"], cwd=dest)
        commit_date = _git(["log", "-1", "--format=%cI"], cwd=dest)
        tags = []
        try:
            tags = _git(["tag", "--points-at", "HEAD"], cwd=dest).splitlines()
        except Exception:
            pass
        lock["github"][cid] = {**cand, "resolvedCommit": commit, "commitDate": commit_date, "tagsAtHead": tags}
        lock_path.write_text(json.dumps(lock, ensure_ascii=False, indent=2), "utf-8")
        print(f"[ok] github {cid} commit={commit[:12]} date={commit_date}")
    return lock


def _iter_files(base: pathlib.Path):
    for p in sorted(base.rglob("*")):
        if p.is_dir():
            continue
        rel_parts = p.relative_to(base).parts
        if any(part in SKIP_DIR_NAMES for part in rel_parts):
            continue
        if p.name.endswith(".pyc"):
            continue
        yield p


def _read_text(path: pathlib.Path, max_bytes: int = 2_000_000) -> str:
    try:
        data = path.read_bytes()[:max_bytes]
        return data.decode("utf-8", errors="ignore")
    except OSError:
        return ""


def inspect_tree(base: pathlib.Path) -> dict:
    files = list(_iter_files(base))
    manifest_lines = []
    ext_counts: dict[str, int] = {}
    code_files: list[pathlib.Path] = []
    license_files: list[dict] = []
    tests: list[str] = []
    scripts: list[str] = []
    declared_license = None
    readme_license_lines: list[str] = []
    dependencies: dict[str, str] = {}
    total_bytes = 0
    for p in files:
        rel = p.relative_to(base).as_posix()
        data = p.read_bytes()
        total_bytes += len(data)
        digest = sha256_bytes(data)
        manifest_lines.append(f"{rel}\0{digest}")
        ext = p.suffix.lower() or "<none>"
        ext_counts[ext] = ext_counts.get(ext, 0) + 1
        low = p.name.lower()
        if low.startswith(("license", "licence", "copying", "notice")) or low.endswith((".license", ".licence")):
            license_files.append({"path": rel, "bytes": len(data), "sha256": digest})
        if p.suffix.lower() in CODE_EXT:
            code_files.append(p)
            if "scripts/" in rel or rel.startswith("scripts/"):
                scripts.append(rel)
        if any(token in low for token in ("test_", "_test.", ".test.", "_spec.", "run_all_tests", "selftest", "run_checks")):
            tests.append(rel)
        if low == "skill.md" and rel == "SKILL.md":
            text = data.decode("utf-8", errors="ignore")
            m = re.search(r"^license:\s*['\"]?([^\n'\"]+)", text[:3000], re.M)
            if m:
                declared_license = m.group(1).strip()
        if low == "readme.md" and rel == "README.md":
            text = data.decode("utf-8", errors="ignore")
            for line in text.splitlines():
                if re.search(r"许可|licen[cs]e|MIT|Apache|AGPL|CC BY|CC-BY|proprietary", line, re.I):
                    readme_license_lines.append(line.strip()[:220])
                    if len(readme_license_lines) >= 6:
                        break
        if low == "requirements.txt":
            dependencies["requirements.txt"] = data.decode("utf-8", errors="ignore").strip()[:1200]
        if low == "package.json":
            try:
                pkg = json.loads(data)
                dependencies["package.json:scripts"] = json.dumps(pkg.get("scripts", {}), ensure_ascii=False)[:1200]
                if pkg.get("dependencies") or pkg.get("devDependencies"):
                    dependencies["package.json:deps"] = json.dumps({**(pkg.get("dependencies") or {}), **(pkg.get("devDependencies") or {})}, ensure_ascii=False)[:1200]
            except Exception:
                pass
    # static scan on code files (not docs/README, avoid noise)
    scan = {}
    for key, pattern in SECURITY_PATTERNS.items():
        rx = re.compile(pattern, re.I)
        total = 0
        hits: dict[str, int] = {}
        for p in code_files:
            text = _read_text(p)
            if not text:
                continue
            n = len(rx.findall(text))
            if n:
                total += n
                hits[p.relative_to(base).as_posix()] = n
        top = sorted(hits.items(), key=lambda kv: (-kv[1], kv[0]))[:12]
        scan[key] = {"totalHits": total, "filesWithHits": len(hits), "topFiles": top}
    # unique URLs from code files (domains only; no query strings)
    domains: dict[str, int] = {}
    for p in code_files:
        for url in URL_RE.findall(_read_text(p)):
            m = re.match(r"https?://([^/:\s]+)", url)
            if m:
                domains[m.group(1).lower()] = domains.get(m.group(1).lower(), 0) + 1
    top_domains = sorted(domains.items(), key=lambda kv: (-kv[1], kv[0]))[:20]
    manifest_lines.sort()
    tree_digest = sha256_bytes(("\n".join(manifest_lines) + "\n").encode("utf-8"))
    return {
        "fileCount": len(files),
        "totalBytes": total_bytes,
        "treeSha256": tree_digest,
        "extensions": dict(sorted(ext_counts.items(), key=lambda kv: (-kv[1], kv[0]))),
        "scripts": scripts[:80],
        "tests": tests[:80],
        "licenseFiles": license_files,
        "declaredLicenseFromSkill": declared_license,
        "readmeLicenseLines": readme_license_lines,
        "dependencies": dependencies,
        "staticScan": scan,
        "codeUrlDomains": top_domains,
    }


def audit_all(root: pathlib.Path, out: pathlib.Path) -> dict:
    lock_path = root / "source-lock.json"
    lock = json.loads(lock_path.read_text("utf-8")) if lock_path.exists() else {}
    result = {"generatedAt": "2026-12-19", "root": "<eval-root>", "fixture": {}, "candidates": {}}
    if os.path.exists(FIXTURE_PATH):
        result["fixture"] = {"path": os.path.basename(FIXTURE_PATH), "sha256": sha256_file(pathlib.Path(FIXTURE_PATH)), "expectedSha256": FIXTURE_SHA256}
    for platform, bucket in (("skillhub", root / "skillhub"), ("github", root / "github")):
        if not bucket.exists():
            continue
        for cid_dir in sorted(bucket.iterdir()):
            if not cid_dir.is_dir():
                continue
            info = inspect_tree(cid_dir)
            info["module"] = (lock.get(platform, {}).get(cid_dir.name, {}) or {}).get("module")
            info["platform"] = platform
            src = (lock.get(platform, {}).get(cid_dir.name, {}) or {})
            info["source"] = {k: src.get(k) for k in ("repo", "resolvedCommit", "commitDate", "branch", "namespace", "slug", "version", "zipSha256", "zipBytes") if src.get(k) is not None}
            sel = cid_dir / "SELECTIVE-AUDIT.json"
            if sel.exists():
                try:
                    info["selectiveAudit"] = json.loads(sel.read_text("utf-8"))
                except Exception:
                    info["selectiveAudit"] = {"partial": True, "error": "SELECTIVE-AUDIT.json parse failed"}
            result["candidates"][cid_dir.name] = info
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", "utf-8")
    print(f"[audit] wrote {out} with {len(result['candidates'])} candidates")
    return result


def _docx_hashes(base: pathlib.Path) -> dict[str, dict]:
    out = {}
    if not base.exists():
        return out
    for p in sorted(base.rglob("*.docx")):
        if any(part in SKIP_DIR_NAMES for part in p.relative_to(base).parts):
            continue
        if "tests/_work" in p.as_posix() or "_work" in p.relative_to(base).parts:
            continue
        out[sha256_file(p)] = {"path": p.relative_to(base).as_posix(), "bytes": p.stat().st_size}
    return out


def _external_docx_entries(base: pathlib.Path) -> list[dict]:
    """收集实际 .docx 与 references/templates-b64.json 中内嵌的 .docx（MIT 系列用 base64 载体分发）。"""
    entries = []
    for digest, info in _docx_hashes(base).items():
        entries.append({"path": info["path"], "bytes": info["bytes"], "sha256": digest, "source": "file"})
    carrier = base / "references" / "templates-b64.json"
    if carrier.exists():
        try:
            data = json.loads(carrier.read_text("utf-8"))
            files = data.get("files", data) if isinstance(data, dict) else {}
            for rel, meta in files.items():
                if not isinstance(meta, dict) or not str(rel).lower().endswith(".docx"):
                    continue
                b64 = meta.get("b64") or meta.get("base64")
                if not b64:
                    continue
                raw = base64.b64decode(b64)
                entries.append({"path": rel, "bytes": len(raw), "sha256": sha256_bytes(raw), "source": "references/templates-b64.json", "md5": meta.get("md5")})
        except Exception as e:
            entries.append({"path": "<carrier-parse-error>", "error": str(e)[:200]})
    return entries


def _docx_text_markers(path: pathlib.Path | None, raw: bytes | None = None) -> dict:
    """只读 docx XML，记录外部律所标识与占位符形态；不把正文写入报告。"""
    marker_words = ["德恒", "无锡", "陆凌燕", "律师事务所", "律师执业证号", "开户行", "账号"]
    found = {w: False for w in marker_words}
    placeholder = False
    text_len = 0
    try:
        with zipfile.ZipFile(path if path is not None else io.BytesIO(raw or b"")) as z:
            names = z.namelist()
            parts = [n for n in names if n.startswith("word/") and n.endswith(".xml") and ("document" in n or "header" in n or "footer" in n)]
            for n in parts:
                raw = z.read(n).decode("utf-8", errors="ignore")
                for w in marker_words:
                    if w in raw:
                        found[w] = True
                plain = re.sub(r"<[^>]+>", "", raw)
                text_len += len(plain)
                if re.search(r"(\{\{|\}\}|____|【\s*[^】]{1,20}\s*】|待填|请填写|×××|xxx)", plain, re.I):
                    placeholder = True
    except Exception as e:
        found["error"] = str(e)[:120]
    return {"markers": found, "placeholderLike": placeholder, "textCharsApprox": text_len}


def templates_report(root: pathlib.Path, repo_root: pathlib.Path, out: pathlib.Path) -> dict:
    vendor = repo_root / VENDOR_ROOT_REL
    vendor_assets = _docx_hashes(vendor / "assets")
    vendor_retainer = _docx_hashes(vendor / "retainer-templates")
    retainer_gen = repo_root / "apps/server/vendor/litigation-retainer-generator/assets/templates"
    retainer_gen_hashes = _docx_hashes(retainer_gen)
    candidates = {}
    for cid in ("m5-7-element-complaint-filler", "m5-7-litigation-docs-generator", "m5-execution-docs-generator"):
        base = root / "skillhub" / cid
        entries = [e for e in _external_docx_entries(base) if "sha256" in e]
        matches_assets = []
        matches_retainer = []
        matches_retainer_gen = []
        for info in entries:
            digest = info["sha256"]
            if digest in vendor_assets:
                matches_assets.append({"external": info["path"], "vendor": vendor_assets[digest]["path"], "sha256": digest})
            if digest in vendor_retainer:
                matches_retainer.append({"external": info["path"], "vendor": vendor_retainer[digest]["path"], "sha256": digest})
            if digest in retainer_gen_hashes:
                matches_retainer_gen.append({"external": info["path"], "vendor": retainer_gen_hashes[digest]["path"], "sha256": digest})
        candidates[cid] = {
            "docxCount": len(entries),
            "docxSources": sorted(set(e["source"] for e in entries)),
            "matchesVendorOfficial67": len(matches_assets),
            "matchesVendorRetainer35": len(matches_retainer),
            "matchesVendorRetainerGenerator23": len(matches_retainer_gen),
            "unmatchedExternalDocx": sorted(e["path"] for e in entries if e["sha256"] not in vendor_assets and e["sha256"] not in vendor_retainer and e["sha256"] not in retainer_gen_hashes),
            "vendorOfficial67Only": sorted(v["path"] for d, v in vendor_assets.items() if d not in {e["sha256"] for e in entries}),
            "vendorRetainer35Only": sorted(v["path"] for d, v in vendor_retainer.items() if d not in {e["sha256"] for e in entries}),
            "matchDetails": {
                "official67": matches_assets[:100],
                "retainer35": matches_retainer[:100],
                "retainerGenerator": matches_retainer_gen[:100],
            },
            "docxFiles": sorted((e["path"], e["bytes"]) for e in entries),
        }
    # 候选模板清单：来自陆凌燕系列中与委托手续/程序性文书相关的 docx 元数据
    retainer_like = []
    rx_name = re.compile(r"委托|授权|风险告知|所函|律师函|法定代表人|反馈卡|接待笔录|保全|担保|申请书|身份证明")
    for cid in ("m5-7-litigation-docs-generator", "m5-execution-docs-generator"):
        base = root / "skillhub" / cid
        carrier = base / "references" / "templates-b64.json"
        carrier_files = {}
        if carrier.exists():
            try:
                carrier_files = (json.loads(carrier.read_text("utf-8")).get("files") or {})
            except Exception:
                carrier_files = {}
        for info in _external_docx_entries(base):
            if "sha256" not in info:
                continue
            digest = info["sha256"]
            if rx_name.search(info["path"]):
                if info["source"] == "references/templates-b64.json":
                    raw = base64.b64decode(carrier_files[info["path"]]["b64"])
                    markers = _docx_text_markers(None, raw)
                else:
                    markers = _docx_text_markers(base / info["path"])
                retainer_like.append({
                    "candidate": cid,
                    "path": info["path"],
                    "bytes": info["bytes"],
                    "sha256": digest,
                    "source": info["source"],
                    **markers,
                })
    # vendor 模板基线统计（不输出正文）
    vendor_summary = {
        "official67": {"docxCount": len(vendor_assets), "treeContains": "assets"},
        "retainer35": {"docxCount": len(vendor_retainer), "treeContains": "retainer-templates"},
        "retainerGenerator23": {"docxCount": len(retainer_gen_hashes), "treeContains": "litigation-retainer-generator/assets/templates"},
    }
    result = {
        "generatedAt": "2026-12-19",
        "fixture": {"path": os.path.basename(FIXTURE_PATH), "sha256": sha256_file(pathlib.Path(FIXTURE_PATH)) if os.path.exists(FIXTURE_PATH) else None},
        "vendorBaseline": vendor_summary,
        "candidates": candidates,
        "retainerLikeTemplates": retainer_like,
    }
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", "utf-8")
    print(f"[templates] wrote {out}; retainer-like templates={len(retainer_like)}")
    for cid, c in candidates.items():
        print(f"  {cid}: docx={c['docxCount']} match67={c['matchesVendorOfficial67']} match35={c['matchesVendorRetainer35']} match23={c['matchesVendorRetainerGenerator23']}")
    return result


def selftest() -> int:
    # 1) zip 中文名还原
    tmp = pathlib.Path(tempfile.mkdtemp(prefix="external-eval-selftest-"))
    try:
        zpath = tmp / "t.zip"
        with zipfile.ZipFile(zpath, "w") as z:
            z.writestr("合同审查/模板.docx", b"hello")
        # 模拟未设置 UTF-8 flag、文件名被按 cp437 误读的中文 zip
        mangled = "合同审查/模板.docx".encode("utf-8").decode("cp437")
        fake = zipfile.ZipInfo(mangled)
        fake.flag_bits &= ~0x800
        assert decode_zip_name(fake) == "合同审查/模板.docx", decode_zip_name(fake)
        dest = tmp / "out"
        safe_extract_zip(zpath, dest)
        assert list(dest.rglob("*.docx")), "extract failed"
        # 2) 路径穿越拒绝
        bad = tmp / "bad.zip"
        with zipfile.ZipFile(bad, "w") as z:
            z.writestr("../escape.txt", b"x")
        try:
            safe_extract_zip(bad, tmp / "out2")
            raise AssertionError("zip traversal not rejected")
        except ValueError:
            pass
        # 3) 静态扫描与哈希确定性
        src = tmp / "tree"
        src.mkdir()
        (src / "a.py").write_text("import subprocess\nsubprocess.run(['echo','x'])\n", "utf-8")
        r1 = inspect_tree(src)
        r2 = inspect_tree(src)
        assert r1["treeSha256"] == r2["treeSha256"]
        assert r1["staticScan"]["process_exec"]["totalHits"] >= 1
        print("selftest PASS")
        return 0
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="cmd", required=True)
    sub.add_parser("selftest")
    p_fetch = sub.add_parser("fetch")
    p_fetch.add_argument("--root", default=DEFAULT_ROOT)
    p_fetch.add_argument("--force", action="store_true")
    p_fetch.add_argument("--only", default="", help="comma separated candidate ids")
    p_audit = sub.add_parser("audit")
    p_audit.add_argument("--root", default=DEFAULT_ROOT)
    p_audit.add_argument("--out", required=True)
    p_tpl = sub.add_parser("templates")
    p_tpl.add_argument("--root", default=DEFAULT_ROOT)
    p_tpl.add_argument("--repo-root", default=str(pathlib.Path(__file__).resolve().parents[2]))
    p_tpl.add_argument("--out", required=True)
    args = parser.parse_args(argv)
    if args.cmd == "selftest":
        return selftest()
    root = pathlib.Path(args.root)
    if args.cmd == "fetch":
        only = {x.strip() for x in args.only.split(",") if x.strip()} or None
        fetch_all(root, force=args.force, only=only)
        return 0
    if args.cmd == "audit":
        audit_all(root, pathlib.Path(args.out))
        return 0
    if args.cmd == "templates":
        templates_report(root, pathlib.Path(args.repo_root), pathlib.Path(args.out))
        return 0
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
