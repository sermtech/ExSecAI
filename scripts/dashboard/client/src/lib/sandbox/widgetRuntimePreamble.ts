// JS injected into TRUSTED widget iframes only. Defines window.exsecai as a
// promise-wrapped postMessage client to the parent (this dashboard). Untrusted
// (sandboxed) widgets never receive this preamble -- see widgetSrcdoc.ts.
//
// The marker and tag constants are owned here (not imported from
// widgetSrcdoc.ts) to avoid a circular module dependency between the two
// files; widgetSrcdoc.ts and runtimeBridge.ts both import them from here.

// Distinctive marker that identifies the injected runtime script in a
// widget's srcdoc.
export const PREAMBLE_MARKER = '__EXSECAI_WIDGET_RUNTIME__';

// Tag property used on postMessage envelopes between widget and parent.
export const EXSECAI_TAG = '__exsecai';

export const RUNTIME_PREAMBLE = `<script>
// ${PREAMBLE_MARKER}
(function () {
  var TAG = ${JSON.stringify(EXSECAI_TAG)};
  var pending = {};
  var seq = 0;

  window.addEventListener('message', function (event) {
    var data = event.data;
    if (!data || !data[TAG]) return;
    var entry = pending[data.id];
    if (!entry) return;
    delete pending[data.id];
    if (data.ok) {
      entry.resolve(data.result);
    } else {
      entry.reject(new Error(data.error));
    }
  });

  function call(method, params) {
    return new Promise(function (resolve, reject) {
      var id = 'req-' + (++seq) + '-' + Date.now();
      pending[id] = { resolve: resolve, reject: reject };
      var msg = {};
      msg[TAG] = true;
      msg.id = id;
      msg.method = method;
      msg.params = params;
      window.parent.postMessage(msg, '*');
    });
  }

  window.exsecai = { call: call };
})();
</script>`;
