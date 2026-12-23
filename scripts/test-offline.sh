#!/bin/sh
# SPDX-License-Identifier: MIT
# The offline Node suite. `npm run test:offline`, `just ci` and the Nix
# checkPhase all run it here. The stub ssh from this checkout goes first on
# PATH, so a test that spawns ssh by name gets the stub's refusal and no
# connection to a fixture host name. A spawn of /usr/bin/ssh by absolute path
# is not caught by a PATH stub. The first argument names the node binary.
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
node=${1:-node}
PATH="$root/test/support/stub-bin:$PATH"
export PATH
echo "test-offline: stub ssh from test/support/stub-bin is first on PATH"
cd "$root"
exec "$node" --test --test-concurrency=1 test/*.test.js
