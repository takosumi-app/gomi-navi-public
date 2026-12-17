# ホーム画面アイコンを作る：python3 tools/make_icon.py 成 public
# 町ごとに1文字（成田＝成、富里＝富 など）を袋の真ん中に入れ、右下に¥のコインを付ける
import sys
from PIL import Image, ImageDraw, ImageFont
ch=sys.argv[1] if len(sys.argv)>1 else '成'; out=sys.argv[2] if len(sys.argv)>2 else 'public'
S=1024; G=(29,95,214); BAG=(135,206,245); INK=(14,40,60); COIN=(255,200,61)
im=Image.new('RGB',(S,S),G); d=ImageDraw.Draw(im)
def rr(b,r,f,w=0,o=None): d.rounded_rectangle(b,r,fill=f,outline=o,width=w)
# 取っ手
for x in (300,600):
    rr((x,190,x+124,330),40,None,44,BAG)
# 袋
rr((220,300,804,850),70,BAG)
font=ImageFont.truetype('/usr/share/fonts/opentype/noto/NotoSansCJK-Black.ttc',370,index=0)
bb=d.textbbox((0,0),ch,font=font); w=bb[2]-bb[0]; h=bb[3]-bb[1]
d.text((485-w/2-bb[0],560-h/2-bb[1]),ch,font=font,fill=INK)
# ¥コイン
cx,cy,r=805,815,128
d.ellipse((cx-r-14,cy-r-14,cx+r+14,cy+r+14),fill=G)
d.ellipse((cx-r,cy-r,cx+r,cy+r),fill=COIN)
f2=ImageFont.truetype('/usr/share/fonts/opentype/noto/NotoSansCJK-Black.ttc',175,index=0)
bb=d.textbbox((0,0),'¥',font=f2); w=bb[2]-bb[0]; h=bb[3]-bb[1]
d.text((cx-w/2-bb[0],cy-h/2-bb[1]),'¥',font=f2,fill=INK)
for n,z in (('icon-512.png',512),('icon-192.png',192),('apple-touch-icon.png',180),('favicon.png',64)):
    im.resize((z,z),Image.LANCZOS).save(f'{out}/{n}')
print('ok',ch)
