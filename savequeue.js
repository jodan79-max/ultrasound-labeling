// 背景存檔佇列：使用者標完一張就立刻跳下一張，存檔在背景進行。
//  - add() 立刻回傳，不等網路
//  - 等待中的標註會合併成一次傳送（連續標註時比一張一次快）
//  - 傳送失敗會自動重試（預設間隔 1 秒、3 秒、8 秒）；仍失敗就留在「未存成功」清單，可手動重試
//  - 順序一律照標註的先後；同一張影像標兩次，以較晚的為準
// 不依賴瀏覽器，所以可以單獨測試。
var SaveQueue = (function () {
  // backend 需提供 saveLabels(items) → Promise；items = [{imageId, itemId, quality, at}]
  function create(backend, opts) {
    opts = opts || {};
    var delays = opts.delays || [1000, 3000, 8000];
    var sleep = opts.sleep || function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
    var now = opts.now || function () { return LabelsLib.nowIso(); };
    var pending = [], inflight = [], failed = [], saved = 0, running = null, lastError = "";

    function state() {
      return { pending: pending.length + inflight.length, failed: failed.length, saved: saved, lastError: lastError };
    }
    function notify() { if (opts.onChange) opts.onChange(state()); }

    async function sendWithRetry(batch) {
      for (var a = 0; ; a++) {
        try { await backend.saveLabels(batch); return; }
        catch (e) {
          lastError = e && e.message ? e.message : String(e);
          if (a >= delays.length) throw e;
          await sleep(delays[a]);
        }
      }
    }

    async function drain() {
      while (pending.length) {
        var batch = pending.splice(0, pending.length);   // 把目前等待中的全部合併成一次傳送
        inflight = batch; notify();
        try { await sendWithRetry(batch); saved += batch.length; lastError = ""; }
        catch (e) { failed = failed.concat(batch); }
        inflight = []; notify();
      }
    }

    function kick() {
      if (!running) running = drain().then(function () { running = null; }, function () { running = null; });
      return running;
    }

    return {
      // 加入一筆標註；立刻回傳，不等網路
      add: function (imageId, itemId, quality) {
        pending.push({ imageId: imageId, itemId: itemId, quality: quality, at: now() });
        notify(); kick();
      },
      // 手動重試先前失敗的標註（維持原本的先後順序）
      retry: function () {
        pending = failed.concat(pending); failed = [];
        notify(); return kick() || Promise.resolve();
      },
      // 等到目前所有傳送都結束（成功或最終失敗）
      flush: async function () { while (running) await running; },
      hasUnsaved: function () { return pending.length + inflight.length + failed.length > 0; },
      state: state,
    };
  }
  return { create: create };
})();
if (typeof module !== "undefined") module.exports = SaveQueue;
