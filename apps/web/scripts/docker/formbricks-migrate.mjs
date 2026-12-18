#!/usr/local/bin/node
import { migrate } from "./start.mjs";

// The Compose service this replaced took a shell command as its argument. Refuse one rather than ignore it:
// the migration would otherwise run with the limit the caller meant to leave out.
if (process.argv.length > 2) {
  console.error(
    "formbricks-migrate takes no arguments. To run the migrations without its 300 second limit, start " +
      "`node packages/database/dist/scripts/apply-migrations.js` instead."
  );
  process.exit(2);
}

await migrate();
