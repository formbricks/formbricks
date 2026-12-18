#!/usr/local/bin/node
// `formbricks-authzed` in the image: /usr/local/bin links here, and the operator CLI bundle sits beside
// this script's directory. The CLI reads its arguments from process.argv itself.
import "../authzed-cli/index.mjs";
