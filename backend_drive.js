// Google Drive 資料來源：讀 02_研究資料 的影像清單與影像，並把標註存成 labels/<標註者>.csv。
// 提供和示範版（backend_demo.js）相同的動作：init / listImages / getUrl / loadMyLabels / saveLabel(s)。
//
// 安全原則：這支程式「只」存取名為 02_研究資料 的資料夾及其底下的檔案，
// 完全沒有任何讀取 01_原始資料 的動作。
var DriveBackend = (function () {
  var API = "https://www.googleapis.com/drive/v3";
  var UPLOAD = "https://www.googleapis.com/upload/drive/v3";
  var FOLDER = "application/vnd.google-apps.folder";
  var RESEARCH = "02_研究資料";
  // 舊模式（沒設 scriptUrl）：標註者自己寫 Drive，需要完整 drive 權限。
  // 路 B 模式（設了 scriptUrl）：標註由研究帳號的 Apps Script 代存，網頁只需要「唯讀」Drive 加信箱。
  var SCOPE = "https://www.googleapis.com/auth/drive https://www.googleapis.com/auth/userinfo.email";
  var SCOPE_READONLY = "https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/userinfo.email";

  // 查詢字串裡的單引號與反斜線要跳脫
  function qs(s) { return String(s).replace(/\\/g, "\\\\").replace(/'/g, "\\'"); }

  // 瀏覽器版的 Google 登入（Google Identity Services），回傳「取得 token」的函式。
  // interactive=true 會跳出登入視窗（必須在使用者點按鈕時呼叫）；false 則嘗試靜默更新。
  function googleTokenProvider(clientId, readonly) {
    var client = null;
    var SCOPE_USED = readonly ? SCOPE_READONLY : SCOPE;
    return function (interactive) {
      return new Promise(function (resolve, reject) {
        if (!client) {
          client = google.accounts.oauth2.initTokenClient({ client_id: clientId, scope: SCOPE_USED, callback: function () {} });
        }
        client.callback = function (r) {
          if (r.error) return reject(new Error("登入失敗：" + r.error));
          // Google 授權畫面的每一項權限都可以被取消勾選；少勾就會在讀 Drive 時出現 403
          if (!google.accounts.oauth2.hasGrantedAllScopes(r, SCOPE_USED.split(" ")[0], SCOPE_USED.split(" ")[1])) {
            return reject(new Error("授權不完整：請重新登入，並在 Google 的授權畫面把所有權限都勾選起來（特別是「Google 雲端硬碟」那一項）。"));
          }
          resolve(r.access_token);
        };
        client.error_callback = function (e) { reject(new Error("登入被取消或視窗被擋住（" + (e && e.type) + "）")); };
        client.requestAccessToken({ prompt: interactive ? "select_account" : "" });
      });
    };
  }

  // opts.getToken(interactive) → Promise<token>；opts.fetch 可換成假的（測試用）
  function create(opts) {
    var fetchFn = opts.fetch || function () { return window.fetch.apply(window, arguments); };
    var token = null;
    var S = { root: null, labelsFolder: null, labelsFile: null, email: "", rows: [], fileIds: {}, urls: {}, urlOrder: [] };
    var queue = Promise.resolve();   // 存檔排隊，避免兩次存檔同時覆蓋
    var viaScript = !!opts.scriptUrl;   // 路 B：標註改由 Apps Script 代存

    // 呼叫 Apps Script（text/plain 免預檢）。憑證過期時靜默更新後重試一次。
    var SCRIPT_ERRORS = {
      not_in_list: "你的帳號不在標註者名單內，請聯絡管理者（把你登入用的 Google 信箱告訴管理者）。",
      reason_required: "併入前必須選擇理由。", self_claim: "不能併入自己的標註檔。", source_not_found: "找不到要併入的標註檔，請重新整理。",
      wrong_client: "登入憑證不是發給這個網頁的，請重新整理後再登入。",
      token_invalid: "登入憑證無效，請重新登入。", token_expired: "登入已過期，請重新登入。",
      no_email_scope: "授權不完整：請重新登入，並勾選「查看你的電子郵件」。",
      email_unverified: "這個 Google 帳號的信箱尚未驗證。",
      busy: "伺服器忙碌中，稍後會自動重試。", admin_folder_missing: "研究帳號缺少 _管理 資料夾，請聯絡管理者。"
    };
    async function script(body, retried) {
      if (!token) token = await opts.getToken(true);
      var r = await fetchFn(opts.scriptUrl, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify(Object.assign({ token: token }, body)) });
      if (!r.ok) throw new Error("存檔伺服器回應錯誤 " + r.status);
      var j = await r.json();
      if (!j.ok && (j.error === "token_invalid" || j.error === "token_expired") && !retried) {
        token = await opts.getToken(false);
        return script(body, true);
      }
      if (!j.ok) { var e = new Error(SCRIPT_ERRORS[j.error] || ("存檔失敗：" + j.error)); e.code = j.error; throw e; }
      return j;
    }

    async function api(url, init, retried) {
      if (!token) token = await opts.getToken(true);
      init = init || {};
      init.headers = Object.assign({}, init.headers, { Authorization: "Bearer " + token });
      var r = await fetchFn(url, init);
      if (r.status === 401 && !retried) {          // token 過期（約 1 小時）：靜默更新後重試一次
        token = await opts.getToken(false);
        return api(url, init, true);
      }
      if (!r.ok) {
        var t = ""; try { t = (await r.text()).slice(0, 200); } catch (e) {}
        var what = String(url).replace(/^https:\/\/www\.googleapis\.com/, "").split("?")[0].replace(/\/files\/[^/]+/, "/files/…");
        throw new Error("Google 回應錯誤 " + r.status + "（" + what + "）" + t);
      }
      return r;
    }

    // 列出符合條件的檔案（自動翻頁）
    async function list(q) {
      var out = [], page = "";
      do {
        var url = API + "/files?q=" + encodeURIComponent(q) +
          "&fields=" + encodeURIComponent("nextPageToken,files(id,name,mimeType)") +
          "&pageSize=1000&supportsAllDrives=true&includeItemsFromAllDrives=true" +
          (page ? "&pageToken=" + encodeURIComponent(page) : "");
        var j = await (await api(url)).json();
        out = out.concat(j.files || []);
        page = j.nextPageToken;
      } while (page);
      return out;
    }

    async function child(parentId, name, mime) {
      var q = "'" + qs(parentId) + "' in parents and name='" + qs(name) + "' and trashed=false" +
        (mime ? " and mimeType='" + mime + "'" : "");
      var f = await list(q);
      return f[0] || null;
    }

    async function readText(id) {
      return await (await api(API + "/files/" + id + "?alt=media&supportsAllDrives=true")).text();
    }

    async function makeFolder(parentId, name) {
      var r = await api(API + "/files?supportsAllDrives=true&fields=id,name", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name, mimeType: FOLDER, parents: [parentId] }) });
      return await r.json();
    }

    // 新增（multipart）或覆蓋（PATCH）一個文字檔
    async function putText(existing, parentId, name, text) {
      if (existing) {
        var r = await api(UPLOAD + "/files/" + existing.id + "?uploadType=media&supportsAllDrives=true&fields=id,name", {
          method: "PATCH", headers: { "Content-Type": "text/csv; charset=UTF-8" }, body: text });
        return await r.json();
      }
      var b = "----ultrasound" + Date.now();
      var body = "--" + b + "\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n" +
        JSON.stringify({ name: name, parents: [parentId], mimeType: "text/csv" }) + "\r\n" +
        "--" + b + "\r\nContent-Type: text/csv; charset=UTF-8\r\n\r\n" + text + "\r\n--" + b + "--";
      var r2 = await api(UPLOAD + "/files?uploadType=multipart&supportsAllDrives=true&fields=id,name", {
        method: "POST", headers: { "Content-Type": "multipart/related; boundary=" + b }, body: body });
      return await r2.json();
    }

    return {
      name: "Google Drive（02_研究資料）",

      // 登入、找到 02_研究資料、讀自己的標註檔
      async init() {
        token = await opts.getToken(true);
        if (viaScript) {
          // 路 B：先問 Apps Script「我是誰、在不在名單」並取回自己的標註；之後只用唯讀權限讀影像
          var me = await script({ action: "load" });
          S.email = me.alias;                           // 標註者代號（不是信箱）
          S.rows = LabelsLib.parse(me.csv || "");
          var rts = await list("name='" + RESEARCH + "' and mimeType='" + FOLDER + "' and trashed=false");
          if (!rts.length) throw new Error("找不到「" + RESEARCH + "」。請確認管理者已把這個資料夾共用給你的 Google 帳號。");
          S.root = rts[0]; S.labelsFolder = null; S.labelsFile = null;
          return { labeler: S.email };
        }
        var who = await (await api("https://www.googleapis.com/oauth2/v3/userinfo")).json();
        S.email = who.email || "";
        if (!S.email) throw new Error("讀不到你的 Google 信箱，無法記錄標註者");
        var roots = await list("name='" + RESEARCH + "' and mimeType='" + FOLDER + "' and trashed=false");
        if (!roots.length) throw new Error("找不到「" + RESEARCH + "」。請確認管理者已把這個資料夾共用給你的 Google 帳號。");
        S.root = roots[0];
        S.labelsFolder = await child(S.root.id, "labels", FOLDER);
        S.labelsFile = null; S.rows = [];
        if (S.labelsFolder) {
          S.labelsFile = await child(S.labelsFolder.id, LabelsLib.safeName(S.email) + ".csv");
          if (S.labelsFile) S.rows = LabelsLib.parse(await readText(S.labelsFile.id));
        }
        return { labeler: S.email };
      },

      // 讀 manifest.csv，找出每張遮蔽影像在 Drive 裡的檔案
      async listImages() {
        var mf = await child(S.root.id, "manifest.csv");
        if (!mf) throw new Error("02_研究資料 裡還沒有 manifest.csv，請先在電腦版匯出研究資料。");
        var man = LabelsLib.parse(await readText(mf.id));
        var imagesFolder = await child(S.root.id, "images", FOLDER);
        var cache = {}, out = [], missing = 0;
        async function folderId(parent, name) {
          var k = parent + "/" + name;
          if (!(k in cache)) { var f = await child(parent, name, FOLDER); cache[k] = f ? f.id : null; }
          return cache[k];
        }
        var byExam = {};
        man.forEach(function (r) { (byExam[r.patient_code + "/" + r.exam_code] = byExam[r.patient_code + "/" + r.exam_code] || []).push(r); });
        for (var key of Object.keys(byExam)) {
          var parts = key.split("/"), files = {};
          var pid = imagesFolder ? await folderId(imagesFolder.id, parts[0]) : null;
          var eid = pid ? await folderId(pid, parts[1]) : null;
          if (eid) (await list("'" + qs(eid) + "' in parents and mimeType='image/png' and trashed=false")).forEach(function (f) { files[f.name] = f.id; });
          byExam[key].forEach(function (r) {
            var fid = files[r.image_id + ".png"];
            if (fid) { S.fileIds[r.image_id] = fid; out.push({ id: r.image_id, exam: r.exam_code, ga: r.ga_days }); } else missing++;
          });
        }
        this.missing = missing;
        return out;
      },

      // 下載一張影像並轉成可顯示的網址（暫存最近 20 張）
      async getUrl(img) {
        var id = img.id;
        if (S.urls[id]) return S.urls[id];
        var blob = await (await api(API + "/files/" + S.fileIds[id] + "?alt=media&supportsAllDrives=true")).blob();
        S.urls[id] = URL.createObjectURL(blob);
        S.urlOrder.push(id);
        if (S.urlOrder.length > 20) { var old = S.urlOrder.shift(); URL.revokeObjectURL(S.urls[old]); delete S.urls[old]; }
        return S.urls[id];
      },

      async loadMyLabels() { return LabelsLib.latest(S.rows); },

      // 列出「別人名下」的標註檔：標註者名稱、影像張數、以及還沒併入我帳號的筆數（pending）
      async listOtherLabelFiles() {
        if (viaScript) {          // 路 B：由 Apps Script 列出其他標註者的檔案（代號與張數；看不到內容）
          var lo = await script({ action: "list_others" });
          return lo.others.map(function (o) { return { id: o.source, labeler: o.labeler, count: o.count, pending: o.pending }; });
        }
        if (!S.labelsFolder) return [];
        var files = await list("'" + qs(S.labelsFolder.id) + "' in parents and trashed=false");
        var out = [];
        for (var f of files) {
          if (!/\.csv$/i.test(f.name) || (S.labelsFile && f.id === S.labelsFile.id)) continue;
          var rows = LabelsLib.parse(await readText(f.id));
          var who = (rows.find(function (r) { return r.labeler; }) || {}).labeler || f.name.replace(/\.csv$/i, "");
          var total = Object.keys(LabelsLib.latest(rows)).length;
          if (total) out.push({ id: f.id, labeler: who, count: total, pending: LabelsLib.claim(S.rows, rows, S.email, who).added });
        }
        return out;
      },

      // 把某份標註檔併入我的帳號（保留原始時間，記錄來源；重複併入不會重複加）。回傳新增幾筆
      // reason：併入理由（一定要有）：wrong_account＝我用錯帳號登入；relay＝多人接力標註
      claimLabels(fileId, reason) {
        if (!reason || !LabelsLib.CLAIM_REASONS[reason]) return Promise.reject(new Error("併入前必須選擇理由"));
        if (viaScript) {          // 路 B：由 Apps Script 在研究帳號端併入，成功後以伺服器回傳的內容為準
          var sj = queue.then(async function () {
            var r = await script({ action: "claim", source: fileId, reason: reason });
            S.rows = LabelsLib.parse(r.csv || "");
            return r.added;
          });
          queue = sj.catch(function () {});
          return sj;
        }
        var job = queue.then(async function () {
          if (S.labelsFile) S.rows = LabelsLib.parse(await readText(S.labelsFile.id));
          var rows = LabelsLib.parse(await readText(fileId));
          var who = (rows.find(function (r) { return r.labeler; }) || {}).labeler || "";
          var c = LabelsLib.claim(S.rows, rows, S.email, who, reason);
          if (!c.added) return 0;
          if (!S.labelsFolder) S.labelsFolder = await makeFolder(S.root.id, "labels");
          var f = await putText(S.labelsFile, S.labelsFolder.id, LabelsLib.safeName(S.email) + ".csv", LabelsLib.serialize(c.rows));
          S.labelsFile = { id: f.id, name: f.name };
          S.rows = c.rows;
          return c.added;
        });
        queue = job.catch(function () {});
        return job;
      },

      // 新增一筆標註並存回 Drive
      saveLabel(imageId, itemId, quality) { return this.saveLabels([{ imageId: imageId, itemId: itemId, quality: quality }]); },

      // 一次新增多筆標註（只讀回一次、上傳一次；排隊執行；失敗時不留下半批資料）
      // items = [{imageId, itemId, quality, at}]；at 是使用者按下的時間，沒給就用現在
      saveLabels(items) {
        if (viaScript) {          // 路 B：整批送給 Apps Script，成功後才記在本機（失敗時不留下半批）
          var sjob = queue.then(async function () {
            await script({ action: "save", items: items });
            var rows = S.rows;
            items.forEach(function (it) { rows = LabelsLib.addRow(rows, it.imageId, it.itemId, it.quality, S.email, "mobile", it.at); });
            S.rows = rows;
          });
          queue = sjob.catch(function () {});
          return sjob;
        }
        var job = queue.then(async function () {
          // 先讀回 Drive 上最新的檔案再附加：同一個帳號若同時用手機和平板，才不會互相蓋掉
          if (S.labelsFile) S.rows = LabelsLib.parse(await readText(S.labelsFile.id));
          var rows = S.rows;
          items.forEach(function (it) { rows = LabelsLib.addRow(rows, it.imageId, it.itemId, it.quality, S.email, "mobile", it.at); });
          var text = LabelsLib.serialize(rows);
          if (!S.labelsFolder) S.labelsFolder = await makeFolder(S.root.id, "labels");
          var f = await putText(S.labelsFile, S.labelsFolder.id, LabelsLib.safeName(S.email) + ".csv", text);
          S.labelsFile = { id: f.id, name: f.name };
          S.rows = rows;
        });
        queue = job.catch(function () {});   // 一次失敗不要卡住後面的存檔
        return job;
      },
    };
  }

  return { create: create, googleTokenProvider: googleTokenProvider, SCOPE: SCOPE };
})();
