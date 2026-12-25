#!/usr/bin/env bash
set -euo pipefail
if [[ $# != 1 || ! "$1" =~ ^[0-9a-fA-F]{7,40}$ || -z "${DISCORD_TEST_WEBHOOK:-}" ]]; then
  echo "Provide a commit SHA and configure a dedicated DISCORD_TEST_WEBHOOK." >&2
  exit 1
fi
COMMIT_SHA=$1
REPO=$(gh repo view --json nameWithOwner --jq .nameWithOwner)
echo "Fetching details for commit $COMMIT_SHA in $REPO..."

# Fetch commit info
COMMIT_MSG=$(gh api "repos/$REPO/commits/$COMMIT_SHA" --jq '.commit.message')
COMMIT_AUTHOR=$(gh api "repos/$REPO/commits/$COMMIT_SHA" --jq '.commit.author.name')
COMMIT_URL=$(gh api "repos/$REPO/commits/$COMMIT_SHA" --jq '.html_url')

# Fetch PR Body (using fallback logic from CI)
echo "Fetching PR description..."
PR_BODY=$(gh api "repos/$REPO/commits/$COMMIT_SHA/pulls" --jq '.[0].body' || echo "No associated PR found.")

# Construct JSON payload
echo "Constructing payload..."
jq -n \
  --arg repo "$REPO" \
  --arg branch "manual-test" \
  --arg actor "$COMMIT_AUTHOR" \
  --arg commit "$COMMIT_MSG" \
  --arg url "$COMMIT_URL" \
  --arg body "${PR_BODY:-No description provided}" \
  '{
    embeds: [{
      title: "Success: Build Complete",
      color: 3066993,
      fields: [
        { name: "Branch", value: $branch, inline: true },
        { name: "Author", value: $actor, inline: true },
        { name: "Commit", value: $commit[:1000], inline: false },
        { name: "Description", value: $body[:1000], inline: false }
      ],
      footer: { text: "Powered by GitHub Actions" }
    }]
  }' | node "$(dirname "$0")/send-discord.mjs" --test
