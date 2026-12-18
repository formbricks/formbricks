# One-click installer and updater

Edit the Bash sources here. The files under `install/` share the scope of
`install_formbricks`. The build script lists the sections in execution order.

From the repository root, run `bash docker/one-click/build.sh` and commit
`docker/formbricks.sh` alongside the source changes. The stable download URL serves
that file directly. Operators need only the single script.

`bash docker/one-click/build.sh --check` checks Bash syntax and compares the build
with the committed download. The Docker test suite runs this check and exercises
the assembled script.
