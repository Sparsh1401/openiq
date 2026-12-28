# OpenIQ, for coding agents

To install or repair OpenIQ, follow `.claude/skills/setup-openiq/SKILL.md` step by step.

- Zero npm dependencies: do not run `npm install` or add packages.
- `data/` holds the user's keys, logins and database. Never commit it, print it or send it anywhere.
- Anything that uploads or publishes needs the user's clear yes each time.
- Tests: `node --test test/*.test.js`
