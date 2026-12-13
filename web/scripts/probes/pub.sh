#!/bin/sh
cd "$(dirname "$0")/../.." && rm -rf dist && npx vite build >/dev/null 2>&1 && sed -i 's#<head>#<head>\n    <meta name="claude:search" content="Burger Town prototype, first-person co-op burger kitchen game">#' dist/index.html && ls dist/assets
