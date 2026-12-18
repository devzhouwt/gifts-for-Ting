# 圣诞老人玩游戏 46 帧去袋抠图 → 粒子点集二进制（src/assets/santa-game-points.bin）。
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
SOFT_MIX = 0.5            # 外扩像素保留的源色比例（黑色过渡裙边）

frames = sorted(glob.glob(os.path.join(SRC, '*.png')))
assert len(frames) == 46, f'expect 46 frames, got {len(frames)}'

out = bytearray()
out += b'SNTA' + struct.pack('<II', 1, len(frames))
total = 0
for f in frames:
    im = cv2.imdecode(np.fromfile(f, dtype=np.uint8), cv2.IMREAD_UNCHANGED)
    h, w = im.shape[:2]
    assert (w, h) == (1280, 720), f
    b_ = im[:, :, 0].astype(np.int32)
    g_ = im[:, :, 1].astype(np.int32)
    r_ = im[:, :, 2].astype(np.int32)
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
        contour = cv2.dilate(ridge.astype(np.uint8), np.ones((3, 3), np.uint8)).astype(bool) \
            & (a_ > ALPHA_MIN)
        soft = contour & ~ridge
        line_r = np.where(soft, (pr * SOFT_MIX).astype(np.int32), 0)
        line_g = np.where(soft, (pg * SOFT_MIX).astype(np.int32), 0)
        line_b = np.where(soft, (pb * SOFT_MIX).astype(np.int32), 0)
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
                    rr, gg, bb = int(line_r[ay, ax]), int(line_g[ay, ax]), int(line_b[ay, ax])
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
