{{/*
The Service a host of the rate-limit URL names in this release's namespace: its first DNS label, without port
and path. Empty when the host is qualified with another namespace (`name.other.svc`) or lies outside the
cluster (`name.cache.example.com`): that is someone else's backend, whatever its first label.
A two-label host is `name.namespace`, or `pod.service` of the backend's own headless Service.
Takes (list host namespace stem), the stem being what every Service of the backend starts with.
*/}}
{{- define "formbricks.envoy.redisUrlService" -}}
{{- $labels := index . 0 | splitList "/" | first | splitList ":" | first | splitList "." -}}
{{- $namespace := index . 1 -}}
{{- $foreign := false -}}
{{- $svcAt := -1 -}}
{{- range $i, $label := $labels -}}{{- if and (eq $label "svc") (lt $svcAt 0) -}}{{- $svcAt = $i -}}{{- end -}}{{- end -}}
{{- if gt $svcAt 0 -}}
{{- $foreign = ne (index $labels (sub $svcAt 1)) $namespace -}}
{{- else if eq (len $labels) 2 -}}
{{- $foreign = and (ne (index $labels 1) $namespace) (not (hasPrefix (index . 2) (index $labels 1))) -}}
{{- else if ge (len $labels) 3 -}}
{{- $foreign = and (ne (index $labels 1) $namespace) (ne (index $labels 2) $namespace) -}}
{{- end -}}
{{- if not $foreign -}}{{- first $labels -}}{{- end -}}
{{- end -}}
