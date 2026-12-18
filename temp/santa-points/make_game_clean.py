# 参考关键帧（圣诞老人玩游戏）去礼物口袋预处理：
# 雪橇是静止的，礼物袋+红蝴蝶结是固定在雪橇后的一点阵图层（所有帧位置相同），
# 会被前景区（圣诞老人、金色卷边、栗色靠背、雪橇红身、帽尖白绒球）遮挡。
#   1) 用第 46 帧（圣诞老人已走远，袋子+蝴蝶结完整可见）为主，联合 1~4 帧（圣诞老人
#      坐在橇里、袋子主体完整）拼出无遮挡的颜色板 plate 与静态袋体+蝴蝶结模版 S
#      （填洞补上第 46 帧被帽尖绒球/靠背遮住的袋角，再外扩 2px 包住描边抗锯齿边）
#   2) 逐帧：S 内与 plate 颜色接近的像素即袋子/蝴蝶结本体 → alpha 置 0（被遮挡处颜色差大，保留；
#      金色卷边强金色保护；丢弃孤立小块避免误伤圣诞老人五官等近色点）；
#      再做 2 轮贴边生长，吃掉蝴蝶结暗描边/混合边（diff<=34 且紧贴已删区域）
# 产物：temp/santa-points/game_clean/frame_*.png（去袋后的 1280x720 RGBA 帧，供 gen_game_points.py 采样）
#       temp/preview_game/clean_*.jpg（去袋前后对比放大图，验收用）
import glob
import os

import cv2
import numpy as np

SRC = r'E:\zhouwt\Desktop\个人项目\圣诞节快乐\圣诞老人玩游戏\圣诞老人玩游戏_keyframes\抠图输出_20261218_161545'
CLEAN_DIR = r'E:\zhouwt\Desktop\个人项目\圣诞节快乐\temp\santa-points\game_clean'
PREVIEW_DIR = r'E:\zhouwt\Desktop\个人项目\圣诞节快乐\temp\preview_game'
T_STRICT = 14    # 与颜色板比较，视为袋子像素的通道最大差
T_GROW = 34      # 贴边生长（蝴蝶结描边/抗锯齿混色）阈值
MIN_AREA = 40    # 初始掩码中丢弃小于此面积的孤立小块（避免误伤圣诞老人五官等近色小点）
GROUND_SHADOW_Y = 555  # 地面投影只出现在画面下部此 y 以下；金卷边/红袍/深棕靴/鹿身均非中性灰，不受影响


def read_png(p):
    return cv2.imdecode(np.fromfile(p, dtype=np.uint8), cv2.IMREAD_UNCHANGED)


def write_png(p, im):
    ok, buf = cv2.imencode('.png', im)
    assert ok
    buf.tofile(p)


def sack_colors(im):
    a = im[:, :, 3].astype(np.int32)
    b = im[:, :, 0].astype(np.int32)
    g = im[:, :, 1].astype(np.int32)
    r = im[:, :, 2].astype(np.int32)
    brown = (
        (a > 30) & (r >= 110) & (r <= 210) & (g >= 65) & (g <= 145) & (b >= 30) & (b <= 110)
        & ((r - g) >= 25) & ((r - g) <= 95) & ((g - b) >= 8) & ((g - b) <= 60)
    )
    bow = (
        (a > 30) & (r >= 138) & (r <= 212) & (g >= 42) & (g <= 105) & (b <= 66)
        & ((r - g) >= 62) & ((g - b) <= 45)
    )
    return brown | bow


def build_plate(frames):
    """返回 (S, plate_rgb)：S=静态袋子+蝴蝶结模版（含 2px 描边缓冲），plate_rgb=末帧(45)颜色板。"""
    imgs = [read_png(f) for f in frames]
    plate = imgs[-1]
    roi = np.zeros(plate.shape[:2], bool)
    roi[338:485, 295:445] = True
    yy, xx = np.mgrid[0:plate.shape[0], 0:plate.shape[1]]
    # 靠背亮边竖条区域（x>=428 且 y>=426，靠背在袋子前面）不算袋子
    back_guard = (xx >= 428) & (yy >= 426)
    sack = sack_colors(plate) & roi & ~back_guard
    nlab, labs, stats, _ = cv2.connectedComponentsWithStats(sack.astype(np.uint8), 8)
    cid = labs[400, 350]
    assert cid > 0
    comp = labs == cid
    # 只取袋子+蝴蝶结本身的连通域（轮廓填充会伸进靠背/金色卷边等前景区域并误删它们），
    # 外缘再扩 2px 作描边缓冲；模版外的手绘轮廓抖动由后续贴边生长/残余清理用颜色差处理
    S = cv2.dilate(comp.astype(np.uint8), np.ones((5, 5), np.uint8)).astype(bool)
    S &= ~back_guard
    # 袋子精灵逐帧有 ±几px 手绘抖动，超出静态模版的部分会残留描边/抗锯齿光晕；
    # Zwide 圈定清理范围，仅供 sweep_ghost 使用
    zw = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (17, 17))
    Zwide = cv2.dilate(comp.astype(np.uint8), zw).astype(bool) & ~back_guard
    plate_rgb = plate[:, :, :3].astype(np.int32).copy()
    plate_a = plate[:, :, 3].astype(np.int32)
    return S, plate_rgb, plate_a, Zwide


