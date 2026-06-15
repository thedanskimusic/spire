# SPIRE Node.js Zero-Trust Sandbox

This repository sets up a local **Zero-Trust** environment using **SPIRE** (the SPIFFE Runtime Environment) and **Node.js** workloads running inside Docker Compose.

The workloads (Server and Client) have **no hardcoded credentials, API keys, or certificates** on disk or in environment variables. Instead, they dynamically retrieve their cryptographic identities (X.509 SVIDs) from the **SPIRE Agent** via a local Unix Domain Socket, using them to establish a secure, mutually-authenticated TLS (mTLS) connection.

To make this easy to visualize, the sandbox includes a real-time, animated **SVG Web Dashboard** that displays registration entries and streams connection events as they happen.

---

## 1. Architecture Overview

```mermaid
graph TD
    SubGraph1[SPIRE Server] -- Issue Agent SVID --> Agent[SPIRE Agent]
    Agent -- Workload API Socket /run/spire/sockets/agent.sock --> Client[Node Client]
    Agent -- Workload API Socket /run/spire/sockets/agent.sock --> Server[Node Server]
    Client -- Secure mTLS Connection --> Server

    Client -- Post Connection Logs --> Dashboard[Node Dashboard]
    Server -- Post Connection Logs --> Dashboard
```

- **SPIRE Server**: The certificate authority and registry database. Manages workload registrations and issues SVIDs.
- **SPIRE Agent**: Runs on the host (or as a daemon set) and exposes the SPIFFE Workload API Unix socket. Attests workloads dynamically using Unix process attributes (specifically, the User ID `UID`).
- **Node Server Workload**: Starts up, connects to the SPIRE Agent socket, fetches its X.509 SVID, and listens for secure mTLS connections.
- **Node Client Workload**: Starts up, fetches its SVID from the SPIRE Agent socket, and attempts an mTLS handshake with the Node Server every 10 seconds.
- **Node Dashboard**: Exposes a web application on `http://localhost:3001` that visualizes the trust topology, lists active SPIRE registry entries, and streams real-time connection events.

---

## 2. Quick Start

### Prerequisites

Make sure you have the following installed on your machine:

- **Docker** and **Docker Compose**
- **Bash** shell (standard on macOS and Linux)

### Run the Sandbox

You can spin up the entire sandbox with a single command. The bootstrap script automates the SPIRE server/agent startup, token generation, and workload registration.

1. **Clone the repository** (or navigate to the workspace folder).
2. **Execute the startup script**:

   ```bash
   chmod +x start.sh
   ./start.sh
   ```

3. **Access the Dashboard**:
   Open your browser and navigate to **[http://localhost:3001](http://localhost:3001)** to view the live trust topology map, active registry records, and real-time logs console.

---

## 3. How It Works Under the Hood

When you execute `./start.sh`, the following sequence takes place automatically:

### Step 1: SPIRE Server Initialization

The script starts the SPIRE Server container. Once initialized, it generates a one-time secure **Join Token**:

```bash
docker compose exec spire-server /opt/spire/bin/spire-server token generate \
    -spiffeID spiffe://example.org/my-agent
```

This token is written to a local `.env` file so the SPIRE Agent container can read it.

### Step 2: Agent Node Attestation

The SPIRE Agent container starts and uses the Join Token to authenticate with the Server. Once verified, the Server issues the Agent its own SVID. The Agent then exposes the SPIFFE Workload API Unix socket at `/run/spire/sockets/agent.sock`.

### Step 3: Workload Registration

The script registers both the client and server workloads on the SPIRE Server, specifying how the Agent should identify them:

```bash
# Register Node Server (attested by UID 1001)
docker compose exec spire-server /opt/spire/bin/spire-server entry create \
    -spiffeID spiffe://example.org/ns/default/sa/node-server \
    -parentID spiffe://example.org/my-agent \
    -selector unix:uid:1001

# Register Node Client (attested by UID 1002)
docker compose exec spire-server /opt/spire/bin/spire-server entry create \
    -spiffeID spiffe://example.org/ns/default/sa/node-client \
    -parentID spiffe://example.org/my-agent \
    -selector unix:uid:1002
```

### Step 4: Dynamic Workload Attestation

The Node.js containers start.

- The Server workload runs as UID `1001`.
- The Client workload runs as UID `1002`.

When each workload connects to the Unix socket at `unix:///run/spire/sockets/agent.sock`:

1. The SPIRE Agent inspects the connection to find the caller's process User ID (`uid`).
2. The Agent requests verification from the SPIRE Server.
3. If the process UID matches the registered entry, the Agent generates and returns an X.509 SVID (certificates and private key) directly into the process memory of the workload. **No certificates are ever stored on the workload's disk.**

### Step 5: Secure mTLS Communication

Using the retrieved SVIDs, the Node Client and Node Server establish a standard Node.js `tls` connection. During the handshake:

- The Server verifies that the Client's certificate presents a valid SPIFFE ID (`spiffe://example.org/ns/default/sa/node-client`).
- The Client verifies that the Server's certificate presents a valid SPIFFE ID (`spiffe://example.org/ns/default/sa/node-server`).
- The handshake succeeds, a secure channel is established, and they exchange messages.

---

## 4. Troubleshooting & Verification

To inspect the SPIRE registration table manually, run:

```bash
docker compose exec spire-server /opt/spire/bin/spire-server entry show
```

To view live container logs directly from Docker:

```bash
# View dashboard logs
docker compose logs -f node-dashboard

# View client communication loop
docker compose logs -f node-client
```

To clean up all containers and persistent volumes:

```bash
docker compose down -v
rm -f .env
```
