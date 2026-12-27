// 示範模式的資料來源：用程式畫出來的假影像，標註只存在這支手機的瀏覽器裡，不連任何網路。
// 之後接 Google Drive 時，會另外寫一個 backend_drive.js，提供一模一樣的四個動作。
var DemoBackend = (function () {
  var KEY = "demo_label_rows";
  var N = 12;

  // 畫一張假的「超音波」影像（只有色塊和編號，沒有任何人的資料）
  function fakeImage(i) {
    var c = document.createElement("canvas");
    c.width = 800; c.height = 600;
    var g = c.getContext("2d");
    var grad = g.createRadialGradient(400, 300, 20, 400, 300, 360);
    grad.addColorStop(0, "hsl(" + (i * 37 % 360) + ",15%,55%)");
    grad.addColorStop(1, "#050505");
    g.fillStyle = grad; g.fillRect(0, 0, 800, 600);
    g.fillStyle = "#cfd8dc"; g.font = "bold 44px sans-serif";
    g.fillText("DEMO " + String(i).padStart(3, "0"), 40, 80);
    return c.toDataURL("image/jpeg", 0.8);
  }

  // 示範用：假裝這是「同一個人先前在電腦版標的」另一份標註檔
  var OTHER = [
    { image_id: "DEMO-001", item_id: "BR_TV", quality: "good", labeler: "Dr. Demo", labeled_at: "2026-12-01T09:00:00", device: "desktop" },
    { image_id: "DEMO-002", item_id: "BR_TC", quality: "ok", labeler: "Dr. Demo", labeled_at: "2026-12-01T09:00:10", device: "desktop" },
    { image_id: "DEMO-003", item_id: "OTHER", quality: "poor", labeler: "Dr. Demo", labeled_at: "2026-12-01T09:00:20", device: "desktop" },
  ];

  function loadRows() {
    try { return JSON.parse(localStorage.getItem(KEY) || "[]"); } catch (e) { return []; }
  }
  function saveRows(rows) {
    try { localStorage.setItem(KEY, JSON.stringify(rows)); } catch (e) { /* 私密瀏覽可能不能存 */ }
  }

  return {
    name: "示範模式（假影像，標註只存在這個瀏覽器）",
    async init() { return { labeler: "Demo" }; },
    async listImages() {
      var out = [];
      // 示範：前 7 張是第一次檢查（孕週 22w3d），後 5 張是第二次檢查（孕週 24w0d）
      for (var i = 1; i <= N; i++) out.push({ id: "DEMO-" + String(i).padStart(3, "0"), url: fakeImage(i),
        exam: i <= 7 ? "DEMO-E01" : "DEMO-E02", ga: i <= 7 ? "157" : "168" });
      return out;
    },
    async getUrl(img) { return img.url; },
    async listOtherLabelFiles() {
      var c = LabelsLib.claim(loadRows(), OTHER, "Demo", "Dr. Demo");
      return [{ id: "demo-other", labeler: "Dr. Demo", count: 3, pending: c.added }];
    },
    async claimLabels(id, reason) {
      if (!reason || !LabelsLib.CLAIM_REASONS[reason]) throw new Error("併入前必須選擇理由");
      var c = LabelsLib.claim(loadRows(), OTHER, "Demo", "Dr. Demo", reason);
      if (c.added) saveRows(c.rows);
      return c.added;
    },
    async loadMyLabels() { return LabelsLib.latest(loadRows()); },
    async saveLabel(imageId, itemId, quality) { return this.saveLabels([{ imageId: imageId, itemId: itemId, quality: quality }]); },
    async saveLabels(items) {
      var rows = loadRows();
      items.forEach(function (it) { rows = LabelsLib.addRow(rows, it.imageId, it.itemId, it.quality, "Demo", "mobile", it.at); });
      saveRows(rows);
    },
    // 示範用：把目前的標註檔內容取出，方便檢查格式
    exportCsv() { return LabelsLib.serialize(loadRows()); },
  };
})();
