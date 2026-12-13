#!/bin/bash
cd "$(dirname "$0")/../.." && (PORT=8787 setsid nohup npx tsx server/index.ts > /tmp/server.log 2>&1 &); sleep 3
