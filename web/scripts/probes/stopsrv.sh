#!/bin/bash
for p in $(pgrep -f "server/index[.]ts"); do tr '\0' '\n' < /proc/$p/environ 2>/dev/null | grep -q '^PORT=8787$' && kill $p; done; sleep 1
