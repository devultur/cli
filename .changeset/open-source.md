---
"devultur": minor
---

The CLI is open source now, under the MIT license.

- `devultur login` signs a terminal in to your account through the browser. `orgs`, `projects`, `keys`, `webhooks`, `domains` and `settings` then list and change what you have. New keys are saved in an env file and never printed, and sensitive changes wait for your approval in the browser.
- `devultur export` and `devultur apply` take a project's settings to another one with `devultur.json`, and `devultur backups` keeps copies of your env files.
- `devultur mcp` gives a coding agent the same commands as tools.
