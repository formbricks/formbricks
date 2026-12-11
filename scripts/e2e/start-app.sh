#!/usr/bin/env bash
# Extracted CI step; runs from the repository root.
set -eo pipefail
echo "Starting app with enterprise license..."
NODE_ENV=test pnpm start --filter=@formbricks/web | tee app.log 2>&1 &
sleep 10  # Optional: gives some buffer for the app to start
for attempt in {1..10}; do
  if [ $(curl -o /dev/null -s -w "%{http_code}" http://localhost:3000/health) -eq 200 ]; then
    echo "Application is ready."
    break
  fi
  if [ $attempt -eq 10 ]; then
    echo "Application failed to start in time."
    exit 1
  fi
  echo "Still waiting for the application to be ready..."
  sleep 10
done

