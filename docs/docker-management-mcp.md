# Docker management MCP

This is a separately started MCP process sharing the backend package, **not**
an endpoint on the existing unauthenticated PWA API. It is intended to work
without a browser terminal. The PWA itself still requires an authentication
audit before Internet-facing deployment.

## Scope

- Queries use a fixed HTTPS Unraid GraphQL origin and the official API key
  header. Container listing returns names, ID, configured image and state,
  not arbitrary inspection JSON, environment values, or labels.
- Lifecycle tools work on any exact existing named container when the service is explicitly write-enabled. The MCP service itself must be managed through native Unraid.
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
| UNRAID_MCP_WRITES           | Explicit `true` enables management writes for exact existing containers, not bulk operations. Defaults disabled.       |
| UNRAID_MCP_SELF_CONTAINER    | Exact name of the management service itself; required for write-enabled MCP.                                            |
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
bearer. Verify the account scope and read-only listing before explicitly enabling writes. Existing deployments must migrate from `UNRAID_MCP_WRITE_CONTAINERS` to `UNRAID_MCP_WRITES=true` with the exact self name and private audit file; the legacy variable does not silently enable writes. Production testing must not touch unrelated services.

These tools intentionally have **no arbitrary GraphQL, file read, shell,
container removal, image pruning, Docker socket or bulk-update operation**.

## Optional confirmed tag/immutable image deployment adapter

An explicitly configured private Unix socket (`UNRAID_MCP_DEPLOY_SOCKET`) enables the existing `preview_pinned_image_deployment` and `deploy_pinned_image` tools. There is no per-container or per-digest allowlist. The separately installed, root-managed host adapter `scripts/pinned-deploy-host.py` independently verifies the exact live container identity and its existing image repository. Install its version-matched companion `terminal/template-host.py` in the same relative layout as in the repository. Keep the private Unix socket and root-owned policy file; the policy now supplies **only optional fixed per-container before/after executable hooks**, and an empty object is valid. Legacy approved repository/image entries no longer authorize or restrict targets. No caller-provided executable, host path, registry, network or shell command is accepted.

Preview `image` accepts a bare Docker tag (including case-sensitive tags), an explicit tag in the exact current repository, or a same-repository immutable `repo@sha256:...` reference. Read-only `docker manifest inspect --verbose` resolves tagged images to the single matching platform digest without pulling. A missing or ambiguous manifest is a failed preview, not a reason to guess or change repositories. The plan returns `to` (the immutable candidate), optional `tag`, `requestedImage`, `templateRepository`, and `revision` binding the exact live configuration, template bytes, target, tag, digest, and root-approved hooks. Show these to the owner. Apply must pass the exact `name`, `image` equal to `to`, `tag` if returned, and `revision`. A changed tag, digest, container, template or hook policy requires a new preview; apply never re-resolves the mutable tag. A registry tag moving after preview cannot change the approved digest. The plugin tool schema may need refreshing to expose the optional `tag` field.

DockerMan-managed containers reuse the existing exact-runtime and native template transaction. Only the direct-child `Repository` field is changed to the approved tag (or immutable reference); all unrelated bytes, ownership, permissions and runtime configuration remain intact. The replacement runs the approved digest, not whatever that tag points to later. The native saved tag is intentionally mutable for future explicit DockerMan updates. Stable running and stopped containers retain their state. The companion verifies runtime configuration, supported network/port/mount configuration, immutable image identity and health, and retains the rollback container and original template until verification. A failed replacement restores the previous runtime/template. The previous immutable image ID is retained in the receipt. A Compose project or another manager must update its own definition; an unmanaged container without a saved native template can use the existing bridge-only runtime deployment, but the receipt explicitly marks it as having no persistent template. Unsupported cleanup, shared/static networking or volume inheritance fail closed. No broad Docker socket is mounted into the MCP service; all host adapter requests remain typed.

The MCP service cannot change itself: set the exact current management container name as `UNRAID_MCP_SELF_CONTAINER`. The host adapter additionally rejects containers configured with the management service's dedicated key/bearer variables. Use a separate native Unraid maintenance route for the MCP service itself.

A native API configured without TLS may be accessed through explicit `UNRAID_MCP_LOCAL_HTTP=true` only at IPv4 loopback (e.g. host networking); remote HTTP remains forbidden. The MCP endpoint itself should remain private until an authenticated TLS ingress is configured.
