# grahovac-calendar

## Model routing
The main session runs on Sonnet (`.claude/settings.json`). Hand work to the subagents in `.claude/agents/`:
- Searching, reading, lookups → **scout** (Haiku)
- Building and fixing → **builder** (Sonnet)
- Design, mystery bugs, auth/payments/security → **architect** (Opus) first, then **builder**

