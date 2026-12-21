#!/usr/bin/env bash

# The app image has no shell. Run the rendered install script with a stand-in CLI and check both hooks.
assert_authzed_hooks() {
  local install_hook="$1" upgrade_gate="$2" temp_dir="$3"
  local hook install_script install_output cli_path=/home/nextjs/authzed-cli/index.mjs
  for hook in "${install_hook}" "${upgrade_gate}"; do
    if grep --extended-regexp '"(sh|/bin/sh|bash)"|^[[:space:]]+- (sh|/bin/sh|bash)$' <<<"${hook}" >/dev/null; then
      echo "The AuthZed hook must not start a shell." >&2
      return 1
    fi
  done

  grep --fixed-strings 'command: ["node", "-e"]' <<<"${install_hook}" >/dev/null
  echo 'console.log(JSON.stringify(process.argv.slice(2)))' > "${temp_dir}/cli.mjs"
  install_script="$(sed -n '/^          args:$/,/^          [^ ]/s/^              //p' <<<"${install_hook}")"
  install_output="$(cd "${temp_dir}" && node -e "${install_script//$cli_path/.\/cli.mjs}")"
  if [[ "$install_output" != $'["upgrade","prepare"]\n["upgrade","check"]' ]]; then
    echo "Expected the rendered install hook to prepare and then check AuthZed." >&2
    return 1
  fi
}
