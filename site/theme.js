/* Classic script in <head>: applies a saved theme before the first paint.
   The theme is the only thing this site stores. */
(function () {
  var root = document.documentElement;
  var dark = matchMedia("(prefers-color-scheme: dark)");
  var system = function () { return dark.matches ? "dark" : "light"; };
  var current = function () { return root.dataset.theme || system(); };

  try {
    var saved = localStorage.getItem("theme");
    if (saved === "light" || saved === "dark") root.dataset.theme = saved;
  } catch (error) { /* storage is blocked: follow the system */ }

  document.addEventListener("DOMContentLoaded", function () {
    var button = document.getElementById("themeToggle");
    var label = function () {
      button.setAttribute("aria-label", "Switch to " + (current() === "dark" ? "light" : "dark") + " theme");
    };
    button.addEventListener("click", function () {
      var next = current() === "dark" ? "light" : "dark";
      // Matching the system again means following it from now on.
      if (next === system()) delete root.dataset.theme;
      else root.dataset.theme = next;
      try {
        if (root.dataset.theme) localStorage.setItem("theme", next);
        else localStorage.removeItem("theme");
      } catch (error) { /* the choice lasts for this visit */ }
      label();
    });
    dark.addEventListener("change", label);
    label();
  });
})();
