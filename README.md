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

### Native terminals

The Terminal tab opens native Unraid's host-terminal page. A running
container's Details dialog opens the native Docker page and identifies the
exact container whose **Console** action to select. Both are explicit
handoffs, not embedded shells. Native Unraid must be reachable directly from
the browser on the configured separate HTTPS origin and may ask for its own
sign-in. The PWA never sends API keys, forwards native session cookies,
opens a shell itself, proxies WebSockets, or accepts commands. The native
console's authorization applies independently; close native console windows
and sign out of native Unraid when done. A PWA navigation/logout cannot
terminate an independently authenticated native window.

The PWA checks live server identity and write-access availability before
handoff, and rechecks the exact running container ID and name against
the fresh Docker list for container handoffs. Those requests bypass the
service-worker data cache. HTTP, credentials in URLs, loopback or same-origin
routes are not used. If the host uses a version with different terminal
routes or the popup is blocked, open the terminal using the native web UI.
