/* Proxied /coach/h: hall config XHR uses wrong .../orionstars777/plat/ prefix. */
(function () {
  var open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    var rest = Array.prototype.slice.call(arguments, 2);
    if (typeof url === "string") {
      url = url.replace(/(\/hot_play\/)[^/]+(\/plat\/)/, "$1$2");
    }
    return open.apply(this, [method, url].concat(rest));
  };
})();
