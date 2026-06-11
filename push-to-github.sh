#!/bin/bash
# push-to-github.sh
# Usage: bash push-to-github.sh YOUR_GITHUB_TOKEN YOUR_GITHUB_USERNAME
#
# Creates the repo on GitHub and pushes all code in one shot.
# Get a token at: https://github.com/settings/tokens/new
# Required scopes: repo (full control of private repositories)

set -e

TOKEN=$1
USERNAME=$2
REPO="accessguard"

if [ -z "$TOKEN" ] || [ -z "$USERNAME" ]; then
  echo "Usage: bash push-to-github.sh <github_token> <github_username>"
  echo ""
  echo "Get a token at: https://github.com/settings/tokens/new"
  echo "Required scope: repo"
  exit 1
fi

echo "Creating GitHub repository '$REPO'..."
RESPONSE=$(curl -s -w "\n%{http_code}" \
  -X POST \
  -H "Authorization: token $TOKEN" \
  -H "Accept: application/vnd.github.v3+json" \
  https://api.github.com/user/repos \
  -d "{
    \"name\": \"$REPO\",
    \"description\": \"WCAG 2.1 AA accessibility scanner backend for government websites\",
    \"private\": false,
    \"auto_init\": false
  }")

HTTP_CODE=$(echo "$RESPONSE" | tail -1)
BODY=$(echo "$RESPONSE" | head -1)

if [ "$HTTP_CODE" = "201" ]; then
  echo "✓ Repository created: https://github.com/$USERNAME/$REPO"
elif [ "$HTTP_CODE" = "422" ]; then
  echo "! Repository already exists, pushing to existing repo."
else
  echo "✗ Failed to create repo (HTTP $HTTP_CODE)"
  echo "$BODY"
  exit 1
fi

echo "Pushing code..."
git remote remove origin 2>/dev/null || true
git remote add origin "https://$TOKEN@github.com/$USERNAME/$REPO.git"
git branch -M main
git push -u origin main

echo ""
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo "✅ Done! Your repo is live:"
echo "   https://github.com/$USERNAME/$REPO"
echo ""
echo "Next steps:"
echo "  1. Clone it: git clone https://github.com/$USERNAME/$REPO"
echo "  2. Install:  npm install && npx playwright install chromium"
echo "  3. Run:      npm start  (API on localhost:3000)"
echo "  4. Scan:     node src/cli.js https://arapahoe.gov"
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
