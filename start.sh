#!/bin/sh
# Opens the CredChain site on macOS or Linux (needs Python 3 or Node.js).
cd "$(dirname "$0")/web" || exit 1
PORT="${PORT:-5173}"
URL="http://localhost:$PORT/?chain=sepolia"
echo "CredChain: $URL   (press Ctrl+C to stop)"
(sleep 1; open "$URL" 2>/dev/null || xdg-open "$URL" 2>/dev/null) &
if command -v python3 >/dev/null 2>&1; then exec python3 -m http.server "$PORT" --bind 127.0.0.1; fi
if command -v npx >/dev/null 2>&1; then exec npx --yes serve -l "tcp://127.0.0.1:$PORT" .; fi
echo "Install Python 3 or Node.js, or download the ready-made app from the Releases page."
exit 1
