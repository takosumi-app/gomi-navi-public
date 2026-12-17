/* =====================================================================
   成田ゴミ袋ナビ ― 仕組みの説明（エンジニア向け）  ※2026-12-13 時点
   ---------------------------------------------------------------------
   ・ファイル：public/index.html（画面の骨組み）＋ css/app.css（見た目）＋ js/app.js（このファイル）。
     サーバーは src/worker.js（Cloudflare Worker）、データは Supabase。
     全体を { } で囲んでいるのは、変数を window に漏らさないため（外さないこと）。
   ・ページは2つ：「安いお店を見る」(pageCompare) と「値段を載せる」(pageGive)。上のタブで切替。
     見るページ：安く買えるお店ランキング → 地図 → 種類ごとの値段。
   ・載せる方法は4つ：
       receipt   … レシートを撮る（AIが店名・日付・ゴミ袋の行を読む）
       photo     … お店の値札・商品を撮る（AIが種類・価格を読み、撮影時の位置で店を照合）
       m-receipt … レシートを見て手入力
       m-tag     … 値札を見て手入力
   ・撮影はアプリ内カメラ（openCam）。左下「写真を選ぶ」はカメラ画面を止めたまま写真を選ぶ。
     カメラが使えない端末では、iPhoneの標準のカメラに切り替える。
   ・AIの読み取りはサーバーの /api/read。使えない画面（ローカル・claude.ai）ではデモの読み取りになる。
     答えは normItem() で日本語もキーに直し、分からないことだけ followUps() で1問1タップで聞く。
   ・確認画面（confirmView）は1行ずつ表示し、タップした項目だけ直せる。
   ・投稿はすぐ表示（後から運営が確認し、だめなら消す）。確認前は「確認中」の印がつく。
   ・小窓（シート）は戻る用の履歴を持つ。一度きりの画面（質問・読み取り中など）は戻るときに飛ばす。
   ・確かさ：新しさ×説得力で「確か／たぶん／古いかも」の3段階。90日超は大きな表示に使わない。
   ・価格は値札と同じ「1袋（1パック）あたり・税込」。並び順だけは1枚あたりで比較。
   ・セクション：[1]マスタ [2]データ [3]画面切替・メニュー [4]見るページ [4b]袋のことを聞く [5]載せるページ
                 [6]写真の投稿 [7]手入力 [8]確認・反映 [9]補助（位置・画像・EXIF）
   ===================================================================== */
{
  // ---------- [1] マスタ ----------
  // 袋の種類は市ごと。富里の袋は成田とキーを分けて、混ざらないようにする（2026-12-15 Issue #15）
  // 富里：市の公式ページ（2024-04）とベイシア富里店の実物（2026-12）で確認。ペットボトル用の色はまだ未確認
  const ALL_TYPES = [
    { k: 'kanen', n: '可燃ごみ', c: '#7fd0f2', sizes: ['tokudai', 'dai', 'sho'], city: 'narita' },
    { k: 'pet', n: 'ペット\nボトル', c: '#f7b77a', sizes: ['tokudai', 'dai'], city: 'narita' },
    { k: 'pla', n: 'プラ\n容器包装', c: '#e4e7ea', sizes: ['dai'], city: 'narita' },
    { k: 'binkan', n: 'ビン\nカン', c: '#ef4a3c', sizes: ['dai', 'sho'], city: 'narita' },
    { k: 'kana', n: '金物\nガラス等', c: '#f8e94c', sizes: ['dai', 'sho'], city: 'narita' },
    { k: 'tmoyasu', n: 'もやせる\nごみ', c: '#2fa37f', sizes: ['tokudai', 'dai', 'sho'], city: 'tomisato' },
    { k: 'tmoyasanai', n: 'もやせない\nごみ', c: '#f06aa6', sizes: ['dai', 'sho'], city: 'tomisato' },
    { k: 'tbin', n: 'びん', c: '#3d8fe0', sizes: ['dai', 'sho'], city: 'tomisato' },
    // 白っぽい半透明（2026-12-15 Takuが商品写真で確認。Issue #18）。袋の絵は透け感と点線のふちで、成田のプラ（白）と見分ける
    { k: 'tpet', n: 'ペット\nボトル', c: '#eef3f6', clear: true, sizes: ['tokudai', 'dai'], city: 'tomisato' }
  ];
  // 見ている市（成田／富里）。ワンタップで切り替え、最後に選んだ市を覚える。富里は緑がコンセプトカラー（2026-12-15 Issue #16）
  const CITIES = {
    narita: { n: '成田', center: { lat: 35.776, lng: 140.318 } },
    tomisato: { n: '富里', center: { lat: 35.7275, lng: 140.343 } }
  };
  let CITY = 'narita';
  let QUIET = false; // 隣の市の画面を「下書き」で作っているあいだ true（地図・記録・点滅を動かさない）
  try {
    if (localStorage.getItem('gomi-city') === 'tomisato') CITY = 'tomisato';
  } catch (e) {}
  let TYPES = ALL_TYPES.filter(t => t.city === CITY);
  // サイズの呼び名：成田はリットルの目安つき、富里は袋の表示どおり（リットルの表示がない）
  const SIZE_N = { tokudai: '特大 45L', dai: '大 30L', sho: '小 15L' },
    SIZE_T = { tokudai: '特大', dai: '大', sho: '小' },
    SIZES = {};
  ['tokudai', 'dai', 'sho'].forEach(z =>
    Object.defineProperty(SIZES, z, { enumerable: true, get: () => (CITY === 'tomisato' ? SIZE_T : SIZE_N)[z] })
  );
  const cityOf = k => (ALL_TYPES.find(t => t.k === k) || { city: 'narita' }).city;
  // 売り場マスタ。座標はサンプル（架空の店に、成田市内のおおよその地点を割り当てたもの）
  const SHOPS = [
    { name: 'サンプル店A（公津の杜）', lat: 35.7896, lng: 140.2992 },
    { name: 'サンプル店B（ボンベルタ周辺）', lat: 35.7742, lng: 140.3195 },
    { name: 'サンプル店C 1階', lat: 35.768, lng: 140.333 },
    { name: 'サンプル店C 5階', lat: 35.768, lng: 140.333 },
    { name: 'サンプル店D（美郷台）', lat: 35.801, lng: 140.287 },
    { name: 'サンプル店E（成田駅前）', lat: 35.7765, lng: 140.317 },
    { name: 'コーナン そよら成田ニュータウン店', lat: null, lng: null, real: true }
  ]; // 実在店（座標は本番で地図データから入れる）
  const NEAR_M = 300; // この距離(m)以内なら「そのお店にいる」とみなす
  // 称号・経験値のマスタ
  const TITLES = [
    [0, '見習い'],
    [10, '成田ゴミ袋ルーキー'],
    [30, '空白マスハンター'],
    [60, '成田の値札探偵'],
    [120, '成田ゴミ袋マスター'],
    [250, '成田の影の番人']
  ];
  // ランキング用のサンプルユーザー（架空）
  const RIVALS = [
    ['ハヤブサ', 320],
    ['みさと台の母', 185],
    ['成田っ子', 130],
    ['ゴミ袋仙人', 70],
    ['しろくま', 40],
    ['公津のヨネ', 20]
  ];
  const xpOf = n => {
    const r = RIVALS.find(x => x[0] === n);
    return r ? r[1] : 0;
  };
  const titleOf = n => {
    let t = TITLES[0];
    for (const x of TITLES) if (n >= x[0]) t = x;
    return t;
  };
  const nextOf = n => TITLES.find(x => x[0] > n);
  let ST = null;
  const stats = () => ST || (ST = ls.get('gomi-stats', { pts: 0, blank: 0, upd: 0, same: 0 })); // メモリに保持（保存できない環境でも動く）
  const T = k => ALL_TYPES.find(t => t.k === k);
  const tname = k => T(k).n.replace('\n', '');
  const esc = s =>
    String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const today = new Date();
  const ago = n => {
    const d = new Date(today);
    d.setDate(d.getDate() - n);
    return d;
  };
  const ymd = d =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const md = d => `${d.getMonth() + 1}月${d.getDate()}日`;

  // ---------- [2] データ ----------
  // src: receipt / photo / m-receipt / m-tag。geo: 位置でお店を確認できたか
  let posts = [
    {
      by: 'TAKO',
      shop: 'コーナン そよら成田ニュータウン店',
      type: 'kanen',
      size: 'sho',
      sheets: 10,
      price: 52,
      src: 'receipt',
      date: new Date(2026, 11, 4),
      real: true
    }, // 実データ第1号（枚数は未確認）
    {
      by: 'ハヤブサ',
      shop: 'サンプル店A（公津の杜）',
      type: 'kanen',
      size: 'tokudai',
      sheets: 10,
      price: 132,
      src: 'receipt',
      date: ago(2)
    },
    {
      by: 'みさと台の母',
      shop: 'サンプル店B（ボンベルタ周辺）',
      type: 'kanen',
      size: 'tokudai',
      sheets: 10,
      price: 158,
      src: 'photo',
      geo: true,
      date: ago(5)
    },
    {
      by: '成田っ子',
      shop: 'サンプル店C 1階',
      type: 'kanen',
      size: 'tokudai',
      sheets: 10,
      price: 141,
      src: 'receipt',
      date: ago(9)
    },
    {
      by: 'ゴミ袋仙人',
      shop: 'サンプル店C 5階',
      type: 'kanen',
      size: 'tokudai',
      sheets: 10,
      price: 149,
      src: 'm-tag',
      date: ago(1)
    },
    {
      by: 'しろくま',
      shop: 'サンプル店A（公津の杜）',
      type: 'kanen',
      size: 'dai',
      sheets: 10,
      price: 96,
      src: 'receipt',
      date: ago(2)
    },
    {
      by: '公津のヨネ',
      shop: 'サンプル店D（美郷台）',
      type: 'kanen',
      size: 'dai',
      sheets: 10,
      price: 118,
      src: 'photo',
      geo: false,
      date: ago(20)
    },
    {
      by: 'ハヤブサ',
      shop: 'サンプル店B（ボンベルタ周辺）',
      type: 'kanen',
      size: 'sho',
      sheets: 10,
      price: 64,
      src: 'receipt',
      date: ago(6)
    },
    {
      by: '成田っ子',
      shop: 'サンプル店D（美郷台）',
      type: 'pet',
      size: 'tokudai',
      sheets: 10,
      price: 149,
      src: 'receipt',
      date: ago(3)
    },
    {
      by: 'しろくま',
      shop: 'サンプル店D（美郷台）',
      type: 'kanen',
      size: 'tokudai',
      sheets: 10,
      price: 126,
      src: 'm-tag',
      date: ago(45)
    },
    {
      by: 'みさと台の母',
      shop: 'サンプル店A（公津の杜）',
      type: 'binkan',
      size: 'dai',
      sheets: 10,
      price: 110,
      src: 'photo',
      geo: true,
      date: ago(12)
    }
  ];
  const ls = {
    get(k, d) {
      try {
        const v = localStorage.getItem(k);
        return v == null ? d : JSON.parse(v);
      } catch (e) {
        return d;
      }
    },
    set(k, v) {
      try {
        localStorage.setItem(k, JSON.stringify(v));
      } catch (e) {}
    }
  };
  // ---------- 使われ方の記録（行動ログ）：どこで迷ったかを知って、使いやすくするため ----------
  // 名前・連絡先・写真・位置は記録しない。端末ごとのランダムな番号（DEV）だけを使う
  const DEV = (() => {
    let d = ls.get('gomi-dev', null);
    if (!d) {
      d = crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now();
      ls.set('gomi-dev', d);
    }
    return d;
  })();
  const EVQ = [];
  function screenName() {
    const sh = document.getElementById('sheet');
    if (sh && sh.classList.contains('on')) {
      const h = document.getElementById('sh');
      return '小窓:' + (h ? h.textContent.trim().slice(0, 20) : '');
    }
    return document.getElementById('pageGive') && !document.getElementById('pageGive').hidden
      ? '値段を載せる'
      : '安いお店を見る';
  }
  let conciergeSee = null; // 先回りコンシェルジュの見張り役（下で設定。Issue #4）
  function track(n, d) {
    try {
      if (conciergeSee && n !== 'hint') conciergeSee(n, d || {});
      EVQ.push({ n, s: screenName(), d: d || null, t: Date.now() });
      if (EVQ.length >= 40) flushEv();
    } catch (e) {}
  }
  function flushEv(beacon) {
    if (!EVQ.length || typeof LIVE === 'undefined' || !LIVE) return;
    const body = JSON.stringify({ device: DEV, events: EVQ.splice(0, 50) });
    try {
      if (beacon && navigator.sendBeacon)
        navigator.sendBeacon('/api/events', new Blob([body], { type: 'application/json' }));
      else
        fetch('/api/events', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body,
          keepalive: true
        }).catch(() => {});
    } catch (e) {}
  }
  setInterval(() => flushEv(), 20000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushEv(true);
  });
  // ボタンなどが押されたら記録。同じ場所を短い時間に3回以上押したら「イライラ連打」として記録
  const clicks = [];
  document.addEventListener(
    'click',
    e => {
      const el = e.target.closest('button,a,input,select,label,[role=button],.tab');
      const now = Date.now();
      clicks.push({ x: e.clientX, y: e.clientY, t: now });
      while (clicks.length && now - clicks[0].t > 900) clicks.shift();
      const near = clicks.filter(c => Math.hypot(c.x - e.clientX, c.y - e.clientY) < 30);
      const label = el
        ? (el.getAttribute('aria-label') || el.textContent || el.id || el.tagName)
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 24)
        : null;
      if (near.length === 3)
        track('rage', {
          l: label || (e.target.className && String(e.target.className).slice(0, 24)) || e.target.tagName
        });
      if (el) track('click', { l: label, id: el.id || null });
      else track('miss', { tag: e.target.tagName, cls: String(e.target.className || '').slice(0, 24) }); // ボタンではない所を押した（押せると思われている可能性）
    },
    true
  );
  window.addEventListener('error', e => track('jserr', { m: String(e.message).slice(0, 120) }));
  (() => {
    const first = ls.get('gomi-first', null);
    const today = new Date().toISOString().slice(0, 10);
    if (!first) ls.set('gomi-first', today);
    track('open', {
      first: !first,
      since: first || today,
      ref: document.referrer ? new URL(document.referrer).host : null
    });
  })();
  ls.get('gomi-posts', []).forEach(p => {
    p.date = new Date(p.date);
    p.mine = true;
    posts.push(p);
  });
  const save = () =>
    ls.set(
      'gomi-posts',
      posts.filter(p => p.mine)
    );
  const settings = Object.assign({ big: false, geo: true, user: null }, ls.get('gomi-settings', {}));
  const applySettings = () => {
    document.documentElement.classList.toggle('big', settings.big);
    ls.set('gomi-settings', settings);
  };
  applySettings();

  // ---------- [3] 画面切替・メニュー ----------
  const sheet = document.getElementById('sheet'),
    panel = document.getElementById('panel');
  let taps = 0,
    t0 = 0,
    counting = false,
    mode = 'receipt',
    read = null,
    here = null;
  // ---------- 小窓（シート）の表示と「戻る」 ----------
  // 前の画面は、ボタンの動きごとそのまま取っておき（DOMごと退避）、「← 戻る」で元に戻す
  // 読み取り中などの一時的な画面（.spin がある画面）は、戻る先にしない
  const SHEET_STACK = [];
  let sheetHist = false,
    ignorePop = false;
  function sheetBar() {
    const canBack = SHEET_STACK.some(e => !e.once);
    return `<div class="sheetBar"><button type="button" class="sbBack" data-sb="back" ${canBack ? '' : 'hidden'}>← 戻る</button><span class="grab" aria-hidden="true"></span><button type="button" class="sbClose" data-sb="close" aria-label="閉じる">×</button></div>`;
  }
  const show = h => {
    // 同じ見出しの画面を描き直すとき（読み込み中→結果など）は、戻る先に積まない
    const curT = (panel.querySelector('#sh') || {}).textContent,
      newT = (h.match(/<h2 id="sh">([\s\S]*?)<\/h2>/) || [])[1];
    const same = curT && newT && curT.trim() === newT.replace(/<[^>]+>/g, '').trim();
    if (sheet.classList.contains('on') && panel.firstChild && !panel.querySelector('.spin') && !same) {
      const frag = document.createDocumentFragment();
      while (panel.firstChild) frag.appendChild(panel.firstChild);
      SHEET_STACK.push({ frag, once: panel.dataset.once === '1', rebuild: panel._rebuild || null });
    }
    delete panel.dataset.once;
    panel._rebuild = null;
    panel.innerHTML = sheetBar() + h;
    panel.scrollTop = 0;
    if (!sheet.classList.contains('on')) {
      sheet.classList.add('on');
      try {
        history.pushState({ sheet: 1 }, '');
        sheetHist = true;
      } catch (e) {}
    }
  };
  // 戻る：答え終わった質問の画面（一度きり）は飛ばし、確認画面などは最新の内容で作り直す
  // （2026-12-13：戻ったあとにボタンが反応しない不具合。終わった画面のボタンをそのまま戻していたため）
  function sheetBack() {
    let e = SHEET_STACK.pop();
    while (e && e.once) e = SHEET_STACK.pop();
    if (!e) return close();
    if (e.rebuild) {
      delete panel.dataset.once;
      panel._rebuild = null;
      const keep = SHEET_STACK.length;
      panel.innerHTML = '';
      e.rebuild();
      SHEET_STACK.length = Math.min(SHEET_STACK.length, keep);
      const b = panel.querySelector('.sbBack');
      if (b) b.hidden = !SHEET_STACK.some(x => !x.once);
      return;
    }
    delete panel.dataset.once;
    panel._rebuild = null;
    panel.innerHTML = '';
    panel.appendChild(e.frag);
    const b = panel.querySelector('.sbBack');
    if (b) b.hidden = !SHEET_STACK.some(x => !x.once);
    panel.scrollTop = 0;
  }
  let selfBackAt = 0; // アプリが自分で戻した時刻（先回りコンシェルジュが「戻るの連打」と数えないように）
  const close = () => {
    const wasOpen = sheet.classList.contains('on');
    sheet.classList.remove('on');
    counting = false;
    SHEET_STACK.length = 0;
    if (wasOpen && sheetHist) {
      sheetHist = false;
      ignorePop = true;
      selfBackAt = Date.now();
      try {
        history.back();
      } catch (e) {
        ignorePop = false;
      }
    }
  };
  panel.addEventListener('click', e => {
    const b = e.target.closest('[data-sb]');
    if (!b) return;
    e.stopPropagation();
    b.dataset.sb === 'back' ? sheetBack() : close();
  });
  // 小窓の外（暗いところ）をタップしても閉じる
  sheet.addEventListener('click', e => {
    if (e.target === sheet) close();
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && sheet.classList.contains('on')) close();
  });
  // iPhoneのスワイプで戻る・Androidの戻るボタン：小窓が開いていれば1つ戻る、なければページを戻す
  window.addEventListener('popstate', e => {
    if (ignorePop) {
      ignorePop = false;
      return;
    } // 閉じるボタンで自分が戻した分は無視
    if (sheet.classList.contains('on')) {
      sheetHist = false;
      if (SHEET_STACK.length) {
        sheetBack();
        try {
          history.pushState({ sheet: 1 }, '');
          sheetHist = true;
        } catch (err) {}
      } else {
        sheet.classList.remove('on');
        counting = false;
      }
      return;
    }
    const pg = (e.state && e.state.page) || 'compare';
    go(pg, true);
  });
  sheet.addEventListener('click', e => {
    if (e.target === sheet) close();
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') close();
  });
  function go(p, fromHist) {
    if (!fromHist) {
      try {
        const cur = document.getElementById('pageGive').hidden ? 'compare' : 'give';
        if (cur !== p) history.pushState({ page: p }, '');
      } catch (e) {}
    }
    document.getElementById('pageCompare').hidden = p !== 'compare';
    document.getElementById('pageGive').hidden = p !== 'give';
    document
      .querySelectorAll('.tab')
      .forEach(t => t.setAttribute('aria-current', t.dataset.go === p ? 'page' : 'false'));
    if (p === 'give') prepGive();
    track('page', { p });
    window.scrollTo(0, 0);
  }
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-go]');
    if (b) go(b.dataset.go);
  });
  document.getElementById('menuBtn').addEventListener('click', menu);
  function menu() {
    show(`<h2 id="sh">メニュー</h2><div class="menu">
  <button class="item" type="button" id="mLogin">${settings.user ? `アカウント（${esc(settings.nick || settings.user)}さん）` : '登録・ログイン'}</button>
  <button class="item" type="button" id="mMine">自分のページ（載せた値段）</button>
  <button class="item" type="button" id="mRank">経験値ランキング</button>
  <button class="item" type="button" id="mXp">経験値と称号について</button>
  <button class="item" type="button" id="mAbout">このアプリについて</button>
  <button class="item" type="button" id="mContact">気づいたこと・お問い合わせ</button>
  <button class="item" type="button" id="mChanges">みんなの声で直したこと</button>
  <button class="item" type="button" id="mHow">情報の扱い（プライバシー）</button>
  <button class="item" type="button" id="mBug">読み取りの記録（不具合の報告用）</button></div>
  <p class="sub">設定</p>
  <label class="tog">文字を大きくする<input type="checkbox" id="sBig" ${settings.big ? 'checked' : ''}></label>
  <label class="tog">位置情報でお店を提案する<input type="checkbox" id="sGeo" ${settings.geo ? 'checked' : ''}></label>
  <button class="big ghost" id="mClose" type="button">閉じる</button>`);
    panel.querySelector('#sBig').onchange = e => {
      settings.big = e.target.checked;
      applySettings();
    };
    panel.querySelector('#sGeo').onchange = e => {
      settings.geo = e.target.checked;
      applySettings();
    };
    panel.querySelector('#mClose').onclick = close;
    panel.querySelector('#mAbout').onclick = () =>
      info(
        'このアプリについて',
        `<p>成田市の指定ごみ袋は、お店によって値段がちがいます。市民どうしで値段を教えあって、だれでも安いお店を見つけられるようにするためのアプリです（β版）。</p><h3 style="font-size:1rem;margin:14px 0 4px">なぜお店で値段がちがうの？</h3><p>成田市に確認したところ、指定ごみ袋の値段は<b>市では決めておらず、それぞれのお店が決めている</b>そうです（成田市 クリーン推進課の回答、2026年12月）。</p><p>指定ごみ袋を売っているお店は市に届け出ていて、店頭に<b>取扱店のシール</b>が貼られています。「？」のお店に行ったときの目印にどうぞ。</p><p class="priv">このアプリは成田市が運営するものではありません。</p>`
      );
    panel.querySelector('#mHow').onclick = () =>
      info(
        '情報の扱い',
        `<p>レシートや値札の写真は、ゴミ袋の情報を読み取ったらすぐに捨てます。ほかの買い物の内容や画像は保存しません。</p><p>位置情報は、お店を確かめるためだけに使い、保存しません。</p><p>使いやすさを良くするために、どのボタンが押されたか・どこで迷ったかを記録します。記録には、この端末に割り当てたランダムな番号を使い、名前・連絡先・写真・位置は含みません。</p><p><a href="/privacy.html" target="_blank" rel="noopener">利用規約・プライバシーポリシー（全文）</a></p>`
      );
    panel.querySelector('#mContact').onclick = () => contact('メニュー');
    panel.querySelector('#mBug').onclick = bugView;
    panel.querySelector('#mChanges').onclick = changesView;
    panel.querySelector('#mLogin').onclick = () => login(menu);
    panel.querySelector('#mRank').onclick = () => ranking(menu);
    panel.querySelector('#mMine').onclick = () => myPage(menu);
    panel.querySelector('#mXp').onclick = () => xpHelp(menu);
  }
  // 自分のページ：称号・届いた人数・自分が載せた値段（反映中／確認待ち／非表示）
  function whyPending(n) {
    n = String(n || '');
    if (/お店/.test(n)) return '新しいお店なので、運営があとで確かめます';
    if (/外れ|幅の外/.test(n)) return 'ほかのお店と値段が大きく違うので、運営があとで確かめます';
    if (/多い/.test(n)) return '短い時間に続けて載せたので、運営があとで確かめます';
    return '写真で確かめられなかったので、運営があとで確かめます（ほかの人が同じ値段を載せると自動で確認済みに）';
  }
  async function myPage(back) {
    const st = stats(),
      tt = titleOf(st.pts);
    show(`<h2 id="sh">自分のページ</h2>${settings.user ? `<div class="meNow"><span class="num">${st.pts}<span>経験値</span></span><b>「${esc(settings.nick || '')}」さん<br>称号「${esc(tt[1])}」</b></div>` : `<p class="priv">登録すると、経験値と称号がたまります。載せた値段は、登録しなくてもここで見られます（この端末から載せた分）。</p>`}
  <div id="myImp"></div><h3 style="font-size:1rem;margin:16px 0 6px">載せた値段</h3><div id="myList"><p class="priv">読み込んでいます…</p></div>
  <p class="links" style="margin:14px 0"><button class="link" type="button" id="myXp">経験値と称号とは？</button><button class="link" type="button" id="myRank">ランキング</button></p>
  <button class="big ghost" type="button" id="bk">戻る</button>`);
    panel.querySelector('#bk').onclick = back;
    panel.querySelector('#myXp').onclick = () => document.getElementById('xpHelp').click();
    panel.querySelector('#myRank').onclick = () => document.getElementById('rankBtn').click();
    track('my_page');
    if (!LIVE) {
      panel.querySelector('#myList').innerHTML =
        '<p class="priv">β版の本番データにつながっていないため、表示できません。</p>';
      return;
    }
    try {
      const [m, im] = await Promise.all([
        fetch('/api/mine?device=' + encodeURIComponent(DEV), { cache: 'no-store' }).then(r => r.json()),
        fetch('/api/impact?device=' + encodeURIComponent(DEV), { cache: 'no-store' })
          .then(r => r.json())
          .catch(() => ({}))
      ]);
      const imp = panel.querySelector('#myImp');
      if (imp && im && im.ok && im.posted)
        imp.innerHTML = `<div class="impact"><span class="ic" aria-hidden="true">${im.people ? '🙌' : '🌱'}</span><div>${im.people ? `<b>${im.people}人</b>が、あなたの載せた値段を見ました` : 'まだだれにも見られていません'}<small>${im.shops}店の値段を載せてくれました</small></div></div>`;
      const L = panel.querySelector('#myList');
      if (!L) return;
      if (!m.ok || !m.posts.length) {
        L.innerHTML = '<p class="priv">まだありません。「値段を載せる」から最初の1件をどうぞ 📸</p>';
        return;
      }
      const chip = {
        ok: ['表示中', '#1d5fd6'],
        pending: ['表示中・確認前', '#b7791f'],
        hidden: ['表示していません', '#7b8794']
      };
      L.innerHTML = m.posts
        .map(p => {
          const c = chip[p.status] || chip.pending;
          return `<div class="myRow"><div><b>${esc(p.shop || '')}</b><small>${esc(tname(p.type))}・${esc(SIZES[p.size] || p.size)}・${p.sheets}枚・${esc(p.date || '')}</small>${p.status === 'pending' ? `<small class="why">👀 みんなに表示しています。${esc(whyPending(p.note))}</small>` : ''}</div><div class="r"><b>${p.price}円</b><span class="chip" style="color:${c[1]};border-color:${c[1]}">${c[0]}</span></div></div>`;
        })
        .join('');
    } catch (e) {
      const L = panel.querySelector('#myList');
      if (L) L.innerHTML = '<p class="priv">読み込めませんでした。少し待ってから開き直してください。</p>';
    }
  }
  function info(t, h) {
    show(`<h2 id="sh">${t}</h2>${h}<button class="big ghost" type="button" id="back">戻る</button>`);
    panel.querySelector('#back').onclick = menu;
  }
  // かんたん登録（決定事項：3段の壁）。見る・教えるは登録不要、経験値と称号だけ登録が必要
  // ---------- 本物の会員登録・ログイン（メールに届く6けたのコード）----------
  const AUTH = { get: () => ls.get('gomi-auth', null), set: v => ls.set('gomi-auth', v) };
  async function postJSON(path, body, token) {
    const h = { 'content-type': 'application/json' };
    if (token) h.authorization = 'Bearer ' + token;
    try {
      return await (await fetch(path, { method: 'POST', headers: h, body: JSON.stringify(body || {}) })).json();
    } catch (e) {
      return { ok: false, reason: '通信できませんでした' };
    }
  }
  async function authToken() {
    let a = AUTH.get();
    if (!a) return null;
    if (Date.now() > a.expires_at) {
      const r = await postJSON('/api/auth/refresh', { refresh_token: a.refresh_token });
      if (r.ok) {
        a = { ...a, ...r.session };
        AUTH.set(a);
      } else {
        AUTH.set(null);
        settings.user = null;
        applySettings();
        drawMe();
        return null;
      }
    }
    return a.access_token;
  }
  async function syncMe(nickname) {
    const t = await authToken();
    if (!t) return null;
    const st = stats();
    const r = await postJSON('/api/me', { nickname, xp: st.pts, blank: st.blank }, t);
    if (r.ok && r.profile) {
      st.pts = Math.max(st.pts, r.profile.xp);
      st.blank = Math.max(st.blank, r.profile.blank_count);
      ls.set('gomi-stats', st);
      settings.nick = r.profile.nickname;
      applySettings();
      drawMe();
    }
    return r;
  }
  function delAccount(back) {
    show(`<h2 id="sh">アカウントを削除しますか？</h2>
  <div class="privBox" style="background:rgba(217,83,79,.10);border-color:rgba(217,83,79,.4)"><span class="ic" aria-hidden="true">⚠️</span><div><b>経験値と称号は、元に戻せません</b><small>ニックネーム・経験値・称号と、Googleでのログイン情報を消します。</small></div></div>
  <p class="priv">これまでに載せた値段は、みんなの役に立っているので、<b>だれが載せたか分からない形</b>で残ります。</p>
  <button class="big ghost" type="button" id="bk">やめる</button><button class="big" type="button" id="dl" style="background:#d9534f;color:#fff;border:0">削除する</button>`);
    panel.querySelector('#bk').onclick = back;
    panel.querySelector('#dl').onclick = async e => {
      e.target.disabled = true;
      e.target.textContent = '削除しています…';
      let r = { ok: false };
      try {
        const tk = await authToken();
        r = await postJSON('/api/auth/delete', { access_token: tk });
      } catch (err) {
        r = { ok: false, reason: String(err.message || err) };
      }
      track('account_delete', { ok: !!r.ok });
      if (!r.ok) {
        e.target.disabled = false;
        e.target.textContent = '削除する';
        toast(r.reason || '削除できませんでした。少し待ってからもう一度どうぞ');
        return;
      }
      AUTH.set(null);
      settings.user = null;
      settings.nick = null;
      applySettings();
      ST = { pts: 0, blank: 0, upd: 0, same: 0 };
      ls.set('gomi-stats', ST);
      drawMe();
      show(
        `<h2 id="sh">削除しました</h2><p>これまで使ってくれて、ありがとうございました 🙏 値段を見る・載せるのは、登録しなくてもこれまでどおり使えます。</p><button class="big go" type="button" id="bk">閉じる</button>`
      );
      panel.querySelector('#bk').onclick = close;
    };
  }
  function loginLive(back) {
    const a = AUTH.get();
    if (a && settings.user) {
      const st = stats(),
        tt = titleOf(st.pts);
      show(`<h2 id="sh">アカウント</h2><p>「${esc(settings.nick || '')}」さん<br><small>${esc(a.email || '')}</small></p><div class="privBox"><span class="ic" aria-hidden="true">🔒</span><div><b>メールアドレスは、あなたにしか見えません</b><small>ほかの利用者に表示されるのは、ニックネームと称号だけです。</small></div></div><div class="meNow"><span class="num">${st.pts}<span>経験値</span></span><b>称号「${esc(tt[1])}」</b></div><p class="priv">経験値と称号は、ログインすれば別のスマホでも引き継がれます。</p>
   <button class="big go" type="button" id="bk">このまま使う</button><button class="big ghost" type="button" id="lo">ログアウト</button><p style="text-align:center;margin:14px 0 0"><button class="link" type="button" id="del" style="color:#d9534f">アカウントを削除する</button></p>`);
      panel.querySelector('#del').onclick = () => delAccount(() => loginLive(back));
      panel.querySelector('#lo').onclick = () => {
        AUTH.set(null);
        settings.user = null;
        applySettings();
        drawMe();
        track('logout');
        back();
      };
      panel.querySelector('#bk').onclick = back;
      return;
    }
    show(`<h2 id="sh">登録・ログイン</h2><p>登録すると、経験値と称号がたまり、別のスマホでも引き継がれます。パスワードはいりません。</p>
  <button class="big gbtn" type="button" id="gl"><svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 38.2 44 33 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>Googleでログイン</button>
  <div class="orLine"><span>または、メールアドレスで</span></div>
  <input class="in" id="em" type="email" inputmode="email" autocomplete="email" autocapitalize="off" placeholder="例：taro@icloud.com">
  <p class="err" id="emErr" hidden></p>
  <button class="big ghost" type="button" id="es">メールで確認番号を受け取る</button>
  <div class="privBox" id="sbNote" hidden><span class="ic" aria-hidden="true">ℹ️</span><div><b>途中で「〜supabase.co」という英数字が出ます</b><small>このアプリがデータを保管しているサービスの住所なので、安心して進んでください。</small></div></div>
  <p class="priv">ほかの人に表示されるのは、あとで決めるニックネームと称号だけです。Googleの名前やメールアドレスは表示しません。値段を見る・載せるだけなら、登録しなくても使えます。ログインすると<a href="/privacy.html" target="_blank" rel="noopener">利用規約・プライバシーポリシー</a>に同意したものとします。</p>`);
    fetch('/api/config')
      .then(r => r.json())
      .then(c => {
        const n = panel.querySelector('#sbNote');
        if (n) n.hidden = !!c.gdirect;
      })
      .catch(() => {});
    panel.querySelector('#es').onclick = async e => {
      const em = panel.querySelector('#em').value.trim(),
        er = panel.querySelector('#emErr'),
        b = e.target;
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em)) {
        er.hidden = false;
        er.textContent = 'メールアドレスの形を確かめてください';
        return;
      }
      if (b.disabled) return;
      b.disabled = true;
      b.textContent = '送っています…';
      track('login_email');
      const r = await postJSON('/api/auth/send', { email: em });
      if (!r.ok) {
        b.disabled = false;
        b.textContent = 'メールで確認番号を受け取る';
        er.hidden = false;
        er.textContent = r.reason || '送れませんでした。少し待ってからもう一度どうぞ';
        return;
      }
      codeStep(em, () => loginLive(back));
    };
    panel.querySelector('#gl').onclick = () => {
      const pid = [...crypto.getRandomValues(new Uint8Array(16))].map(x => x.toString(16).padStart(2, '0')).join('');
      ls.set('gomi-pending-login', { pid, at: Date.now() });
      track('login_google');
      location.href = '/api/auth/google?pid=' + pid;
    };
  }
  // Googleのログインから戻ってきたら、サーバーに預けたログイン情報を受け取る
  // （iPhoneのホーム画面のアプリは、ログイン画面が別の場所で開くので、少しのあいだ待ちながら何度か確かめる）
  let claimTimer = null;
  async function finishLogin() {
    const pend = ls.get('gomi-pending-login', null);
    if (!pend) return;
    if (Date.now() - pend.at > 15 * 60e3) {
      ls.set('gomi-pending-login', null);
      return;
    }
    const r = await postJSON('/api/auth/claim', { pid: pend.pid });
    if (!r.ok) {
      if (r.waiting && !claimTimer) {
        claimTimer = setInterval(() => {
          if (document.visibilityState === 'visible') finishLogin();
        }, 2500);
        setTimeout(() => {
          clearInterval(claimTimer);
          claimTimer = null;
        }, 5 * 60e3);
      }
      return;
    }
    clearInterval(claimTimer);
    claimTimer = null;
    ls.set('gomi-pending-login', null);
    AUTH.set(r.session);
    track('login_done', { has: !!r.profile });
    if (r.profile) {
      settings.user = 'Google';
      settings.nick = r.profile.nickname;
      applySettings();
      await syncMe();
      drawMe();
      drawResult();
      toast(`おかえりなさい、${settings.nick}さん。経験値 ${stats().pts} を引き継ぎました 🎉`);
      return;
    }
    nickStep(close);
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && LIVE) finishLogin();
  });
  function codeStep(email, back) {
    show(`<h2 id="sh">確認番号を入れてください</h2><p><b>${esc(email)}</b> に「成田ゴミ袋ナビ」から確認番号を送りました。メールに書かれた数字を入れてください。</p>
  <input class="in code" id="cd" inputmode="numeric" autocomplete="one-time-code" maxlength="10" placeholder="123456">
  <p class="err" id="cdErr" hidden></p>
  <button class="big go" type="button" id="vf">ログイン</button>
  <p class="priv">メールが届かないときは、迷惑メールのフォルダも見てください。<button type="button" class="linkbtn" id="again">コードを送り直す</button></p>`);
    const cd = panel.querySelector('#cd');
    setTimeout(() => cd.focus(), 50);
    cd.oninput = () => {
      cd.value = cd.value.replace(/\D/g, '');
    };
    panel.querySelector('#again').onclick = async () => {
      const r = await postJSON('/api/auth/send', { email });
      const er = panel.querySelector('#cdErr');
      er.hidden = false;
      er.textContent = r.ok ? 'もう一度送りました' : r.reason || '送れませんでした';
    };
    panel.querySelector('#vf').onclick = async () => {
      const er = panel.querySelector('#cdErr'),
        btn = panel.querySelector('#vf');
      if (btn.disabled) return;
      btn.disabled = true;
      btn.textContent = '確認しています…';
      const r = await postJSON('/api/auth/verify', { email, code: cd.value });
      track('login_verify', { ok: !!r.ok });
      if (!r.ok) {
        btn.disabled = false;
        btn.textContent = 'ログイン';
        er.hidden = false;
        er.textContent = r.reason || 'ログインできませんでした';
        return;
      }
      AUTH.set(r.session);
      if (r.profile) {
        settings.user = 'メール';
        settings.nick = r.profile.nickname;
        applySettings();
        await syncMe();
        drawResult();
        show(
          `<h2 id="sh">おかえりなさい</h2><p>「${esc(settings.nick)}」さん、ログインしました。経験値 ${stats().pts}・称号「${esc(titleOf(stats().pts)[1])}」を引き継ぎました。</p><button class="big go" type="button" id="bk">続ける</button>`
        );
        panel.querySelector('#bk').onclick = back;
        return;
      }
      nickStep(back);
    };
  }
  function nickStep(back) {
    show(`<h2 id="sh">ニックネームを決めてください</h2><p>称号といっしょに、ほかのユーザーに表示されます。本名は使わないでください。</p>
  <input class="in" id="nick" maxlength="12" value="${esc(settings.nick || '')}" placeholder="例：ゴミ袋マスター"><button class="big go" type="button" id="nk">はじめる</button>`);
    panel.querySelector('#nk').onclick = async () => {
      const nick = (panel.querySelector('#nick').value.trim() || '成田のだれか').slice(0, 12);
      settings.user = settings.user || 'Google';
      settings.nick = nick;
      applySettings();
      const r = await syncMe(nick);
      drawMe();
      drawResult();
      track('login_done', { saved: !!(r && r.ok) });
      show(
        `<h2 id="sh">登録できました 🎉</h2><p>「${esc(settings.nick)}」さん、ようこそ。これからの投稿で経験値がたまり、称号を獲得できます。別のスマホでも、同じメールアドレスでログインすれば引き継がれます。</p><button class="big go" type="button" id="bk">続ける</button>`
      );
      panel.querySelector('#bk').onclick = back;
    };
  }
  function login(back) {
    if (LIVE) return loginLive(back);
    if (settings.user) {
      show(
        `<h2 id="sh">アカウント</h2><p>「${esc(settings.nick || '')}」さん（${settings.user === '仮登録' || LIVE ? 'この端末だけの仮登録' : esc(settings.user) + 'で登録'}）</p><button class="big ghost" type="button" id="lo">ログアウト</button><button class="big ghost" type="button" id="bk">戻る</button>`
      );
      panel.querySelector('#lo').onclick = () => {
        settings.user = null;
        applySettings();
        drawMe();
        back();
      };
      panel.querySelector('#bk').onclick = back;
      return;
    }
    show(`<h2 id="sh">かんたん登録</h2><p>登録すると、経験値がたまり、称号を獲得できます。値段を見る・教えるだけなら、登録しなくても使えます。</p>
  <div class="opts">${(LIVE ? ['ニックネームだけで仮登録'] : ['LINEで続ける', 'Appleで続ける', 'Googleで続ける']).map((l, i) => `<button type="button" data-i="${LIVE ? 3 : i}">${l}</button>`).join('')}</div>
  <p class="priv">${LIVE ? 'β版：LINE・Apple・Googleでの登録は準備中です。今は仮登録で、経験値と称号はこの端末の中にだけ保存されます。' : '試作版のため、実際にはログインしません。ボタンを押すと「登録した状態」を体験できます。'}</p><button class="big ghost" type="button" id="bk">あとで</button>`);
    panel.querySelectorAll('[data-i]').forEach(
      b =>
        (b.onclick = () => {
          const prov = ['LINE', 'Apple', 'Google', '仮登録'][+b.dataset.i];
          show(
            `<h2 id="sh">ニックネームを決めてください</h2><p>称号といっしょに、ほかのユーザーに表示されます。本名は使わないでください。</p><input class="in" id="nick" maxlength="12" value="成田のだれか"><button class="big go" type="button" id="nk">これで登録</button>`
          );
          panel.querySelector('#nk').onclick = () => {
            settings.user = prov;
            settings.nick = (panel.querySelector('#nick').value.trim() || '成田のだれか').slice(0, 12);
            applySettings();
            drawMe();
            drawResult();
            show(
              `<h2 id="sh">登録できました</h2><p>「${esc(settings.nick)}」さん、ようこそ。これからの投稿で経験値がたまり、称号を獲得できます。あなたの投稿は、すぐに最安値の表示に使われるようになります。</p><button class="big go" type="button" id="bk2">続ける</button>`
            );
            panel.querySelector('#bk2').onclick = back;
          };
        })
    );
    panel.querySelector('#bk').onclick = back;
  }
  function bugView() {
    const all = ls.get('gomi-bugs', []).concat(LOG.map(l => ({ ...l, session: true })));
    const txt =
      all
        .slice(-8)
        .map(x => JSON.stringify(x))
        .join('\n') || 'まだ記録はありません';
    show(
      `<h2 id="sh">読み取りの記録</h2><p>AIがどう読んだか（画像は含みません）。おかしかったときは、これをコピーしてClaudeに送ってください。</p><textarea class="in" rows="8" readonly id="bugTxt">${esc(txt)}</textarea><button class="big go" type="button" id="cp">コピーする</button><button class="big ghost" type="button" id="bk">戻る</button>`
    );
    panel.querySelector('#cp').onclick = async () => {
      try {
        await navigator.clipboard.writeText(txt);
        panel.querySelector('#cp').textContent = 'コピーしました';
      } catch (e) {
        const t = panel.querySelector('#bugTxt');
        t.focus();
        t.select();
        panel.querySelector('#cp').textContent = '選択しました。長押しでコピーしてください';
      }
    };
    panel.querySelector('#bk').onclick = menu;
  }
  function contact(from, kind0) {
    let kind = kind0 || '気づいたこと';
    const where = from || screenName();
    show(`<h2 id="sh">気づいたこと・お問い合わせ</h2><p>使いにくかったところ、うれしかったこと、「こうするともっと良くなる」を自由に書いてください。長くなっても大丈夫です。</p>
  <label class="f">内容の種類</label><div class="chips" id="cKind">${['気づいたこと', '改善のアイデア', 'まちがった情報の報告', 'お店の方からの連絡', 'その他'].map(k => `<button type="button" aria-pressed="${k === kind}">${k}</button>`).join('')}</div>
  <label class="f" for="cMsg">内容</label><textarea class="in" id="cMsg" rows="7" maxlength="10000" placeholder="例：レシートを撮ったあと、どのボタンを押せばいいか迷いました"></textarea>
  <div class="fb-count"><span id="cCnt">0</span> / 10000文字</div>
  <label class="f" for="cNick">お名前（ニックネーム・任意）</label><input class="in" id="cNick" maxlength="20" value="${esc(settings.nick || '')}" placeholder="例：ゴミ袋マスター">
  <p class="priv" style="margin-top:4px">あなたの意見で直したとき、「◯◯さんの意見で直しました」と紹介するのに使います。空欄なら紹介しません。</p>
  <button class="big go" type="button" id="cSend">送る</button>
  <p class="priv">送られるのは、書いた内容・お名前（書いた場合）・どの画面から送ったか、だけです。返事は、次にこのアプリを開いたときに右上の💬に届きます（同じスマホ・同じブラウザで開いてください）。</p>`);
    const ta = panel.querySelector('#cMsg');
    // 書いた分だけ欄が伸びる（長文でも書きやすく）
    ta.oninput = () => {
      panel.querySelector('#cCnt').textContent = ta.value.length;
      ta.style.height = 'auto';
      ta.style.height = Math.min(ta.scrollHeight, window.innerHeight * 0.55) + 'px';
    };
    panel.querySelector('#cKind').onclick = e => {
      const b = e.target.closest('button');
      if (!b) return;
      kind = b.textContent;
      panel.querySelectorAll('#cKind button').forEach(x => x.setAttribute('aria-pressed', x === b));
    };
    panel.querySelector('#cSend').onclick = async () => {
      const m = ta.value.trim();
      if (!m) {
        ta.focus();
        return;
      }
      const btn = panel.querySelector('#cSend');
      btn.disabled = true;
      btn.textContent = '送っています…';
      let sent = false;
      if (LIVE) {
        try {
          const r = await (
            await fetch('/api/feedback', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({
                kind,
                message: m,
                screen: where,
                device: DEV,
                nickname: panel.querySelector('#cNick').value.trim()
              })
            })
          ).json();
          sent = !!r.ok;
        } catch (e) {}
      }
      if (!sent) {
        const all = ls.get('gomi-contact', []);
        all.push({ kind, m, where, at: new Date().toISOString() });
        ls.set('gomi-contact', all);
      }
      track('feedback', { kind, len: m.length, sent });
      info(
        'ありがとうございます',
        sent
          ? `<p>「${esc(kind)}」として受け取りました。いただいた声は、ひとつずつ読んで改善に使います。</p>`
          : `<p>今は送れなかったので、この端末の中に保存しました（${LIVE ? '通信が不安定かもしれません' : '試作版では送信しません'}）。</p>`
      );
    };
  }
  document.getElementById('fbBtn').addEventListener('click', () => fbHome());
  document.getElementById('replyToast').addEventListener('click', () => fbHome());
  // ---------- 返信ボックス：運営からの返事は、次に開いたときに💬に届く ----------
  let REPLIES = [];
  const seenReplies = () => ls.get('gomi-seen-replies', []);
  function unseenReplies() {
    const s = seenReplies();
    return REPLIES.filter(r => !s.includes(r.id));
  }
  function markRepliesSeen() {
    ls.set('gomi-seen-replies', [...new Set([...seenReplies(), ...REPLIES.map(r => r.id)])]);
    updateFbBadge();
  }
  function updateFbBadge() {
    const n = unseenReplies().length,
      b = document.getElementById('fbBtn');
    b.classList.toggle('has', n > 0);
    b.setAttribute('aria-label', n ? `運営からの返事が${n}件あります` : '気づいたことを送る');
    const t = document.getElementById('replyToast');
    if (t) t.hidden = !n;
  }
  async function loadReplies() {
    if (!LIVE) return;
    try {
      const r = await (await fetch('/api/replies?device=' + encodeURIComponent(DEV), { cache: 'no-store' })).json();
      REPLIES = r.replies || [];
      updateFbBadge();
      if (unseenReplies().length) track('reply_seen_badge', { n: unseenReplies().length });
    } catch (e) {}
  }
  function fbHome() {
    if (!REPLIES.length) return contact();
    const un = unseenReplies().map(r => r.id);
    show(`<h2 id="sh">📮 運営からの返事</h2>
  ${REPLIES.map(r => `<div class="replyItem${un.includes(r.id) ? ' new' : ''}"><small>あなたの「${esc(r.kind)}」：${esc(r.message.length > 80 ? r.message.slice(0, 80) + '…' : r.message)}</small><p>${esc(r.reply)}</p><small>${esc(new Date(r.replied_at).toLocaleDateString('ja-JP'))}　TAKO（運営）</small></div>`).join('')}
  <button class="big go" type="button" id="newFb">新しく気づいたことを送る</button><button class="big ghost" type="button" id="fbClose">閉じる</button>`);
    track('reply_open', { n: REPLIES.length, new: un.length });
    markRepliesSeen();
    panel.querySelector('#newFb').onclick = () => contact();
    panel.querySelector('#fbClose').onclick = close;
  }
  // ---------- みんなの声で直したこと（公開ページ）----------
  async function changesView() {
    info('みんなの声で直したこと', '<p class="priv">読み込み中…</p>');
    let list = [];
    try {
      const r = await (await fetch('/api/changes', { cache: 'no-store' })).json();
      list = r.changes || [];
    } catch (e) {}
    if (!document.getElementById('sh') || document.getElementById('sh').textContent !== 'みんなの声で直したこと')
      return;
    info(
      'みんなの声で直したこと',
      `<p>みなさんから届いた「気づいたこと」をもとに、直したところです。いつもありがとうございます 🌱</p>${list.length ? list.map(c => `<div class="changeItem"><small>${esc(new Date(c.created_at).toLocaleDateString('ja-JP'))}</small><b>${esc(c.title)}</b>${c.body ? `<p>${esc(c.body)}</p>` : ''}${c.credit ? `<span class="credit">💡 ${esc(c.credit)}さんの意見です</span>` : ''}</div>`).join('') : '<p class="priv">まだありません。右上の💬から、最初の声を届けてください。</p>'}`
    );
  }

  // ---------- [4] 見るページ ----------
  let selT = TYPES[0].k,
    selS = TYPES[0].sizes[0],
    lastNew = null,
    userPicked = false;
  const bag = (c, clear) =>
    clear
      ? `<svg viewBox="0 0 36 40" aria-hidden="true"><path d="M7 6h5v6h12V6h5l3 30H4z" fill="${c}" fill-opacity=".55" stroke="rgba(120,135,150,.9)" stroke-width="1.4" stroke-dasharray="3 2"/><path d="M10 16l3 14" stroke="#fff" stroke-opacity=".8" stroke-width="1.6" stroke-linecap="round"/></svg>`
      : `<svg viewBox="0 0 36 40" aria-hidden="true"><path d="M7 6h5v6h12V6h5l3 30H4z" fill="${c}" stroke="rgba(0,0,0,.25)" stroke-width="1.2"/></svg>`;
  const per = p => p.price / p.sheets;
  // 未登録の投稿は、登録した人の同じ値段の投稿で確認されるまで「確認待ち」（最安値の表示には使わない）
  const same = (a, b) => a.shop === b.shop && a.type === b.type && a.size === b.size && a.price === b.price;
  const pending = p => !!p.anon && !posts.some(q => q !== p && !q.anon && same(p, q));
  const SRC = {
    receipt: 'レシートで確認',
    photo: '値札の写真',
    'm-receipt': 'レシートを手入力',
    'm-tag': '値札を手入力'
  };
  // 確かさ（決定事項F）：新しさ × 説得力で3段階。色だけでなく文字でも示す
  // 説得力：レシート・位置確認済みの値札=3、位置未確認の値札・レシート手入力=2、値札手入力=1、ほかの人も同じ値段を確認していれば+1
  const proof = p =>
    (({ receipt: 3, photo: p.geo ? 3 : 2, 'm-receipt': 2, 'm-tag': 1 })[p.src] || 1) +
    (posts.some(q => q !== p && !q.anon && same(p, q)) ? 1 : 0);
  const sure = p => {
    const d = days(p),
      k = proof(p);
    return d > 30 ? 'old' : d <= 14 && k >= 3 ? 'sure' : 'ok';
  };
  const SURE = { sure: ['確か', '#1d5fd6'], ok: ['たぶん', '#c98a00'], old: ['古いかも', '#8a95a1'] };
  const sureTag = p => {
    const [l, c] = SURE[sure(p)];
    return `<span class="sure"><i style="background:${c}"></i>${l}</span>`;
  };
  const oldNote = p =>
    days(p) > 30
      ? `<span class="oldn">最終確認から${days(p)}日たっています。値段が変わっている可能性があります</span>`
      : '';
  const badge = p => (p.src === 'photo' ? (p.geo ? '値札の写真・位置確認済み' : '値札の写真・位置未確認') : SRC[p.src]);
  const days = p => Math.max(0, Math.round((today - p.date) / 864e5));
  const when = p => (days(p) === 0 ? '今日' : days(p) + '日前');
  function drawPick() {
    document.getElementById('types').innerHTML = TYPES.map(
      t =>
        `<button class="t" type="button" data-k="${t.k}" aria-pressed="${t.k === selT}">${bag(t.c, t.clear)}<span>${t.n.replace('\n', '<br>')}</span></button>`
    ).join('');
    const t = T(selT);
    if (!t.sizes.includes(selS)) selS = t.sizes[0];
    document.getElementById('sizes').innerHTML = t.sizes
      .map(s => `<button class="s" type="button" data-s="${s}" aria-pressed="${s === selS}">${SIZES[s]}</button>`)
      .join('');
  }
  const byLine = p => {
    const n = p.mine ? (p.anon ? 'あなた（未登録）' : settings.nick || 'あなた') : p.by;
    if (!n) return '';
    const t = p.mine ? (p.anon ? '' : titleOf(stats().pts)[1]) : titleOf(xpOf(p.by))[1];
    return `教えてくれた人：${esc(n)}${t ? `（${esc(t)}）` : ''}`;
  };
  const li = p =>
    `<li class="${p === lastNew ? 'new' : ''}"><span class="n">${esc(p.shop)}<br><span class="by">${byLine(p)}</span></span><span class="p">${p.price}円<small> / ${p.sheets}枚</small></span><span class="m"><span class="badge">${badge(p)}</span>${pending(p) ? '<span class="badge pendB">確認中</span>' : sureTag(p)}<span>最終確認 ${when(p)}</span>${oldNote(p)}${p.mine ? '<span class="badge">あなたの投稿</span>' : ''}</span></li>`;
  const WIDE = window.matchMedia ? matchMedia('(min-width:960px)') : { matches: false, addEventListener() {} };
  try {
    WIDE.addEventListener('change', () => drawResult());
  } catch (e) {}
  // 安く買えるお店ランキング：種類・サイズごとに「そのお店の値段 ÷ みんなの真ん中の値段」を出して平均する（低いほど安い）。90日以内・10枚あたりで比べる
  function shopRank() {
    const fresh = posts.filter(p => days(p) <= 90 && cityOf(p.type) === CITY),
      latest = {};
    fresh
      .slice()
      .sort((a, b) => b.date - a.date)
      .forEach(p => {
        const k = p.shop + '|' + p.type + '|' + p.size;
        if (!latest[k]) latest[k] = p;
      });
    const combos = {};
    Object.values(latest).forEach(p => {
      (combos[p.type + '|' + p.size] = combos[p.type + '|' + p.size] || []).push(p);
    });
    const sc = {};
    Object.values(combos).forEach(ps => {
      if (ps.length < 2) return;
      const a = ps.map(per).sort((x, y) => x - y),
        med = a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2;
      ps.forEach(p => {
        const x = (sc[p.shop] = sc[p.shop] || { r: [], n: 0 });
        x.r.push(per(p) / med);
      });
    });
    Object.values(latest).forEach(p => {
      const x = (sc[p.shop] = sc[p.shop] || { r: [], n: 0 });
      x.n++;
    });
    return Object.entries(sc)
      .filter(([, x]) => x.r.length)
      .map(([shop, x]) => ({ shop, score: x.r.reduce((a, b) => a + b, 0) / x.r.length, cmp: x.r.length, n: x.n }))
      .sort((a, b) => a.score - b.score);
  }
  function drawRank() {
    const box = document.getElementById('rankBox');
    if (!box) return;
    const r = shopRank();
    if (!r.length) {
      box.hidden = true;
      box.innerHTML = ''; // 市を切り替えたとき、前の市のランキングを残さない
      return;
    }
    box.hidden = false;
    box.innerHTML = `<h2 class="secT">安く買えるお店ランキング</h2><ol class="rankL">${r
      .slice(0, 10)
      .map((x, i) => {
        const d = Math.round((1 - x.score) * 100);
        return `<li ${i >= 3 ? 'class="more" hidden' : ''}><button type="button" data-rank="${esc(x.shop)}"><span class="no">${i + 1}</span><span class="nm"><b>${esc(x.shop)}</b><small>${x.n}種類</small></span><span class="dv ${d > 0 ? 'lo' : d < 0 ? 'hi' : ''}">${d > 0 ? `平均より${d}%安い` : d < 0 ? `平均より${-d}%高い` : '平均くらい'}</span></button></li>`;
      })
      .join('')}</ol>
  ${r.length > 3 ? `<button type="button" class="link rankMore" id="rankMore">4位以下も見る（${Math.min(r.length, 10) - 3}店）</button>` : ''}
  <p class="priv rankNote">同じ種類・サイズの袋どうしで比べています。タップで地図に。</p>`;
    const mo = box.querySelector('#rankMore');
    if (mo)
      mo.onclick = () => {
        box.querySelectorAll('li.more').forEach(l => (l.hidden = false));
        mo.remove();
      };
    box.querySelectorAll('[data-rank]').forEach(b => (b.onclick = () => focusShop(b.dataset.rank)));
  }
  // ランキングから：地図をそのお店に寄せて、そのお店の全種類の値段を出す
  async function focusShop(name) {
    track('rank_tap', { s: name.slice(0, 40) });
    const sh = SHOPS.find(s => s.name === name);
    document.getElementById('mapBox').scrollIntoView({ behavior: 'smooth', block: 'start' });
    if (!sh || sh.lat == null) {
      toast('このお店は、まだ地図の場所が登録されていません');
      return;
    }
    const g = await loadGM();
    if (!g || !gmMap) return;
    const pos = { lat: sh.lat, lng: sh.lng };
    gmMap.panTo(pos);
    if (gmMap.getZoom() < 15) gmMap.setZoom(15);
    const latest = {};
    posts
      .filter(p => p.shop === name)
      .sort((a, b) => b.date - a.date)
      .forEach(p => {
        const k = p.type + '|' + p.size;
        if (!latest[k]) latest[k] = p;
      });
    const rows = ALL_TYPES.flatMap(t => t.sizes.map(z => latest[t.k + '|' + z]).filter(Boolean));
    openInfo(
      pos,
      `<b>${esc(name)}</b>${sh.outside && CITY === 'narita' ? '<br><small>📍 成田市外のお店（成田市の袋も売っています）</small>' : ''}<table style="margin-top:6px;border-collapse:collapse">${rows.map(p => `<tr><td style="padding:2px 8px 2px 0"><span style="display:inline-block;width:10px;height:10px;border-radius:2px;background:${T(p.type).c};margin-right:4px"></span>${esc(tname(p.type))} ${SIZES[p.size] || ''}</td><td style="text-align:right;font-weight:800">${p.price}円</td><td style="padding-left:6px;color:#666;font-size:12px">${p.sheets}枚</td></tr>`).join('')}</table>`
    );
  }
  function drawResult() {
    if (BOOT) {
      document.getElementById('mapBox').hidden = true;
      const L = document.getElementById('list');
      L.hidden = false;
      L.innerHTML =
        BOOT === 'fail'
          ? '<p class="bootMsg">データにつながりませんでした。電波のよい場所で、アプリを開き直してください。<br><button class="big ghost" type="button" onclick="location.reload()">もう一度読み込む</button></p>'
          : '<div class="bootMsg" role="status"><div class="spin"></div>みんなの値段を読み込んでいます…</div>';
      const res = document.getElementById('result');
      if (res) res.innerHTML = '';
      return;
    }
    const t = T(selT);
    const isMap = true; // 地図はいつも上に、種類ごとの値段の一覧はその下に（2026-12-13）
    document.getElementById('mapBox').hidden = false;
    document.getElementById('list').hidden = false;
    drawRank();
    // 並び：投稿はすぐ表示（確認中の印つき。2026-12-13 Takuの方針：すぐ載る喜びを大事に、ダメなものは運営があとで消す）／90日を超えた情報は最安値の大きな表示に使わない
    const stale = p => days(p) > 90;
    const rows = posts
      .filter(p => p.type === selT && p.size === selS)
      .sort((a, b) => stale(a) - stale(b) || per(a) - per(b));
    // 見られた記録：どの店の値段が画面に出たか（種類・サイズごとに1回だけ。影響の見える化に使う）
    if (LIVE && rows.length && !QUIET) {
      const k = selT + '|' + selS;
      if (!SEEN.has(k)) {
        SEEN.add(k);
        track('seen', { s: [...new Set(rows.slice(0, 15).map(p => p.shop))] });
      }
    }
    const res = document.getElementById('result'),
      list = document.getElementById('list');
    if (isMap && !QUIET) drawMap(rows); // 地図はデータがなくても先に出す（開いた瞬間に地図が見えるように）
    // 地図の上に「いま地図に出ているのは、どの袋を売っているお店か」を出す（ボタンと地図のつながりが分かるように。2026-12-14 Taku案）
    {
      const now = document.getElementById('mapNow');
      if (now) {
        const n = new Set(rows.filter(p => !stale(p)).map(p => p.shop)).size;
        now.innerHTML = `<i style="background:${t.c}"></i><b>${esc(t.n.replace('\n', ''))}・${esc(SIZES[selS] || '')}</b>を売っているお店：${n ? n + '店' : 'まだ情報なし'}`;
        if (!QUIET) {
          now.classList.remove('flash');
          void now.offsetWidth; // アニメーションをやり直す
          now.classList.add('flash');
        }
      }
    }
    if (!rows.length || stale(rows[0])) {
      res.innerHTML = rows.length
        ? `<div class="empty">90日以上前の情報しかありません。<br>今の値段を教えてくれると、みんなが助かります。</div>`
        : `<div class="empty">まだ情報がありません。<br>最初に教えてくれた人がヒーローです。</div>`;
      list.innerHTML = rows.map(li).join('');
      return;
    }
    const b = rows[0];
    res.innerHTML = `<div class="hero" style="background:${t.c};${selT === 'binkan' ? 'color:#fff' : ''}"><small>いちばん安いお店</small><div class="shop">${esc(b.shop)}</div><div class="price">${b.price}<i>円（${b.sheets}枚入り・税込）</i></div><div class="meta"><span class="badge">${pending(b) ? '<span class="pendB">確認中（運営があとで確かめます）</span>' : sureTag(b)}</span><span class="badge">${badge(b)}</span><span class="badge">最終確認 ${when(b)}</span></div>${days(b) > 30 ? `<div style="font-size:.8125rem;margin-top:6px">最終確認から${days(b)}日たっています。値段が変わっている可能性があります</div>` : ''}<div style="font-size:.8125rem;margin-top:8px;opacity:.85">${byLine(b)}</div></div>`;
    list.innerHTML = rows.slice(1).map(li).join('');
  }
  document.getElementById('types').addEventListener('click', e => {
    const b = e.target.closest('[data-k]');
    if (!b) return;
    userPicked = true;
    selT = b.dataset.k;
    drawPick();
    drawResult();
  });
  document.getElementById('sizes').addEventListener('click', e => {
    const b = e.target.closest('[data-s]');
    if (!b) return;
    userPicked = true;
    selS = b.dataset.s;
    drawPick();
    drawResult();
  });
  // 地図：お店ごとにピンを立て、店名と値段を表示。いちばん安いお店は袋の色で強調
  // 本番：Google マップ（鍵があるときだけ。なければ下の略地図）
  let GM = null,
    gmMap = null,
    gmMarks = [],
    gmInfo = null,
    gmLoading = null;
  function loadGM() {
    if (gmLoading) return gmLoading;
    gmLoading = (async () => {
      if (!LIVE) return null;
      const c = await (await fetch('/api/config')).json();
      if (!c.mapsKey) return null;
      await new Promise((ok, ng) => {
        window.__gmReady = ok;
        const sc = document.createElement('script');
        sc.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(c.mapsKey)}&language=ja&region=JP&loading=async&callback=__gmReady`;
        sc.async = true;
        sc.onerror = ng;
        document.head.appendChild(sc);
      });
      GM = google.maps;
      return GM;
    })().catch(() => null);
    return gmLoading;
  }
  // ピンは自前のHTMLで描く（Google の旧式マーカーは非推奨で表示されないことがあるため）。略地図と同じ見た目になる
  let HtmlPin = null,
    pinHinted = false,
    gmBlanks = [];
  function pinClass() {
    if (HtmlPin) return HtmlPin;
    HtmlPin = class extends GM.OverlayView {
      constructor(pos, html, best, onClick) {
        super();
        this.pos = pos;
        this.html = html;
        this.best = best;
        this.onClick = onClick;
      }
      onAdd() {
        const d = document.createElement('div');
        d.className = 'pin' + (this.best ? ' best' : '') + (this.onClick && !pinHinted ? ' hint' : '');
        d.innerHTML = this.html;
        d.style.zIndex = this.best ? 3 : this.blank ? 0 : 1;
        if (this.blank) d.classList.add('blank');
        if (this.onClick) {
          d.setAttribute('role', 'button');
          d.tabIndex = 0;
          d.setAttribute('aria-label', d.textContent.trim() + '：タップでくわしく');
          d.addEventListener('keydown', e => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              this.onClick();
            }
          });
        }
        d.addEventListener('click', e => {
          e.stopPropagation();
          this.onClick && this.onClick();
        });
        this.div = d;
        this.getPanes().overlayMouseTarget.appendChild(d);
      }
      draw() {
        const p = this.getProjection().fromLatLngToDivPixel(new GM.LatLng(this.pos.lat, this.pos.lng));
        if (p && this.div) {
          this.div.style.left = p.x + 'px';
          this.div.style.top = p.y + 'px';
        }
      }
      onRemove() {
        this.div && this.div.remove();
        this.div = null;
      }
    };
    return HtmlPin;
  }
  // 地図のピン：ズームに合わせて表示を変える（プロの定番）
  // - ズームが遠いと「52円」だけ、近いと「52円 店名」
  // - 画面上で近すぎるピンは「3店 52円〜」にまとめ、タップでそこへズーム
  let gmEntries = [],
    gmBestName = null,
    gmZoomDrawn = null;
  async function drawGoogleMap(rows) {
    const box = document.getElementById('map'),
      t = T(selT);
    box.style.setProperty('--best', t.c);
    if (!gmMap) {
      box.innerHTML = '';
      box.classList.add('gmap');
      gmMap = new GM.Map(box, {
        center: { lat: 35.776, lng: 140.318 },
        zoom: 12,
        mapTypeControl: false,
        streetViewControl: false,
        fullscreenControl: false,
        clickableIcons: false,
        // お店や施設のアイコン（Googleの標準の印）を消して、値段のピンが隠れないようにする
        styles: [
          { featureType: 'poi.business', stylers: [{ visibility: 'off' }] },
          { featureType: 'poi.medical', stylers: [{ visibility: 'off' }] },
          { featureType: 'poi.place_of_worship', elementType: 'labels.icon', stylers: [{ visibility: 'off' }] },
          { featureType: 'transit.station', elementType: 'labels.icon', stylers: [{ visibility: 'simplified' }] }
        ]
      });
      gmInfo = new GM.InfoWindow();
      document.getElementById('mapnote').textContent =
        'ピンをタップすると、お店の値段がくわしく出ます。グレーの「？」は、まだだれも値段を教えていないお店です。';
      gmMap.addListener('idle', () => {
        if (gmMap.getZoom() !== gmZoomDrawn) renderPins();
      });
    }
    const best = rows[0],
      by = {};
    rows.forEach(p => {
      const sh = SHOPS.find(x => x.name === p.shop);
      if (!sh || sh.lat == null) return;
      (by[sh.name] = by[sh.name] || { sh, ps: [] }).ps.push(p);
    });
    gmEntries = Object.values(by)
      .map(({ sh, ps }) => {
        ps.sort((a, b) => per(a) - per(b));
        return { sh, ps, pos: { lat: sh.lat, lng: sh.lng }, price: ps[0].price };
      })
      .sort((a, b) => a.price - b.price);
    gmBestName = best ? best.shop : null;
    // 空白マス：値段を扱っていそうなのに、この袋の値段がまだないお店（グレーの「？」ピン）
    const known = new Set(rows.map(p => p.shop));
    gmBlanks = LIVE
      ? SHOPS.filter(x => x.lat != null && x.handles !== false && (x.city || 'narita') === CITY && !known.has(x.name)).map(sh => ({
          sh,
          pos: { lat: sh.lat, lng: sh.lng }
        }))
      : [];
    {
      // 空白マスの残り数（コンプリートしたくなる気持ちに）
      const bb = document.getElementById('blankBar'),
        cand = SHOPS.filter(x => x.lat != null && x.handles !== false && (x.city || 'narita') === CITY),
        done = cand.filter(x => known.has(x.name)).length,
        left = cand.length - done;
      if (!LIVE || !cand.length) {
        bb.hidden = true;
      } else {
        const pct = Math.round((done / cand.length) * 100);
        bb.innerHTML = left
          ? `<div class="bt"><span>${esc(tname(selT))}・${esc(SIZES[selS])}の値段がわかるお店</span><b>${done}店</b></div><div class="bp" aria-hidden="true"><i style="width:${Math.max(pct, 3)}%"></i></div><p>グレーの「？」は、値段がまだわからないお店（<b>あと${left}店</b>ほど）。地図にないお店の値段も載せられます 📍</p>`
          : `<div class="bt"><span>${esc(tname(selT))}・${esc(SIZES[selS])}</span><b>${done}店 🎉</b></div><div class="bp" aria-hidden="true"><i style="width:100%"></i></div><p>「？」のお店は全部うまりました。地図にないお店の値段も載せられます 📍</p>`;
        bb.setAttribute('role', 'status');
        bb.hidden = false;
      }
    }
    const bounds = new GM.LatLngBounds();
    gmEntries.forEach(e => bounds.extend(e.pos));
    if (here) bounds.extend(here);
    const n = gmEntries.length + (here ? 1 : 0);
    if (n > 1) gmMap.fitBounds(bounds, 60);
    else if (n === 1) {
      gmMap.setCenter(bounds.getCenter());
      gmMap.setZoom(14);
    }
    renderPins();
  }
  function renderPins() {
    if (!gmMap) return;
    const Pin = pinClass(),
      z = gmMap.getZoom();
    gmZoomDrawn = z;
    gmMarks.forEach(m => m.setMap(null));
    gmMarks = [];
    gmInfo.close();
    // 画面上の距離（ピクセル）を、ズームから近似で計算する
    const k = (256 * Math.pow(2, z)) / 360,
      px = (a, b) => Math.hypot((a.lng - b.lng) * k, ((a.lat - b.lat) * k) / Math.cos((a.lat * Math.PI) / 180));
    const groups = [];
    gmEntries.forEach(e => {
      const g = groups.find(g => px(g.pos, e.pos) < 70);
      if (g) g.items.push(e);
      else groups.push({ pos: e.pos, items: [e] });
    });
    groups.forEach(g => {
      const isBest = g.items.some(e => e.sh.name === gmBestName),
        min = g.items[0].price;
      if (g.items.length === 1) {
        // かなり近づいたときだけ、短い店名（最初の単語。例：コーナン）を値段の下に小さく出す。正式名はタップで出る
        const e = g.items[0],
          near = z >= 16,
          short = e.sh.name.split(/[\s　]/)[0];
        const html = `<div class="lab"><b>${e.price}円</b>${near ? `<span class="nm">${esc(short)}</span>` : ''}</div><span class="dot"></span>`;
        const m = new Pin(e.pos, html, isBest, () => showShop(e));
        m.setMap(gmMap);
        gmMarks.push(m);
      } else {
        const html = `<div class="lab"><b>${min}円〜</b><span class="nm">${g.items.length}店</span></div><span class="dot"></span>`;
        const m = new Pin(g.pos, html, isBest, () => {
          const b = new GM.LatLngBounds();
          g.items.forEach(e => b.extend(e.pos));
          const same = g.items.every(e => e.pos.lat === g.items[0].pos.lat && e.pos.lng === g.items[0].pos.lng);
          if (same || z >= 18) showList(g);
          else gmMap.fitBounds(b, 80);
        });
        m.setMap(gmMap);
        gmMarks.push(m);
      }
    });
    // 空白マスは値段ピンの下に小さく。近くに値段ピンがあるときは重ならないよう出さない
    gmBlanks.forEach(b => {
      if (groups.some(g => px(g.pos, b.pos) < 34)) return;
      const m = new Pin(
        b.pos,
        `<div class="lab q"><b>？</b>${z >= 16 ? `<span class="nm">${esc(b.sh.name.split(/[\s　]/)[0])}</span>` : ''}</div><span class="dot"></span>`,
        false,
        () => showBlank(b)
      );
      m.blank = true;
      m.setMap(gmMap);
      gmMarks.push(m);
    });
    if (here) {
      const m = new Pin(
        here,
        '<div class="lab">いまここ</div><span class="dot" style="background:#38b6ea"></span>',
        false,
        null
      );
      m.setMap(gmMap);
      gmMarks.push(m);
    }
    if (gmEntries.length)
      setTimeout(() => {
        pinHinted = true;
      }, 50);
  }
  function openInfo(pos, html) {
    gmInfo.setContent(`<div style="color:#111;font-size:14px;max-width:240px">${html}</div>`);
    gmInfo.setPosition(pos);
    gmInfo.setOptions({ pixelOffset: new GM.Size(0, -44) });
    gmInfo.open({ map: gmMap });
  }
  function showShop(e) {
    openInfo(
      e.pos,
      `<b>${esc(e.sh.name)}</b>${e.sh.outside && CITY === 'narita' ? '<br><small>📍 成田市外のお店（成田市の袋も売っています）</small>' : ''}<br>${e.ps.map(p => `${p.price}円（${p.sheets}枚入り）・最終確認 ${when(p)}`).join('<br>')}${e.sh.address && !/^要確認/.test(e.sh.address) ? `<br><small>${esc(e.sh.address)}</small>` : ''}`
    );
  }
  // 同じ建物（例：1階と5階）など、ズームしても分かれないときは一覧で出す
  function showBlank(b) {
    openInfo(
      b.pos,
      `<b>${esc(b.sh.name)}</b>${b.sh.outside && CITY === 'narita' ? '<br><small>📍 成田市外のお店（成田市の袋も売っています）</small>' : ''}<br>この袋の値段は、<b>まだわかっていません</b>。<br>あなたが最初に教えると、経験値+10 🎯<br><button type="button" onclick="gmInfo.close();go('give')" style="margin-top:8px;width:100%;min-height:40px;border:0;border-radius:10px;background:var(--go);color:#fff;font-weight:800;font-size:15px">値段を載せる</button>`
    );
    track('blank_pin', { s: b.sh.name.slice(0, 30) });
  }
  function showList(g) {
    openInfo(g.pos, g.items.map(e => `<b>${e.price}円</b> ${esc(e.sh.name)}`).join('<br>'));
  }
  function drawMap(rows) {
    if (LIVE) {
      if (!gmMap) {
        const b = document.getElementById('map');
        if (b && !b.querySelector('.bootMsg'))
          b.innerHTML = '<div class="bootMsg" role="status"><div class="spin"></div>地図を読み込んでいます…</div>';
      }
      loadGM().then(g => {
        if (g) drawGoogleMap(rows);
        else drawSketch(rows);
      });
      return;
    }
    drawSketch(rows);
  }
  function drawSketch(rows) {
    const box = document.getElementById('map'),
      t = T(selT);
    box.style.setProperty('--best', t.c);
    const by = {};
    rows.forEach(p => {
      const s = SHOPS.find(x => x.name === p.shop);
      if (!s || s.lat == null) return;
      const k = s.lat + ',' + s.lng;
      (by[k] = by[k] || { s, ps: [] }).ps.push(p);
    });
    const geoS = SHOPS.filter(s => s.lat != null),
      lat = geoS.map(s => s.lat),
      lng = geoS.map(s => s.lng);
    if (!geoS.length) {
      box.innerHTML =
        '<div class="empty">地図はただいま準備中です。お店の場所を登録したら、ここにピンが立ちます。</div>';
      return;
    }
    const la0 = Math.min(...lat) - 0.006,
      la1 = Math.max(...lat) + 0.004,
      ln0 = Math.min(...lng) - 0.006,
      ln1 = Math.max(...lng) + 0.006;
    const X = g => Math.max(14, Math.min(86, 8 + ((g - ln0) / (ln1 - ln0)) * 84)),
      Y = a => Math.max(18, Math.min(96, 14 + ((la1 - a) / (la1 - la0)) * 80));
    const best = rows[0];
    const roads = `<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><g fill="none" stroke="rgba(120,140,125,.35)" stroke-width=".8"><path d="M0 62 C30 58 55 70 100 64"/><path d="M38 0 C40 30 52 60 50 100"/><path d="M0 30 C25 36 60 24 100 34"/><path d="M72 0 C70 40 80 70 78 100"/></g></svg>`;
    const pins = Object.values(by)
      .map(({ s, ps }) => {
        ps.sort((a, b) => per(a) - per(b));
        const isBest = ps.includes(best);
        return `<div class="pin ${isBest ? 'best' : ''}" style="left:${X(s.lng)}%;top:${Y(s.lat)}%"><div class="lab">${ps.map(p => `<b>${p.price}円</b> ${esc(p.shop.replace('サンプル', ''))}`).join('<br>')}</div><span class="dot"></span></div>`;
      })
      .join('');
    const me = here
      ? `<div class="pin" style="left:${X(here.lng)}%;top:${Y(here.lat)}%"><div class="lab">いまここ</div><span class="dot" style="background:#38b6ea"></span></div>`
      : '';
    box.innerHTML = roads + pins + me;
  }

  // ---------- [4b] 袋のことを聞く（チャットボットの第一歩。Issue #1）----------
  // よくある質問（どこが安い？／大と小どっちがお得？／赤い袋は何用？）は、画面の中のデータですぐ答える（AIを使わない＝速くて無料）。
  // それ以外はサーバーの /api/chat（写真の読み取りと同じAI。1日の回数に上限）。
  // 分別の細かい話は、成田市の公式アプリ「さんあ～る」と市のガイドブックへ案内する（ゴミ袋ナビは袋とお金に強くして、すみ分ける）
  const SANR_N = '細かい分別や収集日は、成田市の公式アプリ「さんあ～る」と市のガイドブックが確実です。',
    SANR_T = '細かい分別や収集日は、富里市のホームページの「ごみ分別検索」と、ごみ分別アプリ「さんあ～る」が確実です。';
  const sanr = () => (CITY === 'tomisato' ? SANR_T : SANR_N);
  const LITERS = { tokudai: 45, dai: 30, sho: 15 };
  const COLOR = { kanen: '水色', pet: 'オレンジ', pla: '白', binkan: '赤', kana: '黄' };
  const ASK_NAME = { kanen: '可燃ごみ', pet: 'ペットボトル', pla: 'プラスチック製容器包装', binkan: 'ビン・カン', kana: '金物・陶磁器・ガラス類' };
  const ASK_T = [
    ['kanen', /可燃|燃える|もえる|燃やす|生ごみ|生ゴミ|水色/],
    ['pet', /ペット|オレンジ/],
    ['pla', /プラ|白い|白の|白色/],
    ['binkan', /ビン|びん|瓶|缶|カン|赤い|赤の|赤色/],
    ['kana', /金物|陶磁器|陶器|ガラス|黄色|黄の/]
  ];
  // 富里を見ているときは、同じ用途の富里の袋に読みかえる（2026-12-15）
  COLOR.tmoyasu = '緑';
  COLOR.tmoyasanai = 'ピンク';
  COLOR.tbin = '青';
  COLOR.tpet = '白っぽい半透明';
  ASK_NAME.tmoyasu = '富里市のもやせるごみ';
  ASK_NAME.tmoyasanai = '富里市のもやせないごみ';
  ASK_NAME.tbin = '富里市のびん';
  ASK_NAME.tpet = '富里市のペットボトル';
  const TOMI = { kanen: 'tmoyasu', kana: 'tmoyasanai', binkan: 'tbin', pet: 'tpet' };
  const ASK_T_TOMI = [
    ['tmoyasanai', /不燃|もやせない|燃やせない|燃えない|ピンク/],
    ['tmoyasu', /可燃|燃える|もえる|もやせる|燃やせる|生ごみ|生ゴミ|緑/],
    ['tpet', /ペット/],
    ['tbin', /ビン|びん|瓶|青い|青の|青色/]
  ];
  const ASK_EX = ['可燃の大はどこが安い？', '大と小どっちがお得？', '値段を載せるには？'];
  function askLocal(q0) {
    const q = String(q0).normalize('NFKC');
    const hit = CITY === 'tomisato' ? ASK_T_TOMI.find(([, r]) => r.test(q)) : ASK_T.find(([, r]) => r.test(q));
    if (CITY === 'tomisato' && /プラ/.test(q) && /袋/.test(q)) return '富里市には、プラスチック製容器包装の指定袋はありません（富里市の指定袋は、もやせる・もやせない・びん・ペットボトルの4種類）。';
    const sz = [
      /特大|45\s*[Lリ]/.test(q) && 'tokudai',
      /(^|[^特最])大|30\s*[Lリ]/.test(q) && 'dai',
      /(^|[^最])小(?!銭)|15\s*[Lリ]/.test(q) && 'sho'
    ].filter(Boolean);
    // 捨て方・分別・収集日の質問は、ここでは答えない（AIにひとこと答えてもらい、「さんあ～る」へ案内）
    if (/捨て|出し方|出す|分別|収集|何曜/.test(q)) return null;
    const money = /安|お得|得|値段|価格|いくら|円|どこで(買|売)|売って/.test(q);
    // 1) 袋の色・何用
    // 「袋」の話のときだけ答える（「スプレー缶は何ごみ？」のような品目の質問は、AI＋「さんあ～る」へ）
    if (/袋/.test(q) && !/どの袋/.test(q) && /何用|なに用|何ごみ|何ゴミ|なにごみ|何色|なに色|色は|の色/.test(q) && hit && !money) {
      const t = T(hit[0]);
      return `${COLOR[t.k]}の袋は「${ASK_NAME[t.k]}」用です（サイズ：${t.sizes.map(z => SIZES[z]).join('・')}）。\n${sanr()}`;
    }
    if (!money || /何ごみ|何ゴミ|なにごみ|どの袋/.test(q)) return null;
    // サイズどうしを比べるのは、サイズを2つ書いたときか「サイズ」と書いたときだけ（「コーナンとカインズどっちが安い？」はAIへ）
    const sizeCmp = (sz.length >= 2 || /サイズ/.test(q)) && /どっち|どちら|お得|比べ/.test(q);
    if (!sizeCmp && /どっち|どちら|比べ/.test(q)) return null;
    const k = hit ? hit[0] : sizeCmp ? (CITY === 'tomisato' ? TOMI.kanen : 'kanen') : null;
    if (!k) return null;
    const t = T(k);
    const zs = sz.filter(z => t.sizes.includes(z));
    const best = z =>
      posts
        .filter(p => p.type === k && p.size === z && days(p) <= 90 && p.price > 0 && p.sheets > 0)
        .sort((a, b) => per(a) - per(b))[0];
    const line = p =>
      `${p.shop}で${p.price}円（${p.sheets}枚入り・税込、最終確認 ${when(p)}${pending(p) ? '・運営が確認中' : ''}）`;
    // 2) 大と小、どっちがお得？（1リットルあたりで比べる）
    if (sizeCmp && CITY === 'tomisato')
      return '富里市の袋は、リットルの表示がないので、大きさどうしの比べ方は準備中です。いまは種類・大きさごとの安いお店を答えられます。';
    if (sizeCmp) {
      const rows = (zs.length >= 2 ? zs : t.sizes).map(z => ({ z, p: best(z) })).filter(x => x.p);
      if (rows.length < 2)
        return `${ASK_NAME[k]}の袋は、まだサイズどうしを比べられるほど値段の情報がありません。お店で見かけたら「値段を載せる」から教えてください。`;
      rows.forEach(x => (x.l = per(x.p) / LITERS[x.z]));
      rows.sort((a, b) => a.l - b.l);
      return `${ASK_NAME[k]}の袋を1リットルあたりで比べると、${SIZES[rows[0].z]}がお得です（いちばん安いお店どうしで比べた目安）。\n${rows
        .map(x => `・${SIZES[x.z]}：${line(x.p)} → 1Lあたり約${x.l.toFixed(2)}円`)
        .join('\n')}`;
    }
    // 3) どこが安い？
    const rows = (zs.length ? zs : t.sizes).map(z => ({ z, p: best(z) }));
    if (!rows.some(x => x.p))
      return `${ASK_NAME[k]}の袋は、まだ90日以内の値段の情報がありません。お店で見かけたら「値段を載せる」から教えてください。`;
    return `${ASK_NAME[k]}の袋でいちばん安いのは：\n${rows
      .map(x => `・${SIZES[x.z]}：${x.p ? line(x.p) : 'まだ情報がありません'}`)
      .join('\n')}`;
  }
  // ---------- 使い方ガイド（Issue #3）：サイトの使い方の質問に、AIを使わずすぐ答える。答えの下に「その画面へ移動する」ボタン
  // ★画面のボタン名や配置を変えたら、ここ（HOWTO）と src/worker.js の USAGE_TXT もいっしょに直す（README のきまり）
  const HOWTO = [
    {
      r: /丸い|まるい|はてな|？ボタン|聞くボタン|右下のボタン|ボタン.*(邪魔|じゃま|動か|うごか|隠|かく|移動|消)/,
      a: '画面の端の丸いボタン（袋のことを聞く）は、指で押さえたまま動かすと好きな高さに移動できます。離すと近いほうの端に寄ります。画面の外へ押し出すと半分だけ隠れ、隠れたところをタップするとまた出てきます。'
    },
    {
      r: /写真(なし|が無|がない|を撮れ|撮れない)|文字で|手入力|手で入力|打ち込/,
      a: '上のタブの「値段を載せる」を開いて、青いボタンの下にある「写真なしで、文字で入力する ›」を押してください。お店・袋の種類・サイズ・値段を選んで入力できます。',
      go: 'hand'
    },
    {
      r: /読み取|読めな|読まな|認識|うまく撮|撮り方|失敗/,
      a: 'ゴミ袋と値札（ポップ）が両方入るように、明るいところで正面から1枚撮ってください。棚のゴミ袋コーナーまるごと1枚でも読めます。それでもだめなときは「写真なしで、文字で入力する」が使えます。',
      go: 'give'
    },
    {
      r: /載せ|のせ|投稿|値段を(入れ|追加|教え)|教えたい|レシート/,
      a: '上のタブの「値段を載せる」を開いて、「お店の値札・商品を撮る」（ゴミ袋と値札をいっしょに1枚）か、「買ったあと、レシートを撮る」を押してください。AIが読み取るので、内容を確かめて送るだけです。',
      go: 'give'
    },
    {
      r: /(富里|成田|市).*(切り替|切りかえ|変え|変更)|切り替え/,
      a: 'いちばん上の「成田｜富里」のボタンをタップすると、見る市が切り替わります。成田は青、富里は緑の画面になります。最後に選んだ市は、次に開いたときも覚えています。',
      go: 'city'
    },
    {
      r: /地図|マップ|ピン(?!ク)|探し方|見方|使い方/,
      a: '上のタブの「安いお店を見る」の「地図で見る」で、袋の種類とサイズを選ぶと、その袋を売っているお店が地図に出ます。ピンをタップすると、そのお店の値段が見られます。',
      go: 'map'
    },
    {
      r: /登録|ログイン|アカウント|サインイン|引き継/,
      a: '右上の「≡」メニューの「登録・ログイン」から登録できます。パスワードはいりません（Googleかメールの確認番号）。登録すると経験値と称号がたまり、別のスマホでも引き継がれます。',
      go: 'login'
    },
    {
      r: /自分の(投稿|値段|ページ)|消したい|消せ|削除|間違えて|まちがえて/,
      a: '右上の「≡」メニューの「自分のページ（載せた値段）」で、自分が載せた値段を見られます。',
      go: 'mine'
    },
    {
      r: /問い合わせ|不具合|バグ|要望|意見|連絡|おかしい/,
      a: '右上の吹き出しのボタン、または「≡」メニューの「気づいたこと・お問い合わせ」から送れます。どの画面で何が起きたかを書いてもらえると助かります。',
      go: 'contact'
    },
    {
      r: /個人情報|プライバシー|安全|見られ|名前.*(出|表示)/,
      a: 'ほかの人に表示されるのは、ニックネームと称号だけです。Googleの名前やメールアドレスは表示しません。くわしくは「≡」メニューの「情報の扱い（プライバシー）」にあります。',
      go: 'privacy'
    }
  ];
  // 小窓を閉じる（history.back は少し遅れて効く）のを待ってから移動する。先に移動すると、戻る操作が1つずれる
  const closeThen = fn => {
    const wasHist = sheetHist;
    close();
    if (!wasHist) return fn();
    let done = false;
    const run = () => {
      if (done) return;
      done = true;
      window.removeEventListener('popstate', run);
      setTimeout(fn, 0);
    };
    window.addEventListener('popstate', run);
    setTimeout(run, 350);
  };
  const JUMP = {
    give: { label: '値段を載せる画面を開く', run: () => closeThen(() => go('give')) },
    hand: {
      label: '文字で入力する画面を開く',
      run: () =>
        closeThen(() => {
          go('give');
          setTimeout(() => document.getElementById('handOpen').click(), 60);
        })
    },
    map: {
      label: '地図を見る',
      run: () =>
        closeThen(() => {
          go('compare');
          setTimeout(() => {
            const h = document.getElementById('mapH');
            if (h && h.scrollIntoView) h.scrollIntoView({ block: 'start' });
          }, 60);
        })
    },
    city: {
      label: '切り替えボタンを見る',
      run: () =>
        closeThen(() => {
          go('compare');
          const sw = document.getElementById('citySw');
          if (sw) {
            sw.classList.add('flash');
            setTimeout(() => sw.classList.remove('flash'), 1800);
          }
        })
    },
    login: { label: '登録・ログインを開く', run: () => login(askView) },
    mine: { label: '自分のページを開く', run: () => myPage(askView) },
    contact: { label: 'お問い合わせを開く', run: () => contact('使い方ガイド') },
    privacy: { label: '情報の扱いを読む', run: () => window.open('/privacy.html#privacy', '_blank', 'noopener') }
  };
  // 使い方の質問か？（袋の値段の質問「可燃の大はどこが安い？」は袋の答えに回す）
  const guideAnswer = q => {
    q = String(q).normalize('NFKC');
    // 値段・袋の種類の質問は、袋の答え（askLocal とAI）に回す。ただし「載せ方」「やり方」など使い方の言葉があれば使い方
    if (
      /安|いくら|値段|円|価格|どこで買|最安|お得|何用|何色|色は|袋は/.test(q) &&
      !/載せ|のせ|投稿|入力|撮|動か|隠|切り替|ログイン|登録|問い合わせ|使い方|やり方|どうやって|どうすれば|地図|マップ/.test(q)
    )
      return null;
    const g = HOWTO.find(x => x.r.test(q));
    return g ? { a: g.a, go: g.go } : null;
  };

  function askFallback(q) {
    return /分別|捨て|出し方|出す|収集|何曜|電池|スプレー|粗大/.test(String(q).normalize('NFKC'))
      ? sanr()
      : `いまは、袋の値段と種類、このサイトの使い方の質問に答えられます。たとえば「${ASK_EX.join('」「')}」のように聞いてください。`;
  }
  const ASK_LOG = [];
  const askBubbles = () =>
    ASK_LOG.map(
      x =>
        `<div class="askQ">${esc(x.q)}</div><div class="askA${x.a ? '' : ' wait'}">${x.a ? esc(x.a) : '考えています…'}${
          x.go && JUMP[x.go] ? `<button type="button" class="askJump" data-jump="${x.go}">${JUMP[x.go].label} ›</button>` : ''
        }</div>`
    ).join('');
  function askView() {
    track('ask_open');
    show(`<h2 id="sh">❓ 袋のことを聞く</h2><p class="priv">${CITIES[CITY].n}市の指定ごみ袋の「値段」と「種類」、このサイトの「使い方」に答えます。答えの元は、みんなが載せた値段と、袋の種類（色・サイズ）、使い方ガイドの情報だけです。</p>
  <div class="askLog" id="askLog" aria-live="polite">${askBubbles()}</div>
  <div class="chips askEx" id="askEx">${ASK_EX.map(x => `<button type="button">${esc(x)}</button>`).join('')}</div>
  <form class="askForm" id="askForm"><input class="in" id="askIn" maxlength="200" placeholder="例：ペットボトルの袋はどこが安い？" autocomplete="off" enterkeyhint="send" aria-label="質問"><button class="big go" type="submit" id="askGo">聞く</button></form>
  <p class="priv">${sanr()}</p>`);
    const log = panel.querySelector('#askLog'),
      inp = panel.querySelector('#askIn'),
      go = panel.querySelector('#askGo');
    const draw = () => {
      const L = document.getElementById('askLog');
      if (!L) return;
      L.innerHTML = askBubbles();
      const last = L.lastElementChild;
      if (last && last.scrollIntoView) last.scrollIntoView({ block: 'nearest' });
    };
    const send = async q => {
      q = String(q || '')
        .trim()
        .slice(0, 200);
      if (!q || go.disabled) return;
      const item = { q, a: '' };
      ASK_LOG.push(item);
      if (ASK_LOG.length > 10) ASK_LOG.shift();
      inp.value = '';
      go.disabled = true;
      draw();
      const gd = guideAnswer(q);
      let a = gd ? gd.a : askLocal(q),
        by = gd ? 'guide' : 'local';
      if (gd && gd.go) item.go = gd.go;
      if (!a && LIVE) {
        try {
          const r = await (
            await fetch('/api/chat', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ q, device: DEV })
            })
          ).json();
          if (r.ok && r.answer) {
            a = r.answer;
            by = 'ai';
          } else if (r.limited) {
            a = (r.reason || '今日の質問の回数がいっぱいになりました。') + '\n' + askFallback(q);
            by = 'limited';
          }
        } catch (e) {}
      }
      if (!a) {
        a = askFallback(q);
        by = 'none';
      }
      item.a = a;
      track('ask', { by, len: q.length, go: item.go || '' });
      go.disabled = false;
      draw();
    };
    panel.querySelector('#askForm').onsubmit = e => {
      e.preventDefault();
      send(inp.value);
    };
    log.onclick = e => {
      const b = e.target.closest('[data-jump]');
      if (!b || !JUMP[b.dataset.jump]) return;
      track('ask_jump', { to: b.dataset.jump });
      JUMP[b.dataset.jump].run();
    };
    panel.querySelector('#askEx').onclick = e => {
      const b = e.target.closest('button');
      if (b) send(b.textContent);
    };
    if (log.lastElementChild && log.lastElementChild.scrollIntoView)
      log.lastElementChild.scrollIntoView({ block: 'nearest' });
  }
  // 袋のことを聞く：画面の端に寄せる丸いボタン（2026-12-14 Taku案）
  //  ・タップ → 質問の小窓を開く
  //  ・ドラッグ → 好きな高さへ。離すと近いほうの端（左か右）に吸いつく
  //  ・端の外へ押し出す → 半分だけ見える形で隠れる。隠れた状態でタップすると出てくる
  //  ・場所と隠れ具合は、この端末に覚えておく（localStorage が使えなければ毎回右下）
  {
    const fab = document.getElementById('askBtn');
    if (fab) {
      const KEY = 'gomi-askfab';
      const SIZE = 56,
        GAP = 10,
        TUCK = 0.6; // 隠すときに画面の外へ出す割合
      let st = { side: 'right', y: 0.72, tucked: false };
      try {
        const v = JSON.parse(localStorage.getItem(KEY) || 'null');
        if (v && (v.side === 'left' || v.side === 'right') && typeof v.y === 'number')
          st = { side: v.side, y: Math.min(1, Math.max(0, v.y)), tucked: !!v.tucked };
      } catch (e) {}
      const save = () => {
        try {
          localStorage.setItem(KEY, JSON.stringify(st));
        } catch (e) {}
      };
      const bounds = () => {
        const w = window.innerWidth,
          h = window.innerHeight;
        return { w, h, top: 70, bottom: h - SIZE - 24 }; // 上の見出しと下の端は避ける
      };
      const place = () => {
        const b = bounds();
        const y = b.top + (b.bottom - b.top) * st.y;
        let x = st.side === 'left' ? GAP : b.w - SIZE - GAP;
        if (st.tucked) x = st.side === 'left' ? -SIZE * TUCK : b.w - SIZE * (1 - TUCK);
        fab.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
        fab.dataset.side = st.side;
        fab.classList.toggle('tucked', st.tucked);
        fab.setAttribute(
          'aria-label',
          st.tucked ? '袋のことを聞くボタンを出す' : '袋のことを聞く（どこが安い？ どっちがお得？）'
        );
      };
      place();
      window.addEventListener('resize', place);

      // はじめての人にだけ、ひとこと吹き出しを数秒だけ出す
      try {
        if (!localStorage.getItem('gomi-asktip')) {
          const tip = document.getElementById('askTip');
          if (tip && !st.tucked) {
            tip.hidden = false;
            setTimeout(() => (tip.hidden = true), 4000);
          }
          localStorage.setItem('gomi-asktip', '1');
        }
      } catch (e) {}

      let drag = null;
      fab.addEventListener('pointerdown', e => {
        const r = fab.getBoundingClientRect();
        drag = { id: e.pointerId, sx: e.clientX, sy: e.clientY, dx: e.clientX - r.left, dy: e.clientY - r.top, moved: false };
        try {
          fab.setPointerCapture(e.pointerId);
        } catch (er) {}
      });
      fab.addEventListener('pointermove', e => {
        if (!drag || e.pointerId !== drag.id) return;
        if (!drag.moved && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < 8) return; // 指のぶれはタップ扱い
        drag.moved = true;
        fab.classList.add('drag');
        const tip = document.getElementById('askTip');
        if (tip) tip.hidden = true;
        const x = e.clientX - drag.dx,
          y = e.clientY - drag.dy;
        fab.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
      });
      const end = e => {
        if (!drag || e.pointerId !== drag.id) return;
        const d = drag;
        drag = null;
        fab.classList.remove('drag');
        if (!d.moved) return; // タップは click で扱う
        const b = bounds();
        const cx = e.clientX - d.dx + SIZE / 2;
        st.side = cx < b.w / 2 ? 'left' : 'right';
        // 端の外へ半分以上押し出したら隠す
        const left = e.clientX - d.dx;
        st.tucked = left < -SIZE * 0.35 || left > b.w - SIZE * 0.65;
        const y = e.clientY - d.dy;
        st.y = Math.min(1, Math.max(0, (y - b.top) / Math.max(1, b.bottom - b.top)));
        place();
        save();
        track('askfab', { a: st.tucked ? 'tuck' : 'move', side: st.side });
        fab.dataset.justDragged = '1';
        setTimeout(() => delete fab.dataset.justDragged, 50);
      };
      fab.addEventListener('pointerup', end);
      fab.addEventListener('pointercancel', end);
      fab.addEventListener('click', () => {
        if (fab.dataset.justDragged) return;
        if (st.tucked) {
          st.tucked = false; // 隠れているときは、まず出てくるだけ
          place();
          save();
          track('askfab', { a: 'untuck' });
          return;
        }
        askView();
      });
    }
  }
  // ---------- 本番：みんなのデータを読み込む（サーバー経由でデータベースから） ----------
  // 本番サイトでは、試作用のサンプル店・サンプル投稿を外して、本物のデータだけを表示する
  const onLive = () =>
    /^https?:$/.test(location.protocol) && !!location.host && !/claude\.ai|claudeusercontent/.test(location.host);
  let LIVE = false;
  const SEEN = new Set();
  // 本番では、データが届くまでサンプルの地図を出さない（起動直後に古い試作の地図が一瞬見えていた）
  let BOOT = onLive();
  if (BOOT) {
    const tn = document.getElementById('topNote');
    if (tn) tn.textContent = `${CITIES[CITY].n}市の指定ゴミ袋が、いちばん安いお店がわかります。値段はみんなの投稿です（β版）。`;
  }
  async function loadLive() {
    if (!onLive()) return;
    try {
      const r = await (await fetch('/api/data', { cache: 'no-store' })).json();
      if (!r.ok) throw new Error('data');
      LIVE = true;
      BOOT = false;
      setTimeout(loadImpact, 1500);
      const tn = document.getElementById('topNote');
      if (tn) tn.textContent = `${CITIES[CITY].n}市の指定ゴミ袋が、いちばん安いお店がわかります。値段はみんなの投稿です（β版）。`;
      for (let i = SHOPS.length - 1; i >= 0; i--) if (!SHOPS[i].real) SHOPS.splice(i, 1);
      // データベースのお店で上書きする（画面に最初から入っているコーナンなども、座標と住所をデータベースのものにする）
      if (r.aliases) ALIAS = r.aliases;
      r.shops.forEach(x => {
        const v = {
          name: x.name,
          lat: x.lat,
          lng: x.lng,
          real: true,
          area: x.area,
          handles: x.handles_bag,
          address: x.address,
          outside: x.in_narita === false,
          city: x.city === 'tomisato' || (!x.city && x.in_narita === false && /富里/.test(x.name)) ? 'tomisato' : 'narita'
        };
        const i = SHOPS.findIndex(y => y.name === x.name);
        if (i >= 0) SHOPS[i] = v;
        else SHOPS.push(v);
      });
      for (let i = posts.length - 1; i >= 0; i--) if (!posts[i].mine) posts.splice(i, 1);
      // 自分の投稿も、データベースの内容を正とする（運営者がお店を直したり、非表示にしたりした分を反映。2026-12-13：直したのに古い店名のまま見えていた）
      const srv = new Map(r.posts.filter(q => q.sid).map(q => [q.sid, q]));
      for (let i = posts.length - 1; i >= 0; i--) {
        const p = posts[i];
        if (!p.mine || !p.sid) continue;
        const q = srv.get(p.sid);
        if (!q) {
          posts.splice(i, 1);
          continue;
        }
        Object.assign(p, {
          shop: q.shop,
          type: q.type,
          size: q.size,
          sheets: q.sheets,
          price: q.price,
          anon: q.anon,
          date: new Date(q.date + 'T12:00:00')
        });
      }
      save();
      const mineIds = new Set(posts.filter(p => p.sid).map(p => p.sid));
      r.posts.forEach(q => {
        if (!q.shop || mineIds.has(q.sid)) return;
        q.date = new Date(q.date + 'T12:00:00');
        // 自分の端末に残っている同じ投稿（データベースにつながる前の投稿）とは重ねない
        if (
          posts.some(
            p =>
              p.mine &&
              !p.sid &&
              p.shop === q.shop &&
              p.type === q.type &&
              p.size === q.size &&
              p.price === q.price &&
              ymd(p.date) === ymd(q.date)
          )
        )
          return;
        posts.push(q);
      });
      // 最初は、情報がいちばん多い袋を選んでおく（空っぽの画面から始めない）
      if (!userPicked) {
        const c = {};
        posts
          .filter(p => !pending(p))
          .forEach(p => {
            const k = p.type + '/' + p.size;
            c[k] = (c[k] || 0) + 1;
          });
        const top = Object.entries(c).sort((a, b) => b[1] - a[1])[0];
        if (top) [selT, selS] = top[0].split('/');
      }
      drawPick();
      drawResult();
      loadReplies();
      finishLogin();
    } catch (e) {
      if (BOOT) {
        BOOT = 'fail';
        drawResult();
      }
    }
  }
  // 投稿をデータベースに送る（失敗しても、自分の端末には残る）
  // 棚まるごと1枚で何種類も読めたときは、4件ずつまとめて順番に送る（同時に9回送ると使いすぎ防止にかかって消えていた。Issue #6）
  const POST_BATCH = 4;
  // gps は送り始めに一度だけ決める（あとで別の写真を読んでも、送り直しで位置が入れ替わらないように）
  async function sendPosts(list, gps) {
    if (!list.length) return;
    if (!LIVE) {
      // つながっていないときは、印をつけて次に開いたときに送る
      list.forEach(p => (p.unsent = true));
      save();
      return;
    }
    if (gps === undefined) gps = read && read.newShop && read.gps ? { lat: read.gps.lat, lng: read.gps.lng } : null;
    // 送り直し（その場でも、次に開いたときも）で同じものを使えるよう、位置とAIの証明を投稿ごとに覚えておく
    list.forEach(p => {
      if (p.gps === undefined) p.gps = gps;
      if (!p.proofs) p.proofs = PROOFS.slice(-8);
    });
    const failed = [];
    let saved = 0,
      held = 0;
    // 送り直し（前に届かなかったもの）は、サーバーで「もう保存されていないか」を余分に確かめるので2件ずつ
    const size = list.some(p => p.unsent) ? 2 : POST_BATCH;
    for (let k = 0; k < list.length; k += size) {
      const chunk = list.slice(k, k + size);
      let res = null;
      try {
        const tok = AUTH.get() ? await authToken() : null;
        res = await (
          await fetch('/api/post', {
            method: 'POST',
            headers: Object.assign({ 'content-type': 'application/json' }, tok ? { authorization: 'Bearer ' + tok } : {}),
            body: JSON.stringify({
              device: DEV,
              items: chunk.map(p => ({
                gps: p.gps || null,
                resend: !!p.unsent,
                conflict: !!p.conflict,
                city_guess: !!p.cityGuess,
                proofs: p.proofs || [],
                shop: p.shop,
                type: p.type,
                size: p.size,
                sheets: p.sheets,
                price: p.price,
                src: p.src,
                geo: p.geo,
                date: ymd(p.date)
              }))
            })
          })
        ).json();
      } catch (e) {
        LOG.push({ at: new Date().toISOString(), what: '投稿の送信に失敗', raw: String(e) });
      }
      const rs = res && Array.isArray(res.results) ? res.results : [];
      if (!rs.length && res) LOG.push({ at: new Date().toISOString(), what: '投稿の保存に失敗', raw: JSON.stringify(res) });
      chunk.forEach((p, i) => {
        const r = rs[i];
        if (!r || !r.ok) {
          p.unsent = true;
          failed.push(p);
          if (r) LOG.push({ at: new Date().toISOString(), what: '投稿の保存に失敗', raw: JSON.stringify(r) });
          return;
        }
        saved++;
        delete p.unsent;
        delete p.gps;
        delete p.proofs;
        p.sid = r.sid;
        // サーバーの判定：確認前の投稿にも印をつけて、すぐ表示する（運営があとで確認）
        p.anon = r.status !== 'ok';
        p.note = (r.reasons || []).join('／');
        if (p.anon) held++;
        track('post_status', { status: r.status, why: p.note.slice(0, 60) });
      });
    }
    save();
    drawResult();
    track('post_saved', { n: list.length, saved, failed: failed.length });
    showSendState(failed.length);
    if (failed.length) failBar(failed);
    else if (held) toast('投稿を受け取りました。ほかの人が同じ値段を確かめると、地図に反映されます 🙌');
  }
  // 「ありがとう」画面の文を、届いたかどうかに合わせる（失敗したのに「もう地図に出ています」と言わない。Issue #8）
  const ON_MAP_MSG = 'あなたの値段は、もう地図に出ています 🎉 登録すると、経験値と称号がたまります。';
  function showSendState(nFailed) {
    const warn = document.getElementById('sendWarn'),
      onMap = document.getElementById('onMapMsg');
    if (warn) {
      warn.hidden = !nFailed;
      warn.textContent = nFailed ? `${nFailed}件はまだ届いていません。上の「もう一度送る」を押してください。` : '';
    }
    if (onMap)
      onMap.textContent = nFailed
        ? 'まだ地図に出ていない値段があります。登録すると、経験値と称号がたまります。'
        : ON_MAP_MSG;
  }
  // 保存できなかった分を知らせて、ボタン1つで送り直せるようにする
  function failBar(list) {
    let bar = document.getElementById('failBar');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'failBar';
      bar.className = 'failBar';
      bar.setAttribute('role', 'alert');
      document.body.appendChild(bar);
    }
    bar.innerHTML = `<span>${list.length}件は保存できませんでした。</span><button type="button">もう一度送る</button>`;
    bar.classList.add('on');
    bar.querySelector('button').onclick = () => {
      bar.classList.remove('on');
      track('post_retry', { n: list.length });
      sendPosts(list);
    };
  }

  // 前に届かなかった投稿は、アプリを開いたときに自動で送り直す（7日以内・20件まで。Issue #9）
  async function resendUnsent() {
    if (!LIVE) return;
    const old = Date.now() - 7 * 864e5;
    const list = posts.filter(p => p.mine && p.unsent && !p.sid && +new Date(p.date) > old).slice(0, 20);
    if (!list.length) return;
    track('post_resend', { n: list.length });
    await sendPosts(list);
  }

  // ---------- 先回りコンシェルジュ（Issue #4）：迷っていそうな人に、端の丸いボタンから「もしかして、これをお探しですか？」と声をかける
  // ・見張り役はスマホの中だけ・ルールだけ（無料）。AIは使わない（声かけの型が足りないと分かったら、育成ループのデータを見て足す）
  // ・しつこくしない：1回の利用で最大2回。×で消せる。「もう出さない」はこの端末に覚える
  // ・出た／押された／消された を記録（hint）。質問の文や個人の情報は記録しない
  {
    const HINTS = {
      readFail: {
        t: 'うまく読み取れないときは、ゴミ袋と値札をいっしょに、明るいところで正面から1枚撮ると読めやすくなります。',
        b: '写真なしで、文字で入力する',
        go: 'hand'
      },
      giveIdle: { t: 'もしかして、写真がない？ 写真がなくても、文字で値段を入力できます。', b: '文字で入力する', go: 'hand' },
      pingpong: { t: 'もしかして、探しものですか？ 使い方を聞けば、その画面まで案内します。', b: '使い方を聞く', go: 'ask' },
      back: { t: '迷ったら、なんでも聞いてください。ボタンの場所や使い方も答えます。', b: '使い方を聞く', go: 'ask' }
    };
    const MAX = 2,
      IDLE_MS = 20000;
    let off = false,
      shown = 0,
      pages = [],
      backs = [],
      fails = 0,
      idleT = null;
    const seen = new Set();
    try {
      off = localStorage.getItem('gomi-hint-off') === '1';
    } catch (e) {}
    const box = document.createElement('div');
    box.className = 'cHint';
    box.id = 'cHint';
    box.setAttribute('role', 'status');
    box.hidden = true;
    document.body.appendChild(box);
    const hide = () => (box.hidden = true);
    let pending = null;
    const busy = () => sheet.classList.contains('on') || document.body.classList.contains('camOn');
    const say = k => {
      if (off || shown >= MAX || seen.has(k) || !box.hidden) return;
      if (busy()) {
        pending = k; // 小窓やカメラが閉じたら出す
        return;
      }
      const h = HINTS[k];
      seen.add(k);
      shown++;
      box.innerHTML = `<button type="button" class="cX" aria-label="閉じる">✕</button><p>${esc(h.t)}</p><button type="button" class="cGo">${esc(h.b)} ›</button><button type="button" class="cOff link">もう出さない</button>`;
      const fab = document.getElementById('askBtn'),
        r = fab && fab.getBoundingClientRect();
      box.style.bottom = (r ? Math.max(12, innerHeight - r.top + 10) : 96) + 'px';
      box.dataset.side = (fab && fab.dataset.side) || 'right';
      box.hidden = false;
      trackHint(k, 'show');
      box.querySelector('.cX').onclick = () => (hide(), trackHint(k, 'close'));
      box.querySelector('.cOff').onclick = () => {
        off = true;
        try {
          localStorage.setItem('gomi-hint-off', '1');
        } catch (e) {}
        hide();
        trackHint(k, 'off');
      };
      box.querySelector('.cGo').onclick = () => {
        hide();
        trackHint(k, 'tap');
        if (h.go === 'ask') askView();
        else if (JUMP[h.go]) JUMP[h.go].run();
      };
    };
    const trackHint = (k, act) => track('hint', { k, act });
    // 小窓・カメラが閉じたら、待っていた声かけを出す
    new MutationObserver(() => {
      if (pending && !busy()) {
        const k = pending;
        pending = null;
        setTimeout(() => say(k), 400);
      }
    }).observe(document.body, { attributes: true, attributeFilter: ['class'], subtree: true });
    const giveShown = () => !document.getElementById('pageGive').hidden;
    const armIdle = () => {
      clearTimeout(idleT);
      if (giveShown())
        idleT = setTimeout(() => {
          if (!giveShown()) return;
          if (busy()) return armIdle(); // 小窓やカメラを使っているあいだは「止まっている」と数えない
          say('giveIdle');
        }, IDLE_MS);
    };
    // 画面のどこかを触ったら「止まっている」の時計をやり直す
    ['pointerdown', 'keydown', 'scroll'].forEach(ev => addEventListener(ev, () => idleT && armIdle(), { passive: true }));
    addEventListener('popstate', () => {
      const now = Date.now();
      if (now - selfBackAt < 800) return; // 閉じるボタンなどでアプリが自分で戻した分は数えない
      backs = backs.filter(t => now - t < 20000).concat(now);
      if (backs.length >= 3) say('back');
    });
    conciergeSee = (n, d) => {
      const now = Date.now();
      if (n === 'page') {
        pages = pages.filter(t => now - t < 60000).concat(now);
        if (pages.length >= 4) say('pingpong'); // 1分のあいだに、ページを3回以上行き来した
        armIdle();
      } else if (n === 'read' && !d.demo) {
        fails = d.found ? 0 : fails + 1;
        if (fails >= 2) say('readFail');
      } else if (n === 'ask_open' || n === 'post' || n === 'post_saved') {
        clearTimeout(idleT);
        idleT = null;
        pending = null;
        hide();
      }
    };
  }

  // 市の切り替え：袋のボタン・ランキング・地図・空白マス・色をまとめて変える
  function applyCity(c, how) {
    CITY = c === 'tomisato' ? 'tomisato' : 'narita';
    try {
      localStorage.setItem('gomi-city', CITY);
    } catch (e) {}
    document.documentElement.dataset.city = CITY;
    TYPES = ALL_TYPES.filter(t => t.city === CITY);
    if (!TYPES.some(t => t.k === selT)) {
      selT = TYPES[0].k;
      selS = TYPES[0].sizes[0];
    }
    const nm = document.getElementById('cityName');
    if (nm) nm.textContent = CITIES[CITY].n;
    document.querySelectorAll('#citySw [data-city]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.city === CITY)));
    document.title = CITIES[CITY].n + 'ゴミ袋ナビ';
    const tn = document.getElementById('topNote');
    if (tn && LIVE) tn.textContent = `${CITIES[CITY].n}市の指定ゴミ袋が、いちばん安いお店がわかります。値段はみんなの投稿です（β版）。`;
    const tc = document.querySelector('meta[name="theme-color"]');
    if (tc) tc.setAttribute('content', CITY === 'tomisato' ? '#1f8a5b' : '#1d5fd6');
    if (!how) return;
    track('city', { c: CITY, how });
    if (gmMap) {
      gmMap.panTo(CITIES[CITY].center);
      gmMap.setZoom(12);
    }
    drawPick();
    drawResult();
  }
  const swipeTip = () => {
    try {
      if (localStorage.getItem('gomi-swipe-tip')) return;
      localStorage.setItem('gomi-swipe-tip', '1');
    } catch (e) {
      return;
    }
    setTimeout(() => toast('画面を横にスライドしても、成田と富里を切り替えられます'), 500);
  };
  {
    const sw = document.getElementById('citySw');
    if (sw)
      sw.addEventListener('click', e => {
        const b = e.target.closest('[data-city]');
        if (b && b.dataset.city !== CITY) {
          slideTo(b.dataset.city, 'tap');
          swipeTip();
        }
      });
  }
  // ---------- 横にスライドして成田⇄富里（Issue #25 → 2026-12-16 改良）
  // 成田と富里は「隣どうしのページ」。指を少し動かすだけで、すぐ横に相手の市の本物の画面がぴったり並んで見える
  // 左へ払う→富里、右へ払う→成田（ボタンの並びと同じ向き）。画面幅の30%以上動かすか、すばやく払うと切り替わる
  // ほかの操作とぶつかる場所では切り替えない：①地図の上 ②横にスクロールできる箱・入力欄 ③左右の端24px（戻るスワイプ） ④縦スクロール
  // 2026-12-16（Issue #28）：2つの画面のあいだのすき間をなくし、30%を超えたら「ニュルっと」（少しだけ行きすぎて戻る）切り替える
  const SLIDE_MS = 520,
    BACK_MS = 300,
    EASE = 'cubic-bezier(0.22, 0.61, 0.36, 1)',
    NYURU = 'cubic-bezier(0.3, 0.1, 0.25, 1.15)';
  const calm = () => window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const mainEl = () => document.querySelector('main:not([hidden])');
  const swEl = document.getElementById('citySw');
  // 画面の「写し」を作る。地図は動かせないので、市の名前の入った板にしておく
  // 地図の中身（Googleマップの大きなDOM）は写さない：最初の一動きを軽くする
  const cloneSkipMap = n => {
    const c = n.cloneNode(false);
    if (n.id !== 'map') for (const ch of n.childNodes) c.appendChild(cloneSkipMap(ch));
    return c;
  };
  const copyOf = (m, city) => {
    const clone = cloneSkipMap(m);
    const tn = clone.querySelector('#topNote');
    if (tn && LIVE) tn.textContent = `${CITIES[city].n}市の指定ゴミ袋が、いちばん安いお店がわかります。値段はみんなの投稿です（β版）。`;
    const mp = clone.querySelector('#map');
    if (mp) mp.innerHTML = `<div class="ghostMap">${CITIES[city].n}市の地図</div>`;
    // id は「data-gid」に移す（本物と重ならないように）。PC用の2列レイアウトは data-gid で写しにも効かせる
    [clone, ...clone.querySelectorAll('[id]')].forEach(n => {
      if (n.id) n.dataset.gid = n.id;
      n.removeAttribute('id');
    });
    clone.removeAttribute('aria-live');
    clone.classList.remove('swiping');
    clone.style.transition = '';
    clone.style.transform = '';
    return clone;
  };
  // 隣のページまでの距離。スマホでは左右の余白（16px）ぶん重ねて、画面どうしをぴったりくっつける
  // （指を5mm動かすと、隣の市のカードの端が5mm見え始める）。PCのように画面より狭いときは画面幅
  const stepOf = m => {
    const w = m.getBoundingClientRect().width;
    if (w < innerWidth - 1) return innerWidth;
    return innerWidth - (parseFloat(getComputedStyle(m).paddingLeft) || 0);
  };
  const curX = m => {
    try {
      return new DOMMatrix(getComputedStyle(m).transform).m41 || 0;
    } catch (e) {
      return 0;
    }
  };
  // 写しを、いまの画面のとなり（side=1 右／-1 左／0 同じ場所）に置く。スクロール位置もそろう
  // 写しは「画面に固定した窓」（position: fixed・画面の高さだけ）に入れ、中身を今のスクロール位置にずらして見せる。
  // ページの上に置く（absolute）と、画面の外にはみ出した分でスマホのブラウザがページを縮めて表示し直し、
  // スクロール位置が飛んでスライドが止まっていた（Issue #30。ページの下のほうで起きやすい）
  const putGhost = (clone, city, m, side) => {
    const r = m.getBoundingClientRect(),
      x0 = r.left - curX(m),
      top = Math.max(0, r.top);
    const g = document.createElement('div');
    g.className = 'cityGhost';
    g.dataset.city = city;
    g.setAttribute('aria-hidden', 'true');
    g.inert = true;
    Object.assign(g.style, {
      left: x0 + side * stepOf(m) + 'px',
      top: top + 'px',
      width: r.width + 'px',
      height: Math.max(0, Math.min(innerHeight, r.bottom) - top) + 'px'
    });
    let dy = r.top - top;
    clone.style.transform = `translateY(${dy}px)`;
    g.appendChild(clone);
    document.body.appendChild(g);
    // 中身の位置を本物とそろえる（いちばん上の余白の扱いが写しでは少し変わるので、最初の要素どうしで合わせる）
    const a = m.firstElementChild,
      c = clone.firstElementChild;
    if (a && c) {
      dy += a.getBoundingClientRect().top - c.getBoundingClientRect().top;
      clone.style.transform = `translateY(${dy}px)`;
    }
    g.dataset.adj = dy - (r.top - top); // 最初の要素どうしを合わせたぶんの補正
    return g;
  };
  // 写しは画面に固定なので、スライド中にページが縦に少し動いたら、写しの中身も同じだけ動かして横並びを保つ
  // （窓の位置と高さも、本物の画面に合わせて測り直す）
  addEventListener(
    'scroll',
    () => {
      const gs = document.querySelectorAll('.cityGhost'),
        m = mainEl();
      if (!gs.length || !m) return;
      const r = m.getBoundingClientRect(),
        top = Math.max(0, r.top),
        h = Math.max(0, Math.min(innerHeight, r.bottom) - top);
      gs.forEach(g => {
        const c = g.firstElementChild;
        g.style.top = top + 'px';
        g.style.height = h + 'px';
        if (c) c.style.transform = `translateY(${r.top - top + +g.dataset.adj}px)`;
      });
    },
    { passive: true }
  );
  // 拡大していないときだけ、横の動きをアプリのスライドに使う（ブラウザに途中で横取りされないように）。
  // 拡大中は、指1本で横に動かして読めるよう、ブラウザに任せる
  if (window.visualViewport) {
    const zoomCheck = () => document.documentElement.classList.toggle('noZoom', visualViewport.scale < 1.01);
    zoomCheck();
    visualViewport.addEventListener('resize', zoomCheck);
  }
  // 隣の市の画面を、いまの画面の真横に置く（下書きで描いて写す。本物の画面と地図はそのまま）
  const buildGhost = (to, m) => {
    const save = { CITY, TYPES, selT, selS };
    let clone;
    // 下書きのあいだ、画面の高さを固定しておく（Issue #30）。富里のほうが中身が短いので、
    // 下のほうまでスクロールしていると、ページが一瞬縮んでスクロール位置が上へ飛び、スライドが止まっていた
    const sy = scrollY,
      mh = m.style.minHeight;
    m.style.minHeight = m.offsetHeight + 'px';
    QUIET = true;
    try {
      CITY = to;
      TYPES = ALL_TYPES.filter(t => t.city === CITY);
      if (!TYPES.some(t => t.k === selT)) {
        selT = TYPES[0].k;
        selS = TYPES[0].sizes[0];
      }
      drawPick();
      drawResult();
      clone = copyOf(m, to);
    } finally {
      CITY = save.CITY;
      TYPES = save.TYPES;
      selT = save.selT;
      selS = save.selS;
      try {
        drawPick();
        drawResult();
      } finally {
        QUIET = false;
        m.style.minHeight = mh;
        if (Math.abs(scrollY - sy) > 1) scrollTo(scrollX, sy);
      }
    }
    return putGhost(clone, to, m, to === 'tomisato' ? 1 : -1); // 富里は右どなり、成田は左どなり
  };
  const place = (m, g, x, ms, ease) => {
    const tr = ms ? `transform ${ms}ms ${ease || EASE}` : 'none';
    [m, g].forEach(el => {
      if (!el) return;
      el.style.transition = tr;
      el.style.transform = x ? `translateX(${x}px)` : '';
    });
  };
  // 上の切り替えボタンの色の板も、指の動きに合わせて動かす（0＝成田、1＝富里）
  const board = p => {
    if (!swEl) return;
    if (p === null) {
      swEl.classList.remove('dragging');
      swEl.style.removeProperty('--swp');
    } else {
      swEl.classList.add('dragging');
      swEl.style.setProperty('--swp', String(Math.max(0, Math.min(1, p))));
    }
  };
  const after = (el, ms, fn) => {
    let done = false;
    const go = () => {
      if (done) return;
      done = true;
      fn();
    };
    if (el) el.addEventListener('transitionend', e => e.target === el && go(), { once: true });
    setTimeout(go, ms + 80);
  };
  let busy = false;
  const cleanup = (m, g) => {
    if (m) {
      m.style.transition = 'none';
      m.style.transform = '';
      void m.offsetWidth;
      m.style.transition = '';
      m.classList.remove('swiping');
      if (m.dataset.mh) {
        m.style.minHeight = m.dataset.mh.trim();
        delete m.dataset.mh;
      }
    }
    if (g) g.remove();
    board(null);
    busy = false;
  };
  // 隣の市へ、ゆっくり横に送る（ボタン・スライド共通）
  // 市はすぐに切り替え、いまの画面の写しが外へ出ていき、本物の新しい画面（地図も）が隣から入ってくる
  function slideTo(to, how, m, g) {
    if (to === CITY || busy) return; // 送っている途中のタップは無視
    m = m || mainEl();
    if (g) g.remove();
    board(null);
    if (!m || calm()) {
      if (m) cleanup(m, null);
      applyCity(to, how);
      return;
    }
    busy = true;
    const side = to === 'tomisato' ? 1 : -1,
      from = curX(m),
      step = stepOf(m);
    const old = putGhost(copyOf(m, CITY), CITY, m, 0);
    place(null, old, from, 0);
    // 送っているあいだは、画面の高さを保つ（富里のほうが短いので、スクロール位置が飛ばないように）
    if (!m.dataset.mh) m.dataset.mh = m.style.minHeight || ' ';
    m.style.minHeight = m.offsetHeight + 'px';
    applyCity(to, how);
    place(m, null, side * step + from, 0);
    void m.offsetWidth;
    const ms = Math.round(SLIDE_MS * Math.max(0.55, 1 - Math.abs(from) / step));
    place(old, m, 0, ms, NYURU);
    old.style.transform = `translateX(${-side * step}px)`;
    m.style.transform = '';
    after(m, ms, () => cleanup(m, old));
  }
  {
    const EDGE = 24,
      LOCK = 10;
    const okStart = (el, x) => {
      if (busy) return false;
      if (window.visualViewport && visualViewport.scale >= 1.01) return false; // 拡大中の横の動きは、ブラウザの移動に任せる
      if (x < EDGE || x > innerWidth - EDGE) return false; // ③
      if (sheet.classList.contains('on') || document.body.classList.contains('camOn')) return false;
      if (!(el instanceof Element) || el.closest('#map, .map, .gm-style, #askBtn, .cHint, .citySw')) return false; // ①
      for (let n = el; n && n !== document.body; n = n.parentElement) {
        if (/^(INPUT|SELECT|TEXTAREA)$/.test(n.tagName) || n.isContentEditable) return false;
        if (n.scrollWidth > n.clientWidth + 2 && /(auto|scroll)/.test(getComputedStyle(n).overflowX)) return false; // ②
      }
      return true;
    };
    let g = null;
    const back = () => {
      const s = g;
      g = null;
      if (!s || !s.m) return;
      board(null);
      if (!s.ghost) return cleanup(s.m, null);
      busy = true;
      place(s.m, s.ghost, 0, BACK_MS);
      after(s.m, BACK_MS, () => cleanup(s.m, s.ghost));
    };
    addEventListener(
      'touchstart',
      e => {
        if (g) back(); // 2本目の指（ピンチ）などで途中で止まったら、元に戻す
        g = null;
        if (e.touches.length !== 1) return;
        const t = e.touches[0];
        if (!okStart(e.target, t.clientX)) return;
        g = { x: t.clientX, y: t.clientY, t: Date.now(), axis: null, m: mainEl(), ghost: null, to: null };
        watch(e.target);
      },
      { passive: true }
    );
    // 隣の画面を作るとき、指を置いた場所（値段の一覧など）が描き直されて、ページから外れることがある。
    // 外れた場所に届く続きの動きは window まで上がってこないので、指を置いた場所でも直接受け取る（Issue #30）
    // 同じ動きを2回数えないよう、受け取った動きは覚えておく
    const seen = new WeakSet();
    const once = fn => e => {
      if (seen.has(e)) return;
      seen.add(e);
      fn(e);
    };
    let watched = null;
    const watch = el => {
      if (watched) ['touchmove', 'touchend', 'touchcancel'].forEach(k => watched.removeEventListener(k, onTouch[k]));
      watched = el && el.addEventListener ? el : null;
      if (watched) ['touchmove', 'touchend', 'touchcancel'].forEach(k => watched.addEventListener(k, onTouch[k], { passive: true }));
    };
    const onTouch = {};
    addEventListener(
      'touchmove',
      (onTouch.touchmove = once(e => {
        if (!g || e.touches.length !== 1) return;
        const t = e.touches[0],
          dx = t.clientX - g.x,
          dy = t.clientY - g.y;
        if (!g.axis) {
          if (Math.hypot(dx, dy) < LOCK) return;
          g.axis = Math.abs(dx) >= 2 * Math.abs(dy) ? 'x' : 'y'; // ④
          if (g.axis === 'y') return (g = null);
        }
        if (!g.m) return;
        const to = dx < 0 ? 'tomisato' : 'narita';
        if (to === CITY) {
          // その向きには隣がない：ゴムのように少しだけ動く
          if (g.ghost) {
            g.ghost.remove();
            g.ghost = null;
            g.over = false;
          }
          g.m.classList.add('swiping');
          place(g.m, null, Math.round(dx / 6), 0);
          board(null);
          return;
        }
        if (!g.ghost || g.to !== to) {
          if (g.ghost) g.ghost.remove();
          g.ghost = buildGhost(to, g.m);
          g.to = to;
          g.over = false;
        }
        g.m.classList.add('swiping');
        place(g.m, g.ghost, Math.round(dx), 0); // 指に1:1でついてくる
        const p = Math.abs(dx) / innerWidth;
        board(CITY === 'narita' ? p : 1 - p);
        // 30%を超えた瞬間に、隣の画面のふちを光らせて（対応する端末では軽くブルッと）「離せば切り替わる」と知らせる
        const over = p >= 0.3;
        if (over !== !!g.over) {
          g.over = over;
          g.ghost.classList.toggle('ready', over);
          if (over && navigator.vibrate) {
            try {
              navigator.vibrate(8);
            } catch (e) {}
          }
        }
      })),
      { passive: true }
    );
    const end = e => {
      if (!g) return;
      const s = g,
        t = (e.changedTouches && e.changedTouches[0]) || null;
      if (s.axis !== 'x' || !t || e.type === 'touchcancel') return back();
      const dx = t.clientX - s.x,
        v = Math.abs(dx) / Math.max(1, Date.now() - s.t);
      const to = dx < 0 ? 'tomisato' : 'narita';
      if (to === CITY || !s.ghost || (Math.abs(dx) < innerWidth * 0.3 && v < 0.5)) return back(); // 30%未満でゆっくり → 元に戻る
      g = null;
      slideTo(to, 'swipe', s.m, s.ghost);
    };
    onTouch.touchend = onTouch.touchcancel = once(e => {
      end(e);
      if (!g) watch(null);
    });
    addEventListener('touchend', onTouch.touchend, { passive: true });
    addEventListener('touchcancel', onTouch.touchcancel, { passive: true });
  }
  applyCity(CITY);

  drawPick();
  drawResult();
  loadLive().then(resendUnsent);

  // ---------- [5] 教えるページ ----------
  function prepGive() {
    drawMe();
    const n = new Date(),
      el = document.getElementById('ctxLine');
    const base = `${md(n)} ${n.getHours()}:${String(n.getMinutes()).padStart(2, '0')}`;
    if (!settings.geo) {
      el.textContent = `${base}・位置情報オフ`;
      return;
    }
    el.textContent = `${base}・場所を確認中…`;
    // 日付と近くのお店は画面に出さない（お店は撮ったあとの確認で選ぶ。2026-12-13 Taku）。位置だけ先に取っておく
    locate()
      .then(p => {
        here = p;
      })
      .catch(() => {});
  }
  document.addEventListener(
    'click',
    () => {
      if (counting) taps++;
    },
    true
  );
  // 写真なしで入力：2つの入力方法を小窓で選ぶ（ページには出さず、迷わせない）
  document.getElementById('handOpen').onclick = () => {
    show(`<h2 id="sh">文字で入力する</h2><p class="priv">何を見て入力しますか？</p>
  <div class="opts"><button type="button" class="yes" id="hTag">🏷 値札を見て入力<small>お店の棚の値札</small></button><button type="button" id="hRc">🧾 レシートを見て入力<small>買ったときのレシート</small></button></div>`);
    const go2 = w => {
      close();
      const b = document.querySelector(`[data-way="${w}"]`);
      if (b) b.click();
    };
    panel.querySelector('#hTag').onclick = () => go2('m-tag');
    panel.querySelector('#hRc').onclick = () => go2('m-receipt');
  };
  const file = document.getElementById('file');
  document.getElementById('pageGive').addEventListener('click', e => {
    const b = e.target.closest('[data-way]');
    if (!b) return;
    mode = b.dataset.way;
    fromLib = /-lib$/.test(mode);
    mode = mode.replace(/-lib$/, '');
    taps = 1;
    t0 = Date.now();
    counting = true;
    if (mode === 'receipt' || mode === 'photo') {
      if (mode === 'photo' && settings.geo && !ls.get('gomi-geo-asked', false)) {
        // 初回だけ：位置情報を使う理由を先に説明してから、ブラウザの許可ポップアップを出す
        ask(
          'お店の場所を確かめるために、位置情報を使います',
          'このあと「位置情報の利用を許可しますか？」と出たら「許可」を押してください。撮った場所が近くのお店かを確かめるだけに使い、保存はしません。',
          [
            { label: 'OK、カメラを開く', value: 'ok' },
            { label: '位置情報なしで撮る', note: 'あとで一覧からお店を選びます', value: 'no' }
          ]
        ).then(v => {
          ls.set('gomi-geo-asked', true);
          if (v === 'ok')
            locate()
              .then(p => {
                here = p;
              })
              .catch(() => {});
          else {
            settings.geo = false;
            applySettings();
          }
          photoFlow();
        });
      } else {
        if (mode === 'photo' && settings.geo)
          locate()
            .then(p => {
              here = p;
            })
            .catch(() => {}); // ボタンを押した瞬間の位置
        photoFlow();
      }
    } else manualForm();
  });

  // ---------- [5b] 影響の見える化・称号（決定事項E：少額の金銭は使わない） ----------
  // 経験値（「ポイント」とは呼ばない：Taku決定）。gogo.gs型：新しい情報（空白マス）・値段の変化は即+10、同じ値段の確認は72時間後に+10
  // 称号は経験値で決まり、ニックネームといっしょに、ほかのユーザーにも表示される
  // 影響の見える化：あなたが載せた値段を、ほかの何人が見たか
  async function loadImpact() {
    if (!LIVE) return;
    const el = document.getElementById('impact');
    try {
      const r = await (await fetch('/api/impact?device=' + encodeURIComponent(DEV), { cache: 'no-store' })).json();
      if (!r.ok) {
        el.hidden = true;
        return;
      }
      if (r.posted) {
        const seen = ls.get('gomi-imp-seen', null);
        if (seen != null && r.people > seen) {
          setTimeout(
            () => toast(`🙌 あなたの載せた値段を、新しく${r.people - seen}人が見ました（合計${r.people}人）`),
            900
          );
          track('impact_toast', { d: r.people - seen });
        }
        ls.set('gomi-imp-seen', r.people);
      }
      if (!r.posted) {
        el.innerHTML = `<span class="ic" aria-hidden="true">📣</span><div>値段を載せると、<b>何人に届いたか</b>がここに出ます<small>この端末から載せた値段で数えます</small></div>`;
        el.hidden = false;
        return;
      }
      el.innerHTML = r.people
        ? `<span class="ic" aria-hidden="true">🙌</span><div><b>${r.people}人</b>が、あなたの載せた値段を見ました<small>${r.shops}店の値段を載せてくれました・自分以外の端末で数えています</small>${r.save ? `<small class="save">💡 「${esc(r.save.shop || '')}」の${esc(tname(r.save.type))}${esc(SIZES[r.save.size] || '')}は、ふつうの値段より<b>${r.save.yen}円</b>安い情報です（10枚あたり）</small>` : ''}</div>`
        : `<span class="ic" aria-hidden="true">🌱</span><div>あなたの値段は、まだ<b>だれにも</b>見られていません<small>見られたらここに人数が出ます。友達に教えると早く届きます</small></div>`;
      el.hidden = false;
    } catch (e) {}
  }
  function drawMe() {
    if (!settings.user) {
      document.getElementById('meCard').innerHTML =
        `<span class="num">？<span>未登録</span></span><b>登録すると称号を獲得できます</b><small>見る・載せるは、登録なしでも使えます</small><span class="meGo" aria-hidden="true">登録する ›</span>`;
      // 押せるカードだと分かるように：ボタンの役割・キーボード操作・「登録する ›」の札をつける
      const c = document.getElementById('meCard');
      c.setAttribute('role', 'button');
      c.tabIndex = 0;
      c.classList.add('tap');
      c.onclick = () => login(close);
      c.onkeydown = e => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          login(close);
        }
      };
      return;
    }
    const mc = document.getElementById('meCard');
    mc.onclick = null;
    mc.onkeydown = null;
    mc.removeAttribute('role');
    mc.removeAttribute('tabindex');
    mc.classList.remove('tap');
    const st = stats(),
      xp = st.pts,
      t = titleOf(xp),
      nx = nextOf(xp);
    const pct = nx ? Math.round(((xp - t[0]) / (nx[0] - t[0])) * 100) : 100;
    document.getElementById('meCard').innerHTML =
      `<small>${esc(settings.nick || '')}さんの称号</small><span class="num">${xp}<span>経験値</span></span><b>${esc(t[1])}</b><small>${nx ? `あと経験値${nx[0] - xp}で「${esc(nx[1])}」` : '最高の称号です'}・空白マス${st.blank}個</small><div class="prog" aria-hidden="true"><i style="width:${pct}%"></i></div>`;
  }
  function xpHelp(back) {
    show(`<h2 id="sh">経験値と称号</h2>
  <p>値段を載せると、経験値がもらえます。</p>
  <div class="read"><div class="row"><span>まだだれも教えていないお店・袋（空白マス）</span><b>経験値+10</b></div><div class="row"><span>値段が変わったことを見つけた</span><b>経験値+10</b></div><div class="row"><span>同じ値段の確認</span><b>72時間後に+10</b></div></div>
  <p>経験値が上がると、称号を獲得できます。獲得した称号は、ニックネームといっしょに、ほかのユーザーにも表示されます。</p>
  <div class="read">${TITLES.slice(1)
    .map(x => `<div class="row"><span>${esc(x[1])}</span><b>経験値${x[0]}</b></div>`)
    .join('')}</div>
  <p class="priv">経験値はお金やポイントには交換できません。成田のヒーローの証です。</p>
  <button class="big ghost" type="button" id="bk">${back === close ? '閉じる' : '戻る'}</button>`);
    panel.querySelector('#bk').onclick = back;
  }
  function ranking(back) {
    const st = stats();
    const rows = RIVALS.map(([n, x]) => ({ n, x }));
    if (settings.user) rows.push({ n: settings.nick || 'あなた', x: st.pts, you: true });
    rows.sort((a, b) => b.x - a.x);
    show(`<h2 id="sh">経験値ランキング</h2><p>成田のために、たくさん教えてくれた人たち（直近30日）。</p>
  <ol class="rank">${rows.map((r, i) => `<li class="${r.you ? 'you' : ''}"><span class="no">${i + 1}</span><b>${esc(r.n)}${r.you ? '（あなた）' : ''}</b><span class="xp">${r.x}</span><small>${esc(titleOf(r.x)[1])}</small></li>`).join('')}</ol>
  ${settings.user ? '' : '<p class="priv">登録すると、あなたもランキングに参加できます。</p>'}<p class="priv">ほかのユーザーはサンプルです。</p>
  <button class="big ghost" type="button" id="bk">${back === close ? '閉じる' : '戻る'}</button>`);
    panel.querySelector('#bk').onclick = back;
  }
  document.getElementById('xpHelp').onclick = () => xpHelp(close);
  document.getElementById('rankBtn').onclick = () => ranking(close);
  document.getElementById('myBtn').onclick = () => myPage(close);
  // 投稿が「空白マス／値段の更新／同じ値段の確認」のどれかを判定
  function judge(p) {
    const prev = posts
      .filter(q => q !== p && q.shop === p.shop && q.type === p.type && q.size === p.size && q.sheets === p.sheets)
      .sort((a, b) => b.date - a.date)[0];
    if (!prev) return 'blank';
    return prev.price !== p.price ? 'upd' : 'same';
  }

  // ---------- [6] 写真の投稿 ----------
  let sample = null;
  const ready = (async () => {
    try {
      sample = await claude.use('sample');
      if (sample && sample.limits) {
        const l = await sample.limits();
        if (!l.images) sample = null;
      }
    } catch (e) {
      sample = null;
    }
  })();
  const KEYS = `種類のキー: kanen=可燃ごみ(水色の袋), pet=ペットボトル(オレンジ), pla=プラスチック製容器包装(白), binkan=ビン・カン(赤), kana=金物・陶磁器・ガラス類(黄)
サイズのキー: tokudai=特大(45L相当), dai=大(30L相当), sho=小(15L相当)`;
  // JANコード（バーコード番号）→ 袋の種類・サイズ。実際のレシート・値札で確認できたものから育てる
  const JAN = {
    '4562292940090': { type: 'kanen', size: 'sho', src: '2026-12-04 コーナンのレシート「可燃ごみ小」' },
    '4562292940083': { type: 'kanen', size: 'dai', src: '2026-12 値札「成田市指定ごみ袋可燃大」（店舗不明の画像）' }
  };
  const JANTXT = Object.entries(JAN)
    .map(([k, v]) => `${k}=${v.type}/${v.size}`)
    .join(', ');
  const ITEM = `{"name":"レシート・値札の品名そのまま","type":"キー","size":"キー","sheets":1パックの枚数(写真から分からなければnull),"price":1パックの価格(整数),"tax":"included"|"excluded"|"unknown","jan":"そのゴミ袋の行や値札にあるJANコード13桁(なければnull)","confidence":0〜1の自信度}`;
  const SHOPLIST = () => SHOPS.map(s => s.name).join('、');
  const MULTI = n =>
    n > 1
      ? `\n写真は${n}枚あり、同じ商品・同じ値札（またはレシート）の別の部分を撮った断片です（例：袋、値段、バーコード、全体）。断片の情報を合わせて、1つの答えにまとめてください。文字は、近づけて撮った写真を優先してください。`
      : '';
  const PROMPT = {
    receipt: n => `これは日本のレシートの写真です。千葉県成田市の指定ごみ袋の購入行だけを探してください。${MULTI(n)}
読み方の注意:
- 成田市内のお店のレシートなので、「成田市」と書かれていなくても、「可燃ごみ小」「可燃ごみ 大」「ペットボトル袋」「ビン缶 小」などのごみ袋の品名は、成田市指定ごみ袋として扱う。迷ったら found:true にして confidence を下げる（あとで利用者が確認する）
- 品名は「可燃ごみ小」「成田市可燃特大」「ナリタシ カネン45L」などの略記やカタカナのことがある。品名の上や横の「JAN」の13桁の番号も読む（既知のJAN: ${JANTXT}）
- 金額の横の「内」は内税＝税込。「外」や「税抜」の表記があれば税抜
- 個数（×2 など）の行があれば1パックの単価を、値引き行があれば値引き後の1パック価格を求める
- 店名は、ロゴの下や最上部の「◯◯店」の行を読む。住所が本社（大阪・東京など）の場合があるので、住所ではなく店名と電話番号（成田周辺は0476）で判断する
- カード番号・会員番号・担当者名など、ゴミ袋と店名・日付以外の情報は出力しない
${KEYS}
登録済みのお店：${SHOPLIST()}
次のJSONだけを返してください:
{"found":true/false,"shop":"レシートに印字された店名と支店名","shop_confidence":0〜1,"shop_guess":"登録済みのお店のうち同じ店があればその名前(なければnull)","date":"YYYY-MM-DD または null","too_small":文字が小さくて読みにくかったらtrue,"items":[${ITEM}]}
ゴミ袋の行がない、または読めない場合は {"found":false,"too_small":true/false,"reason":"短い理由"}`,
    photo:
      n => `これはお店の売り場で撮った写真です。千葉県成田市の指定ごみ袋（袋に「成田市」と印字）の商品と、その値札（ポップ）が写っているか確認してください。値札がどの商品のものかを、位置関係から判断してください。値札のJANコードも読んでください（既知のJAN: ${JANTXT}）。${MULTI(n)}
また、値札の書式・ロゴ・店内の様子などから、どのお店か手がかりがあれば推測してください。
${KEYS}
登録済みのお店：${SHOPLIST()}
次のJSONだけを返してください:
{"found":true/false,"items":[${ITEM}],"seen":{"bag":ゴミ袋そのものが写っているか,"price":値段が読めたか,"barcode":JANコードが読めたか},"too_small":値札の文字が小さくて読みにくかったらtrue,"shop_guess":"登録済みのお店のうち、手がかりから当てはまるもの(自信がなければnull)","shop_name":"写真から分かるお店の名前（看板・値札のロゴ・PB商品などから。登録済みにない店でもよい。分からなければnull）","shop_clue":"そう考えた手がかり(短く)","reason":"見つからない場合の短い理由"}
商品と値札の両方が確認できない場合は {"found":false,"too_small":true/false,"reason":"短い理由"}`
  };

  // カメラを開いて1枚もらう（ボタンのタップの中から呼ぶ）
  // 読み取りの記録（不具合を見つけるため。画像は含めない）
  const LOG = [];
  const pushFix = x => {
    const all = ls.get('gomi-bugs', []);
    all.push(x);
    ls.set('gomi-bugs', all.slice(-20));
  };
  let pickRes = null;
  // ボタンはカメラを直接開く。撮っておいた写真は「写真から選ぶ」の小さなボタンから（fromLib）
  let fromLib = false;
  const fileLib = document.getElementById('fileLib');
  function pickInput(el) {
    return new Promise(res => {
      pickRes = res;
      el.value = '';
      el.click();
    });
  }
  function pickPhoto() {
    if (fromLib) return pickInput(fileLib);
    if (!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia)) return pickInput(file);
    return openCam().catch(() => pickInput(file)); // カメラが使えない・許可されないときは、スマホ標準のカメラへ
  }
  // アプリ内カメラ：左下に「アルバム」、真ん中にシャッター（スマホの標準カメラと同じ配置）
  function openCam() {
    return new Promise(async (res, rej) => {
      const box = document.getElementById('cam'),
        v = document.getElementById('camV'),
        hint = document.getElementById('camHint');
      let stream = null,
        done = false,
        libWait = false;
      const getCam = () =>
        navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 } },
          audio: false
        });
      try {
        stream = await getCam();
      } catch (e) {
        track('cam_fail', { e: String(e.name || e).slice(0, 40) });
        return rej(e);
      }
      const hintText =
        mode === 'receipt' ? 'レシート全体を枠に入れてください' : 'ゴミ袋と値札をいっしょに枠に入れてください';
      v.srcObject = stream;
      box.hidden = false;
      box.classList.remove('frozen');
      document.body.classList.add('camOn');
      hint.textContent = hintText;
      box.classList.toggle('rc', mode === 'receipt');
      const stopStream = () => {
        stream && stream.getTracks().forEach(t => t.stop());
        stream = null;
      };
      const cleanup = () => {
        window.removeEventListener('focus', onFocus);
        fileLib.removeEventListener('cancel', onCancel);
      };
      const end = f => {
        if (done) return;
        done = true;
        stopStream();
        v.srcObject = null;
        box.hidden = true;
        box.classList.remove('frozen');
        document.body.classList.remove('camOn');
        cleanup();
        res(f);
      };
      // 写真を選ばずに小窓を閉じたら、カメラをもう一度つける
      const resume = async () => {
        if (done || !libWait) return;
        libWait = false;
        try {
          stream = await getCam();
          v.srcObject = stream;
          box.classList.remove('frozen');
          hint.textContent = hintText;
          track('cam', { a: 'lib_back' });
        } catch (e) {
          end(null);
        }
      };
      const onCancel = () => resume();
      const onFocus = () =>
        setTimeout(() => {
          if (libWait && !(fileLib.files && fileLib.files.length)) resume();
        }, 1500);
      fileLib.addEventListener('cancel', onCancel);
      window.addEventListener('focus', onFocus);
      document.getElementById('camX').onclick = () => {
        track('cam', { a: 'close' });
        end(null);
      };
      // 写真を選ぶ：カメラ画面のまま（今の映像を止めた絵を残して）iPhoneの小窓を出す。
      // カメラは止めておく（動かしたまま写真を選ぶと、選んだ写真を受け取れないことがあったため）
      document.getElementById('camLib').onclick = () => {
        track('cam', { a: 'lib' });
        try {
          if (v.videoWidth) {
            const c = document.getElementById('camFreeze');
            c.width = v.videoWidth;
            c.height = v.videoHeight;
            c.getContext('2d').drawImage(v, 0, 0);
          }
        } catch (e) {}
        box.classList.add('frozen');
        hint.textContent = '使う写真を選んでください';
        libWait = true;
        stopStream();
        pickInput(fileLib).then(f => {
          track('cam', { a: f ? 'lib_ok' : 'lib_none' });
          if (f) {
            libWait = false;
            end(f);
          } else resume();
        });
      };
      document.getElementById('camShot').onclick = () => {
        if (!v.videoWidth || libWait) return;
        const c = document.createElement('canvas');
        c.width = v.videoWidth;
        c.height = v.videoHeight;
        c.getContext('2d').drawImage(v, 0, 0);
        box.classList.add('flash');
        setTimeout(() => box.classList.remove('flash'), 180);
        c.toBlob(
          b => {
            track('cam', { a: 'shot', w: c.width, h: c.height });
            end(b ? new File([b], 'cam.jpg', { type: 'image/jpeg' }) : null);
          },
          'image/jpeg',
          0.92
        );
      };
    });
  }
  [file, fileLib].forEach(el =>
    el.addEventListener('change', () => {
      const f = el.files[0];
      if (pickRes) {
        const r = pickRes;
        pickRes = null;
        r(f || null);
      }
    })
  );
  // 読み取り中の画面：撮った写真を見せ、いま何をしているかを段階的に伝える（待ち時間の不安を減らす）
  let readTimer = null;
  const READ_STEPS = [
    '写真を送っています',
    'AIが写真を見ています',
    'ゴミ袋の品名と値段を探しています',
    '店名と日付をたしかめています',
    'もう少しです…'
  ];
  function reading(t, blobs) {
    clearInterval(readTimer);
    show(`<h2 id="sh">${t}</h2>${blobs && blobs.length ? `<div class="thumbs rd">${blobs.map(b => `<img src="${URL.createObjectURL(b)}" alt="読み取り中の写真">`).join('')}<i class="scan" aria-hidden="true"></i></div>` : '<div class="spin"></div>'}
  <p class="step" id="rdStep" role="status">${READ_STEPS[0]}</p><div class="bp rdbar" aria-hidden="true"><i id="rdBar"></i></div>
  <p class="priv">ゴミ袋・店名・日付だけを読み取ります。写真そのものは保存しません。</p>`);
    panel.dataset.once = '1';
    const t0 = Date.now(),
      at = [0, 1500, 4500, 9000, 15000];
    readTimer = setInterval(() => {
      const e = Date.now() - t0,
        el = document.getElementById('rdStep'),
        bar = document.getElementById('rdBar');
      if (!el) {
        clearInterval(readTimer);
        return;
      }
      let i = 0;
      at.forEach((x, k) => {
        if (e >= x) i = k;
      });
      el.textContent = READ_STEPS[mode === 'receipt' ? i : i === 3 ? 2 : i];
      if (bar) bar.style.width = Math.min(92, Math.round(100 * (1 - Math.exp(-e / 7000)))) + '%';
    }, 400);
  }
  // 読み取りが不確かなところ：items=商品と値段、shop=店名（レシートのみ）
  function weakParts(r) {
    const p = [];
    if (!r || !r.found || !(r.items || []).length || r.items.some(i => (i.confidence ?? 1) < 0.8 || !i.price))
      p.push('items');
    if (mode === 'receipt' && r && r.found && (!r.shop || (r.shop_confidence ?? 1) < 0.7)) p.push('shop');
    return p;
  }
  const GUIDE = {
    receipt: {
      items: [
        'ゴミ袋の行を近づけて撮ってください',
        '「可燃ごみ小」などの商品名と、その右の値段が、画面いっぱいに入るように撮ってください。'
      ],
      shop: [
        '店名のところを近づけて撮ってください',
        'レシートのいちばん上の「◯◯店」の行と、電話番号のあたりを撮ってください。'
      ]
    },
    photo: {
      items: [
        '値札を近づけて撮ってください',
        '値札の商品名・値段・バーコードが、画面いっぱいに入るように撮ってください。'
      ]
    }
  };
  // 値札モードの最初に、「袋と値札を1枚に」をアニメで見せる（3回目まで。以降は省略できる）
  const TAGILL = `<svg class="tagill" viewBox="0 0 220 150" role="img" aria-label="ゴミ袋と値札を1枚の写真に入れる">
 <rect x="8" y="112" width="204" height="8" rx="3" class="shelf"/>
 <g class="bag"><path d="M40 40h18v-12h8v12h22v-12h8v12h18l6 72H34z" fill="#87cef5"/><text x="80" y="82" text-anchor="middle" font-size="15" font-weight="900" fill="#0e283c">成田市</text><text x="80" y="100" text-anchor="middle" font-size="11" font-weight="700" fill="#0e283c">可燃 小</text></g>
 <g class="tag"><rect x="132" y="70" width="70" height="40" rx="5" fill="#fff" stroke="#d9534f" stroke-width="2"/><text x="167" y="92" text-anchor="middle" font-size="17" font-weight="900" fill="#d9534f">¥98</text><g fill="#222"><rect x="146" y="98" width="2" height="8"/><rect x="150" y="98" width="1" height="8"/><rect x="153" y="98" width="3" height="8"/><rect x="158" y="98" width="1" height="8"/><rect x="161" y="98" width="2" height="8"/><rect x="165" y="98" width="1" height="8"/><rect x="168" y="98" width="3" height="8"/><rect x="173" y="98" width="1" height="8"/><rect x="176" y="98" width="2" height="8"/><rect x="180" y="98" width="1" height="8"/><rect x="183" y="98" width="3" height="8"/></g></g>
 <g class="frame" fill="none" stroke="#3b82f6" stroke-width="4" stroke-linecap="round"><path d="M24 34v-14h16M196 20h14v14M210 112v14h-14M40 126H24v-14"/></g>
 <g class="ok"><circle cx="196" cy="24" r="13" fill="#3b82f6"/><path d="M190 24l4 4 8-8" stroke="#fff" stroke-width="3" fill="none" stroke-linecap="round"/></g>
</svg>`;
  function tagGuide() {
    return new Promise(res => {
      const n = ls.get('gomi-tag-guide', 0);
      if (n >= 3) return res();
      show(`<h2 id="sh">ゴミ袋と値札を、いっしょに撮ってください</h2>
  <div class="tagstage">${TAGILL}</div>
  <div class="read"><div class="row"><span>🛍 ゴミ袋（「成田市」の文字）</span><b class="ok">いっしょに</b></div><div class="row"><span>🏷 値札（値段・バーコード）</span><b class="ok">1枚に</b></div></div>
  <p class="priv">遠くて文字が小さいときは、あとで「もう1枚」近づけて撮れます。棚の値札だけでも読めることがあります。</p>
  <button class="big go" type="button" id="tgOpen">カメラ・写真を開く</button>
  <label class="chk" style="display:flex;gap:8px;align-items:center;justify-content:center;margin-top:10px;font-size:.85rem"><input type="checkbox" id="tgSkip"> 次から表示しない</label>`);
      panel.dataset.once = '1';
      panel.querySelector('#tgOpen').onclick = () => {
        ls.set('gomi-tag-guide', panel.querySelector('#tgSkip').checked ? 3 : n + 1);
        track('tag_guide', { n });
        res();
      };
    });
  }
  // 写真の明るさ・ぶれをスマホの中で調べる（送る前に撮り直してもらうため。AIの費用と待ち時間の節約にもなる）
  function photoQuality(blob) {
    return new Promise(res => {
      const img = new Image();
      img.onload = () => {
        try {
          const W = 240,
            sc = W / Math.max(img.width, img.height),
            w = Math.max(8, Math.round(img.width * sc)),
            h = Math.max(8, Math.round(img.height * sc));
          const c = document.createElement('canvas');
          c.width = w;
          c.height = h;
          const x = c.getContext('2d');
          x.drawImage(img, 0, 0, w, h);
          const d = x.getImageData(0, 0, w, h).data,
            g = new Float32Array(w * h);
          let sum = 0;
          for (let i = 0; i < w * h; i++) {
            g[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
            sum += g[i];
          }
          let m = 0,
            m2 = 0,
            n = 0;
          for (let yy = 1; yy < h - 1; yy++)
            for (let xx = 1; xx < w - 1; xx++) {
              const k = yy * w + xx,
                l = 4 * g[k] - g[k - 1] - g[k + 1] - g[k - w] - g[k + w];
              m += l;
              m2 += l * l;
              n++;
            }
          const v = m2 / n - (m / n) ** 2;
          URL.revokeObjectURL(img.src);
          res({ bright: sum / (w * h), sharp: v });
        } catch (e) {
          res(null);
        }
      };
      img.onerror = () => res(null);
      img.src = URL.createObjectURL(blob);
    });
  }
  async function checkPhoto(blob) {
    const q = await photoQuality(blob);
    if (!q) return 'ok';
    const dark = q.bright < 45,
      blur = q.sharp < 35;
    if (!dark && !blur) return 'ok';
    track('photo_quality', { dark, blur, b: Math.round(q.bright), s: Math.round(q.sharp) });
    return ask(
      dark ? '写真が暗いようです' : '写真がぶれているようです',
      `${dark ? '明るい場所で撮るか、少し向きを変えて光が当たるように撮ると、' : 'スマホを両手で持って、ピントが合うまで1秒待ってから撮ると、'}AIが読みやすくなります。`,
      [
        { label: '撮り直す', note: 'おすすめ', value: 'retake' },
        { label: 'このまま読んでみる', value: 'ok' }
      ]
    );
  }
  async function photoFlow() {
    if (mode === 'photo' && !fromLib) await tagGuide();
    let f = await pickPhoto();
    if (!f) {
      counting = false;
      return;
    }
    while (f && (await checkPhoto(f)) === 'retake') {
      f = await pickPhoto();
    }
    if (!f) {
      counting = false;
      return;
    }
    reading(mode === 'receipt' ? 'レシートを読んでいます' : '写真を読んでいます');
    const exif = mode === 'photo' ? await exifGPS(f).catch(() => null) : null;
    await ready;
    const blobs = [await shrink(f)];
    if (mode === 'receipt') reading('レシートを読んでいます', blobs);
    let r;
    if (mode === 'photo') {
      r = await tagTray(blobs);
      if (r === 'hand') return;
    } else r = await readAI(blobs, 'default');
    // 不確かなら：まず上位モデルで読み直し → それでもだめなら、部分を近づけて撮ってもらい、複数枚で読む
    if (mode === 'receipt' && sample && weakParts(r).length) {
      reading('念のため、もう一度しっかり読んでいます', blobs);
      r = await readAI(blobs, 'complex');
    }
    let rounds = 0;
    while (mode === 'receipt' && weakParts(r).length && rounds < 2) {
      const parts = weakParts(r).filter(p => GUIDE[mode][p]);
      if (!parts.length) break;
      const what = parts.map(p => (p === 'items' ? (mode === 'receipt' ? 'ゴミ袋の行' : '値札') : '店名')).join('と');
      const v = await ask(
        r && r.too_small ? '文字が小さくて、読み取りに自信がありません' : '読み取りに自信がないところがあります',
        `${what}だけを近づけてもう1枚撮ると、正確に読めます。全体の写真と合わせて読み直します。`,
        [
          { label: `${what}を近づけて撮る`, note: 'おすすめ', value: 'closer' },
          { label: '手で入力する', value: 'hand' },
          ...(r && r.found && (r.items || []).length
            ? [{ label: 'このまま進む', note: '確認画面で直せます', value: 'go' }]
            : [])
        ]
      );
      if (v === 'hand') {
        pushFix({
          at: new Date().toISOString(),
          what: 'AI読み取り後に手入力へ',
          raw: LOG.length ? LOG[LOG.length - 1].raw : null
        });
        mode = mode === 'receipt' ? 'm-receipt' : 'm-tag';
        const i = ((r && r.items) || [])[0];
        manualForm(
          i
            ? {
                type: T(i.type) ? i.type : selT,
                size: SIZES[i.size] ? i.size : selS,
                price: i.price || '',
                tax: i.tax === 'excluded' ? 'excluded' : 'included'
              }
            : null
        );
        return;
      }
      if (v === 'go') break;
      for (const p of parts) {
        const [h, d] = GUIDE[mode][p];
        await ask(h, d, [{ label: 'カメラを開く', value: 1 }]);
        const g = await pickPhoto();
        if (g) blobs.push(await shrink(g));
      }
      reading(`${blobs.length}枚の写真を合わせて読んでいます`, blobs);
      r = await readAI(blobs, 'complex');
      rounds++;
    }
    if (!r || !r.found || !(r.items || []).length) {
      show(
        `<h2 id="sh">ゴミ袋が見つかりませんでした</h2><p>${mode === 'receipt' ? '明るい場所で、ゴミ袋の行が大きく写るように撮ってください。' : '袋と値札が1枚に入るように撮ってください。'}</p>${r && r.reason ? `<p class="priv">AIのコメント：${esc(r.reason)}${r.detail ? `<br><small>（原因メモ：${esc(r.detail)}）</small>` : ''}</p>` : ''}<button class="big go" id="again" type="button">撮り直す</button><button class="big ghost" id="byhand" type="button">手で入力する</button>`
      );
      panel.querySelector('#again').onclick = () => photoFlow();
      panel.querySelector('#byhand').onclick = () => {
        pushFix({
          at: new Date().toISOString(),
          what: '見つからず手入力へ',
          raw: LOG.length ? LOG[LOG.length - 1].raw : null
        });
        mode = mode === 'receipt' ? 'm-receipt' : 'm-tag';
        manualForm();
      };
      return;
    }
    read = {
      src: mode,
      demo: !!r.demo,
      photos: blobs.length,
      thumbs: blobs.slice(0, 4),
      receiptShop: r.shop || null,
      shop: null,
      geo: false,
      date: r.date ? new Date(r.date + 'T12:00:00') : new Date(),
      items: r.items,
      gps: here || exif,
      guess: matchShop(r.shop) || (SHOPS.some(s => s.name === r.shop_guess) ? r.shop_guess : null),
      clue: r.shop_clue || '',
      rawShop: (r.shop || r.shop_name || '').replace(/[（(][^）)]*(読|不明|見え|わから)[^）)]*[）)]/g, '').trim()
    };
    await followUps();
    confirmView();
  }
  // 値札の写真：何枚でも撮れて、断片（袋・値段・バーコード）を合わせて読む
  async function tagTray(blobs) {
    let r;
    while (true) {
      reading(blobs.length > 1 ? `${blobs.length}枚の写真を合わせて読んでいます` : '写真を読んでいます', blobs);
      r = await readAI(blobs, blobs.length > 1 ? 'complex' : 'default');
      const it = ((r && r.items) || [])[0],
        seen = (r && r.seen) || {};
      const chk = [
        ['ゴミ袋（商品）', !!(seen.bag || (it && it.type))],
        ['値段', !!(seen.price || (it && it.price))],
        ['バーコード', !!(seen.barcode || (it && it.jan))]
      ];
      const miss = chk.filter(c => !c[1]).map(c => c[0]);
      const canGo = !!(r && r.found && it && it.price);
      // 読み取れたら、そのまま確認画面へ（「何が写っているか」の画面は出さない。2026-12-13 Taku：ユーザーには関係ない）
      if (canGo) {
        track('tag_ok', { photos: blobs.length, miss: miss.join(',') });
        return r;
      }
      const thumbs = blobs.map(b => `<img src="${URL.createObjectURL(b)}" alt="">`).join('');
      const v = await new Promise(res => {
        show(`<h2 id="sh">値段が見つかりませんでした</h2>
    <div class="thumbs">${thumbs}</div>
    <p>${!seen.price && !(it && it.price) ? '値札が写るように、もう1枚撮ってください。値札だけの写真でも、前の写真と合わせて読みます。' : 'ゴミ袋が写るように、もう1枚撮ってください。'}</p>
    ${blobs.length < 4 ? '<button class="big go" type="button" id="tmore">もう1枚撮る</button>' : '<p class="priv">写真は4枚までです。</p>'}
    <button class="big ghost" type="button" id="thand">手で入力する</button>`);
        panel.dataset.once = '1';
        const q = x => panel.querySelector(x);
        if (q('#tmore')) q('#tmore').onclick = () => res('more');
        q('#thand').onclick = () => res('hand');
      });
      if (v === 'more') {
        const g = await pickPhoto();
        if (g) blobs.push(await shrink(g));
        continue;
      }
      if (v === 'hand') {
        pushFix({
          at: new Date().toISOString(),
          what: '値札の写真から手入力へ',
          raw: LOG.length ? LOG[LOG.length - 1].raw : null
        });
        mode = 'm-tag';
        const i = ((r && r.items) || [])[0];
        manualForm(
          i
            ? {
                type: T(i.type) ? i.type : selT,
                size: SIZES[i.size] ? i.size : selS,
                price: i.price || '',
                tax: i.tax === 'excluded' ? 'excluded' : 'included'
              }
            : null
        );
        return 'hand';
      }
      return r;
    }
  }
  // レシートに印字された店名と、登録済みの売り場を照らし合わせる（空白・記号・「店」のゆれを無視）
  let ALIAS = {};
  function matchShop(name) {
    if (!name) return null;
    {
      const a =
        ALIAS[
          String(name)
            .replace(/[\s　（）()・「」]/g, '')
            .replace(/店$/, '')
        ];
      if (a && SHOPS.some(s => s.name === a)) return a;
    }
    const nz = x =>
      String(x)
        .replace(/[\s　（）()・]/g, '')
        .replace(/店$/, '');
    const n = nz(name);
    if (n.length < 4) return null;
    const hit = SHOPS.filter(s => {
      const m = nz(s.name);
      return m.includes(n) || n.includes(m);
    });
    return hit.length === 1 ? hit[0].name : null;
  }
  // AIの答えのゆれを直す：「可燃ごみ」「小」など日本語で返ってきてもキーに変換する
  function normItem(i) {
    const t = `${i.type || ''} ${i.name || ''}`,
      z = `${i.size || ''} ${i.name || ''}`;
    let type = T(i.type)
      ? i.type
      : /可燃|kanen/i.test(t)
        ? 'kanen'
        : /ペット|pet/i.test(t)
          ? 'pet'
          : /プラ|pla/i.test(t)
            ? 'pla'
            : /ビン|びん|カン|缶|bin/i.test(t)
              ? 'binkan'
              : /金物|陶磁|ガラス|kana/i.test(t)
                ? 'kana'
                : null;
    let size = SIZES[i.size]
      ? i.size
      : /特大|45|tokudai/i.test(z)
        ? 'tokudai'
        : /小|15|sho/i.test(z)
          ? 'sho'
          : /大|30|dai/i.test(z)
            ? 'dai'
            : null;
    if (type && size && !T(type).sizes.includes(size)) size = null;
    return { ...i, type, size, price: parseInt(String(i.price ?? '').replace(/[^\d]/g, ''), 10) || null };
  }
  // AIで読む（JANコードが分かれば、種類・サイズはJAN表を正とする）
  async function readAI(blobs, tier) {
    let r;
    const rt0 = Date.now();
    try {
      if (!sample) r = (await serverAI(blobs, tier)) || demoAI(blobs);
      else if (sample.json) r = await sample.json(PROMPT[mode](blobs.length), { images: blobs, modelTier: tier });
      else {
        const t = (await sample(PROMPT[mode](blobs.length), { images: blobs, modelTier: tier })).text;
        r = JSON.parse(t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1));
      }
    } catch (e) {
      return { found: false, reason: '読み取りに失敗しました' };
    }
    if (r && r.items && mode === 'photo') {
      r.items = r.items.map(i => {
        const known = i.jan && JAN[String(i.jan).replace(/\D/g, '')];
        const looks = /成田|指定|ナリタ/.test(String(i.name || ''));
        return (!known && !looks && (i.confidence ?? 1) > 0.7) || r.ambiguous ? { ...i, confidence: 0.7 } : i;
      });
    }
    if (r && r.items) {
      r.items = r.items
        .map(normItem)
        .map(i => {
          const j = i.jan && JAN[String(i.jan).replace(/\D/g, '')];
          return j ? { ...i, type: j.type, size: j.size, confidence: Math.max(i.confidence ?? 0, 0.95) } : i;
        })
        .filter(i => i.price > 0 || i.type);
    }
    if (r && !r.demo)
      LOG.push({ at: new Date().toISOString(), mode, photos: blobs.length, tier, raw: JSON.stringify(r) });
    track('read', {
      mode,
      tier,
      photos: blobs.length,
      ms: Date.now() - rt0,
      kb: Math.round(blobs.reduce((a, b) => a + (b.size || 0), 0) / 1024),
      found: !!(r && r.found),
      demo: !!(r && r.demo),
      items: r && r.items ? r.items.length : 0,
      small: !!(r && r.too_small),
      err: r && r.detail ? String(r.detail).slice(0, 60) : null
    });
    return r;
  }
  // 本番：サーバーの受付係（/api/read）に写真を送ってAIに読ませる。使えなければ null（→デモ）
  const toB64 = b =>
    new Promise((ok, ng) => {
      const f = new FileReader();
      f.onload = () => ok(String(f.result).split(',')[1]);
      f.onerror = ng;
      f.readAsDataURL(b);
    });
  const PROOFS = [];
  function toast(msg) {
    let t = document.getElementById('toast');
    if (!t) {
      t = document.createElement('div');
      t.id = 'toast';
      t.className = 'toast';
      t.setAttribute('role', 'status');
      document.body.appendChild(t);
    }
    t.textContent = msg;
    t.classList.add('on');
    clearTimeout(t._h);
    t._h = setTimeout(() => t.classList.remove('on'), 5000);
  }
  async function serverAI(blobs, tier) {
    if (!onLive()) return null;
    try {
      const images = await Promise.all(blobs.map(toB64));
      const types = blobs.map(b => b.type || 'image/jpeg');
      const res = await fetch('/api/read', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mode, tier, images, types, shops: SHOPS.map(s => s.name) })
      });
      if (!res.ok && res.status !== 500) return null;
      const r = await res.json();
      if (r.nokey) return null;
      if (r.proof) {
        PROOFS.push(r.proof);
        if (PROOFS.length > 8) PROOFS.shift();
      } // AIが読んだ値段の証明（投稿のときに送る）
      return r;
    } catch (e) {
      return {
        found: false,
        reason: '読み取りに失敗しました',
        detail: '通信エラー: ' + String(e.message || e).slice(0, 120)
      };
    }
  }
  // AIが使えない画面でのデモ：レシートは1枚目では店名が不確か→近づけて撮ると読める、を体験できる
  function demoAI(blobs) {
    if (mode === 'receipt')
      return blobs.length < 2
        ? {
            demo: true,
            found: true,
            too_small: true,
            shop: 'コーナン（店名の行が読みにくい）',
            shop_confidence: 0.4,
            date: ymd(new Date()),
            items: [
              {
                type: 'kanen',
                size: 'sho',
                sheets: null,
                price: 52,
                tax: 'included',
                jan: '4562292940090',
                confidence: 0.6
              }
            ]
          }
        : {
            demo: true,
            found: true,
            shop: 'コーナン そよら成田ニュータウン店',
            shop_confidence: 0.95,
            shop_guess: 'コーナン そよら成田ニュータウン店',
            date: ymd(new Date()),
            items: [
              {
                type: 'kanen',
                size: 'sho',
                sheets: null,
                price: 52,
                tax: 'included',
                jan: '4562292940090',
                confidence: 0.95
              }
            ]
          };
    return blobs.length < 2
      ? {
          demo: true,
          found: true,
          seen: { bag: true, price: true, barcode: false },
          shop_guess: 'サンプル店E（成田駅前）',
          shop_clue: '値札の赤い線と書式',
          items: [{ type: 'kanen', size: 'dai', sheets: null, price: 96, tax: 'included', confidence: 0.85 }]
        }
      : {
          demo: true,
          found: true,
          seen: { bag: true, price: true, barcode: true },
          shop_guess: 'サンプル店E（成田駅前）',
          shop_clue: '値札の赤い線と書式',
          items: [
            {
              type: 'kanen',
              size: 'dai',
              sheets: null,
              price: 96,
              tax: 'included',
              jan: '4562292940083',
              confidence: 0.95
            }
          ]
        };
  }
  // フォローアップ質問：読み取りと位置情報で分からなかったこと・食い違ったことだけを、1問1タップで聞く
  function ask(title, desc, opts) {
    return new Promise(res => {
      show(
        `<h2 id="sh">${title}</h2>${desc ? `<p>${desc}</p>` : ''}<div class="opts">${opts.map((o, i) => `<button type="button" data-i="${i}" class="${i === 0 ? 'yes' : ''}">${esc(o.label)}${o.note ? `<small>${esc(o.note)}</small>` : ''}</button>`).join('')}</div>`
      );
      panel.dataset.once = '1';
      panel.querySelectorAll('[data-i]').forEach(b => (b.onclick = () => res(opts[+b.dataset.i].value)));
    });
  }
  function shopsByDistance(g) {
    return SHOPS.map(s => ({ ...s, d: g && s.lat != null ? dist(g, s) : null })).sort(
      (a, b) => (a.d ?? 1e9) - (b.d ?? 1e9)
    );
  }
  const fmtDist = d => (d < 1000 ? `約${Math.round(d / 10) * 10}m` : `約${(d / 1000).toFixed(1)}km`);
  // 登録にないお店：名前を入れてもらう（運営者の確認後に地図に出る。Slackにも通知が届く）
  function askShopName(pre) {
    return new Promise(res => {
      show(`<h2 id="sh">お店の名前を入れてください</h2><p>まだ登録されていないお店です。運営が確かめてから地図に出ます。</p>
  <input class="in" id="nsName" maxlength="40" placeholder="例：ベイシア 富里店" value="${esc(pre || '')}" autocomplete="off">
  <p class="err" id="nsErr" hidden></p><button class="big go" type="button" id="nsOk">このお店で進む</button>`);
      panel.dataset.once = '1';
      const i = panel.querySelector('#nsName');
      setTimeout(() => i.focus(), 100);
      panel.querySelector('#nsOk').onclick = () => {
        const n = i.value.trim().replace(/\s+/g, ' ');
        if (n.length < 2) {
          const e = panel.querySelector('#nsErr');
          e.hidden = false;
          e.textContent = 'お店の名前を入れてください';
          return;
        }
        read.newShop = true;
        track('shop_new', { n: n.slice(0, 40) });
        res(n);
      };
    });
  }
  // お店選び：①近くのお店（大きく・距離つき） ②リストにないお店（別枠で、名前を入れてすぐ進める） ③そのほか（たたむ）
  function pickShop() {
    return new Promise(res => {
      const list = shopsByDistance(read.gps),
        hasG = !!read.gps;
      const near = hasG ? list.filter(s => s.d != null && s.d <= 3000).slice(0, 6) : [],
        rest = list.filter(s => !near.includes(s));
      const card = s =>
        `<button type="button" class="shopCard" data-shop="${esc(s.name)}"><b>${esc(s.name)}</b>${s.d != null ? `<span>${fmtDist(s.d)}</span>` : ''}</button>`;
      show(`<h2 id="sh">どのお店ですか？</h2>${read.receiptShop ? `<p class="priv">レシートの店名：${esc(read.receiptShop)}</p>` : ''}
  ${near.length ? `<h3 class="shopH">📍 近くのお店</h3><div class="shopList">${near.map(card).join('')}</div>` : hasG ? '<p class="priv">近く（3km以内）に登録済みのお店はありません。</p>' : '<p class="priv">位置情報がないので、近い順には並べられません。</p>'}
  <div class="newShop"><h3 class="shopH">🆕 リストにないお店</h3>
   <p class="priv">はじめてのお店なら、名前を入れてください。運営が確かめてから地図に出ます。${read.rawShop ? 'AIが読んだ店名を入れてあります。' : ''}</p>
   <div class="nsRow"><input class="in" id="nsName" maxlength="40" placeholder="例：ベイシア 富里店" value="${esc(read.rawShop || '')}" autocomplete="off"><button type="button" class="big go" id="nsOk">このお店で進む</button></div>
   <p class="err" id="nsErr" hidden></p></div>
  ${rest.length ? `<details class="shopMore" ${near.length ? '' : 'open'}><summary>そのほかのお店（${rest.length}店）</summary><div class="shopList">${rest.map(card).join('')}</div></details>` : ''}`);
      panel.dataset.once = '1';
      panel.querySelectorAll('[data-shop]').forEach(b => (b.onclick = () => res(b.dataset.shop)));
      panel.querySelector('#nsOk').onclick = () => {
        const n = panel.querySelector('#nsName').value.trim().replace(/\s+/g, ' ');
        if (n.length < 2) {
          const e = panel.querySelector('#nsErr');
          e.hidden = false;
          e.textContent = 'お店の名前を入れてください';
          return;
        }
        read.newShop = true;
        track('shop_new', { n: n.slice(0, 40) });
        res(n);
      };
    });
  }
  async function followUps() {
    // (1) お店：位置情報 → AIの推測 → 一覧、の順で特定する
    const near = read.gps
      ? SHOPS.filter(s => s.lat != null)
          .map(s => ({ ...s, d: dist(read.gps, s) }))
          .filter(s => s.d <= NEAR_M)
          .sort((a, b) => a.d - b.d)
      : [];
    if (near.length === 1) {
      read.shop = near[0].name;
      read.geo = true;
    } else if (near.length > 1) {
      const v = await ask(
        '今回はどの売り場でしたか？',
        `近くに、ゴミ袋を売っている売り場が${near.length}つあります。`,
        [
          ...near.map(s => ({ label: s.name, note: `約${Math.round(s.d)}m`, value: s.name })),
          { label: 'このなかにない', value: null }
        ]
      );
      if (v) {
        read.shop = v;
        read.geo = true;
      }
    }
    if (!read.shop && read.guess) {
      const why =
        read.src === 'receipt'
          ? `レシートの「${esc(read.receiptShop || '')}」から見て`
          : read.clue
            ? `写真の手がかり（${esc(read.clue)}）から見て`
            : '写真の様子から見て';
      const v = await ask(
        `「${esc(read.guess)}」で合っていますか？`,
        `${read.gps ? '' : '位置情報はありませんが、'}${why}、このお店だと思います。`,
        [
          { label: 'はい、そのお店です', value: read.guess },
          { label: 'ちがうお店', value: null }
        ]
      );
      if (v) read.shop = v;
    }
    if (!read.shop) {
      read.shop = await pickShop();
    }
    // (2) 日付：今日でなければ確認
    const d = Math.round((new Date(ymd(today) + 'T12:00:00') - new Date(ymd(read.date) + 'T12:00:00')) / 864e5);
    if (d > 0) {
      const v = await ask(
        `${md(read.date)}（${d}日前）の${read.src === 'receipt' ? 'レシート' : '写真'}です`,
        `その日の値段として教えてもよいですか？${d > 30 ? ' かなり前なので「少し古い情報」として表示されます。' : ''}`,
        [
          { label: `${md(read.date)}の値段として教える`, value: 'keep' },
          { label: '今日も同じ値段だった', note: '今日の日付で登録します', value: 'today' }
        ]
      );
      if (v === 'today') read.date = new Date();
    }
    // (3) 枚数・税：読み取れなかったときだけ
    for (const i of read.items) {
      if (!i.type) {
        i.type = await ask(
          'どの袋でしたか？',
          i.name ? `読み取った品名：${esc(i.name)}` : '',
          TYPES.map(t => ({ label: tname(t.k), value: t.k })) // 見ている市の袋から選ぶ
        );
      }
      if (!i.size || !T(i.type).sizes.includes(i.size)) {
        i.size = await ask(
          'サイズはどれでしたか？',
          `${esc(tname(i.type))}${i.name ? `（品名：${esc(i.name)}）` : ''}`,
          T(i.type).sizes.map(z => ({ label: SIZES[z], value: z }))
        );
      }
      if (!i.sheets) {
        i.sheets = 10;
        i.sheetsAssumed = true;
      } // 成田市の指定ごみ袋は10枚入り（Taku・販売ページ・購入記録より。市の回答で最終確認）
      if (i.tax === 'unknown') {
        i.tax = await ask(`${i.price}円は税込ですか？`, '', [
          { label: '税込', value: 'included' },
          { label: '税抜', note: '自動で税込に直します', value: 'excluded' }
        ]);
      }
    }
  }

  // ---------- [7] 手入力 ----------
  function manualForm(preset) {
    const isR = mode === 'm-receipt';
    const f = Object.assign(
      { type: selT, size: selS, sheets: 10, tax: 'included', price: '', shop: null },
      preset || {}
    );
    const sugg = here ? nearest(here) : null;
    const chosen = f.shop || (sugg && sugg.name);
    const shopOpts = SHOPS.map(s => `<option ${chosen === s.name ? 'selected' : ''}>${esc(s.name)}</option>`).join('');
    show(`<h2 id="sh">${isR ? 'レシートを見て入力' : '値札を見て入力'}</h2>
  <label class="f" for="fShop">お店（売り場）</label><select class="in" id="fShop">${shopOpts}</select>${sugg && !f.shop ? `<p class="priv ok">現在地から「${esc(sugg.name)}」を選んでいます</p>` : ''}
  <label class="f">袋の種類</label><div class="chips" id="fType"></div>
  <label class="f">サイズ</label><div class="chips" id="fSize"></div>
  <label class="f">何枚入り</label><div class="chips" id="fSheets">${[10, 20, 5].map(n => `<button type="button" data-n="${n}" aria-pressed="${n === +f.sheets}">${n}枚</button>`).join('')}</div>
  <label class="f" for="fPrice">1袋（1パック）の値段</label><div class="yen"><input class="in" id="fPrice" type="number" inputmode="numeric" min="1" max="2000" placeholder="例：128" value="${esc(f.price)}"><span>円</span></div>
  <div class="chips" id="fTax" style="margin-top:8px"><button type="button" data-t="included" aria-pressed="${f.tax !== 'excluded'}">税込</button><button type="button" data-t="excluded" aria-pressed="${f.tax === 'excluded'}">税抜（自動で税込に）</button></div>
  <label class="f" for="fDate">${isR ? '買った日' : '見た日'}</label><input class="in" id="fDate" type="date" value="${ymd(f.date || new Date())}" max="${ymd(new Date())}">
  <button class="big go" id="fNext" type="button">確認する</button>`);
    const drawChips = () => {
      panel.querySelector('#fType').innerHTML = TYPES.map(
        t =>
          `<button type="button" data-k="${t.k}" aria-pressed="${t.k === f.type}"><span class="sw" style="background:${t.c}"></span>${tname(t.k)}</button>`
      ).join('');
      if (!T(f.type).sizes.includes(f.size)) f.size = T(f.type).sizes[0];
      panel.querySelector('#fSize').innerHTML = T(f.type)
        .sizes.map(s => `<button type="button" data-s="${s}" aria-pressed="${s === f.size}">${SIZES[s]}</button>`)
        .join('');
    };
    drawChips();
    panel.querySelector('#fType').onclick = e => {
      const b = e.target.closest('[data-k]');
      if (b) {
        f.type = b.dataset.k;
        drawChips();
      }
    };
    panel.querySelector('#fSize').onclick = e => {
      const b = e.target.closest('[data-s]');
      if (b) {
        f.size = b.dataset.s;
        drawChips();
      }
    };
    const pick = (id, attr, key) =>
      (panel.querySelector(id).onclick = e => {
        const b = e.target.closest(`[${attr}]`);
        if (!b) return;
        f[key] = b.getAttribute(attr);
        panel.querySelectorAll(id + ' button').forEach(x => x.setAttribute('aria-pressed', x === b));
      });
    pick('#fSheets', 'data-n', 'sheets');
    pick('#fTax', 'data-t', 'tax');
    panel.querySelector('#fNext').onclick = () => {
      const price = parseInt(panel.querySelector('#fPrice').value, 10);
      if (!(price > 0)) {
        panel.querySelector('#fPrice').focus();
        return;
      }
      const name = panel.querySelector('#fShop').value;
      read = {
        src: mode,
        shop: name,
        geo: !!(sugg && sugg.name === name),
        date: new Date(panel.querySelector('#fDate').value + 'T12:00:00'),
        items: [{ type: f.type, size: f.size, sheets: +f.sheets, price, tax: f.tax, confidence: 1 }]
      };
      confirmView();
    };
  }

  // ---------- [8] 確認・反映 ----------
  const incl = i => (i.tax === 'excluded' ? Math.round(i.price * 1.1) : i.price);
  // 確認画面：その場で直せる（お店・日付・袋の種類・サイズ・値段）。撮った写真を見比べながら確かめられる
  // お店の市と袋の市を見比べる（2026-12-17 Issue #34：富里のお店で撮った富里の袋が、成田の袋として7件登録された）
  // いちばん近い袋どうし。富里にはプラの袋がないので、プラは行き先なし
  const CITY_SWAP = {
    kanen: 'tmoyasu',
    kana: 'tmoyasanai',
    binkan: 'tbin',
    pet: 'tpet',
    tmoyasu: 'kanen',
    tmoyasanai: 'kana',
    tbin: 'binkan',
    tpet: 'pet'
  };
  // お店の市。名前に「富里」があれば富里を優先する（読み間違えた袋で作られたお店は、市が成田のまま保存されていることがあるため）
  const shopCity = n => {
    if (!n) return null;
    if (/富里|とみさと|トミサト/.test(n)) return 'tomisato';
    const s = SHOPS.find(x => x.name === n);
    return s && s.city ? s.city : null;
  };
  // AIが読んだ袋の市がお店の市とちがい、しかも袋の印刷・値札・色のどれでも市を決められなかったときだけ、お店の市の袋に直す。
  // 直した袋は自信を下げて「⚠️ 写真と見比べてください」を出し、サーバーでも確認待ちにする（境目のお店で本当にとなりの市の袋を売っていることもある）
  function fixItemsCity(items, sc) {
    if (!sc) return items;
    return items.map(i => {
      if (!i.type || cityOf(i.type) === sc || ['print', 'tag', 'color'].includes(i.city_clue)) return i;
      const to = CITY_SWAP[i.type];
      if (!to || cityOf(to) !== sc || !T(to).sizes.includes(i.size))
        return { ...i, confidence: Math.min(i.confidence ?? 1, 0.6) };
      return { ...i, type: to, swapped: i.type, confidence: Math.min(i.confidence ?? 1, 0.7) };
    });
  }
  function confirmView() {
    // お店が決まった（変わった）ときに1回だけ。新しいお店を入れ直したあとも見直す
    if (['receipt', 'photo'].includes(read.src) && read.cityFor !== (read.shop || null)) {
      read.cityFor = read.shop || null;
      read.items = fixItemsCity(read.items, shopCity(read.shop));
    }
    const unsure = read.items.some(i => (i.confidence ?? 1) < 0.8),
      sh0 = read.shop,
      geo0 = read.geo;
    const byD = shopsByDistance(read.gps),
      known = SHOPS.some(s => s.name === read.shop);
    const shopOpts =
      (read.shop ? '' : '<option value="" selected disabled>お店を選んでください</option>') +
      (read.shop && !known
        ? `<option selected value="${esc(read.shop)}">${esc(read.shop)}（新しいお店）</option>`
        : '') +
      byD
        .map(
          s =>
            `<option value="${esc(s.name)}" ${s.name === read.shop ? 'selected' : ''}>${esc(s.name)}${s.d != null ? '（' + fmtDist(s.d) + '）' : ''}</option>`
        )
        .join('');
    const low = i => (i.confidence ?? 1) < 0.8;
    const itemSum = (i, k) =>
      `<button type="button" class="ctap citemV ${low(i) ? 'warn' : ''}" data-open="${k}"><span class="cbag">${bag(T(i.type).c, T(i.type).clear)}</span><span class="cmain"><b>${esc(tname(i.type))}・${SIZES[i.size] || ''}</b><small>${i.sheets || 10}枚入り${low(i) ? '・⚠️ 写真と見比べてください' : ''}</small></span><span class="cv">${i.price ? incl(i) + '円' : '値段を入れる'} <i>›</i></span></button>`;
    const itemRow = (
      i,
      k
    ) => `${i.added ? '' : itemSum(i, k)}<div class="citem ${low(i) ? 'warn' : ''}${i.added ? ' added' : ''}" data-n="${k}" ${i.added ? '' : 'hidden'}>
   ${i.name && !i.added ? `<small class="cname">${read.src === 'receipt' ? 'レシートの品名' : '値札の文字'}：${esc(i.name)}</small>` : ''}
   <div class="cline"><select data-f="type" aria-label="袋の種類">${['narita', 'tomisato'].map(c => `<optgroup label="${CITIES[c].n}市の袋">${ALL_TYPES.filter(t => t.city === c).map(t => `<option value="${t.k}" ${t.k === i.type ? 'selected' : ''}>${esc(tname(t.k))}</option>`).join('')}</optgroup>`).join('')}</select>
   <select data-f="size" aria-label="サイズ">${T(i.type)
     .sizes.map(z => `<option value="${z}" ${z === i.size ? 'selected' : ''}>${SIZES[z]}</option>`)
     .join('')}</select>
   ${read.items.length > 1 || i.added ? `<button type="button" class="cdel" data-del="${k}" aria-label="この行を消す">✕</button>` : ''}</div>
   <div class="cline"><label class="cprice"><input data-f="price" inputmode="numeric" pattern="[0-9]*" value="${i.price ? incl(i) : ''}" placeholder="値段" aria-label="値段（税込）"><span>円（税込・${i.sheets || 10}枚入り）</span></label></div>
   ${i.tax === 'excluded' ? `<small>税抜${i.price}円を税込にしました</small>` : ''}${(i.confidence ?? 1) < 0.8 ? '<small class="why">⚠️ AIの自信が低めです。写真と見比べてください</small>' : ''}</div>`;
    show(`<h2 id="sh">これで合っていますか？</h2>${read.demo ? '<p class="priv">この画面ではAIの読み取りが使えないため、デモの結果です。</p>' : ''}
  ${read.thumbs && read.thumbs.length ? `<details class="cthumb"><summary>📷 撮った写真と見比べる</summary><div class="thumbs">${read.thumbs.map(b => `<img src="${URL.createObjectURL(b)}" alt="撮った写真">`).join('')}</div></details>` : ''}
  <p class="priv">ちがうところだけ、タップして直せます。</p>
  <div class="read cedit">
   <div class="cshop"><label class="crow" style="border:0"><span>お店</span><select id="cShop">${shopOpts}</select></label>
    <div class="cshopNew"><button type="button" class="cNewShop" id="cNewShop">🆕 リストにないお店を入れる</button></div></div>
   <button type="button" class="ctap" id="cDateV"><span>日付</span><span class="cv">${md(read.date)}${ymd(read.date) === ymd(new Date()) ? '（今日）' : ''} <i>›</i></span></button>
   <label class="crow" id="cDateE" hidden><span>日付</span><input type="date" id="cDate" value="${ymd(read.date)}" max="${ymd(new Date())}"></label>
   <div class="cityWarn" id="cCity" role="status" hidden></div>
   <div class="chead">ゴミ袋の種類${read.items.length > 1 ? `<small>（${read.items.length}種類あります）</small>` : ''}</div>
   <div id="cItems">${read.items.map(itemRow).join('')}</div>
   <button type="button" class="cadd" id="cAdd">＋ 読み落とした袋を足す</button>
  </div>
  <p class="err" id="cErr" hidden></p>
  <button class="big go" id="ok" type="button">この内容で教える</button>
  <button class="big ghost" id="fix" type="button">最初から手で入力する</button>`);
    const q = x => panel.querySelector(x),
      changed = new Set();
    panel._rebuild = confirmView;
    q('#cNewShop').onclick = async () => {
      const k = SHEET_STACK.length;
      const n = await askShopName(read.rawShop);
      read.shop = n;
      read.geo = false;
      panel.innerHTML = '';
      confirmView();
      SHEET_STACK.length = k;
      const b = panel.querySelector('.sbBack');
      if (b) b.hidden = !SHEET_STACK.some(x => !x.once);
    };
    // お店と袋の市がちがうときの注意と「◯◯市の袋に直す」ボタン（いま画面で選ばれている内容で判断する）
    const cityWarn = () => {
      const box = q('#cCity'),
        sc = shopCity(q('#cShop').value || read.shop);
      const rows = [...panel.querySelectorAll('.citem')].filter(r => {
        const t = r.querySelector('[data-f=type]').value;
        return sc && cityOf(t) !== sc;
      });
      const swapped = read.items.filter(i => i.swapped).length;
      if (!sc || (!rows.length && !swapped)) {
        box.hidden = true;
        return;
      }
      const cn = CITIES[sc].n,
        other = CITIES[sc === 'tomisato' ? 'narita' : 'tomisato'].n;
      const canFix = rows.some(r => {
        const t = CITY_SWAP[r.querySelector('[data-f=type]').value];
        return t && cityOf(t) === sc;
      });
      box.hidden = false;
      box.innerHTML = rows.length
        ? `⚠️ このお店は<b>${cn}市</b>です。<b>${other}市の袋</b>が${rows.length}件あります。袋に印刷された市の名前を、写真で確かめてください。${canFix ? `<button type="button" class="cityFix" id="cToCity">${cn}市の袋に直す</button>` : ''}`
        : `ℹ️ ${cn}市のお店なので、${swapped}件を${cn}市の袋にしました。袋に「${other}市」と書かれていたら、タップして直してください。`;
      const b = q('#cToCity');
      if (b)
        b.onclick = () => {
          changed.add('city');
          rows.forEach(r => {
            const ts = r.querySelector('[data-f=type]'),
              to = CITY_SWAP[ts.value];
            if (!to || cityOf(to) !== sc) return;
            const sz = r.querySelector('[data-f=size]'),
              keep = sz.value,
              t = T(to);
            ts.value = to;
            const it = read.items[+r.dataset.n];
            if (it) Object.assign(it, { type: to, size: T(to).sizes.includes(keep) ? keep : t.sizes[0] });
            sz.innerHTML = t.sizes
              .map(z => `<option value="${z}" ${z === keep ? 'selected' : ''}>${SIZES[z]}</option>`)
              .join('');
            const n = r.dataset.n,
              sm = q(`[data-open="${n}"]`);
            if (sm) {
              const was = sm.hidden;
              sm.outerHTML = itemSum({ ...read.items[+n], type: to, size: sz.value }, n);
              const nw = q(`[data-open="${n}"]`);
              if (nw) nw.hidden = was;
            }
          });
          track('city_fix', { to: sc, n: rows.length });
          cityWarn();
        };
    };
    cityWarn();
    q('#cShop').onchange = e => {
      changed.add('shop');
      cityWarn();
    };
    q('#cDateV').onclick = () => {
      q('#cDateV').hidden = true;
      const e = q('#cDateE');
      e.hidden = false;
      const d = q('#cDate');
      d.focus();
      try {
        d.showPicker && d.showPicker();
      } catch (_) {}
    };
    q('#cItems').addEventListener('click', e => {
      const o = e.target.closest('[data-open]');
      if (!o) return;
      o.hidden = true;
      const ed = q(`.citem[data-n="${o.dataset.open}"]`);
      if (ed) {
        ed.hidden = false;
        const pr = ed.querySelector('[data-f=price]');
        if (pr) pr.focus();
      }
    });
    q('#cDate').onchange = () => changed.add('date');
    q('#cItems').addEventListener('change', e => {
      const row = e.target.closest('.citem');
      if (!row) return;
      changed.add(e.target.dataset.f);
      if (e.target.dataset.f === 'type') {
        const sz = row.querySelector('[data-f=size]'),
          t = T(e.target.value);
        sz.innerHTML = t.sizes.map(z => `<option value="${z}">${SIZES[z]}</option>`).join('');
        cityWarn();
      }
    });
    q('#cItems').addEventListener('input', e => {
      if (e.target.dataset.f === 'price') e.target.value = e.target.value.replace(/[^\d]/g, '');
    });
    const ca = q('#cAdd');
    if (ca)
      ca.onclick = () => {
        changed.add('add');
        const it = { type: selT, size: selS, sheets: 10, price: null, tax: 'included', confidence: 1, added: true };
        read.items.push(it);
        q('#cItems').insertAdjacentHTML('beforeend', itemRow(it, read.items.length - 1));
        const inp = q('#cItems .citem:last-child [data-f=price]');
        if (inp) inp.focus();
      };
    q('#cItems').addEventListener('click', e => {
      const d = e.target.closest('[data-del]');
      if (d) {
        changed.add('del');
        const n = d.dataset.del;
        d.closest('.citem').remove();
        const sm = q(`[data-open="${n}"]`);
        if (sm) sm.remove();
      }
    });
    q('#ok').onclick = () => {
      const rows = [...panel.querySelectorAll('.citem')],
        err = q('#cErr');
      const items = rows.map(r => {
        const i = read.items[+r.dataset.n],
          price = parseInt(r.querySelector('[data-f=price]').value, 10);
        return {
          ...i,
          type: r.querySelector('[data-f=type]').value,
          size: r.querySelector('[data-f=size]').value,
          price,
          tax: 'included'
        };
      });
      const bad = items.find(i => !(i.price >= 10 && i.price <= 2000));
      if (bad) {
        err.hidden = false;
        err.textContent = '値段を確かめてください（10〜2000円）';
        return;
      }
      const sv = q('#cShop').value;
      if (!sv) {
        err.hidden = false;
        err.textContent = 'お店を選んでください';
        return;
      }
      read.shop = sv;
      if (read.shop !== sh0) read.geo = false;
      const d = q('#cDate').value;
      if (d) read.date = new Date(d + 'T12:00:00');
      const sig = a => a.map(i => `${i.type}/${i.size}/${i.price ?? '-'}`).join(' ');
      const before = sig(read.items.filter(i => !i.added).map(i => ({ ...i, price: i.price ? incl(i) : null })));
      read.items = items;
      if (changed.size) {
        track('fix_inline', {
          src: read.src,
          f: [...changed].join(','),
          b: before.slice(0, 160),
          a: sig(items).slice(0, 160),
          shop: changed.has('shop') ? `${String(sh0 || '').slice(0, 30)}>${String(read.shop).slice(0, 30)}` : null,
          rs: String(read.receiptShop || '').slice(0, 40) || null
        });
        if (['receipt', 'photo'].includes(read.src))
          pushFix({
            at: new Date().toISOString(),
            what: '確認画面で直した：' + [...changed].join(','),
            raw: LOG.length ? LOG[LOG.length - 1].raw : null
          });
      }
      commit();
    };
    q('#fix').onclick = () => {
      track('fix', { src: read.src });
      if (['receipt', 'photo'].includes(read.src))
        pushFix({
          at: new Date().toISOString(),
          what: '確認画面で「手で入力」',
          raw: LOG.length ? LOG[LOG.length - 1].raw : null
        });
      const i = read.items[0];
      mode = read.src.includes('receipt') ? 'm-receipt' : 'm-tag';
      manualForm({
        type: i.type,
        size: i.size,
        sheets: i.sheets,
        price: incl(i),
        tax: 'included',
        shop: SHOPS.some(s => s.name === read.shop) ? read.shop : null,
        date: read.date
      });
    };
  }
  function commit() {
    if (read.newShop && read.gps && !SHOPS.some(x => x.name === read.shop))
      SHOPS.push({ name: read.shop, lat: read.gps.lat, lng: read.gps.lng, real: true, handles: 'yes', fresh: true });
    if (read.src === 'receipt' && read.receiptShop && read.shop && !read.demo)
      track('shop_alias', {
        r: String(read.receiptShop).slice(0, 60),
        s: String(read.shop).slice(0, 40),
        auto: read.guess === read.shop
      });
    if (read.src === 'photo' && read.shop && read.clue && !read.demo)
      track('shop_learn', {
        s: String(read.shop).slice(0, 40),
        c: String(read.clue).slice(0, 50),
        geo: !!read.geo,
        g: read.guess || null,
        hit: !!read.guess && read.guess === read.shop
      });
    counting = false;
    const sec = Math.round((Date.now() - t0) / 1000);
    const st = stats();
    const before = st.pts;
    let msgs = [],
      gain = 0,
      pending = 0;
    const sending = [];
    read.items.forEach(i => {
      const p = {
        shop: read.shop,
        type: i.type,
        size: i.size,
        sheets: +i.sheets || 10,
        conflict: !!i.conflict,
        cityGuess: !!i.swapped && i.type !== i.swapped,
        price: incl(i),
        src: read.src,
        geo: !!read.geo,
        date: read.date,
        mine: true,
        anon: !settings.user
      };
      const j = judge(p);
      posts.push(p);
      lastNew = p;
      sending.push(p);
      selT = i.type;
      selS = i.size;
      if (j === 'blank') {
        st.blank++;
        gain += 10;
        msgs.push(
          `<b>空白マスを埋めました。</b>「${esc(p.shop)}」の${esc(tname(p.type))}${SIZES[p.size]}は、あなたが最初の情報です。`
        );
      } else if (j === 'upd') {
        st.upd++;
        gain += 10;
        msgs.push(
          `<b>値段の変化を見つけました。</b>これまでの情報が古かったことが分かり、みんなの表示が正しくなりました。`
        );
      } else {
        st.same++;
        pending += 10;
        msgs.push(`<b>同じ値段の確認、ありがとう。</b>情報が「新しい」状態に戻りました。`);
      }
    });
    sendPosts(sending);
    // 投稿の市は袋で決まる（画面で選んでいる市とちがっても、正しい市に載る。2026-12-15 Taku決定）
    const postCity = sending.length ? cityOf(sending[0].type) : CITY;
    if (postCity !== CITY) {
      applyCity(postCity, 'post'); // 載せた袋の市に画面も合わせる（見ている市とずれたまま地図が出ないように）
      setTimeout(() => toast(`${CITIES[postCity].n}市の袋として載せました。画面も${CITIES[postCity].n}に切り替えました`), 400);
    }
    if (settings.user) {
      st.pts += gain;
      ls.set('gomi-stats', st);
      if (LIVE && AUTH.get()) syncMe();
    }
    save();
    drawPick();
    drawResult();
    track('post', { src: read.src, n: read.items.length, taps, sec, demo: !!read.demo });
    const after = st.pts,
      t0n = titleOf(before),
      t1 = titleOf(after);
    const rank =
      settings.user && t1[0] !== t0n[0]
        ? `<div class="read"><div class="row"><span>称号「${esc(t1[1])}」を獲得しました。ほかのユーザーにも表示されます</span></div></div>`
        : '';
    show(`<h2 id="sh">ありがとう。${CITIES[postCity].n}のだれかが助かります</h2>${msgs.map(m => `<p>${m}</p>`).join('')}${rank}
  <p class="sendWarn" id="sendWarn" role="status" hidden></p>
  ${settings.user ? '' : `<div class="read"><div class="row"><span id="onMapMsg">${ON_MAP_MSG}</span></div><button class="big ghost" type="button" id="reg">かんたん登録する</button></div>`}
  <div class="stats"><div><b>${settings.user ? '+' + gain : '—'}</b><span>${settings.user ? `経験値${pending ? `（+${pending}は72時間後）` : ''}` : '経験値（登録すると+' + (gain + pending) + '）'}</span></div><div><b>${taps}<small style="font-size:.9rem">タップ</small></b><span>${sec}秒で完了</span></div></div>
  <p class="priv">何人に届いたかは、「自分のページ」でいつでも見られます。</p>
  <p class="sub" style="text-align:center;margin-top:14px">使ってみて、どうでしたか？</p><div class="moods" id="moods">${[
    ['good', '😊', '使いやすかった'],
    ['soso', '😐', 'ふつう'],
    ['bad', '😣', '使いにくかった']
  ]
    .map(([v, e, l]) => `<button type="button" data-v="${v}" aria-label="${l}">${e}</button>`)
    .join('')}</div><p class="priv" id="moodMsg" style="text-align:center"></p>
  <button class="big ghost" id="more" type="button">📸 もう1件載せる</button>
  <button class="big go" id="done" type="button">安いお店を見る</button>`);
    panel.querySelector('#more').onclick = () => {
      track('post_more');
      close();
      go('give');
    };
    panel.querySelector('#moods').onclick = e => {
      const b = e.target.closest('[data-v]');
      if (!b) return;
      panel.querySelectorAll('#moods button').forEach(x => x.setAttribute('aria-pressed', x === b));
      track('mood', { v: b.dataset.v, src: read.src });
      const m = panel.querySelector('#moodMsg');
      m.innerHTML =
        b.dataset.v === 'good'
          ? 'ありがとう！ うれしいです 😊'
          : '教えてくれてありがとう。<button type="button" class="linkbtn" id="moodMore">どこが使いにくかったか書く</button>';
      const mm = panel.querySelector('#moodMore');
      if (mm) mm.onclick = () => contact('投稿のあと（' + b.getAttribute('aria-label') + '）', '気づいたこと');
    };
    const rg = panel.querySelector('#reg');
    if (rg)
      rg.onclick = () =>
        login(() => {
          close();
          go('compare');
        });
    panel.querySelector('#done').onclick = () => {
      close();
      go('compare');
    };
  }

  // ---------- [9] 補助 ----------
  function locate() {
    return new Promise((ok, ng) => {
      if (!navigator.geolocation) return ng();
      navigator.geolocation.getCurrentPosition(p => ok({ lat: p.coords.latitude, lng: p.coords.longitude }), ng, {
        enableHighAccuracy: true,
        timeout: 8000,
        maximumAge: 60000
      });
    });
  }
  function dist(a, b) {
    const R = 6371e3,
      r = x => (x * Math.PI) / 180,
      dl = r(b.lat - a.lat),
      dn = r(b.lng - a.lng);
    const h = Math.sin(dl / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dn / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }
  function nearest(p) {
    const s = SHOPS.filter(x => x.lat != null)
      .map(x => ({ ...x, d: dist(p, x) }))
      .sort((a, b) => a.d - b.d)[0];
    return s && s.d <= NEAR_M ? s : null;
  }
  // 画像は長辺2400pxまで縮小（AIの高解像度読み取りの上限付近。小さな文字の読み取り精度を保つため）
  // 送る前に小さくする：レシートは縦長で文字が細かいので長辺2000px、値札は1600px（通信と読み取りが速くなり、AIの費用も下がる）
  function shrink(f) {
    return new Promise((ok, ng) => {
      const img = new Image();
      img.onload = () => {
        const m = mode === 'receipt' ? 2000 : 1600,
          s = Math.min(1, m / Math.max(img.width, img.height));
        const c = document.createElement('canvas');
        c.width = img.width * s;
        c.height = img.height * s;
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(img.src);
        c.toBlob(b => (b ? ok(b) : ng()), 'image/jpeg', 0.82);
      };
      img.onerror = ng;
      img.src = URL.createObjectURL(f);
    });
  }
  // JPEGのEXIFからGPS座標を読む（なければ null）
  async function exifGPS(f) {
    const v = new DataView(await f.slice(0, 262144).arrayBuffer());
    if (v.getUint16(0) !== 0xffd8) return null;
    let o = 2;
    while (o < v.byteLength - 4) {
      const mk = v.getUint16(o),
        len = v.getUint16(o + 2);
      if (mk === 0xffe1 && v.getUint32(o + 4) === 0x45786966) {
        const t = o + 10,
          le = v.getUint16(t) === 0x4949,
          u16 = p => v.getUint16(p, le),
          u32 = p => v.getUint32(p, le);
        const ifd = p => {
          const n = u16(p),
            m = {};
          for (let i = 0; i < n; i++) {
            const e = p + 2 + i * 12;
            m[u16(e)] = { off: e + 8 };
          }
          return m;
        };
        const ifd0 = ifd(t + u32(t + 4));
        if (!ifd0[0x8825]) return null;
        const g = ifd(t + u32(ifd0[0x8825].off));
        const rat = en => {
          if (!en) return null;
          const p = t + u32(en.off),
            a = [];
          for (let i = 0; i < 3; i++) a.push(u32(p + i * 8) / u32(p + i * 8 + 4));
          return a[0] + a[1] / 60 + a[2] / 3600;
        };
        const ref = en => (en ? String.fromCharCode(v.getUint8(en.off)) : '');
        let lat = rat(g[2]),
          lng = rat(g[4]);
        if (lat == null || lng == null) return null;
        if (ref(g[1]) === 'S') lat = -lat;
        if (ref(g[3]) === 'W') lng = -lng;
        return { lat, lng };
      }
      o += 2 + len;
    }
    return null;
  }
}
