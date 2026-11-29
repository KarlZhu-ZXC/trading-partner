#!/bin/sh
# Preserve Playwright's inherited debugging pipes; no token or proxy logging.
exec "$TP_DUKASCOPY_CHROME" "--proxy-server=$TP_DUKASCOPY_PROXY" "$@"
