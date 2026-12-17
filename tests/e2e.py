# 画面の流れをまとめて確かめるテスト（Playwright・ブラウザで実際に動かす）
# 使い方：public フォルダを http://localhost:8766 で配信してから  python3 tests/e2e.py <スクショの保存先>
# AIはデモの読み取り、カメラはダミー映像。各画面のスクショを保存して、整理の前後で見比べる
import asyncio, sys, os
from playwright.async_api import async_playwright
OUT = sys.argv[1] if len(sys.argv) > 1 else '/tmp/e2e'
os.makedirs(OUT, exist_ok=True)
BASE = 'http://localhost:8766/index.html'
RC = os.path.join(os.path.dirname(__file__), 'fixtures', 'receipt.jpg')
fails = []
# 本番のサーバーの代わり（同じ形の答えを返す）。AIは {nokey:true} を返して、アプリのデモ読み取りを使う
import json
DATA = {'ok': True, 'aliases': {}, 'shops': [
  {'name': 'コーナン そよら成田ニュータウン店', 'lat': 35.7782, 'lng': 140.2906, 'handles_bag': 'yes', 'in_narita': True, 'reviewed': True},
  {'name': 'イオンスタイル 成田ニュータウン', 'lat': 35.7780, 'lng': 140.2900, 'handles_bag': 'yes', 'in_narita': True, 'reviewed': True},
  {'name': 'ヤックスドラッグ 成田店', 'lat': 35.7760, 'lng': 140.3190, 'handles_bag': 'yes', 'in_narita': True, 'reviewed': True},
  {'name': 'ベイシア富里店', 'lat': 35.7300, 'lng': 140.3400, 'handles_bag': 'yes', 'in_narita': False, 'city': 'tomisato', 'reviewed': True}],
 'posts': [
  {'sid': 1, 'shop': 'コーナン そよら成田ニュータウン店', 'type': 'kanen', 'size': 'sho', 'sheets': 10, 'price': 52, 'src': 'receipt', 'geo': False, 'date': '2026-12-05', 'anon': False, 'by': None},
  {'sid': 3, 'shop': 'イオンスタイル 成田ニュータウン', 'type': 'kanen', 'size': 'sho', 'sheets': 10, 'price': 97, 'src': 'photo', 'geo': True, 'date': '2026-12-12', 'anon': False, 'by': None},
  {'sid': 4, 'shop': 'イオンスタイル 成田ニュータウン', 'type': 'kanen', 'size': 'dai', 'sheets': 10, 'price': 116, 'src': 'photo', 'geo': True, 'date': '2026-12-12', 'anon': False, 'by': None},
  {'sid': 8, 'shop': 'イオンスタイル 成田ニュータウン', 'type': 'pet', 'size': 'tokudai', 'sheets': 10, 'price': 145, 'src': 'photo', 'geo': True, 'date': '2026-12-12', 'anon': False, 'by': None},
  {'sid': 12, 'shop': 'ベイシア富里店', 'type': 'kanen', 'size': 'sho', 'sheets': 10, 'price': 120, 'src': 'photo', 'geo': True, 'date': '2026-12-13', 'anon': True, 'by': None},
  {'sid': 20, 'shop': 'ベイシア富里店', 'type': 'tmoyasu', 'size': 'dai', 'sheets': 10, 'price': 163, 'src': 'photo', 'geo': True, 'date': '2026-12-13', 'anon': False, 'by': None}]}
API = {'/api/data': DATA, '/api/read': {'nokey': True}, '/api/post': {'ok': True, 'sid': 99, 'status': 'ok', 'reasons': []},
       '/api/config': {'mapsKey': None, 'gdirect': True}, '/api/impact': {'ok': True, 'posted': 0}, '/api/mine': {'ok': True, 'posts': []},
       '/api/replies': {'ok': True, 'replies': []}, '/api/changes': {'ok': True, 'changes': []}, '/api/events': {'ok': True},
       '/api/chat': {'ok': True, 'answer': 'サーバーのAIの答え（テスト）'}}
POSTS = []          # /api/post に届いた中身（Issue #6：まとめて送れているか）
POST_FAIL = [False]  # True のあいだ、/api/post は「使いすぎ」(429) を返す
async def swipe(pg, x0, y0, x1, y1, steps=8, ms=160):
    # 指で横にスライドする（Chrome の DevTools の仕組みでタッチを送る）
    cdp = await pg.context.new_cdp_session(pg)
    await cdp.send('Emulation.setTouchEmulationEnabled', {'enabled': True, 'maxTouchPoints': 1})
    await cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': x0, 'y': y0}]})
    for i in range(1, steps + 1):
        await cdp.send('Input.dispatchTouchEvent', {'type': 'touchMove', 'touchPoints': [{'x': x0 + (x1 - x0) * i / steps, 'y': y0 + (y1 - y0) * i / steps}]})
        await pg.wait_for_timeout(ms // steps)
    await cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []})
    await pg.wait_for_timeout(450)

