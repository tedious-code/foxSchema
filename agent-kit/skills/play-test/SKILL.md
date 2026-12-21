---
name: play-test
description: Usability test of the FoxSchema web app — start a fresh install, have new-user-tester play it as a non-technical beginner in a real browser, then summarise the issues. Use when the user runs /play-test or asks how a new user would experience the app.
---

# Play-test with a new user

Extra instructions (optional — engine, tasks, persona, screen to focus on): $ARGUMENTS
Default engine: SQLite (no Docker needed).

1. Check the Playwright tools (mcp__playwright__*) are available. If not, tell the user
   to run `claude mcp add playwright -- npx @playwright/mcp@latest`, restart Claude
   Code, and stop.
2. Database: for SQLite run `bash scripts/seed/seed-all.sh sqlite` (creates
   /tmp/foxschema-sqlite/demo_a.db and demo_b.db). For another engine, start and seed
   its container as docs/testing/RUNNING_E2E.md describes, and take its connection
   details from docker-compose.yml.
3. App: start a fresh install so the session begins at first-run setup, as
   docs/testing/RUNNING_E2E.md "A fresh install" describes — scratch `APP_DB_PATH`,
   API on :3211, web on :5199 (the api-alt / web-alt entries in .claude/launch.json),
   the web origin in `FOX_ALLOWED_ORIGINS`, any other required env (see
   docs/guides/workflow.md) with throwaway values. Wait until
   http://127.0.0.1:3211/api/health answers `{"ok":true}` and :5199 loads.
4. Make throwaway admin credentials for the first-run setup. Pass them to the tester;
   do not print them in chat.
5. Delegate to new-user-tester with: URL http://localhost:5199, today's date, the
   engine, the admin credentials, the two database connections (source = demo_a,
   target = demo_b), and any tasks/persona from the extra instructions. Running SQL
   is NOT allowed unless the user asked for it.
   Several personas → run them one after another (the browser is shared).
6. Stop the servers you started. Leave the scratch DB for the user to inspect.
7. Add the issues to the loop backlog (.claude/agent-runs/loop/backlog.md) as type `ux`, status `todo`: Chặn = P1, Nghiêm trọng = P2, Nhỏ = P3; real bugs from the technical notes as type `bug`. Skip duplicates.
8. Tell the user: task table, top 5 issues, session file path. Offer to send the UI
   issues to ui-designer.
