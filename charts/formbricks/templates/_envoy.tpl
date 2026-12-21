{{/*
The Service or pod a host of the rate-limit URL names in this release's namespace: its first DNS label, without
port and path. Empty for any other host, whatever its first label: that is someone else's backend.
In the cluster a Service is `name`, `name.namespace` or `name.namespace.svc` with the cluster's domain, and a pod
puts its own name in front of its headless Service's. `name.namespace.example.com` is none of them.
Takes (list host namespace services), the services being the names the backend's own Services can have.
*/}}
{{- define "formbricks.envoy.redisUrlService" -}}
{{- $labels := index . 0 | splitList "/" | first | splitList ":" | first | splitList "." -}}
{{- $namespace := index . 1 -}}
{{- $domain := rest $labels -}}
{{- if and $domain (ne (first $domain) $namespace) (has (first $domain) (index . 2)) -}}{{- $domain = rest $domain -}}{{- end -}}
{{- if or (not $domain) (and (eq (first $domain) $namespace) (or (eq (len $domain) 1) (eq (index $domain 1) "svc"))) -}}
{{- first $labels -}}
{{- end -}}
{{- end -}}
