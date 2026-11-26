// The same skin as the MausBot app in this browser (it shares the origin, so the same "omb-skin" choice), applied
// before first paint. "system" follows the OS between Daylight and Midnight, as the app does.
(function () {
  var SKINS = ["midnight", "atelier", "foundry", "lagoon", "graphite", "linen", "dusk", "daylight", "meadow", "pop", "halloween", "diwali", "aurora"];
  var choice = "system";
  try { choice = localStorage.getItem("omb-skin") || "system"; } catch (e) { /* storage blocked */ }
  var dark = true;
  try { dark = matchMedia("(prefers-color-scheme: dark)").matches; } catch (e) { /* no matchMedia */ }
  document.documentElement.dataset.skin = SKINS.indexOf(choice) >= 0 ? choice : dark ? "midnight" : "daylight";
})();
