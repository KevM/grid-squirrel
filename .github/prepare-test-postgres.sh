#!/usr/bin/env bash
set -euo pipefail

# Reuse just the binaries, libraries and support files. Each test script still
# creates its own cluster. Never install files from the cache as root.
system=/usr/lib/postgresql/17/bin
prefix="$RUNNER_TEMP/pg17"
cached="$prefix/lib/postgresql/17/bin"

if [[ -x "$system/postgres" ]]; then
  echo "Using preinstalled PostgreSQL 17"
  echo "TEST_PG_BIN=$system" >> "$GITHUB_ENV"
  exit 0
fi

# Check relocation and shared dependencies on the actual runner before use.
if [[ -x "$cached/postgres" ]] &&
   "$cached/postgres" --version | grep -q 'PostgreSQL) 17[.]' &&
   "$cached/pg_dump" --version &&
   "$cached/initdb" --no-sync --no-locale -E UTF8 -A trust -D "$RUNNER_TEMP/pg-smoke" >/dev/null; then
  echo "Using cached PostgreSQL 17"
  echo "TEST_PG_BIN=$cached" >> "$GITHUB_ENV"
  exit 0
fi

sudo install -d /usr/share/postgresql-common/pgdg
# postgresql.org sometimes drops this download mid-transfer. Retry it into a
# file (not a pipe, so a cut-off attempt can't leave a partial key behind),
# and stop here on failure instead of later with a NO_PUBKEY apt error.
key="$RUNNER_TEMP/pgdg.asc"
curl --fail --silent --show-error --retry 5 --retry-all-errors --retry-delay 5 \
  --connect-timeout 20 --max-time 60 -o "$key" https://www.postgresql.org/media/keys/ACCC4CF8.asc
grep -q "BEGIN PGP PUBLIC KEY BLOCK" "$key"
sudo install -m 644 "$key" /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc
. /etc/os-release
echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt ${VERSION_CODENAME}-pgdg main" | sudo tee /etc/apt/sources.list.d/pgdg.list
sudo apt-get -o Acquire::Retries=3 update
sudo apt-get -o Acquire::Retries=3 install -y postgresql-17

echo "TEST_PG_BIN=$system" >> "$GITHUB_ENV"
if [[ -d "$prefix" ]]; then
  # A bad cache entry is immutable. Use the fresh installation for this run.
  exit 0
fi
mkdir -p "$prefix/lib/postgresql" "$prefix/share/postgresql"
cp -a /usr/lib/postgresql/17 "$prefix/lib/postgresql/"
cp -a /usr/share/postgresql/17 "$prefix/share/postgresql/"
