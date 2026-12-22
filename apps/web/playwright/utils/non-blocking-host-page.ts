declare global {
  interface Window {
    __workspaceId: string;
    __hostEscapeDefaultPrevented: boolean | null;
    __hostChordDefaultPrevented: boolean | null;
    __cardRects: ({ x: number; y: number; width: number; height: number } | null)[];
  }
}

// `window.formbricks` is typed by @formbricks/js as optional; the spec has already waited for it.
export const trackAction = (key: string) => {
  if (!window.formbricks) throw new Error("Formbricks SDK is not loaded");
  return window.formbricks.track(key);
};

// Prose long enough that a drag across it selects an unmistakable number of characters.
export const HOST_PROSE =
  "The quick brown fox jumps over the lazy dog while the host page stays fully usable underneath.";

// One page per run — the workspace is injected per test with `page.addInitScript` rather
// than templated in, so only the configured app URL is interpolated into served HTML.
export const buildHostPage = (appUrl: string, scriptPath: string): string => `<!doctype html>
<html>
  <head>
    <script type="text/javascript">
      !(function () {
        var t = document.createElement("script");
        (t.type = "text/javascript"), (t.async = !0), (t.src = "${appUrl}${scriptPath}");
        t.onload = function () {
          window.formbricks.setup({ workspaceId: window.__workspaceId, appUrl: "${appUrl}" });
        };
        var e = document.getElementsByTagName("script")[0];
        e.parentNode.insertBefore(t, e);
      })();
    </script>
  </head>
  <body style="background-color: #fff; font-family: sans-serif">
    <p id="prose" style="max-width: 480px">${HOST_PROSE}</p>
    <input id="host-input" aria-label="Host input" />
    <textarea id="host-textarea" aria-label="Host textarea"></textarea>
    <button id="host-button" type="button" onclick="window.__hostButtonClicks=(window.__hostButtonClicks||0)+1">
      Host button
    </button>
    <script>
      window.__hostEscapeDefaultPrevented = null;
      window.__hostChordDefaultPrevented = null;

      // Stand in for a native SDK. Only the mobile SDKs pass \`onCardRectChange\` — a web host has
      // no use for it, since CSS pointer-events already keeps a no-overlay survey from swallowing
      // clicks. So there is no way to observe the contract through the normal widget path, and it
      // is wrapped here instead. Worth the artificiality: this exact contract silently stopped
      // firing for the Flutter SDK once (it scraped the DOM for the card, and an a11y fix moved the
      // attribute it matched on), and nothing failed anywhere until a user reported a dead survey.
      window.__cardRects = [];
      // Stand in for a native SDK. Only the mobile SDKs pass \`onCardRectChange\` — a web host has no
      // use for it, since CSS pointer-events already keeps a no-overlay survey from swallowing
      // clicks. So the contract cannot be observed through the normal widget path and is wrapped
      // here instead. Worth the artificiality: this contract silently stopped firing for the
      // Flutter SDK once (it scraped the DOM for the card, and an a11y fix moved the attribute it
      // matched on) and nothing failed anywhere until a user reported a dead survey.
      //
      // Installed as a setter rather than by polling for the global: js-core resolves its runtime
      // load and calls renderSurvey in the same microtask chain, so a \`setTimeout\` poll loses the
      // race and the first — only — render goes unwrapped.
      (function () {
        var runtime = null;
        Object.defineProperty(window, "formbricksSurveys", {
          configurable: true,
          get: function () {
            return runtime;
          },
          set: function (value) {
            if (value && value.renderSurvey && !value.__rectPatched) {
              value.__rectPatched = true;
              var original = value.renderSurvey.bind(value);
              value.renderSurvey = function (props) {
                return original(
                  Object.assign({}, props, {
                    onCardRectChange: function (rect) {
                      window.__cardRects.push(rect);
                    },
                  })
                );
              };
            }
            runtime = value;
          },
        });
      })();
      // Both reads are deferred to the next task. This listener is registered at page load
      // and the survey's on mount, so on the same target in the same phase they fire in
      // registration order — a synchronous read here always sees \`defaultPrevented === false\`
      // no matter what the survey does. The event object outlives dispatch, so a deferred
      // read observes the final state.
      document.addEventListener("keydown", function (e) {
        if (e.key === "Escape") {
          setTimeout(function () {
            window.__hostEscapeDefaultPrevented = e.defaultPrevented;
          }, 0);
        }
        if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
          // Read on the next task, not inline. Both this listener and the survey's live on
          // \`document\` in the bubble phase, and this one was registered first (page load vs
          // survey mount), so listeners fire in registration order and \`defaultPrevented\` is
          // still false at this point in dispatch no matter what the survey does. The event
          // object outlives dispatch, so a deferred read observes the final state.
          setTimeout(function () {
            window.__hostChordDefaultPrevented = e.defaultPrevented;
          }, 0);
        }
      });
    </script>
  </body>
</html>`;
