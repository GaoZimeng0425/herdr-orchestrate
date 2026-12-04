#!/bin/sh
# 安装 herdr-orchestrate：把编排 skill、角色用到的 skill 和 orch 命令链接到全局位置。
# 可以重复运行。已存在且指向别处的目标不覆盖，只报告冲突。
#
#   ./install.sh            安装
#   ./install.sh --dry-run  只打印会做什么
set -eu

REPO=$(cd "$(dirname "$0")" && pwd -P)
AGENTS="$HOME/.agents/skills"
CLAUDE="$HOME/.claude/skills"
BIN="$HOME/.local/bin"
DRY=0
[ "${1:-}" = "--dry-run" ] && DRY=1
CONFLICTS=0

act() {
  if [ "$DRY" = 1 ]; then echo "  [dry-run] $*"; else "$@"; fi
}

# link <目标> <链接位置>：已经指向目标就跳过；位置被别的东西占着就报冲突、不覆盖
link() {
  target=$1
  at=$2
  if [ -L "$at" ]; then
    current=$(readlink "$at")
    if [ "$current" = "$target" ]; then echo "  ok        $at"; return; fi
    echo "  冲突      $at 已指向 $current（期望 $target），未改动"
    CONFLICTS=$((CONFLICTS + 1))
    return
  fi
  if [ -e "$at" ]; then
    echo "  冲突      $at 已存在且不是软链，未改动"
    CONFLICTS=$((CONFLICTS + 1))
    return
  fi
  act ln -s "$target" "$at"
  if [ "$DRY" = 1 ]; then echo "  将链接    $at -> $target"; else echo "  链接      $at -> $target"; fi
}

echo "== 依赖"
for cmd in git bun hc herdr-app; do
  if command -v "$cmd" >/dev/null 2>&1; then echo "  ok        $cmd"; else echo "  缺少      $cmd（orch 需要它）"; fi
done

echo "== submodule"
act git -C "$REPO" submodule update --init --recursive

act mkdir -p "$AGENTS" "$CLAUDE" "$BIN"

echo "== skill"
link "$REPO" "$AGENTS/orchestrate"
link "../../.agents/skills/orchestrate" "$CLAUDE/orchestrate"
for dir in "$REPO"/skills/*/; do
  name=$(basename "$dir")
  [ -f "$dir/SKILL.md" ] || { echo "  跳过      skills/$name（没有 SKILL.md，submodule 没拉下来？）"; continue; }
  link "$REPO/skills/$name" "$AGENTS/$name"
  link "../../.agents/skills/$name" "$CLAUDE/$name"
done

echo "== 命令"
link "$AGENTS/orchestrate/bin/orch" "$BIN/orch"
case ":$PATH:" in
  *":$BIN:"*) ;;
  *) echo "  注意      $BIN 不在 PATH 里，orch 命令找不到" ;;
esac

if [ "$DRY" = 0 ] && command -v bun >/dev/null 2>&1; then
  echo "== 校验配置"
  if (cd "$REPO" && "$BIN/orch" config >/dev/null); then
    echo "  ok        orch config：所有角色的 skill 都找得到"
  else
    echo "  失败      orch config 报错（见上一行）"
    CONFLICTS=$((CONFLICTS + 1))
  fi
fi

if [ "$CONFLICTS" -gt 0 ]; then
  echo "有 $CONFLICTS 处问题没有处理，见上面的「冲突」「失败」行。"
  exit 1
fi
echo "完成。"
