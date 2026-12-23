# Đội agent của FoxSchema

Thư mục `.claude/` nằm trong .gitignore, nên các file này chỉ có trên máy bạn
(không commit). Git worktree mới không có chúng — muốn dùng ở worktree thì chép
`.claude/agents` và `.claude/skills` sang, hoặc chuyển vào `~/.claude/`.

## Agent (.claude/agents/)
| Agent | Việc | Quyền |
|---|---|---|
| feature-builder | Làm tính năng theo feature module, chạy `npm run verify` | sửa code |
| ui-designer | UI/UX apps/web, Tailwind v4, accessibility | sửa code |
| test-runner | verify, e2e từng dialect, live test; theo RUNNING_E2E.md | chỉ sửa test |
| security-auditor | Bảo mật: auth, secrets, execute gate, code cells, workflow | chỉ đọc |
| code-reviewer | Review theo AGENTS.md + DIALECTS.md | chỉ đọc |
| bug-fixer | Sửa lỗi test-first (A/B test) | sửa code |
| reporter | Báo cáo tiếng Việt (Haiku) | ghi báo cáo |
| new-user-tester | Người dùng mới chơi app trên trình duyệt; hoặc QA làm manual walk | chỉ trình duyệt |
| product-analyst | Tính năng, bảo mật, đối thủ, đề xuất | chỉ ghi báo cáo |

## Lệnh
- `/fox-loop [max=N] [goal="…"] [only=…] [discover] [nocommit]` — vòng lặp: tự chọn việc trong backlog → làm → kiểm tra → sửa → commit vào nhánh `agent-loop/<ngày>` → tìm việc mới → lặp lại
- `/ship-feature <mô tả>` — làm trọn một tính năng
- `/fix-bug <mô tả lỗi>` — sửa lỗi có test
- `/audit` — kiểm tra trước release, không sửa code
- `/play-test [engine / yêu cầu]` — người dùng mới chơi thử (mặc định SQLite)
- `/product-review [trọng tâm]` — phân tích sản phẩm
- `/test-all [D1..D6 | engine | feature ID | no-ui]` — một vòng test theo test plan

Gọi riêng một agent: `@agent-security-auditor kiểm tra phần saved connections`.

## Kết quả nằm ở đâu
- `.claude/agent-runs/loop/backlog.md` — hàng đợi việc chung; /audit, /play-test, /test-all, /product-review đều thêm vào đây. Đổi `needs-approval` → `todo` để cho phép loop làm tính năng.
- `.claude/agent-runs/loop/log.md` — nhật ký từng vòng
- `.claude/agent-runs/reports/` — báo cáo
- `.claude/agent-runs/ux-sessions/` — phiên chơi thử
- `.claude/agent-runs/analysis/` — phân tích sản phẩm
- `docs/testing/test-plans/<ngày>-feature-and-dialect-test-results.md` — kết quả /test-all

## Cần cho /play-test và bước manual walk của /test-all
`claude mcp add playwright -- npx @playwright/mcp@latest`, rồi khởi động lại Claude Code.
