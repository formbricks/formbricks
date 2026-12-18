{{/* Keep standalone Hub Jobs independent of volumes mounted only by the running Hub pods. */}}
{{- define "formbricks.hubJobVolumes" -}}
{{- $mountedNames := dict -}}
{{- range .Values.hub.migration.extraVolumeMounts -}}
  {{- $_ := set $mountedNames .name true -}}
{{- end -}}
{{- $volumes := list -}}
{{- range .Values.hub.extraVolumes -}}
  {{- if hasKey $mountedNames .name -}}
    {{- $volumes = append $volumes . -}}
  {{- end -}}
{{- end -}}
{{- with $volumes -}}
volumes:
  {{- toYaml . | nindent 2 }}
{{- end -}}
{{- end -}}
