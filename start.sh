#!/bin/bash
set -e

# Make sure we clean up any previous runs
echo "Cleaning up previous docker-compose environment..."
docker compose down -v || true
rm -f .env
rm -rf shared
mkdir -p shared

echo "Starting SPIRE Server..."
docker compose up -d --build spire-server

echo "Waiting for SPIRE Server to initialize..."
for i in {1..15}; do
  if docker compose exec spire-server /opt/spire/bin/spire-server healthcheck 2>&1 | grep -q "healthy"; then
    echo "SPIRE Server is healthy!"
    break
  fi
  echo "Waiting for SPIRE Server socket/healthcheck (attempt $i/15)..."
  sleep 2
done

echo "Generating Join Token for SPIRE Agent..."
export AGENT_TOKEN=$(docker compose exec spire-server /opt/spire/bin/spire-server token generate -spiffeID spiffe://example.org/my-agent | awk '{print $2}')
echo "Token generated: $AGENT_TOKEN"

# Write the environment variable to a local .env file so docker-compose uses it automatically
echo "AGENT_TOKEN=$AGENT_TOKEN" > .env

echo "Starting SPIRE Agent and workloads..."
docker compose up -d --build

echo "Waiting for SPIRE Agent to start and attestation to complete..."
sleep 5

echo "Registering Billing Service workload..."
docker compose exec spire-server /opt/spire/bin/spire-server entry create \
    -spiffeID spiffe://example.org/ns/default/sa/billing-service \
    -parentID spiffe://example.org/my-agent \
    -selector unix:uid:1001

echo "Registering Frontend Service workload..."
docker compose exec spire-server /opt/spire/bin/spire-server entry create \
    -spiffeID spiffe://example.org/ns/default/sa/frontend-service \
    -parentID spiffe://example.org/my-agent \
    -selector unix:uid:1002

echo "Registering Analytics Service workload..."
docker compose exec spire-server /opt/spire/bin/spire-server entry create \
    -spiffeID spiffe://example.org/ns/default/sa/analytics-service \
    -parentID spiffe://example.org/my-agent \
    -selector unix:uid:1003

echo "Saving entries list for dashboard..."
docker compose exec spire-server /opt/spire/bin/spire-server entry show > ./shared/entries.txt

echo "--------------------------------------------------------"
echo "SPIRE Sandbox initialized successfully!"
echo "Access the animated SVG Dashboard at: http://localhost:3001"
echo "--------------------------------------------------------"
