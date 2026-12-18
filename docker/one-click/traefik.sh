# Writes Traefik's static configuration. Both entry points refuse every encoded character Traefik can screen
# request paths for, as Traefik itself did by default until v3.6.7, and as its docs advise whenever a backend may
# decode them: otherwise a router matches one path and the backend acts on another. An encoded slash, for one,
# carried /api%2Fauth/... past the auth routers and their body cap (ENG-3977).
write_traefik_config() {
  local target_path="$1"
  local hsts_enabled="$2"
  local https_setup="$3"
  local email_address="$4"
  local http_redirection=""
  local hsts_middlewares=""
  local cert_resolver=""
  local certificates_resolvers=""
  local encoded_characters="encodedCharacters:
        allowEncodedSlash: false
        allowEncodedBackSlash: false
        allowEncodedNullCharacter: false
        allowEncodedSemicolon: false
        allowEncodedPercent: false
        allowEncodedQuestionMark: false
        allowEncodedHash: false"

  if [[ $hsts_enabled == "y" ]]; then
    hsts_middlewares="middlewares:
        - hstsHeader"
    http_redirection="redirections:
        entryPoint:
          to: websecure
          scheme: https
          permanent: true"
  fi

  if [[ $https_setup == "y" ]]; then
    cert_resolver="certResolver: default"
    certificates_resolvers="certificatesResolvers:
  default:
    acme:
      email: $email_address
      storage: acme.json
      caServer: "https://acme-v02.api.letsencrypt.org/directory"
      tlsChallenge: {}"
  fi

  cat <<EOT >"$target_path"
entryPoints:
  web:
    address: ":80"
    http:
      $http_redirection
      $encoded_characters
    transport:
      respondingTimeouts:
        readTimeout: 60s
  websecure:
    address: ":443"
    transport:
      respondingTimeouts:
        readTimeout: 60s
    http:
      tls:
        $cert_resolver
        options: default
      $hsts_middlewares
      $encoded_characters
providers:
  docker:
    watch: true
    exposedByDefault: false
  file:
    directory: /
$certificates_resolvers
EOT
}

add_formbricks_traefik_labels() {
  local compose_file="${1:-docker-compose.yml}"
  local formbricks_domain_name="$2"
  local formbricks_hsts_enabled="$3"
  local formbricks_https_setup="$4"
  local tmp_file="${compose_file}.tmp"

  if ! awk -v domain_name="$formbricks_domain_name" -v hsts_enabled="$formbricks_hsts_enabled" -v https_setup="$formbricks_https_setup" '
BEGIN { in_formbricks = 0; inserted = 0 }
/^  formbricks:$/ { in_formbricks = 1 }
in_formbricks && /^  [A-Za-z0-9_-]+:/ && !/^  formbricks:$/ { in_formbricks = 0 }
{
    if (in_formbricks && !inserted && $0 ~ /^    environment:$/) {
        print "    labels:"
        print "      - \"traefik.enable=true\""
        print "      - \"traefik.http.routers.formbricks.rule=Host(`" domain_name "`)\""
        print "      - \"traefik.http.routers.formbricks.entrypoints=websecure\""
        print "      - \"traefik.http.routers.formbricks.tls=true\""
        if (https_setup == "y") {
            print "      - \"traefik.http.routers.formbricks.tls.certresolver=default\""
        }
        print "      - \"traefik.http.services.formbricks.loadbalancer.server.port=3000\""
        print "      - \"traefik.http.routers.feedback-records-token.rule=Host(`" domain_name "`) && Path(`/api/v3/feedbackRecords/token`)\""
        print "      - \"traefik.http.routers.feedback-records-token.entrypoints=websecure\""
        print "      - \"traefik.http.routers.feedback-records-token.tls=true\""
        if (https_setup == "y") {
            print "      - \"traefik.http.routers.feedback-records-token.tls.certresolver=default\""
        }
        print "      - \"traefik.http.routers.feedback-records-token.service=formbricks\""
        print "      - \"traefik.http.routers.feedback-records-token.priority=200\""
        # Every /api/auth/* route answers anonymous callers, so Traefik refuses a request body over 1 MiB before it
        # reaches the app (ENG-3977): an edge ceiling, set above the 256 KiB auth limit in the app (ENG-3846). The
        # buffering middleware reads the whole request first (413 past maxRequestBodyBytes), so a slow sender ties
        # up Traefik, bounded by the entrypoint readTimeout, instead of the app. The in-memory request threshold is
        # pinned to the same 1 MiB, so no accepted request body spills to disk. Only auth routes get it (the imports
        # take up to 16 MiB). Priority 1000 beats the catch-all, whose default priority is the length of its Host()
        # rule: at most 261, for a 253-character domain.
        print "      - \"traefik.http.middlewares.auth-body-limit.buffering.maxRequestBodyBytes=1048576\""
        print "      - \"traefik.http.middlewares.auth-body-limit.buffering.memRequestBodyBytes=1048576\""
        print "      - \"traefik.http.routers.formbricks-auth.rule=Host(`" domain_name "`) && PathPrefix(`/api/auth`)\""
        print "      - \"traefik.http.routers.formbricks-auth.entrypoints=websecure\""
        print "      - \"traefik.http.routers.formbricks-auth.tls=true\""
        if (https_setup == "y") {
            print "      - \"traefik.http.routers.formbricks-auth.tls.certresolver=default\""
        }
        print "      - \"traefik.http.routers.formbricks-auth.service=formbricks\""
        print "      - \"traefik.http.routers.formbricks-auth.priority=1000\""
        print "      - \"traefik.http.routers.formbricks-auth.middlewares=auth-body-limit\""
        if (hsts_enabled == "y") {
            print "      - \"traefik.http.middlewares.hstsHeader.headers.stsSeconds=31536000\""
            print "      - \"traefik.http.middlewares.hstsHeader.headers.forceSTSHeader=true\""
            print "      - \"traefik.http.middlewares.hstsHeader.headers.stsPreload=true\""
            print "      - \"traefik.http.middlewares.hstsHeader.headers.stsIncludeSubdomains=true\""
        } else {
            print "      - \"traefik.http.routers.formbricks_http.entrypoints=web\""
            print "      - \"traefik.http.routers.formbricks_http.rule=Host(`" domain_name "`)\""
            print "      - \"traefik.http.routers.feedback-records-token-http.rule=Host(`" domain_name "`) && Path(`/api/v3/feedbackRecords/token`)\""
            print "      - \"traefik.http.routers.feedback-records-token-http.entrypoints=web\""
            print "      - \"traefik.http.routers.feedback-records-token-http.service=formbricks\""
            print "      - \"traefik.http.routers.feedback-records-token-http.priority=200\""
            print "      - \"traefik.http.routers.formbricks-auth-http.rule=Host(`" domain_name "`) && PathPrefix(`/api/auth`)\""
            print "      - \"traefik.http.routers.formbricks-auth-http.entrypoints=web\""
            print "      - \"traefik.http.routers.formbricks-auth-http.service=formbricks\""
            print "      - \"traefik.http.routers.formbricks-auth-http.priority=1000\""
            print "      - \"traefik.http.routers.formbricks-auth-http.middlewares=auth-body-limit\""
        }
        inserted = 1
    }
    print
}
END {
    if (!inserted) {
        exit 1
    }
}
' "$compose_file" >"$tmp_file"; then
    rm -f "$tmp_file"
    echo "❌ Failed to add Traefik labels to the formbricks service."
    return 1
  fi

  mv "$tmp_file" "$compose_file"
}