async def fake_api(route):
    path = route.request.url.split('localhost:8766', 1)[1].split('?')[0]
    if path == '/api/post':
        body = json.loads(route.request.post_data or '{}'); POSTS.append(body)
        if POST_FAIL[0]: return await route.fulfill(status=429, json={'ok': False, 'limited': True})
        items = body.get('items') or [body]
        return await route.fulfill(json={'ok': True, 'saved': len(items), 'total': len(items),
                                         'results': [{'ok': True, 'sid': 99 + i, 'status': 'ok', 'reasons': []} for i in range(len(items))]})
    await route.fulfill(json=API.get(path, {'ok': False}))

def check(cond, msg):
    print(('OK  ' if cond else 'NG  ') + msg)
    if not cond: fails.append(msg)

async def answer_until(pg, stop_words, limit=8):
    """質問の画面に答えながら、stop_words のどれかが見出しに出るまで進む"""
    for _ in range(limit):
        t = (await pg.locator('#sh').text_content()) or ''
        if any(w in t for w in stop_words): return t
        n = await pg.locator('[data-i]').count()
        if n == 0: return t
        idx = n - 1 if any(w in t for w in ('自信', '近づけ', '合って', '売り場')) else 0
        await pg.locator(f'[data-i="{idx}"]').click(); await pg.wait_for_timeout(350)
    return (await pg.locator('#sh').text_content()) or ''

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path=os.environ.get('PW_CHROME') or None, args=['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'])
        ctx = await b.new_context(viewport={'width': 390, 'height': 844}, color_scheme='dark',
                                  geolocation={'latitude': 35.7745, 'longitude': 140.3185}, permissions=['geolocation', 'camera'])
        await ctx.add_init_script("window.claude={use:async()=>null};localStorage.setItem('gomi-tag-guide','3');if(!sessionStorage.getItem('e2e-hints'))localStorage.setItem('gomi-hint-off','1')")
        await ctx.route('**/api/**', fake_api)
        await ctx.route('https://**/*', lambda r: r.abort())
        pg = await ctx.new_page()
        errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
        async def shot(name): await pg.screenshot(path=f'{OUT}/{name}.png')

        # 1) ホーム：ランキング・地図・種類ごとの値段
        await pg.goto(BASE); await pg.wait_for_timeout(900); await shot('01_home')
        check(await pg.locator('#rankBox li').count() > 0, 'ホームにお店ランキングが出る')
        check(await pg.locator('#mapBox').is_visible(), 'ホームに地図が出る')
        check(await pg.locator('#mapH').is_visible() and '地図で見る' in ((await pg.locator('#mapH').text_content()) or ''), '地図の見出し「地図で見る」が出る')
        order = await pg.evaluate("() => { const a=[...document.querySelectorAll('#pageCompare > *')].map(e=>e.id); return [a.indexOf('mapH'), a.indexOf('mapCtl'), a.indexOf('mapBox'), a.indexOf('byTypeH')]; }")
        check(order[0] < order[1] < order[2] < order[3], '並び：地図で見る → 袋のボタン → 地図 → 値段の一覧')
        before = (await pg.locator('#mapNow').text_content()) or ''
        check('を売っているお店' in before, '地図の上に「いま出ている袋」の説明がある')
        await pg.click('#types [data-k="pet"]'); await pg.wait_for_timeout(300)
        after = (await pg.locator('#mapNow').text_content()) or ''
        check('ペットボトル' in after and after != before, '袋を切り替えると、地図の上の説明も変わる')
        check(await pg.locator('#types [data-k="pet"][aria-pressed="true"]').count() == 1, '袋の種類を切り替えられる')
        await shot('02_home_pet')

        # 1a) 成田／富里の切り替え（Issue #16）：ワンタップで切り替わり、色が緑に変わり、富里の袋だけが出る
        go_blue = await pg.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--go').trim()")
        await pg.click('#citySw [data-city="tomisato"]'); await pg.wait_for_timeout(400)
        check(((await pg.locator('#cityName').text_content()) or '') == '富里', '切り替え：タイトルが「富里ゴミ袋ナビ」になる')
        go_green = await pg.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--go').trim()")
        check(go_green.lower() == '#1f8a5b' and go_green != go_blue, '切り替え：アクセントの色が青から緑に変わる')
        keys = await pg.evaluate("[...document.querySelectorAll('#types [data-k]')].map(b => b.dataset.k)")
        check(keys == ['tmoyasu', 'tmoyasanai', 'tbin', 'tpet'], '切り替え：富里の4種類の袋だけが出る')
        check(await pg.locator('#types [data-k="tpet"] svg path[stroke-dasharray]').count() == 1, '富里のペットボトル袋は、半透明（点線のふち）の見た目で出る')
        await pg.click('#types [data-k="tmoyasu"]'); await pg.click('#sizes [data-s="dai"]'); await pg.wait_for_timeout(300)
        check('ベイシア富里店' in ((await pg.locator('#result').text_content()) or '') and '163' in ((await pg.locator('#result').text_content()) or ''), '切り替え：富里の袋の値段（ベイシア富里店 163円）が出る')
        rank = (await pg.locator('#rankBox').text_content()) or ''
        check('コーナン' not in rank, '切り替え：ランキングに成田のお店が混ざらない')
        await pg.click('#askBtn'); await pg.wait_for_timeout(300)
        await pg.fill('#askIn', 'もやせるごみの大はどこが安い？'); await pg.click('#askGo'); await pg.wait_for_timeout(400)
        a = (await pg.locator('.askA').last.text_content()) or ''
        check('ベイシア富里店' in a and '163円' in a, '切り替え：富里を見ているとき「袋のことを聞く」は富里の袋で答える')
        await pg.click('[data-sb=close]'); await pg.wait_for_timeout(300)
        await shot('01b_tomisato')
        await pg.reload(); await pg.wait_for_timeout(900)
        check(((await pg.locator('#cityName').text_content()) or '') == '富里' and await pg.locator('#citySw [data-city="tomisato"][aria-pressed="true"]').count() == 1, '切り替え：開き直しても富里のまま')
        await pg.click('#citySw [data-city="narita"]'); await pg.wait_for_timeout(400)
        keys = await pg.evaluate("[...document.querySelectorAll('#types [data-k]')].map(b => b.dataset.k)")
        check(keys[0] == 'kanen' and 'tmoyasu' not in keys, '切り替え：成田に戻すと成田の袋に戻る')
        await pg.click('#types [data-k="kanen"]'); await pg.wait_for_timeout(200)

        # 1a2) 大きな切り替えボタンとスライド（Issue #25）
        bx = await pg.locator('#citySw [data-city="tomisato"]').bounding_box()
        # Issue #28→#30：ヘッダーの中。いちばん左はタイトル「ゴミ袋ナビ」、切り替えはその右に大きめ（押しやすい高さ44px）
        hd = await pg.locator('header.top .wrap').bounding_box()
        h1 = await pg.locator('header.top h1').bounding_box()
        check(bx and bx['height'] >= 44 and bx['width'] >= 60 and bx['y'] + bx['height'] <= hd['y'] + hd['height'] + 1 and h1['x'] < bx['x'] - 60 and h1['x'] + h1['width'] <= bx['x'] - 50, f"切り替え：タイトルの右に大きめのスイッチ（高さ{round(bx['height']) if bx else 0}px・幅{round(bx['width']) if bx else 0}px）")
        city = lambda: pg.evaluate("document.documentElement.dataset.city")
        note = await pg.locator('#topNote').bounding_box()
        y = note['y'] + note['height'] / 2
        await swipe(pg, 320, y, 90, y)
        check(await city() == 'tomisato', 'スライド：空いているところを左へ払うと富里になる')
        await shot('01c_swiped')
        await swipe(pg, 90, y, 320, y)
        check(await city() == 'narita', 'スライド：右へ払うと成田に戻る')
        await swipe(pg, 10, y, 300, y)
        check(await city() == 'narita', 'スライド：画面の左端から始めたスライド（戻るの操作）では変わらない')
        await swipe(pg, 320, y, 250, y + 200)
        check(await city() == 'narita', 'スライド：斜め（縦が大きい）の動きでは変わらない')
        await pg.locator('#map').scroll_into_view_if_needed(); await pg.wait_for_timeout(200)
        mp = await pg.locator('#map').bounding_box()
        if mp:
            my = mp['y'] + min(mp['height'] / 2, 120)
            await swipe(pg, mp['x'] + mp['width'] * 0.7, my, mp['x'] + 20, my)  # 右端の「聞く」ボタンに触れない位置から
            check(await city() == 'narita', 'スライド：地図の上のスライドでは変わらない')
        if await city() != 'narita':
            await pg.click('#citySw [data-city="narita"]'); await pg.wait_for_timeout(300)
        await pg.evaluate("window.scrollTo(0, 0)")

        # 1a3) 隣どうしのページ（2026-12-16）：少し動かすだけで、隣に富里の本物の画面がぴったり並ぶ／30%未満はキャンセル
        await pg.wait_for_timeout(700)
        cdp = await pg.context.new_cdp_session(pg)
        await cdp.send('Emulation.setTouchEmulationEnabled', {'enabled': True, 'maxTouchPoints': 1})
        await pg.evaluate("document.getElementById('byTypeH').scrollIntoView({block: 'center'})"); await pg.wait_for_timeout(250)
        hb = await pg.locator('#byTypeH').bounding_box()
        yy = hb['y'] + hb['height'] / 2  # 地図の下（「えらんだ袋の値段」の見出し）から払う
        await cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': 300, 'y': yy}]})
        for i in range(1, 7):
            await cdp.send('Input.dispatchTouchEvent', {'type': 'touchMove', 'touchPoints': [{'x': 300 - 13 * i, 'y': yy}]})
            await pg.wait_for_timeout(30)
        await pg.wait_for_timeout(150)
        gh = await pg.evaluate("(() => { const g = document.querySelector('.cityGhost[data-city=tomisato]'), m = document.querySelector('#pageCompare'); if (!g || !m) return null; const a = g.getBoundingClientRect(), b = m.getBoundingClientRect(); return { gl: a.left, mr: b.right, mt: m.firstElementChild.getBoundingClientRect().top, gt: g.firstElementChild.firstElementChild.getBoundingClientRect().top, txt: g.textContent.includes('もやせる') } })()")
        check(gh and gh['gl'] < 390 and abs(gh['gt'] - gh['mt']) < 2 and gh['txt'], f"となり：約2cm動かすと、すぐ右に富里の画面（袋のボタンつき）が同じ高さで並ぶ {gh}")
        # Issue #28：すき間なし。富里の画面の余白（16px）を成田の余白に重ねて、指で動かした分だけ富里のカードが見える
        check(gh and abs(gh['gl'] - (gh['mr'] - 16)) <= 2, f"となり：画面どうしがぴったり（すき間なし） {gh}")
        await shot('01d_peek')
        # 払っている途中でページが縦に少し動いても、隣の画面は同じ高さのまま（#31 のレビュー指摘）
        await pg.evaluate("scrollBy(0, 30)"); await pg.wait_for_timeout(100)
        gh2 = await pg.evaluate("(() => { const g = document.querySelector('.cityGhost[data-city=tomisato]'), m = document.querySelector('#pageCompare'); if (!g) return null; const b = m.getBoundingClientRect(), w = g.getBoundingClientRect(); return { mt: m.firstElementChild.getBoundingClientRect().top, gt: g.firstElementChild.firstElementChild.getBoundingClientRect().top, wt: w.top, wb: w.bottom, want: Math.max(0, b.top), wantb: Math.min(innerHeight, b.bottom) } })()")
        check(gh2 and abs(gh2['gt'] - gh2['mt']) < 2 and abs(gh2['wt'] - gh2['want']) < 2 and abs(gh2['wb'] - gh2['wantb']) < 2, f"となり：途中で縦に少しスクロールしても、隣の画面は同じ高さ・見える範囲も同じ {gh2}")
        await cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []})
        await pg.wait_for_timeout(500)
        check(await city() == 'narita' and await pg.locator('.cityGhost').count() == 0, 'となり：少しだけ動かして離すと、成田のまま元に戻る')
        # Issue #30：「えらんだ袋の値段」より下（いちばん安いお店のカード）からでもスライドできる。
        # 下までスクロールしていても、スクロール位置が飛ばない
        await pg.evaluate("document.querySelector('#result').scrollIntoView({block: 'center'})"); await pg.wait_for_timeout(250)
        rb = await pg.locator('#result').bounding_box(); ry = rb['y'] + min(rb['height'] / 2, 30)
        sy0 = await pg.evaluate('scrollY')
        await cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': 300, 'y': ry}]})
        for i in range(1, 11):
            await cdp.send('Input.dispatchTouchEvent', {'type': 'touchMove', 'touchPoints': [{'x': 300 - 22 * i, 'y': ry}]})
            await pg.wait_for_timeout(20)
        sy1 = await pg.evaluate('scrollY')
        await cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []}); await pg.wait_for_timeout(800)
        check(await city() == 'tomisato' and abs(sy1 - sy0) <= 1, f'下のほう：値段のカードの上から左へ払っても富里に切り替わる・スクロール位置は動かない（{round(sy0)}→{round(sy1)}）')
        await pg.click('#citySw [data-city="narita"]'); await pg.wait_for_timeout(800)
        await pg.evaluate("document.getElementById('byTypeH').scrollIntoView({block: 'center'})"); await pg.wait_for_timeout(250)
        # 25%（約98px）をゆっくり → 戻る、35%（約137px）をゆっくり → 富里
        await swipe(pg, 300, yy, 300 - 98, yy, steps=12, ms=700)
        check(await city() == 'narita', 'となり：画面幅の25%をゆっくりでは切り替わらない（30%から）')
        await swipe(pg, 300, yy, 300 - 137, yy, steps=12, ms=700)
        await pg.wait_for_timeout(400)
        check(await city() == 'tomisato' and await pg.locator('.cityGhost').count() == 0, 'となり：画面幅の35%をゆっくり動かすと富里に切り替わり、写しは片づく')
        await pg.click('#citySw [data-city="narita"]'); await pg.wait_for_timeout(250)
        mx = await pg.evaluate("new DOMMatrix(getComputedStyle(document.querySelector('#pageCompare')).transform).m41")
        check(mx < -20, f'となり：ボタンを押すと、左どなりから成田がゆっくり入ってくる（途中 {round(mx)}px）')
        await pg.wait_for_timeout(500)
        check(await city() == 'narita' and await pg.locator('.cityGhost').count() == 0, 'となり：入ってきたあと、成田に戻って写しも片づく')
        await pg.evaluate("window.scrollTo(0, 0)")

        # 1b) 袋のことを聞く（チャットボットの第一歩）：よくある質問は画面のデータで、ほかはサーバーのAIで答える
        await pg.click('#askBtn'); await pg.wait_for_timeout(300)
        check('袋のことを聞く' in ((await pg.locator('#sh').text_content()) or ''), '「袋のことを聞く」の小窓が開く')
        await pg.fill('#askIn', '赤い袋は何用？'); await pg.click('#askGo'); await pg.wait_for_timeout(200)
        check('ビン・カン' in ((await pg.locator('.askA').last.text_content()) or ''), '聞く：赤い袋はビン・カン用と答える')
        await pg.click('#askEx button:has-text("可燃の大はどこが安い？")'); await pg.wait_for_timeout(200)
        a = (await pg.locator('.askA').last.text_content()) or ''
        check('イオンスタイル' in a and '116円' in a, '聞く：可燃の大のいちばん安いお店を答える')
        await pg.click('#askEx button:has-text("大と小どっちがお得？")'); await pg.wait_for_timeout(200)
        check('1リットルあたり' in ((await pg.locator('.askA').last.text_content()) or ''), '聞く：大と小を1リットルあたりで比べる')
        await pg.fill('#askIn', '電池はどうやって捨てる？'); await pg.click('#askGo'); await pg.wait_for_timeout(500)
        check('サーバーのAIの答え' in ((await pg.locator('.askA').last.text_content()) or ''), '聞く：ほかの質問はサーバー（/api/chat）に聞く')
        # Issue #3：サイトの使い方にも答え、その画面へワンタップで移動できる
        await pg.fill('#askIn', 'このボタン邪魔なんだけど動かせる？'); await pg.click('#askGo'); await pg.wait_for_timeout(200)
        a = (await pg.locator('.askA').last.text_content()) or ''
        check('押さえたまま動かす' in a and '半分だけ隠れ' in a, '使い方：丸いボタンの動かし方・隠し方に答える')
        await pg.click('#askEx button:has-text("値段を載せるには？")'); await pg.wait_for_timeout(200)
        a = (await pg.locator('.askA').last.text_content()) or ''
        check('お店の値札・商品を撮る' in a and await pg.locator('.askA').last.locator('[data-jump="give"]').count() == 1, '使い方：「値段を載せるには？」に手順と「値段を載せる画面を開く」ボタンで答える')
        await shot('02b_ask')
        await pg.locator('.askA').last.locator('[data-jump="give"]').click(); await pg.wait_for_timeout(400)
        check(await pg.locator('#pageGive').is_visible() and not await pg.locator('#sheet.on, #sheet[open]').count(), '使い方：移動ボタンで「値段を載せる」画面が開く')
        await pg.click('.tab[data-go="compare"]'); await pg.wait_for_timeout(300)
        await pg.click('#askBtn'); await pg.wait_for_timeout(300)
        await pg.fill('#askIn', '写真がないときはどうするの？'); await pg.click('#askGo'); await pg.wait_for_timeout(200)
        check(await pg.locator('.askA').last.locator('[data-jump="hand"]').count() == 1, '使い方：写真がないときは「文字で入力する」へ案内する')
        await pg.click('[data-sb=close]'); await pg.wait_for_timeout(300)

        # 1c) 袋のことを聞く：端に寄せられる丸いボタン（ドラッグで左右に吸いつく・端の外へ押すと隠れる・タップで出てくる）
        fab = pg.locator('#askBtn')
        check(await fab.is_visible(), '聞くボタン：画面の端に丸いボタンが出ている')
        bb = await fab.bounding_box()
        check(bb['x'] > 390 - 56 - 20, '聞くボタン：最初は右端にいる')
        await pg.mouse.move(bb['x'] + 28, bb['y'] + 28); await pg.mouse.down()
        await pg.mouse.move(60, 300, steps=8); await pg.mouse.up(); await pg.wait_for_timeout(350)
        bb2 = await fab.bounding_box()
        check(bb2['x'] < 30 and abs(bb2['y'] - 272) < 40, '聞くボタン：ドラッグして離すと、左端に吸いつく')
        check(await pg.locator('.sheet.on').count() == 0, '聞くボタン：ドラッグしただけでは小窓は開かない')
        await pg.mouse.move(bb2['x'] + 28, bb2['y'] + 28); await pg.mouse.down()
        await pg.mouse.move(-30, 300, steps=8); await pg.mouse.up(); await pg.wait_for_timeout(350)
        bb3 = await fab.bounding_box()
        check(bb3['x'] < 0 and await fab.evaluate("e => e.classList.contains('tucked')"), '聞くボタン：端の外へ押すと半分隠れる')
        await pg.mouse.click(bb3['x'] + 50, bb3['y'] + 28); await pg.wait_for_timeout(350)
        check((await fab.bounding_box())['x'] >= 0 and await pg.locator('.sheet.on').count() == 0, '聞くボタン：隠れた状態でタップすると出てくる（小窓はまだ開かない）')
        await pg.reload(); await pg.wait_for_timeout(800)
        check((await fab.bounding_box())['x'] < 30, '聞くボタン：場所を覚えている（開き直しても左端）')
        await shot('02c_askfab')
        await pg.evaluate("localStorage.removeItem('gomi-askfab')"); await pg.reload(); await pg.wait_for_timeout(800)

        # 2) 載せる画面
        await pg.click('[data-go=give]'); await pg.wait_for_timeout(400); await shot('03_give')
        check(await pg.locator('#askBtn').is_visible(), '聞くボタン：載せる画面でも出ている')
        check(await pg.locator('[data-way=photo]').is_visible() and await pg.locator('[data-way=receipt]').is_visible(), '撮るボタンが2つある')

        # 3) レシート：アプリ内カメラ → アルバムから選ぶ（カメラ画面のまま）→ 読み取り → お店選び → 確認
        await pg.click('[data-way=receipt]'); await pg.wait_for_timeout(1200)
        check(await pg.locator('#cam').is_visible(), 'アプリ内カメラが開く'); await shot('04_camera')
        async with pg.expect_file_chooser() as fc: await pg.click('#camLib')
        await pg.wait_for_timeout(200)
        check(await pg.locator('#cam').is_visible(), '写真を選ぶ間もカメラ画面のまま')
        await (await fc.value).set_files(RC); await pg.wait_for_timeout(1500)
        t = await answer_until(pg, ['どのお店', 'これで合っていますか'])
        await shot('05_after_read')
        if 'どのお店' in t:
            check(await pg.locator('.newShop').is_visible(), 'お店選び：「リストにないお店」の枠がある')
            await pg.locator('[data-shop]').first.click(); await pg.wait_for_timeout(400)
            t = await answer_until(pg, ['これで合っていますか'])
        check('これで合っていますか' in t, '確認画面まで進む'); await shot('06_confirm')
        # タップしたときだけ直せる
        await pg.click('[data-open="0"]'); await pg.wait_for_timeout(200)
        check(await pg.locator('.citem[data-n="0"] [data-f=price]').is_visible(), '袋の行をタップすると値段を直せる')
        await pg.click('#cDateV'); check(await pg.locator('#cDate').is_visible(), '日付をタップすると直せる')
        # 手で入力 → 戻る → 確認画面のボタンが効く
        await pg.click('#fix'); await pg.wait_for_timeout(300)
        await pg.click('.sbBack'); await pg.wait_for_timeout(300)
        check('これで合っていますか' in ((await pg.locator('#sh').text_content()) or ''), '手で入力から戻ると確認画面')
        # Issue #6：送るのに失敗したら、画面で知らせて送り直せる
        POST_FAIL[0] = True; POSTS.clear()
        await pg.click('#ok'); await pg.wait_for_timeout(900)
        check('ありがとう' in ((await pg.locator('#sh').text_content()) or ''), '戻ったあとも送れる'); await shot('07_thanks')
        check(len(POSTS) >= 1 and all(isinstance(b.get('items'), list) and 1 <= len(b['items']) <= 4 for b in POSTS), '投稿は4件ずつまとめて送る')
        sent = sum(len(b['items']) for b in POSTS)
        bar = pg.locator('#failBar')
        check(await bar.is_visible() and f'{sent}件は保存できませんでした' in ((await bar.text_content()) or ''), '保存できなかったら、件数つきで知らせる')
        check(await pg.locator('#sendWarn').is_visible() and 'まだ届いていません' in ((await pg.locator('#sendWarn').text_content()) or '')
              and 'もう地図に出ています' not in ((await pg.locator('#sh').evaluate("e => e.closest('.sheet').innerText")) or ''), '失敗したときは「もう地図に出ています」と言わず、「まだ届いていません」と出す')
        await shot('07b_failbar')
        POST_FAIL[0] = False; POSTS.clear()
        await bar.locator('button').click(); await pg.wait_for_timeout(700)
        check(sum(len(b['items']) for b in POSTS) == sent and not await bar.is_visible(), '「もう一度送る」で同じ分を送り直せて、お知らせが消える')
        check(not await pg.locator('#sendWarn').is_visible() and 'もう地図に出ています' in ((await pg.locator('#onMapMsg').text_content()) or ''), '送り直して届いたら、いつもの「もう地図に出ています」に戻る')
        check(await pg.locator('#more').is_visible(), '「もう1件載せる」がある')
        await pg.click('#done'); await pg.wait_for_timeout(400)
        # Issue #9：届かなかった投稿は、次に開いたとき自動で送り直す
        await pg.evaluate("() => { const a = JSON.parse(localStorage.getItem('gomi-posts')); const p = a[a.length - 1]; p.unsent = true; delete p.sid; localStorage.setItem('gomi-posts', JSON.stringify(a)); }")
        POSTS.clear(); await pg.reload(); await pg.wait_for_timeout(1200)
        left = await pg.evaluate("() => JSON.parse(localStorage.getItem('gomi-posts')).filter(p => p.unsent).length")
        check(sum(len(b['items']) for b in POSTS) == 1 and left == 0, '届かなかった投稿は、開き直したとき自動で送り直される')

        # 4) 値札：カメラで撮る → 読み取り → 確認 → 新しいお店を入れて送る
        await pg.click('[data-go=give]'); await pg.wait_for_timeout(300)
        await pg.click('[data-way=photo]'); await pg.wait_for_timeout(600)
        if await pg.locator('.panel [data-i="0"]').count(): await pg.locator('.panel [data-i="0"]').click(); await pg.wait_for_timeout(900)  # 位置情報の説明
        await pg.click('#camShot'); await pg.wait_for_timeout(1500)
        t = await answer_until(pg, ['どのお店', 'これで合っていますか', '値段が見つかりません'])
        if 'どのお店' in t:
            await pg.fill('#nsName', 'テスト新店'); await pg.click('#nsOk'); await pg.wait_for_timeout(400)
            t = await answer_until(pg, ['これで合っていますか'])
        await shot('08_tag_confirm')
        check('これで合っていますか' in t or '値段が見つかりません' in t, '値札の流れが確認画面（または撮り直し案内）まで進む')
        if await pg.locator('#cNewShop').count():
            await pg.click('#cNewShop'); await pg.wait_for_timeout(300)
            await pg.fill('#nsName', 'テスト新店2'); await pg.click('#nsOk'); await pg.wait_for_timeout(400)
            check((await pg.locator('#cShop').input_value()) == 'テスト新店2', '確認画面から新しいお店を入れられる')
            await pg.click('#ok'); await pg.wait_for_timeout(700)
            check('ありがとう' in ((await pg.locator('#sh').text_content()) or ''), '新しいお店で送れる')
        await pg.keyboard.press('Escape'); await pg.goto(BASE); await pg.wait_for_timeout(800)

        # 5) 文字で入力
        await pg.click('[data-go=give]'); await pg.wait_for_timeout(300)
        await pg.click('#handOpen'); await pg.wait_for_timeout(300); await shot('09_hand_choice')
        await pg.click('#hTag'); await pg.wait_for_timeout(400)
        check(await pg.locator('.panel input, .panel select').count() > 0, '文字で入力の画面が開く'); await shot('10_manual')
        await pg.goto(BASE); await pg.wait_for_timeout(800)

        # 6) メニュー・自分のページ・登録画面・このアプリについて
        await pg.click('#menuBtn'); await pg.wait_for_timeout(300); await shot('11_menu')
        await pg.click('#mMine'); await pg.wait_for_timeout(500); await shot('12_mypage')
        check('自分のページ' in ((await pg.locator('#sh').text_content()) or ''), '自分のページが開く')
        await pg.click('#myXp'); await pg.wait_for_timeout(300)
        check(await pg.locator('#sh').count() == 1, '経験値の説明が開く')
        await pg.goto(BASE); await pg.wait_for_timeout(800)
        await pg.click('#menuBtn'); await pg.wait_for_timeout(300); await pg.click('#mLogin'); await pg.wait_for_timeout(300)
        check(await pg.locator('#gl').is_visible() and await pg.locator('#em').is_visible(), '登録画面：Googleとメールの両方'); await shot('13_login')
        await pg.goto(BASE); await pg.wait_for_timeout(800)
        await pg.click('#menuBtn'); await pg.wait_for_timeout(300); await pg.click('#mAbout'); await pg.wait_for_timeout(300); await shot('14_about')
        await pg.goto(BASE); await pg.wait_for_timeout(800)
        await pg.click('#fbBtn'); await pg.wait_for_timeout(300); await shot('15_feedback')

        # 6b) 先回りコンシェルジュ（Issue #4）：迷いのサイン → 吹き出し → タップで案内／×で消える／もう出さない
        await pg.goto(BASE); await pg.wait_for_timeout(500)
        await pg.evaluate("sessionStorage.setItem('e2e-hints','1'); localStorage.removeItem('gomi-hint-off')"); await pg.reload(); await pg.wait_for_timeout(900)
        hint = pg.locator('#cHint')
        for _ in range(3):
            await pg.click('#menuBtn'); await pg.wait_for_timeout(200); await pg.click('#mClose'); await pg.wait_for_timeout(250)
        check(not await hint.is_visible(), 'コンシェルジュ：迷っていないとき（メニューを開いて閉じるだけ）は何も出ない')
        for g in ['give', 'compare', 'give', 'compare']:
            await pg.click(f'.tab[data-go="{g}"]'); await pg.wait_for_timeout(150)
        check(await hint.is_visible() and 'もしかして' in ((await hint.text_content()) or ''), 'コンシェルジュ：ページを行ったり来たりすると「もしかして」と声をかける')
        await shot('15b_hint')
        await hint.locator('.cGo').click(); await pg.wait_for_timeout(400)
        check('袋のことを聞く' in ((await pg.locator('#sh').text_content()) or '') and not await hint.is_visible(), 'コンシェルジュ：吹き出しを押すと「使い方を聞く」が開く')
        await pg.click('[data-sb=close]'); await pg.wait_for_timeout(300)
        await pg.click('.tab[data-go="give"]'); await pg.wait_for_timeout(21000)
        check(await hint.is_visible() and '文字で' in ((await hint.text_content()) or ''), 'コンシェルジュ：「値段を載せる」で20秒止まっていると、文字で入力できると教える')
        await hint.locator('.cX').click(); await pg.wait_for_timeout(200)
        check(not await hint.is_visible(), 'コンシェルジュ：×で消える')
        await pg.reload(); await pg.wait_for_timeout(800)
        for g in ['give', 'compare', 'give', 'compare']:
            await pg.click(f'.tab[data-go="{g}"]'); await pg.wait_for_timeout(150)
        await hint.locator('.cOff').click(); await pg.wait_for_timeout(200)
        await pg.reload(); await pg.wait_for_timeout(800)
        for g in ['give', 'compare', 'give', 'compare']:
            await pg.click(f'.tab[data-go="{g}"]'); await pg.wait_for_timeout(150)
        check(not await hint.is_visible(), 'コンシェルジュ：「もう出さない」を押すと、開き直しても出ない')
        await pg.evaluate("sessionStorage.removeItem('e2e-hints')")

        # 7) 管理画面（合言葉の前の画面）とPC幅
        await pg.goto(BASE.replace('index.html', 'admin.html')); await pg.wait_for_timeout(500); await shot('16_admin')
        await pg.set_viewport_size({'width': 1280, 'height': 800}); await pg.goto(BASE); await pg.wait_for_timeout(900); await shot('17_desktop')
        await pg.click('#citySw [data-city="tomisato"]'); await pg.wait_for_timeout(200)
        gd = await pg.evaluate("(() => { const g = document.querySelector('.cityGhost [data-gid=pageCompare]'); return g ? getComputedStyle(g).display : 'none' })()")
        check(gd == 'grid', f'となり（PC）：送り出す写しも2列レイアウトのまま（{gd}）')
        check(await pg.locator('#types [data-k]').count() == 4, 'となり（PC）：送っている途中でも、袋のボタンは本物の4つだけ（写しと重ならない）')
        await pg.wait_for_timeout(500)
        await pg.click('#citySw [data-city="narita"]'); await pg.click('#citySw [data-city="tomisato"]'); await pg.wait_for_timeout(700)
        check(await pg.evaluate("document.documentElement.dataset.city") == 'narita' and await pg.locator('.cityGhost').count() == 0, 'となり（PC）：送っている途中のタップは無視して、ずれずに成田に着く')

        check(not errs, 'ページのエラーなし' + ('' if not errs else '：' + ' / '.join(errs[:3])))
        await b.close()
    print('\n結果：' + ('すべてOK' if not fails else f'{len(fails)}件NG'))
    sys.exit(1 if fails else 0)

asyncio.run(main())
