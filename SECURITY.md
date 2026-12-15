# Security Policy

## Reporting a vulnerability

Please report security issues privately, not in a public issue.

Use **GitHub private vulnerability reporting**: open the repository's
**Security** tab, click **Report a vulnerability**, and describe the issue. This
needs to be enabled once in the repository settings (Settings → Code security
and analysis → Private vulnerability reporting); until then, open a public
issue that says only "I have a security report, please open a private channel"
and wait for a reply — do not include details.

Please include:

- what the plugin version and the DSH host version are;
- what an attacker can make the workbench do, and what they need in order to do
  it (a browser session, a local process, a crafted brief, a crafted web page);
- a minimal reproduction if you have one.

This is a small project maintained on a best-effort basis, so there is no fixed
response time. A report that is confirmed will be fixed in the next release, and
the reporter is credited in the release notes unless they prefer otherwise.

## Supported versions

| Version | Supported |
|---|---|
| 0.2.x | yes |
| 0.1.x | no |

## What is in scope

The workbench plugin in this repository: the domain rules and the completion
gate, the HTTP adapter, the model tools, the runtime adapters, the store and its
migrations, the browser client, and the method pack.

## What is out of scope

- **The DSH host itself** — its session handling, its tool implementations, its
  sandbox. Report those to the host's maintainers.
- **Model behaviour.** A model that writes a bad deliverable is the workbench
  working as designed: the deliverable is reviewed by a person. A model that
  talks its way past a gate the workbench enforces is in scope.
- **A hostile local process on a host without a `connection` service.** There
  the API has no authentication and the actor header is a claim; this is
  documented in [README.md](README.md) § Security model, and the answer is not
  to expose the port beyond loopback.

## Known boundaries

These are design limits rather than open bugs; they are listed in
[README.md](README.md) § Known limits and [docs/RELEASE.md](docs/RELEASE.md) §8.

- Authentication is the host's. The workbench does not issue tokens.
- A stage is one model turn with an allowlist. Isolation is a git worktree plus
  the host session's sandbox mode, not an OS sandbox.
- Web content fetched by a stage is untrusted input.
- The workbench never pushes; accepting a diff commits on the run's own branch,
  and merging that branch is a decision a person takes (合并到当前分支, or a
  `git merge` they run).
