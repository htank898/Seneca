#!/bin/bash
# Double-click to start Annotator on a Mac.
cd "$(dirname "$0")" || exit 1
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin"
[ -s "$HOME/.nvm/nvm.sh" ] && ! command -v node >/dev/null && . "$HOME/.nvm/nvm.sh"
if ! command -v node >/dev/null; then
  echo "Annotator needs Node.js 18 or later. Get it from https://nodejs.org, then open this again."
  read -r -p "Press Return to close."
  exit 1
fi
exec node server.js
