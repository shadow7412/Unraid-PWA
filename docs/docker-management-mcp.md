# Docker management MCP

This is a separately started MCP process sharing the backend package, **not**
an endpoint on the existing unauthenticated PWA API. It is intended to work
without a browser terminal. The PWA itself still requires an authentication
audit before Internet-facing deployment.

## Scope

- Queries use a fixed HTTPS Unraid GraphQL origin and the official API key
  header. Container listing returns names, ID, configured image and state,
  not arbitrary inspection JSON, environment values, or labels.
- Lifecycle tools work only for exact operator-allowlisted container names.
  Preview reads live capabilities and container revision; execute requires
  that revision, refuses stale plans, audits attempts and outcomes, and
  does not blindly retry uncertain mutations. Restart uses the native
  operation if available or an explicitly disclosed stop/start sequence.
- An update applies the **existing configured repository/tag** through
  Unraid's native update mutation, and requires a confirmed template
  revision. The current upstream schema does not offer an arbitrary
  replacement image argument. Actual server capabilities are discovered
  instead of assuming a schema file matches a deployed version.
- Template edits address only Repository or specific direct-child Config
  entries identified by exact Type and Target (Label, Variable, Path,
  Port, Device). Preview returns a semantic field diff plus original
  and resulting SHA-256 revisions. Every other byte, including unknown
  elements, comments, attribute ordering and unrelated labels, is copied
  unchanged. Ambiguous matches, mixed content, invalid XML, DOCTYPE and
  potentially conflicting ExtraParams flags fail closed. Variable and
  masked/secret-like values are redacted in tool output.
- Apply requires both preview revisions and explicitly enabled writes to a
  mapped template. It preserves ownership and permission bits, holds a
  narrow lock shared by cooperating management processes, saves an exact
  private original backup, checks source immediately before atomic rename,
  and verifies the result. Do not concurrently edit the same template from
  the native UI: external writers do not participate in the lock.
- **Template apply does not recreate a live container.** Updating a pinned
  release to a different digest still needs a separately authorized
  recreate/apply service. That executor must use the complete native
  template and actual runtime configuration, preserve unrelated labels,
  mounts, settings and secrets, show the exact change, and verify health
  with rollback. Do not mount a broad host Docker socket or expose generic
  shell execution just to implement that step.

Official native API: https://docs.unraid.net/API/
Native MCP proposal (closed): https://github.com/unraid/api/issues/2024

## Run separately, not as the PWA

Install dependencies and build the backend with its normal npm commands, then
`npm --prefix backend run start:mcp`. In the built Docker image the command is
`node dist/management/entrypoint.js`, as a dedicated **unprivileged** service
account. Do not publish the endpoint directly on the internet.

Required configuration (read secrets from private, mode-0600 files, never
commit them or put them in tool arguments):

| Environment                 | Meaning                                                                                                               |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| UNRAID_MCP_BASE_URL         | Fixed, trusted `https://unraid.example.test` origin. TLS verification stays enabled.                                  |
| UNRAID_MCP_API_KEY_FILE     | Private file holding the narrowly scoped native API key.                                                              |
| UNRAID_MCP_BEARER_FILE      | Separate strong random bearer secret, at least 32 bytes.                                                              |
| UNRAID_MCP_PORT             | Defaults to 3002.                                                                                                     |
| UNRAID_MCP_HOST             | Defaults to 127.0.0.1. Bind to a private container interface only behind authenticated TLS ingress.                   |
| UNRAID_MCP_ORIGINS          | Exact allowed browser origins if needed; no wildcard. Absent Origin is allowed for authenticated non-browser clients. |
| UNRAID_MCP_WRITE_CONTAINERS | Comma-delimited exact container names; empty disables all writes.                                                     |
| UNRAID_MCP_AUDIT_FILE       | Private audit file, required for write-enabled service. Only action, target name, result and timestamp are recorded.  |

Configure optional template support only by operator-controlled mounts:

| Environment                    | Meaning                                                                                                          |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| UNRAID_MCP_TEMPLATE_ROOT       | Existing native templates directory, mount read-only by default.                                                 |
| UNRAID_MCP_TEMPLATE_MAP_FILE   | JSON exact name → basename mapping, e.g. `{"fixture":"my-fixture.xml"}`. User-supplied paths are never accepted. |
| UNRAID_MCP_TEMPLATE_BACKUP_DIR | Private mode-0700 directory outside the template root for exact originals.                                       |
| UNRAID_MCP_TEMPLATE_WRITE      | Defaults disabled; explicit true permits writing only mapped templates, subject to filesystem access.            |

MCP endpoint: `POST /mcp`, streamable HTTP using the SDK. Requests must
carry the dedicated Bearer token. The health endpoint only exposes service
readiness. Use authenticated TLS ingress and configure the target MCP client
with supported authorization; integrating delegated OIDC authorization is a
separate step. Do not reuse the Unraid admin account or API key as the MCP
bearer. Verify the account scope and read-only listing before enabling exact
write targets; production testing must not touch unrelated services.

These tools intentionally have **no arbitrary GraphQL, file read, shell,
container removal, image pruning, Docker socket or bulk-update operation**.

## Optional pinned-image deployment adapter

An explicitly configured private Unix socket (`UNRAID_MCP_DEPLOY_SOCKET`) enables preview and confirmed immutable-image deployment tools. The host adapter `scripts/pinned-deploy-host.py` uses a root-owned policy mapping exact container names to either one approved image repository (recommended for routine upgrades) or an explicit list of approved immutable image digests, plus optional fixed pre/post health hook executable paths. Repository mode accepts any immutable digest in exactly that repository and never a mutable tag, a different repository, or wildcard. The two policy modes are mutually exclusive. Configure e.g. {"fixture":{"approved_repository":"registry.example/owner/app"}}; no application-specific names or release hashes belong in source code. The preview revision binds the candidate digest, target, current runtime configuration and policy, so confirmation cannot be reused for another image. It accepts only typed preview/apply requests; no shell command or arbitrary path input, and no Docker socket in the MCP service. It rejects unsupported custom networks and cleanup configurations, checks the container revision immediately before stopping, preserves existing configuration, retains the rollback container until verification, verifies labels/environment/mounts, and rolls back a failed candidate. After successful verification the old container is removed without deleting volumes or its immutable image; the previous image is returned for rollback. A root operator must supply a backup and application health hook appropriate for each managed target.

A native API configured without TLS may be accessed through explicit `UNRAID_MCP_LOCAL_HTTP=true` only at IPv4 loopback (e.g. host networking); remote HTTP remains forbidden. The MCP endpoint itself should remain private until an authenticated TLS ingress is configured.
