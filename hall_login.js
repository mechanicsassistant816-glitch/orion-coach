/* inlined on login page — no second .js fetch (Tailscale strips /coach on backend). */
(function () {
  var DEFAULT_GID = "2070";
  function apiUrl() {
    return location.origin + "/coach/api/login";
  }
  function showErr(msg) {
    var err = document.getElementById("err");
    err.textContent = msg;
    err.style.display = "block";
    var st = document.getElementById("status");
    if (st) { st.textContent = ""; st.style.display = "none"; }
  }
  function showStatus(msg) {
    var st = document.getElementById("status");
    if (!st) return;
    st.textContent = msg;
    st.style.display = "block";
    var err = document.getElementById("err");
    if (err) err.style.display = "none";
  }
  function startLogin() {
    var btn = document.getElementById("go");
    var account = document.getElementById("account").value.trim();
    var password = document.getElementById("password").value;
    if (!account || !password) {
      showErr("Account and password are required.");
      return;
    }
    btn.disabled = true;
    btn.textContent = "Signing in\u2026";
    showStatus("Contacting coach server\u2026");
    fetch(apiUrl(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ account: account, password: password, gid: DEFAULT_GID }),
    })
      .then(function (r) {
        return r.text().then(function (txt) {
          var j = null;
          try { j = JSON.parse(txt); } catch (e) {}
          return { status: r.status, j: j, txt: txt };
        });
      })
      .then(function (res) {
        btn.disabled = false;
        btn.textContent = "Play with coach";
        if (res.j && res.j.ok && res.j.redirect) {
          showStatus("Opening hall\u2026");
          location.href = res.j.redirect.charAt(0) === "/"
            ? (location.origin + res.j.redirect)
            : res.j.redirect;
          return;
        }
        if (res.j && res.j.error) {
          showErr(res.j.error);
          return;
        }
        showErr("Login failed (" + res.status + ").");
      })
      .catch(function (e) {
        btn.disabled = false;
        btn.textContent = "Play with coach";
        showErr("Cannot reach " + apiUrl() + ". Restart coach on the PC, then hard-refresh this page.");
      });
  }
  function wire() {
    var form = document.getElementById("f");
    var btn = document.getElementById("go");
    if (!form || !btn) {
      showErr("Login page failed to load. Hard-refresh or use /coach/login.html");
      return;
    }
    btn.addEventListener("click", function (ev) {
      ev.preventDefault();
      startLogin();
    });
    form.addEventListener("submit", function (ev) {
      ev.preventDefault();
      startLogin();
    });
  }
  wire();
})();
