# Agent loop backlog

Shared work queue for /fox-loop. Agents and skills add rows; you can edit it by hand.

- type: bug | security | test-gap | ux | feature | chore
- priority: P0 data loss or security · P1 feature broken · P2 normal · P3 cosmetic
- status: todo | doing | done | blocked | needs-approval
- Feature ideas arrive as `needs-approval`. Change them to `todo` to let the loop build them.
- `blocked` rows keep their patch in .claude/agent-runs/loop/<id>.patch.

| id | type | priority | status | title | source | attempts | notes |
|---|---|---|---|---|---|---|---|
