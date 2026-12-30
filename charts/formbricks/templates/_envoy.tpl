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

{{/*
Rate-limit rules that cap what one source IP may send to a route, whatever credentials the request carries.
They select on no header: a caller picks its own headers, and a selector would let it opt out of the ceiling.
`shared` with a stated `cost`, here the default, gives them a rate-limit call of their own: Envoy Gateway
separates the rules only when both are set. In one call with the per-key rules, an `x-api-key` that is not valid
UTF-8 would fail the whole call, and Envoy lets a request through when the call fails.
Their `x-ratelimit-*` response headers are off, so an API client keeps reading its own key's budget there.
IPv4 and IPv6 need a rule each, because a CIDR matches one family. HEAD is listed because Next.js answers it
with the GET handler. Empty when the ceiling is 0.
Takes (dict "context" $ "methods" list "path" dict), the path being a rule's `path` selector.
*/}}
{{- define "formbricks.envoy.sourceIpCeilingRules" -}}
{{- $requests := int64 .context.Values.envoy.formbricks.policies.apiKeyRoutesPerIpPerMinute -}}
{{- if gt $requests 0 -}}
{{- range $cidr := list "0.0.0.0/0" "::/0" }}
- clientSelectors:
    - sourceCIDR:
        type: Distinct
        value: {{ $cidr }}
      methods:
        {{- range $method := $.methods }}
        - value: {{ $method }}
        {{- end }}
      path:
        {{- toYaml $.path | nindent 8 }}
  limit:
    requests: {{ $requests }}
    unit: Minute
  shared: true
  cost:
    request:
      from: Number
      number: 1
  xRateLimitHeaders: "Off"
{{- end }}
{{- end -}}
{{- end -}}
