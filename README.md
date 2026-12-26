# Unraid PWA

Self-hostable, mobile-first web app to monitor and control Unraid via the GraphQL API.

<p align="center">
  <img src="frontend/public/icon.svg" alt="Unraid PWA icon" width="128" />
</p>

## Screenshots

<p align="center">
  <img src="screenshots/dashboard-mobile.png" alt="Dashboard screenshot" width="220" />
  <img src="screenshots/storage-mobile.png" alt="Storage screenshot" width="220" />
</p>
<p align="center">
  <img src="screenshots/shares-mobile.png" alt="Shares screenshot" width="220" />
  <img src="screenshots/docker-mobile.png" alt="Docker screenshot" width="220" />
</p>
<p align="center">
  <img src="screenshots/vm-mobile.png" alt="VM screenshot" width="220" />
</p>

## Install On Unraid (Terminal)

> This app is **not yet in Community Applications**. Install it manually with Docker Compose.

### Using Pre-built Image (Recommended)

Pre-built Docker images are automatically published to GitHub Container Registry.

Run these commands on your Unraid server terminal:

```bash
cd /mnt/user/appdata
git clone https://github.com/laurensguijt/Unraid-PWA.git
cd Unraid-PWA

# Optional: customize environment values
cp .env.example .env
nano .env

# Start using pre-built image
docker compose up -d

# Check status
docker compose ps
```

### Building From Source

If you prefer to build the image locally:

```bash
cd /mnt/user/appdata
git clone https://github.com/laurensguijt/Unraid-PWA.git
cd Unraid-PWA

# Optional: customize environment values
cp .env.example .env
nano .env

# Build and start
docker compose up -d --build

# Check status
docker compose ps
```

Open:

- `http://<UNRAID-IP>:2442`

First run in the UI:

1. Add your Unraid server URL (`https://<unraid-ip>:3443`)
2. Add your Unraid API key
3. Save setup

## Update On Unraid

```bash
cd /mnt/user/appdata/Unraid-PWA
git pull
docker compose up -d --build
```

## Stop / Start

```bash
cd /mnt/user/appdata/Unraid-PWA
docker compose down
docker compose up -d
```

## Data Persistence

Persistent app data is stored in:

- `backend/data/servers.enc` (encrypted server credentials)
- `backend/data/encryption.key` (local encryption key)
- `backend/data/audit.log` (write action audit log)

Back up the `backend/data` folder.

## Configuration

`.env` is optional. Defaults work out of the box.

Available variables (see `.env.example`):

- `UNRAID_BFF_PORT` (default `3001`, mapped to host port `2442` in `docker-compose.yml`)
- `UNRAID_BFF_ORIGIN` (CORS allowlist for cross-origin `/api` requests; same-origin usage on `http://<UNRAID-IP>:2442` does not need this)
- `UNRAID_BFF_ENCRYPTION_KEY` (optional override; if empty, app auto-generates and persists `backend/data/encryption.key`)
- `UNRAID_BFF_ALLOW_SELF_SIGNED` (`true`/`false`)
- `UNRAID_BFF_TRUST_PROXY` (`false`, `true`, or proxy mode)

## Local Development

```bash
npm --prefix backend install
npm --prefix frontend install
npm run dev:backend
npm run dev:frontend
```

Frontend dev URL:

- `http://localhost:5173`

## Quality Checks

```bash
npm run lint
npm run test
npm run test:e2e
```

## License

MIT (`LICENSE`).

### Docker folders

On Unraid versions that expose the native GraphQL Docker organizer, the Docker
tab displays the existing default-view folders in their configured hierarchy
and order (including nested folders). Folders can be expanded or collapsed; a
search matches folder names or container names, images, status and networks,
and automatically opens matching sections. Containers not present in the
organizer are always shown, and older API versions fall back to the flat list.
This is a read-only view of native organization: folder editing stays in Unraid
and the PWA does not create its own independent folder database.

### Direct terminals

The Terminal tab and a running container's Details dialog offer an interactive
in-app terminal. No navigation to the native web UI is required. To enable
this optional feature, install the separate terminal service configured for
an authorized owner and set each server’s SSH details in Settings. Terminal
controls only appear for configured servers; the regular PWA has no SSH
credentials and does not proxy terminal input. See
[the direct terminal deployment and security guide](docs/direct-terminal.md).

### Existing FolderView plugin groups

The Docker page uses the native GraphQL organizer when it contains actual
folders. On hosts where the older FolderView plugin still owns the groups,
the operator can optionally mount its Docker JSON metadata **read-only** into
the PWA backend and set two environment variables:

- `UNRAID_BFF_FOLDER_VIEW_FILE`: absolute path to that mounted JSON file inside
  the PWA container (for example `/run/folder-view/docker.json`).
- `UNRAID_BFF_FOLDER_VIEW_SERVER_ID`: ID of the particular configured server
  whose plugin file is mounted (from the existing server list API).

The source is used only for this exact server and only when the modern
organizer has no actual folders. Explicit container names, FolderView regexes,
and `folder.view` labels are matched to the live Docker list. Folder icons are
displayed when HTTP(S) URLs are available. Missing/unreadable metadata leaves
all containers visible in the normal list. Organization is read-only: no
plugin config is modified; existing container actions retain their usual
permissions and confirmations. If the host replaces the mounted file instead
of editing its contents in place, remount the updated file when needed.
No host access is required unless the operator opts in. Mount just the Docker
JSON file, not the entire plugin/config directory or Docker socket. The
backend only reads the file; editing and writing folder metadata remain in
Unraid. The mount must be readable by the existing PWA process without changing
its user or privileges.

