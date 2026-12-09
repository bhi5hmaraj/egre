#!/bin/sh
# Creates the openfga database on first start, applies OpenFGA's migrations, then serves.
set -eu
exists=$(psql "$POSTGRES_ADMIN_URL" -tAc "SELECT 1 FROM pg_database WHERE datname = 'openfga'")
if [ "$exists" != "1" ]; then psql "$POSTGRES_ADMIN_URL" -c "CREATE DATABASE openfga"; fi
openfga migrate
exec openfga run
