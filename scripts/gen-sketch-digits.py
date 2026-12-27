"""Draws the Sketchbook numerals: marker strokes along hand-placed points, saved as a small web font.

Only needed when the numerals change. Needs fonttools, brotli, shapely and numpy (not app dependencies):
  python scripts/gen-sketch-digits.py public/fonts/sketch-digits.woff2
"""
import math, random, sys
import numpy as np
from shapely.geometry import Point, Polygon
from shapely.ops import unary_union
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.feaLib.builder import addOpenTypeFeaturesFromString
# Each numeral: strokes as points on a 460 x 700 box, y up.
G = {
 '0': [[(262,700),(130,655),(52,500),(44,330),(92,130),(215,8),(345,60),(424,235),(420,440),(352,630),(240,706),(178,690)]],
 '1': [[(110,540),(190,610),(262,702),(262,560),(256,350),(258,160),(262,0)]],
 '2': [[(62,540),(110,650),(225,702),(350,650),(388,520),(330,370),(200,200),(52,22),(180,34),(300,24),(428,36)]],
 '3': [[(70,612),(170,690),(300,686),(376,580),(320,440),(180,384),(320,360),(414,240),(370,80),(230,2),(110,24),(44,110)]],
 '4': [[(300,696),(210,520),(110,350),(36,222),(180,230),(320,224),(440,236)],[(330,440),(326,280),(332,130),(326,-4)]],
 '5': [[(404,686),(270,694),(120,684),(106,560),(86,400),(200,440),(330,410),(414,280),(388,110),(260,6),(130,16),(44,96)]],
 '6': [[(366,672),(250,640),(130,500),(60,310),(62,150),(150,24),(290,10),(400,110),(404,260),(310,372),(180,356),(78,240)]],
 '7': [[(48,676),(170,684),(300,680),(420,690),(350,530),(260,330),(200,160),(166,0)]],
 '8': [[(366,575),(320,670),(225,702),(125,665),(92,560),(150,445),(285,350),(396,225),(365,75),(235,2),(100,50),(56,180),(130,305),(275,405),(356,500),(366,575)]],
 '9': [[(388,560),(330,670),(215,702),(100,635),(60,500),(118,372),(236,345),(345,430),(388,560),(382,400),(338,190),(250,0)]],
}
def smooth(p, n=26):
    p=[np.array(q,float) for q in p]; p=[2*p[0]-p[1]]+p+[2*p[-1]-p[-2]]; out=[]
    for i in range(1,len(p)-2):
        a,b,c,d=p[i-1:i+3]
        for k in range(n):
            t=k/n; out.append(.5*((2*b)+(c-a)*t+(2*a-5*b+4*c-d)*t*t+(3*b-a-3*c+d)*t**3))
    return out+[p[-2]]
def ink(strokes, seed, w=98):
    rnd=random.Random(seed); parts=[]
    for s in strokes:
        s=[(x+rnd.uniform(-5,5),y+rnd.uniform(-4,4)) for x,y in s]; pts=smooth(s)
        ph=rnd.uniform(0,6.28); L=len(pts); prev=None
        for i,q in enumerate(pts):
            u=i/(L-1); press=1+.10*math.sin(ph+u*7)+.05*math.sin(ph*2+u*19)
            press*=.80+.20*min(1,u*7); press*=.72+.28*min(1,(1-u)*6)
            if i>0 and i<L-1:
                d=pts[i+1]-pts[i-1]; ang=abs(math.atan2(d[1],d[0])); press*=.92+.13*abs(math.sin(ang))
            c=Point(*q).buffer(w*press/2,8)
            if prev is not None: parts.append(unary_union([prev,c]).convex_hull)
            prev=c
    g=unary_union(parts).buffer(3).buffer(-3).simplify(.9); return g
def even(ring, step=20):
    """Points at equal distance along an outline, averaged with their neighbours, so the curve through them has no corners."""
    n=max(12,round(ring.length/step)); p=np.array([ring.interpolate(i/n,normalized=True).coords[0] for i in range(n)])
    for _ in range(2): p=(np.roll(p,1,0)+2*p+np.roll(p,-1,0))/4
    return p
def glyph(g, dx):
    pen=TTGlyphPen(None)
    for poly in (g.geoms if hasattr(g,'geoms') else [g]):
        for k,ring in enumerate([poly.exterior,*poly.interiors]):
            c=even(ring)
            if (not ring.is_ccw)!=(k==0): c=c[::-1]
            # Every point is a control point: TrueType puts a smooth joint halfway between each pair.
            pen.qCurveTo(*[(round(x+dx),round(y)) for x,y in c],None); pen.closePath()
    return pen.glyph()
names={str(i):n for i,n in enumerate('zero one two three four five six seven eight nine'.split())}
gl={'.notdef':TTGlyphPen(None).glyph()}; adv={'.notdef':(560,0)}
for d,n in names.items():
    for alt in (0,1):
        nm=n+('.alt' if alt else ''); g=ink(G[d],int(d)*10+alt*37+3); x0,_,x1,_=g.bounds
        gl[nm]=glyph(g,(560-(x1-x0))/2-x0); adv[nm]=(560,0)
def dot(cx,cy,seed):
    r=random.Random(seed); return Polygon([(cx+math.cos(a)*(60+r.uniform(-6,6)),cy+math.sin(a)*(57+r.uniform(-6,6))) for a in np.linspace(0,6.283,15)[:-1]]).buffer(-34).buffer(34)
gl['colon']=glyph(unary_union([dot(140,170,5),dot(146,470,9)]),0); adv['colon']=(286,0)
fb=FontBuilder(1000,isTTF=True); order=list(gl); fb.setupGlyphOrder(order)
fb.setupCharacterMap({**{ord(d):n for d,n in names.items()},ord(':'):'colon'})
fb.setupGlyf(gl); fb.setupHorizontalMetrics({n:(adv[n][0],fb.font['glyf'][n].xMin if fb.font['glyf'][n].numberOfContours else 0) for n in order})
fb.setupHorizontalHeader(ascent=1011,descent=-353); fb.setupNameTable({'familyName':'KiteString Sketch Digits','styleName':'Regular'})
fb.setupOS2(sTypoAscender=1011,sTypoDescender=-353,usWinAscent=1011,usWinDescent=353,usWeightClass=700); fb.setupPost()
# The second of two equal numerals is drawn again, so 00 never looks stamped.
addOpenTypeFeaturesFromString(fb.font,"feature calt {\n"+"\n".join(f"sub {n} {n}' by {n}.alt;" for n in names.values())+"\n} calt;")
fb.font.flavor='woff2'; fb.save(sys.argv[1])
