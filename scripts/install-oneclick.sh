#!/usr/bin/env sh
set -eu

# KMJ CodeBridge 1-Click Installer (Linux & macOS, zero sudo required)
INSTALL_DIR="${KMJ_CODEBRIDGE_BIN_DIR:-$HOME/.local/bin}"
GATEWAY_URL="${KMJ_CODEBRIDGE_GATEWAY_URL:-https://codebridge.kmjtechno.com}"

mkdir -p "$INSTALL_DIR"

if command -v node >/dev/null 2>&1; then
  cat > "$INSTALL_DIR/codebridge" << 'WRAPPER'
#!/usr/bin/env sh
exec npx --yes @kmjtechno/codebridge "$@"
WRAPPER
  chmod 0755 "$INSTALL_DIR/codebridge"
  echo "Installed KMJ CodeBridge wrapper to $INSTALL_DIR/codebridge"
  echo "Gateway: $GATEWAY_URL"
  echo "Run: codebridge up"
else
  echo "Node.js 20+ is required for fallback mode, or download the signed SEA binary from:"
  echo "  $GATEWAY_URL/connect"
  exit 1
fi
