#!/usr/bin/env bash
# Installs the FoxSchema agent team into .claude/ (gitignored), then removes agent-kit/.
# Run from anywhere: bash agent-kit/install.sh
set -euo pipefail
cd "$(dirname "$0")/.."
KIT=agent-kit

mkdir -p .claude/agents .claude/skills .claude/agent-runs/reports \
  .claude/agent-runs/ux-sessions .claude/agent-runs/analysis

for f in "$KIT"/agents/*.md; do
  cp -f "$f" ".claude/agents/$(basename "$f")"
  echo "  + .claude/agents/$(basename "$f")"
done

for d in "$KIT"/skills/*/; do
  name="$(basename "$d")"
  mkdir -p ".claude/skills/$name"
  cp -f "$d"SKILL.md ".claude/skills/$name/SKILL.md"
  echo "  + .claude/skills/$name/SKILL.md"
done

mkdir -p .claude/agent-runs/loop
for f in backlog.md log.md; do
  if [ ! -e ".claude/agent-runs/loop/$f" ]; then
    cp "$KIT/loop-templates/$f" ".claude/agent-runs/loop/$f"
    echo "  + .claude/agent-runs/loop/$f"
  else
    echo "  = .claude/agent-runs/loop/$f (kept)"
  fi
done

cp -f "$KIT/AGENT-TEAM.md" .claude/AGENT-TEAM.md
echo "  + .claude/AGENT-TEAM.md"

rm -rf "$KIT"
echo "Done. Restart Claude Code in this repo; type / to see the commands, @agent- to see the agents."
