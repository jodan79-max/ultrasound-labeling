// 標註檔（labels/<標註者>.csv）的讀寫邏輯。格式必須和電腦版（core/labels.py）完全一致：
// 欄位 image_id,item_id,quality,labeler,labeled_at,device,claimed_from,claim_reason；檔案開頭有 BOM；換行用 \r\n。
// claimed_from：這筆是「併入」自哪位標註者的檔案（沒有併入就留空）。
// claim_reason：併入時使用者選的理由：wrong_account（我用錯帳號登入，這筆本來就是我標的）／relay（這個檢查需要多人接力標註）。
// 這個檔案不依賴瀏覽器，所以可以單獨測試。
var LabelsLib = (function () {
  var FIELDS = ["image_id", "item_id", "quality", "labeler", "labeled_at", "device", "claimed_from", "claim_reason"];
  var CLAIM_REASONS = { wrong_account: "我使用錯誤帳號登入，這一筆標註應該是我標的", relay: "這個檢查需要多人接力標註" };

  // 讀 CSV 文字 → 物件陣列（支援引號、欄位內逗號與換行）
  function parse(text) {
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    var rows = [], row = [], cur = "", q = false;
    for (var i = 0; i < text.length; i++) {
      var c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; }
        else cur += c;
      } else if (c === '"') q = true;
      else if (c === ",") { row.push(cur); cur = ""; }
      else if (c === "\n" || c === "\r") {
        if (c === "\r" && text[i + 1] === "\n") i++;
        row.push(cur); cur = ""; rows.push(row); row = [];
      } else cur += c;
    }
    if (cur !== "" || row.length) { row.push(cur); rows.push(row); }
    if (!rows.length) return [];
    var head = rows[0];
    return rows.slice(1).filter(function (r) { return r.length > 1 || r[0] !== ""; }).map(function (r) {
      var o = {};
      head.forEach(function (h, k) { o[h] = r[k] === undefined ? "" : r[k]; });
      return o;
    });
  }

  function esc(v) {
    v = v === undefined || v === null ? "" : String(v);
    return /[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
  }

  // 物件陣列 → CSV 文字（BOM 開頭、\r\n 換行）
  function serialize(rows) {
    var lines = [FIELDS.join(",")];
    rows.forEach(function (r) { lines.push(FIELDS.map(function (f) { return esc(r[f]); }).join(",")); });
    return "﻿" + lines.join("\r\n") + "\r\n";
  }

  // 本地時間，格式和電腦版相同（例如 2026-12-26T12:19:14，不含時區）
  function nowIso(d) {
    d = d || new Date();
    var p = function (n) { return (n < 10 ? "0" : "") + n; };
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + "T" +
      p(d.getHours()) + ":" + p(d.getMinutes()) + ":" + p(d.getSeconds());
  }

  // 新增一筆標註（不改舊的，保留歷史方便稽核）；回傳新的陣列
  function addRow(rows, imageId, itemId, quality, labeler, device, now) {
    return rows.concat([{ image_id: imageId, item_id: itemId, quality: quality, labeler: labeler,
                          labeled_at: now || nowIso(), device: device || "mobile" }]);
  }

  // 同一張影像以最新的一行為準 → {image_id: row}
  function latest(rows) {
    var d = {};
    rows.forEach(function (r) { if (r.image_id) d[r.image_id] = r; });
    return d;
  }

  // 併入別份標註檔（例如同一個人先前在電腦版標的）：
  // 每一筆都改記在 myName 名下，保留原始標註時間，並在 claimed_from 記錄來源；
  // 已經併入過的筆（同影像、同細項、同品質、同時間、同來源）不會重複加入；
  // 合併後依標註時間排序（時間相同維持原順序），所以每張影像仍是「最新的一筆」為準。
  // 回傳 { rows: 合併後完整陣列, added: 新增幾筆 }
  function claim(myRows, otherRows, myName, fallbackFrom, reason) {
    var seen = {};
    myRows.forEach(function (r) { if (r.claimed_from) seen[[r.image_id, r.item_id, r.quality, r.labeled_at, r.claimed_from].join("|")] = true; });
    var out = myRows.slice(), added = 0;
    otherRows.forEach(function (r) {
      if (!r.image_id) return;
      var from = r.claimed_from || r.labeler || fallbackFrom || "";
      var key = [r.image_id, r.item_id, r.quality, r.labeled_at, from].join("|");
      if (seen[key]) return;
      seen[key] = true;
      out.push({ image_id: r.image_id, item_id: r.item_id, quality: r.quality, labeler: myName,
                 labeled_at: r.labeled_at, device: r.device || "", claimed_from: from, claim_reason: reason || "" });
      added++;
    });
    var idx = out.map(function (r, i) { return [r, i]; });
    idx.sort(function (a, b) { return a[0].labeled_at < b[0].labeled_at ? -1 : a[0].labeled_at > b[0].labeled_at ? 1 : a[1] - b[1]; });
    return { rows: idx.map(function (x) { return x[0]; }), added: added };
  }

  // 檔名用的安全名稱（和 core/storage.py 的 safe_name 相同規則）
  function safeName(s) { return (s || "unknown").replace(/[^A-Za-z0-9_\-@.]+/g, "_"); }

  return { FIELDS: FIELDS, parse: parse, serialize: serialize, nowIso: nowIso, addRow: addRow, latest: latest, claim: claim, safeName: safeName, CLAIM_REASONS: CLAIM_REASONS };
})();
if (typeof module !== "undefined") module.exports = LabelsLib;
