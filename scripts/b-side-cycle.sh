#!/usr/bin/env bash
# C-01 由本地 Orca 协调会话发起。每个模块独立只读，收到报告并更新计划后才派修复。
set -eu
umask 077
usage() { echo '用法  bash scripts/b-side-cycle.sh [--dry-run] <本地基线提交|--all> [4 5 6 7]' >&2; exit 2; }
preview=0
if [[ ${1:-} == --dry-run ]]; then preview=1; shift; fi
[[ $# -gt 0 ]] || usage
root=$(git rev-parse --show-toplevel)
cd "$root"
[[ -f 系统性修改计划.md ]] || { echo '当前工作树缺少系统性修改计划.md' >&2; exit 1; }
head=$(git rev-parse HEAD)
base=$1
shift
if [[ $base != --all ]]; then
  base=$(git rev-parse --verify --end-of-options "$base^{commit}")
  git merge-base --is-ancestor "$base" "$head" || { echo '基线须为 HEAD 或其祖先' >&2; exit 2; }
fi

if [[ $# == 0 ]]; then set -- 4 5 6 7; fi
modules=()
for n in "$@"; do
  case "$n" in 4|5|6|7) ;; *) usage ;; esac
  [[ " ${modules[*]-} " == *" $n "* ]] || modules+=("$n")
done
if [[ $base != --all ]]; then
  if git diff --quiet "$base" "$head" -- apps packages/shared/src skills design/llm-collaboration; then
    echo '基线至今无相关代码差异。已有新反例可用 --all 加模块号。'
    exit 0
  else
    [[ $? == 1 ]] || exit 1
  fi
  scope="只复核 $base..$head 涉及本模块的变化及其直接调用链，无本模块差异即结束。"
else
  scope="对 $head 本模块按计划边界逐路径排查，复用已有有效证据。"
  if [[ -n ${B_SIDE_FOCUS:-} ]]; then scope="仅复验 $head 的以下新反例或失败链路及其对照。$B_SIDE_FOCUS"; fi
fi
echo "$scope"
printf 'M%s  Codex gpt-6.3-astra persistent\n' "${modules[@]}"
[[ $preview == 0 ]] || exit 0
[[ -z $(git status --porcelain) ]] || { echo '请在干净的本地审查工作树中派发' >&2; exit 1; }
cli=${ORCA_CLI_COMMAND:-orca}
command -v "$cli" >/dev/null || { echo '请从本地 Orca 协调会话启动' >&2; exit 1; }
dir=$(mktemp -d "${TMPDIR:-/tmp}/b-side-cycle.XXXXXXXX")
echo "本轮任务及回执目录 $dir"
for n in "${modules[@]}"; do
  out="$dir/m$n"
  mkdir "$out"
  printf '%s\n' "B 侧 M$n 独立复核，只读，不再分派。$scope" \
    "核对本地 HEAD 为 ${head}，遵守 AGENTS.md 及系统性修改计划.md 的分工、取舍和排除边界。只负责 M${n}。" \
    '先按需求和规格推导预期与反例，再核对架构、流程、代码及正常路径。只报告有新证据的问题或尚未闭合的已选项。' \
    '不查改历史暂缓的验收验证、金助理、真实材料、外部服务、模板文案与未决规则。禁止运行历史验收脚本。' \
    '只做应用正确性复核。用隔离合成输入，不改仓库和构建目录，不操作日常服务，不推送。临时文件只写本轮分配的目录。' \
    "将命令、证据、定位、根因、影响和最小方案写入 $out/findings.md，完成后通过 worker_done 回报路径。不得在共用审查树实施修改。" >"$out/task.md"
  "$cli" orchestration worker-start --environment local --worktree "path:$root" --keep-open \
    --task-title "B 侧 M$n 复核 ${head:0:8}" --spec-file "$out/task.md" \
    --agent codex --model gpt-6.3-astra --effort persistent --json \
    >"$out/receipt.json" 2>"$out/start.err" &
  pids[$n]=$!
  echo "M$n 派发 PID $!"
done
rc=0
for n in "${modules[@]}"; do
  wait "${pids[$n]}" || rc=1
  cat "$dir/m$n/receipt.json" "$dir/m$n/start.err"
done
echo '以上仅为派发结果。协调会话按回执跟踪完成状态、取舍、修复和复验。'
exit "$rc"
