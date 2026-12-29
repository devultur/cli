# Contributing

Thanks for helping. Small fixes can go straight to a pull request; for anything bigger, open an issue first so we
can agree on the approach.

## Setup

```bash
corepack enable        # uses the pnpm version pinned in package.json
pnpm install
pnpm build
node dist/cli.js --help
```

Before you push, run `pnpm lint`, `pnpm typecheck` and `pnpm test`. CI runs the same checks. The tests use a fake
service and temporary folders: they don't need an account.

## Conventions

- **pnpm** only. Don't commit a `package-lock.json` or `yarn.lock`.
- **Biome** lints and formats: `pnpm lint:fix`.
- **Conventional Commits**: `type(scope): description`, imperative and lowercase, for example
  `fix(sync): retry a rate limited upload`.
- **Changesets**: a change that people notice needs one. Run `pnpm changeset`, pick the bump and commit the file.
- Add or update tests with every behavior change.
- Never print a key or another secret, not even in an error.

Your contribution is licensed under the [MIT license](LICENSE).

## Security

Don't report vulnerabilities in issues or pull requests. See [SECURITY.md](SECURITY.md).
