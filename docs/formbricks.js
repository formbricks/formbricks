(function () {
  var appUrl = "https://app.formbricks.com"; // use PUBLIC_URL if you are using multi-domain setup, otherwise use WEBAPP_URL
  var workspaceId = "clgwcwp4z000lpf0hur7pzbuv";

  // The docs can go live before Cloud serves the web shell (Formbricks 6.3+), so a failed load falls
  // back to the older script.
  function load(src, onError) {
    var t = document.createElement("script");
    t.type = "text/javascript";
    t.async = !0;
    t.src = src;
    t.addEventListener("load", function () {
      if (window.formbricks) window.formbricks.setup({ workspaceId: workspaceId, appUrl: appUrl });
    });
    if (onError) t.addEventListener("error", onError);

    var e = document.getElementsByTagName("script")[0];
    e.parentNode.insertBefore(t, e);
  }

  load(appUrl + "/js/sdk/web.umd.cjs", function () {
    load(appUrl + "/js/formbricks.umd.cjs");
  });
})();
