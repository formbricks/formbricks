# Formbricks chart defaults

Edit the ordered YAML fragments here, then run `python3 charts/formbricks/scripts/generate-defaults.py`.
Helm still reads the conventional generated `values.yaml`; fragments are concatenated without changing
values, comments, ordering or Helm precedence. The render-validation job checks the generated file
before testing it, so a hand edit or stale generated default fails CI. Deployment-specific overrides
continue to use ordinary Helm values files and `--set`.
