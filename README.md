# devultur

The command line of [Devultur](https://devultur.com), media infrastructure for uploading, transforming and delivering files.
It gets an app ready to upload files, manages your projects from the terminal, and lets a coding agent do the same over MCP.

```bash
pnpm dlx devultur init
```

`init` finds your framework, connects the app to a project through the browser, saves its key in your local env file and
adds an example. It shows the plan before it changes anything.

## Commands

| Command                     | What it does                                                   |
| --------------------------- | -------------------------------------------------------------- |
| `init`                      | Gets the app in this folder ready to upload files.             |
| `login`, `logout`, `whoami` | Sign this terminal in to your account, for 30 days.            |
| `orgs`, `projects`          | List your organizations. List, create and delete projects.     |
| `keys`, `webhooks`          | Create and revoke API keys, and choose where events go.        |
| `domains`                   | Connect your own domains.                                      |
| `settings`                  | Read and change a project's settings.                          |
| `export`, `apply`           | Take a project's settings to another one with `devultur.json`. |
| `backups`                   | Keep copies of your env files and put them back.               |
| `mcp`                       | Gives a coding agent these commands as tools.                  |
| `sync`                      | Uploads the new and changed files of a folder, also from CI.   |

`devultur <command> --help` explains each one, and so does [the guide](https://docs.devultur.com/guides/cli/).

## With a coding agent

Add it to your agent as a local MCP server:

```json
{
	"mcpServers": {
		"devultur": { "command": "pnpm", "args": ["dlx", "devultur", "mcp"] }
	}
}
```

In Claude Code: `claude mcp add devultur -- pnpm dlx devultur mcp`.

Then ask for what you need: "create a project for this app and connect it", or "set up this app like `my-shop`".

## What it does with your secrets

- New keys and webhook secrets are saved in an env file that git ignores. They are never printed, and the MCP server's answers
  don't have them. An agent that can read the file can read them.
- The session and the backups are in `~/.config/devultur`, readable only by you.
- Deleting a project, creating a live key and other sensitive changes wait for your approval in the browser. Only you can
  turn that off, on the page where you approve the terminal.

## Scripts and CI

`--json` prints JSON, `--dry-run` changes nothing and `--yes` doesn't ask in the terminal. `sync` reads the project's key from
`DEVULTUR_SECRET`. Exit codes: `0` done, `1` failed, `2` wrong command, `3` waiting for your approval in the browser.

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md). The SDKs and the self-hosted Worker are in
[devultur/devultur](https://github.com/devultur/devultur).

## License

[MIT](LICENSE)
