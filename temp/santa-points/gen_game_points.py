# 圣诞老人玩游戏 45 帧去袋去地面投影抠图 → 粒子点集二进制（src/assets/santa-game-points.bin）。
# 源关键帧 45 帧（0.00s~7.10s；源片第 46 帧 7.60s 面部残缺已移除）。
# 算法与 gen_points.py 一致：2×2 平坦块大点 + 细节区逐像素小点，
# 预乘 alpha 源色（加性叠加还原源图观感），RGB+alpha 双通道 Canny 结构勾线改黑。
# 布局（little-endian）：
#   header: 'SNTA' | u32 version=1 | u32 frameCount
#   每帧:   u32 pointCount + pointCount × [u16 x8][u16 y8][u8 r][u8 g][u8 b][u8 cls]
#   x8/y8 = 画布坐标（px，含 0.5 亚像素）×8；cls 0=平坦大点 1=细节小点
import glob
import os
import struct

import cv2
import numpy as np

SRC = r'E:\zhouwt\Desktop\个人项目\圣诞节快乐\temp\santa-points\game_clean'
OUT = r'E:\zhouwt\Desktop\个人项目\圣诞节快乐\src\assets\santa-game-points.bin'
ALPHA_MIN = 24   # 低于此 alpha 的像素不采样（不可见碎边）
FLAT_SPREAD = 20  # 区块内预乘色最大通道偏差 ≤ 此值才算平坦
CONTOUR = True    # 结构勾线开关
CANNY_RGB = (50, 140)     # 颜色边界 Canny 阈值
CANNY_A = (40, 120)       # alpha 轮廓 Canny 阈值
# 调色：游戏段源片整体比返场降落段亮、偏粉、红袍饱和度低；按同色物体（红袍/白绒/金边/棕靴/驯鹿）
# 的中位色做回到返场段色板的逐通道锚点（0/255 固定），分段线性映射后观感与降落段一致
GRADE_ANCHORS = {
    'r': ([0, 88, 149, 186, 205, 236, 255], [0, 81, 146, 177, 206, 241, 255]),
    'g': ([0, 61, 72, 104, 154, 232, 255], [0, 53, 57, 98, 153, 239, 255]),
    'b': ([0, 48, 70, 93, 231, 255], [0, 43, 65, 89, 239, 255]),
}


def build_lut(xs, ys):
    return np.round(np.interp(np.arange(256), xs, ys)).astype(np.int32)


LUT_R = build_lut(*GRADE_ANCHORS['r'])
LUT_G = build_lut(*GRADE_ANCHORS['g'])
LUT_B = build_lut(*GRADE_ANCHORS['b'])

frames = sorted(glob.glob(os.path.join(SRC, '*.png')))
assert len(frames) == 45, f'expect 45 frames, got {len(frames)}'

out = bytearray()
out += b'SNTA' + struct.pack('<II', 1, len(frames))
total = 0
for f in frames:
    im = cv2.imdecode(np.fromfile(f, dtype=np.uint8), cv2.IMREAD_UNCHANGED)
    h, w = im.shape[:2]
    assert (w, h) == (1280, 720), f
    b_ = LUT_B[im[:, :, 0]]
    g_ = LUT_G[im[:, :, 1]]
    r_ = LUT_R[im[:, :, 2]]
    a_ = im[:, :, 3].astype(np.int32)
    pr = r_ * a_ // 255
    pg = g_ * a_ // 255
    pb = b_ * a_ // 255

    # 2×2 区块视图
    def blk(v):
        return v.reshape(h // 2, 2, w // 2, 2)

    A = blk(a_)
    amax = A.max(axis=(1, 3))
    amin = A.min(axis=(1, 3))
    PR, PG, PB = blk(pr), blk(pg), blk(pb)
    PRm = PR.sum(axis=(1, 3)) // 4
    PGm = PG.sum(axis=(1, 3)) // 4
    PBm = PB.sum(axis=(1, 3)) // 4
    spread = np.maximum(np.maximum(np.abs(PR - PRm[:, None, :, None]).max(axis=(1, 3)),
                                   np.abs(PG - PGm[:, None, :, None]).max(axis=(1, 3))),
                        np.abs(PB - PBm[:, None, :, None]).max(axis=(1, 3)))
    flat = (amin >= 240) & (spread <= FLAT_SPREAD) & (amax >= ALPHA_MIN)
    live = amax >= ALPHA_MIN

    contour = None
    if CONTOUR:
        safe_a = np.maximum(a_, 1)
        sr = (r_ * 255 // safe_a).astype(np.uint8)
        sg = (g_ * 255 // safe_a).astype(np.uint8)
        sb = (b_ * 255 // safe_a).astype(np.uint8)
        rgb = np.stack([sr, sg, sb], axis=2)
        rgb[a_ <= ALPHA_MIN] = 0  # 透明区 RGB 可能是垃圾值，置 0 防假边
        rgb_blur = cv2.GaussianBlur(rgb, (3, 3), 0)
        e_rgb = cv2.Canny(rgb_blur, *CANNY_RGB)
        e_a = cv2.Canny(a_.astype(np.uint8), *CANNY_A)
        ridge = ((e_rgb > 0) | (e_a > 0)) & (a_ > ALPHA_MIN)
        # 这组帧人物小（面部仅 ~40px），3×3 膨胀成 2px 粗黑线会把眼睛/脸颊吃成洞；
        # 只保留 1px 脊线（加色叠加下黑线=缺像素，1px 足够勾边又不毁五官）
        contour = ridge
        cblk = blk(contour.astype(np.int32)).max(axis=(1, 3)) > 0
        flat = flat & ~cblk

    pts = []
    # 平坦区块：1 个大点（cls 0），块中心
    fy, fx = np.nonzero(flat)
    cx = (fx * 2 + 1) * 8
    cy = (fy * 2 + 1) * 8
    for x, y, rr, gg, bb in zip(cx, cy, PRm[fy, fx], PGm[fy, fx], PBm[fy, fx]):
        pts.append(struct.pack('<HHBBBB', x, y, rr, gg, bb, 0))
    # 非平坦区块：逐像素小点（cls 1），亚像素中心；勾线像素改色
    fine = live & ~flat
    fy, fx = np.nonzero(fine)
    nc = 0
    for by, bx in zip(fy, fx):
        for dy in range(2):
            for dx in range(2):
                ay, ax = by * 2 + dy, bx * 2 + dx
                av = a_[ay, ax]
                if av < ALPHA_MIN:
                    continue
                rr, gg, bb = int(pr[ay, ax]), int(pg[ay, ax]), int(pb[ay, ax])
                if contour is not None and contour[ay, ax]:
                    rr, gg, bb = 0, 0, 0
                    nc += 1
                pts.append(struct.pack('<HHBBBB', int((ax + 0.5) * 8), int((ay + 0.5) * 8),
                                       rr, gg, bb, 1))
    n = len(pts)
    total += n
    out += struct.pack('<I', n)
    for p in pts:
        out += p
    print(f'{os.path.basename(f)}: {n} pts, contour {nc}')

os.makedirs(os.path.dirname(OUT), exist_ok=True)
with open(OUT, 'wb') as fp:
    fp.write(out)
print(f'total {total} pts, {len(out)/1e6:.1f} MB -> {OUT}')
