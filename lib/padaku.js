/* Padaku: a smart reader for bank statement PDFs.
   Works on the text layer that pdf.js gives (no OCR), so it reads PDFs downloaded
   from net banking, not scanned or photographed ones.
   How it works:
   1. Finds the table header by matching common column names (Date, Narration,
      Withdrawal, Deposit, Balance and their many variants), even across two lines.
   2. Uses the header's position to put every piece of text in a column.
   3. Starts a transaction at each line that begins with a date, and joins the
      wrapped description lines around it.
   4. Decides money in / out from how the running balance moves, falling back to
      the column (or Dr/Cr marker) when there is no balance.
   5. check() walks the balance chain and compares with the statement's closing
      balance, so mistakes show up instead of being saved quietly. */
(function (root) {
  'use strict';
  var MON = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11 };
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function key(y, m, d) { return y + '-' + pad(m + 1) + '-' + pad(d); }
  function okYMD(y, m, d) { return y >= 2000 && y <= 2100 && m >= 0 && m <= 11 && d >= 1 && d <= 31; }
  function yr(s) { var y = +s; return y < 100 ? y + 2000 : y; }

  // A date at the start of a piece of text. Returns {key, len} or null.
  var DATE_PATTERNS = [
    [/^(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})(?![\d])/, function (m) { return [+m[1], m[2] - 1, +m[3]]; }],
    [/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4}|\d{2})(?![\d\/])/, function (m) { return [yr(m[3]), m[2] - 1, +m[1]]; }],
    [/^(\d{1,2})[\s\/.\-]*([A-Za-z]{3,9})[\s\/.\-,']*(\d{4}|\d{2})(?![\d])/, function (m) { var mo = MON[m[2].toLowerCase()]; if (mo == null) mo = MON[m[2].slice(0, 3).toLowerCase()]; return mo == null ? null : [yr(m[3]), mo, +m[1]]; }],
    [/^([A-Za-z]{3,9})[\s.\-]+(\d{1,2})(?:st|nd|rd|th)?[\s,]+(\d{4})(?![\d])/, function (m) { var mo = MON[m[1].slice(0, 3).toLowerCase()]; return mo == null ? null : [+m[3], mo, +m[2]]; }]
  ];
  function dateAt(s) {
    s = String(s || '').replace(/^\s+/, '');
    for (var i = 0; i < DATE_PATTERNS.length; i++) {
      var m = s.match(DATE_PATTERNS[i][0]);
      if (!m) continue;
      var p = DATE_PATTERNS[i][1](m);
      if (p && okYMD(p[0], p[1], p[2])) return { key: key(p[0], p[1], p[2]), len: m[0].length };
    }
    return null;
  }

  // An amount like 1,23,456.78 / ₹500 / 500.00 Cr / (200.00) / -45.5
  var NUM_RE = /^(?:₹|rs\.?|inr|aed)?\s*(\(|-|\+)?\s*(?:₹|rs\.?|inr|aed)?\s*(\d{1,3}(?:,\d{2,3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?|\.\d{1,2})\s*\)?\s*(\((?:dr|cr)\)|dr|cr|d|c)?\.?$/i;
  function num(s, strict) {
    s = String(s == null ? '' : s).trim();
    var m = s.match(NUM_RE);
    if (!m) return null;
    var digits = m[2].replace(/[^\d]/g, '');
    if (digits.length > 11) return null;
    // outside a known amount column, insist on paise or digit grouping so that
    // reference numbers and counts are not taken for money
    if (strict && !/\.\d{2}$/.test(m[2]) && m[2].indexOf(',') < 0) return null;
    var n = parseFloat(m[2].replace(/,/g, ''));
    if (!isFinite(n)) return null;
    var sd = m[3] ? m[3].replace(/[()]/g, '').toLowerCase() : '';
    return { n: n, neg: m[1] === '(' || m[1] === '-', side: sd ? (sd[0] === 'd' ? 'out' : 'in') : null };
  }

  // ---- header recognition ----
  var COLS = [
    ['bal', /balance|^bal\.?$|^closing\s*bal/],
    ['type', /^(dr\s*\/\s*cr|cr\s*\/\s*dr|debit\s*\/\s*credit|txn\s*type|type|d\s*\/\s*c)\.?$/],
    ['deb', /withdraw|debit|^dr\.?(\s*amount|\s*amt\.?)?$|paid\s*out|money\s*out|^out$/],
    ['cre', /deposit|credit|^cr\.?(\s*amount|\s*amt\.?)?$|paid\s*in|money\s*in|^in$/],
    ['vdate', /value\s*(date|dt)/],
    ['date', /^(s\.?\s*no\.?\s*)?(txn\.?|tran\.?|trans\.?|transaction|posting|post|book(ing)?|tran)?\s*(date|dt\.?)(\s*(\/|&|and|,)?\s*time)?$/],
    ['ref', /chq|cheque|ref|utr|instrument|txn\s*id|transaction\s*id/],
    ['desc', /narration|description|particulars|remarks|details|transaction$/],
    ['amt', /^(transaction\s*|txn\.?\s*)?(amount|amt\.?)(\s*\(.*\))?(\s*\(?(inr|rs\.?|₹|aed)\)?)?$/]
  ];
  function classify(text) {
    var t = text.toLowerCase().replace(/\s+/g, ' ').replace(/[:*]/g, '').trim();
    if (!t || t.length > 40) return null;
    for (var i = 0; i < COLS.length; i++) if (COLS[i][1].test(t)) return COLS[i][0];
    return null;
  }

  // ---- layout helpers ----
  function groupLines(items) {
    var its = items.filter(function (t) { return t.s && t.s.trim(); }).sort(function (a, b) { return b.y - a.y || a.x - b.x; });
    var lines = [];
    its.forEach(function (t) {
      var ln = lines.length ? lines[lines.length - 1] : null, tol = Math.max(2, Math.min(4, (t.h || 8) * 0.35));
      if (ln && Math.abs(ln.y - t.y) <= tol) ln.it.push(t); else lines.push({ y: t.y, it: [t] });
    });
    lines.forEach(function (l) {
      l.it.sort(function (a, b) { return a.x - b.x; });
      // join pieces that sit close together into cells
      var cells = [], h = 0;
      l.it.forEach(function (t) {
        var th = t.h || 8, c = cells.length ? cells[cells.length - 1] : null;
        h = Math.max(h, th);
        if (c && t.x - c.x1 < th * 0.4) { c.s += (t.x - c.x1 > th * 0.1 ? ' ' : '') + t.s.trim(); c.x1 = Math.max(c.x1, t.x + t.w); }
        else cells.push({ s: t.s.trim(), x0: t.x, x1: t.x + t.w });
      });
      l.cells = cells; l.h = h || 8;
      l.text = cells.map(function (c) { return c.s; }).join(' ').replace(/\s+/g, ' ');
    });
    return lines;
  }
  function headerOf(lines, i) {
    var L = lines[i], found = {}, n = 0;
    L.cells.forEach(function (c) { var k = classify(c.s); if (k && !found[k]) { found[k] = 1; n++; } });
    var amountish = found.bal || found.deb || found.cre || found.amt;
    // one-line header, or labels split over two lines ("Withdrawal" / "Amt.")
    var cells = L.cells.map(function (c) { return { s: c.s, x0: c.x0, x1: c.x1 }; }), used = 1;
    var N = lines[i + 1];
    if (N && L.y - N.y < L.h * 1.8 && !/\d[\d,]*\.\d{2}/.test(N.text) && !dateAt(N.cells[0] && N.cells[0].s)) {
      var extra = 0;
      N.cells.forEach(function (c) {
        var hit = null;
        cells.forEach(function (h) { if (c.x0 < h.x1 + 2 && c.x1 > h.x0 - 2) hit = hit || h; });
        if (hit) { hit.s += ' ' + c.s; hit.x0 = Math.min(hit.x0, c.x0); hit.x1 = Math.max(hit.x1, c.x1); }
        else { cells.push({ s: c.s, x0: c.x0, x1: c.x1 }); extra++; }
      });
      cells.sort(function (a, b) { return a.x0 - b.x0; });
      used = 2;
    }
    var cols = [], seen = {};
    cells.forEach(function (c) {
      var k = classify(c.s);
      if (!k) { var a = c.s.split(' ')[0]; k = classify(a); }
      if (!k) { if (c.s.length <= 25 && !/\d{3}/.test(c.s)) cols.push({ k: 'other', x0: c.x0, x1: c.x1, label: c.s }); return; }
      if (seen[k]) { if (k === 'date' && !seen.vdate) k = 'vdate'; else return; }
      seen[k] = 1; cols.push({ k: k, x0: c.x0, x1: c.x1, label: c.s });
    });
    var has = function (k) { return seen[k]; };
    var known = cols.filter(function (c) { return c.k !== 'other'; }).length;
    if (!(has('date') && (has('bal') || has('deb') || has('cre') || has('amt')) && known >= 3)) {
      return (found.date && amountish && n >= 3) ? null : null;
    }
    cols.sort(function (a, b) { return a.x0 - b.x0; });
    for (var j = 0; j < cols.length; j++) {
      cols[j].lo = j === 0 ? -1e9 : cols[j].x0 - 3;
      cols[j].hi = j === cols.length - 1 ? 1e9 : cols[j + 1].x0 - 3;
    }
    return { cols: cols, used: used };
  }
  function colAt(H, cell, numeric) {
    if (!H) return null;
    var x = numeric ? cell.x1 - 1 : (cell.x0 + cell.x1) / 2;
    for (var i = 0; i < H.cols.length; i++) if (x >= H.cols[i].lo && x < H.cols[i].hi) return H.cols[i].k;
    return null;
  }

  var NOISE_RE = /^(transaction\s*id|txn\.?\s*id|utr(\s*no\.?)?|paid\s*by|credited\s*to|debited\s*from|order\s*id)\b/i;
  var TIME_RE = /^\d{1,2}:\d{2}(:\d{2})?\s*(am|pm|hrs)?\.?$/i;
  var STOP_RE = /opening\s*bal|closing\s*bal|brought\s*f(or)?w(ar)?d|carried\s*f(or)?w(ar)?d|\bb\/f\b|\bc\/f\b|page\s*(no\.?\s*)?\d|page\s*total|^total|grand\s*total|statement\s*summary|computer\s*generated|generated\s*(on|by)|end\s*of\s*statement|^\*|registered\s*office|customer\s*care|toll\s*free|www\.|\.com\b|abbreviations|disclaimer/i;
  var OPEN_RE = /opening\s*bal(ance)?|balance\s*b\/?f|brought\s*f(or)?w(ar)?d|\bb\/f\b|balance\s*forward/i;
  var CLOSE_RE = /closing\s*bal(ance)?|balance\s*c\/?f/i;
  var ASON_RE = /balance\s*as\s*(on|of|at)/i;

  // value of a label (opening / closing balance): number right after it on the same line,
  // or the number just below it (summary tables)
  function labelValue(lines, li, re) {
    var L = lines[li];
    for (var c = 0; c < L.cells.length; c++) {
      var cell = L.cells[c], m = cell.s.match(re);
      if (!m) continue;
      var rest = cell.s.slice(m.index + m[0].length).replace(/^\s*:?\s*/, '');
      var rd = dateAt(rest); if (rd) rest = rest.slice(rd.len);
      rest = rest.replace(/^[^\d₹(\-]*?(?=[₹(\-]?\s*\d)/, '');
      var dm = rest.match(/[₹(\-]?\s*[\d,]+(?:\.\d{1,2})?\s*\)?\s*(cr|dr)?/i), v;
      if (dm && (v = num(dm[0], true))) return v;
      for (var d = c + 1; d < L.cells.length; d++) {
        if (OPEN_RE.test(L.cells[d].s) || CLOSE_RE.test(L.cells[d].s)) break;
        if ((v = num(L.cells[d].s, true))) {
          var nx = L.cells[d + 1];
          if (nx && /^(cr|dr)\.?$/i.test(nx.s) && !v.side) v.side = /^d/i.test(nx.s) ? 'out' : 'in';
          return v;
        }
      }
      var N = lines[li + 1];
      if (N && L.y - N.y < L.h * 2.6) {
        var mid = (cell.x0 + cell.x1) / 2, best = null, bd = 1e9;
        N.cells.forEach(function (nc) { var nv = num(nc.s, true); if (!nv) return; var dd = Math.abs((nc.x0 + nc.x1) / 2 - mid); if (dd < bd) { bd = dd; best = nv; } });
        if (best && bd < 80) return best;
      }
    }
    return null;
  }
  function signedBal(v) { return v ? (v.side === 'out' || v.neg ? -v.n : v.n) : null; }

  function parse(pages) {
    var all = [], H = null, txns = [], cur = null, pre = [], opening = null, closing = null, asOn = [];
    var textCount = 0, headerLabels = null;
    pages.forEach(function (items, pi) {
      var lines = groupLines(items);
      textCount += lines.length;
      var gaps = [];
      for (var g = 1; g < lines.length; g++) gaps.push(lines[g - 1].y - lines[g].y);
      gaps.sort(function (a, b) { return a - b; });
      var lineGap = gaps.length ? gaps[Math.floor(gaps.length / 2)] : 12;
      cur = null; pre = [];
      for (var i = 0; i < lines.length; i++) {
        var L = lines[i];
        var hd = headerOf(lines, i);
        if (hd) {
          H = hd; cur = null; pre = [];
          if (!headerLabels) headerLabels = hd.cols.map(function (c) { return c.label; });
          i += hd.used - 1; continue;
        }
        var isO = OPEN_RE.test(L.text), isC = CLOSE_RE.test(L.text), isA = !isO && !isC && ASON_RE.test(L.text);
        if (isO || isC || isA) {
          if (isO) { var ov = labelValue(lines, i, OPEN_RE); if (ov && opening == null) opening = signedBal(ov); }
          if (isC) { var cv = labelValue(lines, i, CLOSE_RE); if (cv) closing = signedBal(cv); }
          if (isA) { var av = labelValue(lines, i, ASON_RE); if (av) asOn.push({ v: signedBal(av), after: txns.length }); }
          cur = null; pre = []; continue;
        }
        // what is on this line, column by column
        var di = 0, first = L.cells[0];
        if (/^\d{1,4}\.?$/.test(first.s) && L.cells[1]) di = 1;   // serial number before the date
        var dcell = L.cells[di], dcol = colAt(H, dcell, false);
        var dt = (!H || dcol === 'date' || dcol === 'vdate' || dcol === null || dcol === 'other') ? dateAt(dcell.s) : null;
        var amts = [], bal = null, desc = [], typ = null, other = false;
        var cellsTail = dt ? L.cells.slice(di + 1) : L.cells.slice();
        if (dt) {
          var left = dcell.s.slice(dt.len).trim();
          var vd = dateAt(left);
          if (vd) left = left.slice(vd.len).trim();
          left = left.replace(/^\d{1,2}:\d{2}(:\d{2})?\s*(am|pm|hrs)?\.?\s*/i, '');
          if (left) cellsTail.unshift({ s: left, x0: dcell.x0 + (dcell.x1 - dcell.x0) * dt.len / dcell.s.length, x1: dcell.x1 });
        }
        var nums = [];
        cellsTail.forEach(function (cell) {
          var k = colAt(H, cell, true), kt = colAt(H, cell, false);
          var inMoney = k === 'deb' || k === 'cre' || k === 'amt' || k === 'bal';
          var v = num(cell.s, !inMoney);
          if (!v && /^(cr|dr)\.?$/i.test(cell.s) && nums.length) { var lst = nums[nums.length - 1]; if (!lst.v.side) lst.v.side = /^d/i.test(cell.s) ? 'out' : 'in'; return; }
          if (H && (kt === 'type' || k === 'type') && /^(dr|cr|d|c|debit|credit)\.?$/i.test(cell.s)) { typ = /^d/i.test(cell.s) ? 'out' : 'in'; return; }
          if (v && (inMoney || !H)) { nums.push({ v: v, k: H ? k : null, cell: cell }); return; }
          if (H && (kt === 'vdate' || kt === 'date') && dateAt(cell.s)) { if (kt === 'date' && dt) dt = dateAt(cell.s); return; }
          if (H && kt === 'other') return;
          if (H && kt === 'ref') return;
          if (TIME_RE.test(cell.s)) return;
          if (H && kt === 'date' && !dt) { other = true; return; }
          if (v && H && kt !== 'desc') return;
          desc.push(cell.s);
        });
        if (!H) {
          // no header: the trailing numbers are amount(s) and the last one is the balance
          var trail = [];
          for (var q = nums.length - 1; q >= 0; q--) trail.unshift(nums[q]);
          if (trail.length >= 2) { bal = trail.pop().v; }
          trail.forEach(function (t) { amts.push({ n: t.v.n, neg: t.v.neg, side: t.v.side, k: null }); });
        } else {
          nums.forEach(function (t) {
            if (t.k === 'bal') bal = t.v;
            else amts.push({ n: t.v.n, neg: t.v.neg, side: t.v.side, k: t.k });
          });
        }
        if (typ) amts.forEach(function (a) { if (!a.side) a.side = typ; });

        if (dt && (amts.length || bal || i + 1 < lines.length)) {
          if (!amts.length && !bal && !H) continue;
          cur = { date: dt.key, desc: pre.concat(desc), amts: amts, bal: bal, cont: 0, y: L.y, page: pi };
          pre = [];
          txns.push(cur);
          continue;
        }
        // not a date line: wrapped description, or something to ignore
        if (STOP_RE.test(L.text) || other) { cur = null; pre = []; continue; }
        if (!desc.length && !amts.length && !bal) continue;
        var prevY = lines[i - 1] ? lines[i - 1].y : L.y + lineGap, gapPrev = prevY - L.y;
        var N2 = lines[i + 1], gapNext = N2 ? L.y - N2.y : 1e9;
        var nextIsTxn = N2 && dateAt(N2.cells.slice(0, 3).map(function (c) { return c.s; }).join(' ').replace(/^\d{1,4}\s+(?=\d{1,2}[\s\/.\-])/, '')) ;
        // a line that sits closer to the next transaction than to this one belongs to it
        if (nextIsTxn && (H || txns.length) && gapNext < gapPrev - 0.5 && !amts.length && !bal) { if (pre.length < 4) pre = pre.concat(desc); continue; }
        if (!cur) { if ((H || txns.length) && desc.length && !amts.length && !bal && pre.length < 4 && gapPrev < lineGap * 1.6) pre = pre.concat(desc); continue; }
        if (gapPrev > Math.max(lineGap * 2.6, L.h * 3) || cur.cont >= 5) { cur = null; continue; }
        if ((amts.length || bal) && (cur.amts.length || cur.bal)) { cur = null; continue; }
        cur.desc = cur.desc.concat(desc);
        if (!cur.amts.length) cur.amts = amts;
        if (!cur.bal) cur.bal = bal;
        cur.cont++;
      }
    });

    // newest-first statements: put them in date order
    var reversed = false;
    if (txns.length > 1 && txns[0].date > txns[txns.length - 1].date) { txns.reverse(); reversed = true; }
    asOn.forEach(function (a) {
      var before = reversed ? a.after >= txns.length : a.after === 0, afterAll = reversed ? a.after === 0 : a.after >= txns.length;
      if (before && opening == null) opening = a.v;
      else if (afterAll && txns.length) closing = a.v;
    });

    // money in or out: the balance decides when it can, the column otherwise
    var out = [], prev = opening;
    txns.forEach(function (t) {
      var bal = t.bal ? signedBal(t.bal) : null;
      var cands = t.amts.filter(function (a) { return a.n > 0; }), pick = null, dir = null, how = 'col';
      if (bal != null && prev != null) {
        var d = Math.round((bal - prev) * 100) / 100;
        for (var q = 0; q < cands.length; q++) if (Math.abs(cands[q].n - Math.abs(d)) < 0.011) { pick = cands[q]; dir = d > 0 ? 'in' : 'out'; how = 'bal'; break; }
      }
      if (!pick && cands.length) {
        pick = cands[0];
        if (pick.side) dir = pick.side;
        else if (pick.k === 'deb') dir = 'out';
        else if (pick.k === 'cre') dir = 'in';
        else if (pick.neg) dir = 'out';
        else if (bal != null && prev != null) dir = bal >= prev ? 'in' : 'out';
        else dir = 'out';
      }
      if (!pick && bal != null && prev != null && Math.abs(bal - prev) > 0.004) {
        pick = { n: Math.abs(Math.round((bal - prev) * 100) / 100) }; dir = bal > prev ? 'in' : 'out'; how = 'bal';
      }
      if (bal != null) prev = bal; else if (prev != null && pick) prev = Math.round((prev + (dir === 'in' ? 1 : -1) * pick.n) * 100) / 100;
      if (!pick) return;
      var desc = t.desc.filter(function (d) { return !NOISE_RE.test(d); }).join(' ').replace(/\s+/g, ' ').trim();
      out.push({ date: t.date, desc: desc, amt: Math.round(pick.n * 100) / 100, dir: dir, bal: bal, how: how });
    });
    out.opening = opening; out.closing = closing; out.textLines = textCount;
    out.columns = headerLabels; out.reversed = reversed; out.pages = pages.length;
    return out;
  }

  // Walk the running balance. Returns which rows don't add up and whether the
  // statement's closing balance matches.
  function check(rows, opening, closing) {
    var withBal = rows.filter(function (r) { return r.bal != null; }).length;
    var res = { hasBal: rows.length > 0 && withBal >= rows.length * 0.8, bad: [], opening: opening, closing: closing, end: null, closingOk: null };
    if (!rows.length) return res;
    var sg = function (r) { return (r.dir === 'in' ? 1 : -1) * r.amt; };
    var start = opening;
    if (start == null && rows[0].bal != null) start = Math.round((rows[0].bal - sg(rows[0])) * 100) / 100;
    res.opening = start;
    var run = start;
    rows.forEach(function (r, i) {
      if (run == null) { run = r.bal; return; }
      run = Math.round((run + sg(r)) * 100) / 100;
      if (r.bal != null) { if (Math.abs(run - r.bal) > 0.011) res.bad.push(i); run = r.bal; }
    });
    res.end = run;
    if (closing != null && run != null) res.closingOk = Math.abs(run - closing) < 0.011;
    res.ok = res.hasBal ? (!res.bad.length && res.closingOk !== false) : (res.closingOk === true);
    return res;
  }

  root.Padaku = { parse: parse, check: check, dateAt: dateAt, num: num, version: 1 };
})(typeof window !== 'undefined' ? window : globalThis);