The Docker tab receives an immediate profile-scoped cached snapshot and refreshes
real inventory independently of the native organizer. Local FolderView metadata
can appear with the first inventory sample, while native grouping refreshes on
the slower dashboard detail cadence. Icon fallback uses the exact metadata already
returned with inventory instead of querying each container individually. Local
icon requests stay on the configured Unraid origin; third-party icon URLs are
rendered as ordinary browser images without the Unraid API key. Whole-folder
actions still re-read authoritative native and configured folder metadata before
any confirmed start/stop operation.

### Native dashboard plugin inventory

The dashboard uses native GraphQL hardware, processor, array, network, power
and GPU inventory where available. Expanded processor details are collapsed
initially. GPU utilisation and a full user inventory are not supplied by the
native API; the UI distinguishes unsupported data from a reported empty list.

Optionally mount these existing plugin metadata sources read-only. Configure
them for **one explicit server profile** only:

- `UNRAID_BFF_NATIVE_METADATA_SERVER_ID`: the selected server's existing profile ID.
- `UNRAID_BFF_DISK_LOCATION_DIR`: mounted Disk Location metadata directory
  containing `locations.json`, `groups.json` and `devices.json`.
- `UNRAID_BFF_UNASSIGNED_DEVICES_FILE`: mounted Unassigned Devices runtime
  INI file. Only whole-disk paths and model names are read into the UI;
  native inventory supplements capacity/interface/SMART where available.
  Without this source the Storage page shows native assignable disks instead.

The Disk Location card appears only when the corresponding plugin metadata
is available. Unassigned inventory is fetched on entering Storage, separate
from dashboard polls; mount status and filesystem usage are not invented.
These read-only sources do not grant any plugin administrative access.
If a mounted file is atomically replaced, remount its current inode or use
a read-only directory mount as appropriate.

### Shared live telemetry transport

Current clients open a same-origin read-only WebSocket at
`/api/telemetry/ws`. The existing authenticated, CSRF-protected API issues a
short-lived one-use upgrade token. This is a transport binding, not a new
account or login. The socket is renewed by the existing authenticated
configuration-status request, and expires after two missed status cycles.
An active profile or credential change closes stale sockets. Configure the
PWA's existing HTTPS reverse proxy to preserve the actual public Host and
Origin, apply the same Authelia authorization as the ordinary API, forward
Upgrade and Connection on this one path, and keep the BFF private. No terminal
socket, root key, new host access or Docker socket is involved. The HTTP API
remains compatible for older installations or disabled WebSocket proxies.

A single demand-driven scheduler per authorized profile computes the union
of currently subscribed views and logical CPU expansion. Actual cached samples
are sent immediately with their original time; native completions send changed-
field deltas to interested clients (unchanged static artwork is not retransmitted). Only active clients schedule native work, and the last
disconnect stops scheduling. Restarting the BFF starts with an empty in-memory
cache, not invented or persisted telemetry. Static board, case and GPU details
refresh infrequently during use; dynamic totals, inventory and parity use the
existing active cadence. The previously broad hardware query is now basic
identity plus independent optional resolver samples. At most one optional
native read and one ordinary native read can be in flight per profile; an
optional timeout cannot hold the ordinary native lane or back off otherwise
healthy data. Failed optional fields retry less often and unavailable fields
remain explicitly unavailable.

### Physical drive bays

Storage can show an optional shared chassis map. Start with **Configure bays**,
enter the actual chassis rows and columns to generate numbered bays,
and assign each bay a serial from the native disk inventory. This does not
change Unraid array assignments. Logical disk numbers and Linux device paths are
not physical locations; a changed path never changes a saved serial assignment.

The layout is stored in a small atomically updated `data/physical-bays.json` in
the existing persistent data directory, independently of the credentials file.
All browsers using that saved server read the same layout. Editing requires the
existing authenticated owner broker status check and CSRF protection; a
concurrent edit cannot overwrite a newer revision. No extra credential or
SQLite service is required. Inventory is read on opening a
configured map, opening the editor, or explicitly refreshing; the compact age indicator appears only when an inventory sample is stale.
Unavailable and unmapped disks remain visible.
The native disk inventory uses the existing server API read scope, not SSH, a new
credential or the Disk Location plugin.

### Docker template editor (owner-only, optional)

The editor uses the existing owner-authenticated, pinned SSH terminal profile
with host access enabled. The broker's new `POST /terminal-api/docker-template`
route accepts only the full selected container ID, typed load/directory/save
operations, and source revisions. No raw Docker socket, file access API,
arbitrary SSH command or second credential is exposed. The reverse proxy must
route this exact path to the terminal broker using the existing Authelia/proxy
assertion headers, not a public unauthenticated location.

Build the terminal broker from repository root:
`docker build -f terminal/Dockerfile -t unraid-pwa-terminal .`
This compiles the canonical backend XML patch parser into the terminal image;
no backend storage is mounted. The fixed host helper runs through the existing
SSH connection and requires Python 3 on the Unraid host.

Edit reads the saved DockerMan XML; Adopt stages an inferred template from
Docker inspect and does not write anything until Save. Compose and ambiguous,
unrepresentable runtime configurations are not adopted. Existing hidden and
unknown template fields, and untouched runtime settings, are retained. Env
values are write-only, and extra parameters are preserved but not evaluated or
edited as shell text. Mounted data and the prior running state are preserved;
Save recreates the selected container. The current editor infrastructure,
static-IP/shared-network paths and unsupported inherited volumes require native
tools because a safe same-container-name rollback cannot be guaranteed.

Directory suggestions return only immediate directory names within real Unraid
storage locations or existing bind roots, never files or their contents.
Save revalidates the live container/template revision and checks running
containers' port bindings immediately before changing the target. The Docker
daemon remains the final authority for external races and host-process ports.
The old container exists only until replacement verification and atomic XML
commit succeed; failed replacements restore the original when possible.
