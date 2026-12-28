#!/usr/bin/env bash
set -euo pipefail

# Homelab owns NAS deployment. Keep this entry point informational.
cat >&2 <<'EOF'
This deployer is retired. No deployment was performed.
On the NAS, preview the release from Homelab. Always specify moonfin.
Omitting the target selects the media pool.

  cd /volume2/docker/homelab && ./deploy-nas.sh moonfin --dry-run

After a successful preview, run this to install the release.

  cd /volume2/docker/homelab && ./deploy-nas.sh moonfin

See ugreen-nas/services/moonfin/README.md in Homelab for verification and rollback.
EOF
exit 1
