---
name: product-review
description: Product analysis of FoxSchema — features and engine coverage, security posture, competitor comparison and ranked new-feature ideas. Use when the user runs /product-review or asks what to build next or how ready the app is.
---

# Product review

Focus (optional): $ARGUMENTS

1. Delegate to product-analyst with today's date and the focus (if any).
2. Add each recommended feature to the loop backlog (.claude/agent-runs/loop/backlog.md) as type `feature`, status `needs-approval`; skip duplicates.
3. Tell the user: the 5-line summary, the top 3 recommendations, the report path.
4. Offer /ship-feature for whichever recommendation the user picks. Do not start
   building on your own.
