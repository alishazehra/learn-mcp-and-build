# Manual cross-client results

Record the result of `CROSS-CLIENT-TEST-PLAN.md` here. Start with staging, then repeat the smoke pass on production after the release. Keep screenshots in this step's folder as `claude.png` and `chatgpt.png`.

## Staging

| Date | Version | Host | Connection | Read tools | Widgets | Writes and confirmations | Safety checks | Result |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| | | claude.ai | | | | | | |
| | | Claude Desktop | | | | | | |
| | | ChatGPT | | | | | | |

## Production

| Date | Version | Host | Connection | Read tools | Widgets | Writes and confirmations | Safety checks | Result |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| | | claude.ai | | | | | | |
| | | Claude Desktop | | | | | | |
| | | ChatGPT | | | | | | |

## Differences between hosts

Note any tool or widget that behaves differently in a host, the client's limitation, and the workaround. A failure blocks the production deploy.

## Automated eval

| Date | Mode | Model | Server | Pass | Alternative | Fail | Record |
| --- | --- | --- | --- | --- | --- | --- | --- |
| | `evals:check` | n/a | staging | | n/a | | |
| | `evals` | | staging | | | | |

If `ANTHROPIC_API_KEY` is not configured, write "skipped: no API credits; the manual pass above is the gate".