def backrest_mask(plate):
    """从第 46 帧提取静态栗色靠背掩码（b 与 g 接近，区别于偏橙的蝴蝶结暗红与袋体暗影）。"""
    a = plate[:, :, 3].astype(np.int32)
    b = plate[:, :, 0].astype(np.int32)
    g = plate[:, :, 1].astype(np.int32)
    r = plate[:, :, 2].astype(np.int32)
    yy, xx = np.mgrid[0:plate.shape[0], 0:plate.shape[1]]
    br = (
        (a > 60) & (xx >= 405) & (yy >= 420) & (r >= 108) & (r <= 178) & (g >= 40) & (g <= 78)
        & (b >= 42) & (b <= 72) & ((r - g) >= 55)
    )
    nlab, labs, stats, _ = cv2.connectedComponentsWithStats(br.astype(np.uint8), 8)
    cid = labs[460, 450]
    assert cid > 0
    # 腐蚀 1px：边界混色像素（袋棕+靠背栗色的抗锯齿过渡）不保护，随袋子一起清掉
    return cv2.erode((labs == cid).astype(np.uint8), np.ones((3, 3), np.uint8)).astype(bool)


def sack_mask(im, plate_rgb, plate_a, S, protect_static):
    r = im[:, :, 2].astype(np.int32)
    g = im[:, :, 1].astype(np.int32)
    b = im[:, :, 0].astype(np.int32)
    a = im[:, :, 3].astype(np.int32)
    diff = np.abs(im[:, :, :3].astype(np.int32) - plate_rgb).max(axis=2)
    # 第 46 帧该处是透明背景（RGB 是垃圾值）时不做相似判断，避免误删前景
    diff = np.where(plate_a > 8, diff, 999)
    gold = (r >= 190) & (g >= 128) & ((g - b) >= 35) & (a > 60)
    protect = gold | protect_static
    m = S & (a > 10) & (diff <= T_STRICT) & ~protect
    # 去孤立小块
    nlab, labs, stats, _ = cv2.connectedComponentsWithStats(m.astype(np.uint8), 8)
    for k in range(1, nlab):
        if stats[k, cv2.CC_STAT_AREA] < MIN_AREA:
            m[labs == k] = False
    # 贴边生长：吃掉蝴蝶结描边与混合边
    for _ in range(2):
        near = cv2.dilate(m.astype(np.uint8), np.ones((3, 3), np.uint8)).astype(bool)
        grow = S & ~m & near & (a > 6) & (diff <= T_GROW) & ~protect
        m |= grow
    # 残余轮廓清理：逐帧手绘的袋子轮廓线有 ±几 px 抖动，静态模版盖不住外缘，
    # 把紧贴已删区域的暖色袋缘/蝴蝶结描边一并清掉（金色卷边/靠背/白绒/皮肤保护）
    for _ in range(2):
        near = cv2.dilate(m.astype(np.uint8), np.ones((7, 7), np.uint8)).astype(bool)
        white = np.minimum(np.minimum(r, g), b) >= 175
        skin = (r >= 205) & (g >= 135) & (b >= 95)
        warm = (r >= 95) & ((r - b) >= 28) & (g <= r) & ~protect & ~white & ~skin
        add = near & ~m & (a > 8) & warm & (diff <= 140)
        m |= add
    return m


