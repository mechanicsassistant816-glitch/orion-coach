/* HTTPS hall: login socket must be wss://game.orionstars.vip:7878/ with subprotocol. */
(function () {
  var O = window.WebSocket;
  if (!O || window.__orionWsFix) return;
  window.__orionWsFix = true;
  function fixUrl(url) {
    if (typeof url !== "string") return url;
    if (/^ws:\/\/34\.213\.5\.211/i.test(url)) return "wss://game.orionstars.vip:7878/";
    if (/^wss?:\/\/game\.orionstars\.vip:8600/i.test(url)) return "wss://game.orionstars.vip:7878/";
    if (/^ws:\/\/game\.orionstars\.vip/i.test(url)) {
      return url.replace(/^ws:\/\/game\.orionstars\.vip:\d*/i, "wss://game.orionstars.vip:7878");
    }
    if (/^ws:\/\//i.test(url) && location.protocol === "https:") {
      return url.replace(/^ws:\/\//i, "wss://");
    }
    return url;
  }
  function W(url, protocols) {
    url = fixUrl(url);
    return protocols !== undefined ? new O(url, protocols) : new O(url);
  }
  W.prototype = O.prototype;
  W.CONNECTING = O.CONNECTING;
  W.OPEN = O.OPEN;
  W.CLOSING = O.CLOSING;
  W.CLOSED = O.CLOSED;
  window.WebSocket = W;
})();
