{{/* Policy credentials have their own secret: old auth secrets need no new key during upgrade. */}}
{{- define "formbricks.taxonomyOrganizationPolicySecretName" -}}
{{- default (printf "%s-taxonomy-policy" (include "formbricks.name" .) | trunc 63 | trimSuffix "-") .Values.taxonomy.organizationPolicy.existingSecret -}}
{{- end }}

{{- define "formbricks.taxonomyOrganizationPolicyToken" -}}
{{- $key := .Values.taxonomy.organizationPolicy.tokenKey -}}
{{- $secret := (lookup "v1" "Secret" .Release.Namespace (include "formbricks.taxonomyOrganizationPolicySecretName" .)) -}}
{{- $data := dig "data" dict $secret -}}
{{- if index $data $key -}}
{{- index $data $key | b64dec -}}
{{- else -}}
{{- randAlphaNum 48 -}}
{{- end -}}
{{- end }}

{{- define "formbricks.taxonomyOrganizationPolicyEnv" -}}
{{- $root := .root -}}
{{- if and $root.Values.taxonomy.enabled $root.Values.taxonomy.autoConfigureHub }}
{{- if .worker }}
{{- $policyURL := default (index $root.Values.hub.env "TAXONOMY_ORGANIZATION_POLICY_URL") (index $root.Values.hub.worker.env "TAXONOMY_ORGANIZATION_POLICY_URL") }}
{{- if $policyURL }}
{{- include "formbricks.envVar" (dict "name" "TAXONOMY_ORGANIZATION_POLICY_URL" "value" $policyURL "context" $root) }}
{{- else }}
{{- $basePath := default "" (index $root.Values.deployment.env "BASE_PATH") }}
{{- if not (kindIs "string" $basePath) }}
{{- fail "Set hub.worker.env.TAXONOMY_ORGANIZATION_POLICY_URL when BASE_PATH uses valueFrom" }}
{{- end }}
- name: TAXONOMY_ORGANIZATION_POLICY_URL
  value: {{ printf "http://%s:%s%s/api/v1/hub/taxonomy-policy" (include "formbricks.name" $root) (toString $root.Values.deployment.ports.http.containerPort) (trimSuffix "/" $basePath) | quote }}
{{- end }}
{{- end }}
- name: TAXONOMY_ORGANIZATION_POLICY_TOKEN
  valueFrom:
    secretKeyRef:
      name: {{ include "formbricks.taxonomyOrganizationPolicySecretName" $root }}
      key: {{ required "taxonomy.organizationPolicy.tokenKey must not be empty" $root.Values.taxonomy.organizationPolicy.tokenKey | quote }}
{{- end }}
{{- end }}

{{- define "formbricks.taxonomyWorkerEnvManaged" -}}
{{- if or (include "formbricks.taxonomyHubEnvManaged" .) (has .key (list "TAXONOMY_ORGANIZATION_POLICY_URL" "TAXONOMY_ORGANIZATION_POLICY_TOKEN")) -}}
true
{{- end -}}
{{- end }}