def sweep_ghost(clean, Zwide, protect_static):
    """清掉袋子区域内不依附于实体前景的孤立像素（逐帧抖动的袋缘轮廓/粉白光晕）。
    实体 = alpha>=200 且 3x3 腐蚀后仍存在的连通域（真实前景如圣诞老人/雪橇/卷边/靠背），
    实体及其 2px 抗锯齿裙边、金色卷边、静态靠背均不动。"""
    a = clean[:, :, 3].astype(np.int32)
    r = clean[:, :, 2].astype(np.int32)
    g = clean[:, :, 1].astype(np.int32)
    b = clean[:, :, 0].astype(np.int32)
    op = (a >= 200).astype(np.uint8)
    nlab, labs, stats, _ = cv2.connectedComponentsWithStats(op, 8)
    k3 = np.ones((3, 3), np.uint8)
    solid = np.zeros(a.shape, bool)
    for k in range(1, nlab):
        x, y, w, h, area = stats[k]
        if area < 6:
            continue
        sub = (labs[y:y + h, x:x + w] == k).astype(np.uint8)
        if cv2.erode(sub, k3).any():
            solid[y:y + h, x:x + w] |= sub.astype(bool)
    protect_near = cv2.dilate(solid.astype(np.uint8), np.ones((5, 5), np.uint8)).astype(bool)
    gold = (r >= 190) & (g >= 128) & ((g - b) >= 35) & (a > 60)
    protect = protect_near | gold | protect_static
    ghost = Zwide & (a > 8) & ~protect
    clean[ghost] = 0
    return clean, int(ghost.sum())


def remove_ground_shadow(im):
    """去除源抠图自带的地面投影（靴底/雪橇下的灰影椭圆，部分关键帧还是实心灰块）：
    地面带内中性灰且中等亮度（约 110~214）、任意透明度的像素全部置透。
    前景实体（金卷边/红袍/白绒/深棕靴/驯鹿/绳）要么高饱和要么过暗/过亮，均不命中。"""
    b = im[:, :, 0].astype(np.int32)
    g = im[:, :, 1].astype(np.int32)
    r = im[:, :, 2].astype(np.int32)
    a = im[:, :, 3].astype(np.int32)
    yy = np.arange(im.shape[0])[:, None]
    mx = np.maximum(np.maximum(r, g), b)
    mn = np.minimum(np.minimum(r, g), b)
    br = (r + g + b) / 3.0
    m = (a > 0) & (yy >= GROUND_SHADOW_Y) & ((mx - mn) <= 24) & (br >= 90) & (br <= 240) \
        & ((br <= 214) | (a < 60))
    im[m] = 0
    return im, int(m.sum())


def main():
    os.makedirs(CLEAN_DIR, exist_ok=True)
    os.makedirs(PREVIEW_DIR, exist_ok=True)
    frames = sorted(glob.glob(os.path.join(SRC, '*.png')))
    assert len(frames) == 45, len(frames)
    S, plate_rgb, plate_a, Zwide = build_plate(frames)
    protect_static = backrest_mask(read_png(frames[-1]))
    print(f'plate S: {int(S.sum())} px, backrest protect: {int(protect_static.sum())} px')

    def on_bg(x):
        al = x[:, :, 3:4].astype(np.float32) / 255
        return (x[:, :, :3].astype(np.float32) * al + np.array((235, 235, 235)) * (1 - al)).astype(np.uint8)

    x0, x1, y0, y1 = 280, 460, 335, 482
    pairs = []
    for i, f in enumerate(frames):
        im = read_png(f)
        assert im.shape[:2] == (720, 1280), f
        mask = sack_mask(im, plate_rgb, plate_a, S, protect_static)
        clean = im.copy()
        clean[mask] = 0
        clean, ng = sweep_ghost(clean, Zwide, protect_static)
        clean, ns = remove_ground_shadow(clean)
        write_png(os.path.join(CLEAN_DIR, os.path.basename(f)), clean)
        o = on_bg(im)
        c = on_bg(clean)
        ov = o.copy()
        ov[mask] = (ov[mask] * 0.35 + np.array((255, 0, 255)) * 0.65).astype(np.uint8)
        a = ov[y0:y1, x0:x1]
        b = c[y0:y1, x0:x1]
        pair = np.hstack([a, b])
        pair = cv2.resize(pair, None, fx=1.8, fy=1.8, interpolation=cv2.INTER_NEAREST)
        cv2.putText(pair, str(i + 1), (6, 24), cv2.FONT_HERSHEY_SIMPLEX, 0.8, (0, 0, 255), 2)
        pairs.append(pair)
        print(f'{i + 1:2d} mask={int(mask.sum())} ghost={ng} shadow={ns}')
    per = 8
    for s in range(0, len(pairs), per):
        chunk = pairs[s:s + per]
        rows = []
        for r in range(0, len(chunk), 2):
            row = chunk[r:r + 2]
            if len(row) == 1:
                row.append(np.full_like(row[0], 255))
            rows.append(np.hstack(row))
        cv2.imencode('.jpg', np.vstack(rows), [cv2.IMWRITE_JPEG_QUALITY, 92])[1].tofile(
            os.path.join(PREVIEW_DIR, f'clean_{s // per + 1}.jpg'))


if __name__ == '__main__':
    main()
