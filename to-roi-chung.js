// Phần dùng chung của app Phát tờ rơi: tính khoảng cách, kiểm tra nhân viên có đứng đúng điểm không, lưu / đọc dữ liệu.
const TR = (() => {
  const GAP_MS = 90 * 1000;     // quá thời gian này không có vị trí = mất tín hiệu
  const LOST_MS = 150 * 1000;   // đang chạy ca mà quá thời gian này chưa có vị trí mới = báo mất tín hiệu
  const MAX_ACC = 60;           // GPS sai số lớn hơn mức này (mét) thì không dùng để chấm
  const JUMP_KMH = 150;         // vị trí "nhảy" nhanh hơn mức này = nghi giả GPS
  const DEF_R = 50, DEF_MIN = 10; // bán kính (m) và số phút phải ở lại mặc định của mỗi điểm

  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const rad = x => x * Math.PI / 180;
  function dist(a, b) {
    const h = Math.sin(rad(b[0] - a[0]) / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(rad(b[1] - a[1]) / 2) ** 2;
    return 12742000 * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  const fmtDur = ms => { const m = Math.floor(ms / 60000), s = Math.round(ms / 1000) % 60; return m >= 60 ? `${Math.floor(m / 60)} giờ ${m % 60} phút` : m ? `${m} phút${s >= 10 && m < 10 ? ' ' + s + ' giây' : ''}` : `${s} giây`; };
  const fmtDist = m => m < 1000 ? Math.round(m) + ' m' : (m / 1000).toFixed(1) + ' km';
  const fmtTime = t => new Date(t).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
  const norm = s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/đ/g, 'd').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

  /* ---------- Chấm: nhân viên có đứng đúng điểm và đủ thời gian không ----------
     raw: [{t (ms), lat, lng, acc}]   targets: [{lat, lng, r (m), min (phút)}]  */
  function analyze(raw, targets, now = Date.now(), ended = false) {
    const pts = raw.filter(p => !(p.acc > MAX_ACC)).sort((a, b) => a.t - b.t).map(p => ({ ...p }));
    const res = targets.map(() => ({ first: null, last: null, dwell: 0, n: 0, uniq: new Set() }));
    const gaps = [], jumps = [];
    let meters = 0;
    pts.forEach((p, i) => {
      const prev = i ? pts[i - 1] : null, joined = prev && p.t - prev.t <= GAP_MS;
      if (prev && !joined) gaps.push({ start: prev.t, end: p.t, ll: [prev.lat, prev.lng] });
      if (joined) {
        const d = dist([prev.lat, prev.lng], [p.lat, p.lng]), kmh = d / Math.max(1, (p.t - prev.t) / 1000) * 3.6;
        if (d > 300 && kmh > JUMP_KMH) jumps.push({ t: p.t, ll: [p.lat, p.lng], d });
        else if (d >= 10) meters += d;
      }
      p.in = targets.map((g, k) => {
        const inside = dist([p.lat, p.lng], [g.lat, g.lng]) <= (g.r || DEF_R), r = res[k];
        if (inside) {
          r.n++; r.uniq.add(p.lat + ',' + p.lng);
          if (r.first == null) r.first = p.t;
          r.last = p.t;
          if (joined && prev.in[k]) r.dwell += p.t - prev.t;
        }
        return inside;
      });
    });
    const L = pts[pts.length - 1] || null;
    const live = L && !ended && now - L.t <= LOST_MS;
    const stops = targets.map((g, k) => {
      const r = res[k], need = (g.min ?? DEF_MIN) * 60000;
      const here = !!(live && L.in[k]);
      const done = r.dwell >= need;
      const frozen = r.n >= 15 && r.uniq.size <= 2; // GPS thật luôn rung nhẹ, đứng im tuyệt đối là bất thường
      return { first: r.first, last: r.last, dwell: r.dwell, need, here, done, frozen, status: done ? 'done' : here ? 'here' : r.first ? 'part' : 'wait' };
    });
    let state = 'waiting';
    if (ended) state = 'ended';
    else if (L) state = now - L.t > LOST_MS ? 'lost' : 'live';
    const tail = L && !ended && now - L.t > GAP_MS ? now - L.t : 0;
    return { pts, stops, gaps, jumps, meters, last: L, state, lostSince: state === 'lost' ? now - L.t : 0,
      doneCount: stops.filter(s => s.done).length, frozen: stops.some(s => s.frozen),
      lostMs: gaps.reduce((s, g) => s + g.end - g.start, 0) + tail };
  }

  /* ---------- Đọc tọa độ ---------- */
  function parseCoords(s) {
    const m = String(s || '').trim().match(/^(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)$/);
    return m && Math.abs(+m[1]) <= 90 && Math.abs(+m[2]) <= 180 ? [+m[1], +m[2]] : null;
  }
  function coordsFromLink(u) {
    for (const p of [/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/, /@(-?\d+\.\d+),(-?\d+\.\d+)/, /[?&](?:q|query|ll|destination|center)=(-?\d+\.\d+)(?:,|%2C)(-?\d+\.\d+)/]) {
      const m = String(u || '').match(p);
      if (m) return [+m[1], +m[2]];
    }
    return null;
  }
  const inVN = ll => ll && ll[0] >= 8 && ll[0] <= 24.5 && ll[1] >= 102 && ll[1] <= 110.5;
  // Các dòng Excel -> điểm phát. Cột: tên, địa chỉ, tọa độ (hoặc lat + lng, hoặc link Maps), bán kính, số phút, nhân viên (đều không bắt buộc, trừ tọa độ)
  function rowsToPoints(rows) {
    const findLL = c => parseCoords(c) && String(c).includes('.') ? parseCoords(c) : coordsFromLink(c);
    const head = (rows[0] || []).map(norm);
    const col = (...n) => head.findIndex(h => n.includes(h));
    const iLat = col('lat', 'latitude', 'vi_do'), iLng = col('lng', 'long', 'lon', 'longitude', 'kinh_do');
    const iName = col('ten', 'name', 'ten_diem', 'diem', 'dia_diem'), iAddr = col('dia_chi', 'address', 'diachi');
    const iR = col('ban_kinh', 'bk', 'radius', 'ban_kinh_m'), iMin = col('phut', 'so_phut', 'thoi_gian', 'min', 'thoi_gian_phut');
    const iNote = col('ghi_chu', 'note', 'tuyen_duong', 'khu_vuc', 'khu_vuc_dia_diem', 'tuyen', 'khu');
    const iFly = col('so_luong_to_roi', 'so_to_roi', 'sl_to_roi', 'to_roi', 'so_to', 'so_luong', 'sl', 'to');
    const iWho = col('nhan_vien', 'nv', 'nhan_su', 'nguoi_phat', 'ban', 'phan_cong');
    const iDate = col('ngay', 'ngay_phat', 'date'), iSess = col('buoi', 'ca'), iLead = col('lead', 'leader', 'truong_nhom');
    let date = '', session = '', lead = '';   // ô gộp trong Excel chỉ có chữ ở dòng đầu: các dòng dưới lấy theo dòng trên
    const hasHead = !(rows[0] || []).some(c => findLL(c));
    const points = [], bad = [];
    rows.forEach((r, i) => {
      if ((hasHead && !i) || !r.some(c => String(c ?? '').trim())) return;
      const cell = k => k >= 0 ? String(r[k] ?? '').trim() : '';
      if (cell(iDate) && cell(iDate) !== date) { date = cell(iDate); session = ''; lead = ''; }
      if (cell(iSess) && cell(iSess) !== session) { session = cell(iSess); lead = ''; }
      if (cell(iLead)) lead = cell(iLead);
      const num = k => k >= 0 ? parseFloat(String(r[k] ?? '').replace(',', '.')) : NaN;
      let ll = !isNaN(num(iLat)) && !isNaN(num(iLng)) ? [num(iLat), num(iLng)] : null;
      for (const c of r) { if (ll) break; ll = findLL(c); }
      if (!inVN(ll)) return bad.push(i + 1);
      // số tờ rơi là số nguyên: bỏ dấu ngăn cách hàng nghìn ("1.000", "1,000" là một nghìn)
      const count = k => Math.max(0, Math.round(parseFloat(String(r[k] ?? '').replace(/[.,\s](?=\d{3}(?!\d))/g, '').replace(',', '.'))) || 0);
      const text = k => k >= 0 ? String(r[k] ?? '').trim() : '';
      points.push({ name: text(iName) || `Điểm ${points.length + 1}`, address: text(iAddr), note: text(iNote), flyers: count(iFly), lat: ll[0], lng: ll[1],
        r: num(iR) > 0 ? Math.round(num(iR)) : DEF_R, min: num(iMin) >= 0 ? num(iMin) : DEF_MIN,
        date, session, lead, who: /^\d+$/.test(text(iWho)) ? '' : text(iWho), team: text(iWho) });
    });
    return { points, bad };
  }

  // Đọc file Excel / CSV thành các dòng chữ. Ô hyperlink lấy địa chỉ thật, ô ngày đổi về dd/mm/yyyy
  async function readRows(f) {
    const wb = /\.csv$/i.test(f.name) ? XLSX.read(await f.text(), { type: 'string', raw: true }) : XLSX.read(await f.arrayBuffer(), { type: 'array', cellNF: true });
    const ws = wb.Sheets[wb.SheetNames[0]];
    Object.keys(ws).filter(k => k[0] !== '!').forEach(k => {
      const c = ws[k];
      if (c.l && /^https?:/i.test(c.l.Target || '')) { c.t = 's'; c.v = c.l.Target; delete c.w; }
      else if (c.t === 'n' && c.z && XLSX.SSF.is_date(c.z)) c.w = XLSX.SSF.format('dd/mm/yyyy', c.v);
    });
    return XLSX.utils.sheet_to_json(ws, { header: 1, raw: false, defval: '' });
  }
  // File Excel mẫu theo đúng form báo cáo (cột Khu vực / địa điểm thay bằng Tọa độ, app tự điền tên khu vực)
  function downloadSample() {
    const rows = [['STT', 'Ngày', 'Buổi', 'Tọa độ', 'Ghi chú', 'Lead', 'Nhân sự', 'SL tờ rơi']];
    const ll = ['10.7295, 106.7219', '10.7312, 106.7185', '10.7338, 106.7241', '10.7360, 106.7203', '10.7421, 106.7338', '10.7445, 106.7302', '10.7478, 106.7265', '10.7502, 106.7101'];
    ll.forEach((c, i) => rows.push([i ? '' : 1, i ? '' : '22/12/2026', i === 0 ? 'Sáng' : i === 4 ? 'Chiều' : '', c, i ? '' : 'Chợ Tân Mỹ', i % 4 ? '' : i ? 'Trần Thị B' : 'Nguyễn Văn A', 'Nhân sự ' + (i % 4 + 1), i % 4 ? '' : 500]));
    const ws = XLSX.utils.aoa_to_sheet(rows), span = (col, from, to) => ({ s: { r: from, c: col }, e: { r: to, c: col } });
    ws['!merges'] = [span(0, 1, 8), span(1, 1, 8), span(2, 1, 4), span(2, 5, 8), span(5, 1, 4), span(5, 5, 8), span(7, 1, 4), span(7, 5, 8)];
    ws['!cols'] = [6, 14, 10, 28, 30, 18, 18, 12].map(wch => ({ wch }));
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Tuyen phat'); XLSX.writeFile(wb, 'mau-phat-to-roi.xlsx');
  }

  /* ---------- Dữ liệu: Supabase nếu có config.js, nếu không thì chạy thử ngay trên máy này ---------- */
  const cfg = window.APP_CONFIG || {};
  const demo = !cfg.SUPABASE_URL || cfg.SUPABASE_URL.includes('YOUR-PROJECT');
  const newCode = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), b => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[b % 32]).join('');
  const upCode = c => String(c || '').trim().toUpperCase();

  function demoApi() {
    const load = () => { try { return JSON.parse(localStorage.getItem('tr_demo')) || {}; } catch (e) { return {}; } };
    const db = () => ({ campaigns: [], staff: [], locs: [], reports: [], ...load() });
    const save = d => localStorage.setItem('tr_demo', JSON.stringify(d));
    const id = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    const byCode = (d, code) => d.staff.find(s => s.code === upCode(code));
    return {
      // --- nhân viên ---
      async open(code) {
        const d = db(), s = byCode(d, code); if (!s) return null;
        const c = d.campaigns.find(x => x.id === s.campaign_id) || {};
        return { id: s.id, name: s.name, campaign: c.name, day: c.day, points: s.points, started_at: s.started_at, ended_at: s.ended_at,
          reports: d.reports.filter(r => r.staff_id === s.id).map(({ idx, flyers, t }) => ({ idx, flyers, t })) };
      },
      async start(code) { const d = db(), s = byCode(d, code); s.started_at = s.started_at || new Date().toISOString(); s.ended_at = null; save(d); },
      async push(code, list) {
        const d = db(), s = byCode(d, code); if (!s || s.ended_at) throw new Error('closed');
        const have = new Set(d.locs.filter(l => l.staff_id === s.id).map(l => l.t));
        list.forEach(p => { if (!have.has(p.t)) d.locs.push({ id: d.locs.length ? d.locs[d.locs.length - 1].id + 1 : 1, staff_id: s.id, ...p }); });
        save(d);
      },
      async mine(code) { const d = db(), s = byCode(d, code); return d.locs.filter(l => l.staff_id === s.id).map(({ t, lat, lng, acc }) => ({ t, lat, lng, acc })); },
      async report(code, idx, flyers) { const d = db(), s = byCode(d, code); d.reports.push({ staff_id: s.id, idx, flyers, t: Date.now() }); save(d); },
      async end(code) { const d = db(), s = byCode(d, code); if (s) s.ended_at = new Date().toISOString(); save(d); },
      // --- quản lý ---
      async session() { return true; }, async login() {}, async logout() {},
      async resolveLink() { return null; },
      async campaigns() { return db().campaigns.slice().reverse(); },
      async addCampaign(c, names) {
        const d = db(), row = { id: id(), name: c.name, day: c.day, shop: c.shop || null, points: [], created_at: new Date().toISOString() };
        d.campaigns.push(row);
        names.forEach(n => d.staff.push({ id: id(), campaign_id: row.id, name: n, code: newCode(), points: [], started_at: null, ended_at: null }));
        save(d); return row;
      },
      async staff(cid) { return db().staff.filter(s => s.campaign_id === cid); },
      async allStaff() { return db().staff; },
      async allReports() { return db().reports; },
      async setShop(cid, shop, day) { const d = db(), c = d.campaigns.find(x => x.id === cid); if (c) { c.shop = shop; c.name = shop.name || c.name; if (day !== undefined) c.day = day; } save(d); },
      async addStaff(cid, name) { const d = db(), s = { id: id(), campaign_id: cid, name, code: newCode(), points: [], started_at: null, ended_at: null }; d.staff.push(s); save(d); return s; },
      async deleteStaff(sid) { const d = db(); d.staff = d.staff.filter(s => s.id !== sid); d.locs = d.locs.filter(l => l.staff_id !== sid); d.reports = d.reports.filter(r => r.staff_id !== sid); save(d); },
      async savePlan(cid, points, staffList) {
        const d = db(), c = d.campaigns.find(x => x.id === cid); c.points = points;
        staffList.forEach(u => { const s = d.staff.find(x => x.id === u.id); if (s) { s.name = u.name; s.points = u.points; } });
        save(d);
      },
      async resetStaff(sid) { const d = db(), s = d.staff.find(x => x.id === sid); s.started_at = null; s.ended_at = null; d.locs = d.locs.filter(l => l.staff_id !== sid); d.reports = d.reports.filter(r => r.staff_id !== sid); save(d); },
      async deleteCampaigns(cids) {   // chạy thử: không kiểm tra mật khẩu
        const d = db(), gone = new Set(d.staff.filter(s => cids.includes(s.campaign_id)).map(s => s.id));
        d.campaigns = d.campaigns.filter(c => !cids.includes(c.id)); d.staff = d.staff.filter(s => !gone.has(s.id));
        d.locs = d.locs.filter(l => !gone.has(l.staff_id)); d.reports = d.reports.filter(r => !gone.has(r.staff_id)); save(d);
        return true;
      },
      async locations(sid, after) { return db().locs.filter(l => l.staff_id === sid && l.id > after); },
      async reports(cid) { const d = db(), ids = new Set(d.staff.filter(s => s.campaign_id === cid).map(s => s.id)); return d.reports.filter(r => ids.has(r.staff_id)); }
    };
  }

  function supabaseApi() {
    const sb = supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);
    const ok = ({ data, error }) => { if (error) throw error; return data; };
    return {
      async open(code) { return ok(await sb.rpc('tr_open', { p_code: code })); },
      async start(code) { ok(await sb.rpc('tr_start', { p_code: code })); },
      async push(code, list) { ok(await sb.rpc('tr_push', { p_code: code, p_points: list })); },
      async mine(code) { return ok(await sb.rpc('tr_locs', { p_code: code })) || []; },
      async report(code, idx, flyers) { ok(await sb.rpc('tr_report', { p_code: code, p_idx: idx, p_flyers: flyers })); },
      async end(code) { ok(await sb.rpc('tr_end', { p_code: code })); },
      async session() { return !!(await sb.auth.getSession()).data.session; },
      async login(email, password) { ok(await sb.auth.signInWithPassword({ email, password })); },
      async logout() { await sb.auth.signOut(); },
      async resolveLink(url) {
        if (!/^https?:\/\/(maps\.app\.goo\.gl\/|goo\.gl\/maps\/)/i.test(url)) return null;
        const data = ok(await sb.functions.invoke('dynamic-responder', { body: { urls: [url] } }));
        return (data && data.results && data.results[url]) || null;
      },
      async campaigns() { return ok(await sb.from('tr_campaigns').select('*').order('created_at', { ascending: false })); },
      async addCampaign(c, names) {
        const row = ok(await sb.from('tr_campaigns').insert({ name: c.name, day: c.day || null, shop: c.shop || null, points: [] }).select().single());
        if (names.length) ok(await sb.from('tr_staff').insert(names.map(n => ({ campaign_id: row.id, name: n, code: newCode(), points: [] }))));
        return row;
      },
      async staff(cid) { return ok(await sb.from('tr_staff').select('*').eq('campaign_id', cid).order('created_at')); },
      async allStaff() { return ok(await sb.from('tr_staff').select('*').order('created_at')); },
      async allReports() { return ok(await sb.from('tr_reports').select('*').order('t').limit(5000)); },
      async setShop(cid, shop, day) { const u = { shop, name: shop.name }; if (day !== undefined) u.day = day || null; ok(await sb.from('tr_campaigns').update(u).eq('id', cid)); },
      async addStaff(cid, name) { return ok(await sb.from('tr_staff').insert({ campaign_id: cid, name, code: newCode(), points: [] }).select().single()); },
      async deleteStaff(sid) { ok(await sb.from('tr_staff').delete().eq('id', sid)); },
      async savePlan(cid, points, staffList) {
        ok(await sb.from('tr_campaigns').update({ points }).eq('id', cid));
        for (const u of staffList) ok(await sb.from('tr_staff').update({ name: u.name, points: u.points }).eq('id', u.id));
      },
      async resetStaff(sid) {
        ok(await sb.from('tr_locations').delete().eq('staff_id', sid));
        ok(await sb.from('tr_reports').delete().eq('staff_id', sid));
        ok(await sb.from('tr_staff').update({ started_at: null, ended_at: null }).eq('id', sid));
      },
      // Máy chủ so mật khẩu xóa rồi mới xóa: trả về false nếu sai mật khẩu
      async deleteCampaigns(cids, password) { return ok(await sb.rpc('tr_delete_campaigns', { p_ids: cids, p_password: password })); },
      async locations(sid, after) {
        const all = [];
        for (;;) { // Supabase trả tối đa 1000 dòng mỗi lần
          const rows = ok(await sb.from('tr_locations').select('*').eq('staff_id', sid).gt('id', after).order('id').limit(1000));
          all.push(...rows);
          if (rows.length < 1000) return all;
          after = rows[rows.length - 1].id;
        }
      },
      async reports(cid) {
        const ids = (await this.staff(cid)).map(s => s.id);
        return ids.length ? ok(await sb.from('tr_reports').select('*').in('staff_id', ids).order('t')) : [];
      }
    };
  }

  function baseMap(el) {
    const m = L.map(el);
    m.attributionControl.setPrefix(false); // bỏ lá cờ + chữ "Leaflet", vẫn giữ dòng ghi nguồn bản đồ
    const street = location.protocol === 'file:'
      ? L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, attribution: 'Bản đồ © Esri' })
      : L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap', referrerPolicy: 'strict-origin-when-cross-origin' });
    // Nền chính: ảnh vệ tinh kèm lớp đường và tên đường
    const esri = 'https://server.arcgisonline.com/ArcGIS/rest/services/';
    const image = L.tileLayer(esri + 'World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, maxNativeZoom: 18, attribution: 'Ảnh vệ tinh © Esri' });
    const roads = L.tileLayer(esri + 'Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19 });
    const sat = L.layerGroup([image, roads]);
    // Dự phòng (ảnh trơn, không có đường): DNS một số nhà mạng trỏ server.arcgisonline.com vào địa chỉ không phản hồi
    const backup = L.tileLayer('https://wayback.maptiles.arcgis.com/arcgis/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, maxNativeZoom: 18, attribution: 'Ảnh vệ tinh © Esri' });
    let loaded = false, switched = false, errors = 0, timer;
    const useBackup = () => {
      clearTimeout(timer);
      if (loaded || switched || !m.hasLayer(sat)) return;
      switched = true; // chỉ tự chuyển một lần, người dùng chọn lại thì giữ nguyên
      m.removeLayer(sat); backup.addTo(m);
    };
    image.on('loading', () => { if (!loaded && !switched) { clearTimeout(timer); timer = setTimeout(useBackup, 8000); } });
    image.on('tileload', () => { loaded = true; clearTimeout(timer); });
    image.on('tileerror', () => { if (++errors >= 4) useBackup(); });
    sat.addTo(m);
    // nhãn chủ quyền: ảnh nền không ghi tên hai quần đảo
    [['Hoàng Sa', 16.5, 112], ['Trường Sa', 10, 114]].forEach(([ten, lat, lng]) => L.marker([lat, lng], { interactive: false, keyboard: false, icon: L.divIcon({ className: '', iconSize: [0, 0],
      html: `<div style="position:absolute;transform:translate(-50%,-50%);white-space:nowrap;text-align:center;color:#fff;font:700 12px/1.3 sans-serif;text-shadow:0 0 3px #000,0 0 3px #000,0 0 3px #000">Quần đảo ${ten}<br>(Việt Nam)</div>` }) }).addTo(m));
    L.control.layers({ 'Vệ tinh': sat, 'Vệ tinh dự phòng': backup, 'Đường phố': street }).addTo(m);
    return m;
  }
  const COLORS = ['#2563eb', '#dc2626', '#9333ea', '#ea580c', '#0d9488', '#be185d', '#4d7c0f', '#0369a1'];
  const STATUS = { done: ['#23805f', 'Đã đạt'], here: ['#f59e0b', 'Đang ở điểm'], part: ['#ea580c', 'Đã tới, chưa đủ giờ'], wait: ['#8a96a0', 'Chưa tới'] };
  // Ghim điểm phát luôn nền đỏ viền trắng; tham số màu chỉ còn giữ để các chỗ đang gọi không phải đổi
  const pin = (n, _color, sz) => L.divIcon({ className: '', iconSize: [sz || 26, sz || 26], html: `<div class="pin" style="box-sizing:border-box;background:#dc2626;border:2px solid #fff${sz ? `;width:${sz}px;height:${sz}px;font-size:${Math.round(sz / 2)}px` : ''}">${esc(n)}</div>` });

  // Dấu + xanh nằm đúng tọa độ shop, tên shop trong vòng tròn có mũi tên chỉ vào shop (giống app roadshow).
  // Vòng tròn tên shop tự chọn phía (trên / phải / trái / dưới) ít đè lên các điểm phát nhất.
  // opt.scale: thu nhỏ cho bản đồ nhỏ; opt.pts: hàm trả về các điểm phát [[lat,lng]...]; opt.lab: cỡ nhãn điểm phát
  function shopMarker(ll, name, popup, opt) {
    opt = opt || {};
    const sc = opt.scale || 1, lab = opt.lab || 1;
    const VEC = { up: [0, -62], right: [62, 0], left: [-62, 0], down: [0, 62] }, ROT = { up: 0, right: 90, down: 180, left: 270 };
    const mk = d => {
      const v = VEC[d];
      const html = `<div style="position:relative;transform:scale(${sc});transform-origin:0 0">
      <div title="${esc(name || 'Shop')}" style="position:absolute;left:${v[0] - 31}px;top:${v[1] - 31}px;width:62px;height:62px;box-sizing:border-box;display:flex;align-items:center;justify-content:center;text-align:center;background:rgba(255,255,255,.92);color:#1250dc;font-weight:800;font-size:10px;line-height:1.2;border-radius:50%;border:2px solid #1250dc;box-shadow:0 2px 6px rgba(0,0,0,.35)"><span style="display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden;max-width:52px;overflow-wrap:anywhere">${esc(name || 'Shop')}</span></div>
      <div style="position:absolute;left:0;top:0;transform:rotate(${ROT[d]}deg)"><svg width="10" height="16" style="position:absolute;left:-5px;top:-31px;overflow:visible;filter:drop-shadow(0 1px 2px rgba(0,0,0,.45))"><path d="M5 0V10M1 8l4 8 4-8z" stroke="#fff" stroke-width="5" stroke-linejoin="round" fill="#fff"/><path d="M5 0V10M1 8l4 8 4-8z" stroke="#1250dc" stroke-width="1.5" fill="#1250dc"/></svg></div>
      <svg width="30" height="30" viewBox="0 0 30 30" style="position:absolute;left:-15px;top:-15px;filter:drop-shadow(0 2px 3px rgba(0,0,0,.45))"><path d="M11 2h8v9h9v8h-9v9h-8v-9H2v-8h9z" fill="#1250dc" stroke="#fff" stroke-width="2.5" stroke-linejoin="round"/></svg></div>`;
      return L.divIcon({ className: '', iconSize: [0, 0], popupAnchor: [0, -18 * sc], html });
    };
    let dir = 'up', host = null;
    const m = L.marker(ll, { zIndexOffset: 500, icon: mk(dir) });
    // chọn phía có ít điểm phát bị vòng tròn che nhất
    const pick = map => {
      const pts = opt.pts ? opt.pts() : [];
      if (!pts.length) return 'up';
      const o = map.latLngToContainerPoint(ll), qs = pts.map(p => map.latLngToContainerPoint(p)), R = 33 * sc;
      let best = 'up', bestN = 1e9;
      ['up', 'right', 'left', 'down'].forEach(d => {
        const cx = o.x + VEC[d][0] * sc, cy = o.y + VEC[d][1] * sc;
        const n = qs.filter(q => {
          const x1 = q.x - 13 * lab, x2 = q.x + 125 * lab, y1 = q.y - 13 * lab, y2 = q.y + 13 * lab;
          return Math.hypot(cx - Math.max(x1, Math.min(cx, x2)), cy - Math.max(y1, Math.min(cy, y2))) < R;
        }).length;
        if (n < bestN) { bestN = n; best = d; }
      });
      return best;
    };
    const upd = () => { if (!host) return; const d = pick(host); if (d !== dir) { dir = d; m.setIcon(mk(d)); } };
    if (opt.pts) {
      m.on('add', () => { host = m._map; host.on('zoomend', upd); upd(); });
      m.on('remove', () => { if (host) host.off('zoomend', upd); host = null; });
    }
    if (popup) m.bindPopup(popup);
    return m;
  }

  return { shopMarker, GAP_MS, LOST_MS, MAX_ACC, DEF_R, DEF_MIN, COLORS, STATUS, esc, dist, norm, analyze, parseCoords, coordsFromLink, rowsToPoints, readRows, downloadSample,
    fmtDur, fmtDist, fmtTime, demo, upCode, api: demo ? demoApi() : supabaseApi(), baseMap, pin };
})();
