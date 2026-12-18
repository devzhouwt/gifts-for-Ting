# 修复参考关键帧最后一帧（frame_046，7.60s）的圣诞老人面部残缺：
# 源片第 46 帧挥手时把脸颊/胡须下缘（鼻下白胡子带与眼周）的 alpha 挖没了（大片半透明灰雾），
# 头部在第 43~46 帧完全静止（模板匹配位移 (0,0)），第 44 帧面部完整干净，
# 因此取第 44 帧同位置像素（RGBA）回填第 46 帧面部残缺处。
# 产物：temp/santa-points/game_fix/frame_046_7.60s_cutout.png（供 make_game_clean.py 优先读取，原目录只读）
#       temp/gamecheck/fix_last_face_*.jpg（修复前后对比放大图，验收用）
import glob
import os

import cv2
import numpy as np

SRC = r'E:\zhouwt\Desktop\个人项目\圣诞节快乐\圣诞老人玩游戏\圣诞老人玩游戏_keyframes\抠图输出_20261218_161545'
FIX_DIR = r'E:\zhouwt\Desktop\个人项目\圣诞节快乐\temp\santa-points\game_fix'
PREVIEW_DIR = r'E:\zhouwt\Desktop\个人项目\圣诞节快乐\temp\gamecheck'
REF_IDX = 43          # 第 44 帧（frame_044_6.55s）面部完整干净且与第 46 帧头部逐像素同位
A_DEF = 20            # 参考帧 alpha 比第 46 帧高出此值视为 alpha 残缺
RGB_DEF = 40          # 参考帧 alpha 充足处以颜色差判涂改（眼睛变形/灰渍）
A_SOLID = 100         # 参考帧 alpha 达到此值才认为该像素是实体面部
ROI = (148, 216, 350, 399)  # x0,x1,y0,y1 面部范围
ARM_GUARD_X = 154     # y>=391 的左侧是挥手/垂臂区域（逐帧会动），面部修复从 x>=154 起


def read_png(p):
    return cv2.imdecode(np.fromfile(p, dtype=np.uint8), cv2.IMREAD_UNCHANGED)


def write_png(p, im):
    ok, buf = cv2.imencode('.png', im)
    assert ok
    buf.tofile(p)


def on_bg(im, bgc=(70, 70, 70)):
    al = im[:, :, 3:4].astype(np.float32) / 255
    return (im[:, :, :3].astype(np.float32) * al + np.array(bgc) * (1 - al)).astype(np.uint8)


def main():
    os.makedirs(FIX_DIR, exist_ok=True)
    os.makedirs(PREVIEW_DIR, exist_ok=True)
    frames = sorted(glob.glob(os.path.join(SRC, '*.png')))
    assert len(frames) == 46, len(frames)
    f46 = read_png(frames[45])
    ref = read_png(frames[REF_IDX])
    assert f46.shape == (720, 1280, 4) and ref.shape == f46.shape

    x0, x1, y0, y1 = ROI
    a46 = f46[:, :, 3].astype(np.int32)
    ar = ref[:, :, 3].astype(np.int32)
    mask = np.zeros(a46.shape, bool)
    yy, xx = np.mgrid[y0:y1, x0:x1]
    sub_rgbdiff = np.abs(f46[y0:y1, x0:x1, :3].astype(np.int32)
                         - ref[y0:y1, x0:x1, :3].astype(np.int32)).max(axis=2)
    sub_a_def = (ar[y0:y1, x0:x1] - a46[y0:y1, x0:x1]) > A_DEF
    sub_m = (sub_a_def | ((ar[y0:y1, x0:x1] >= A_SOLID) & (sub_rgbdiff > RGB_DEF)))
    sub_m &= (yy >= y0) & (yy < y1) & (xx >= x0) & (xx < x1)
    sub_m &= ~((yy >= 391) & (xx < ARM_GUARD_X))  # 左下角手臂/手套逐帧会动，不修
    mask[y0:y1, x0:x1] = sub_m
    # 外扩 1px 吃掉残缺边缘的半透明过渡，但同样避开左下手臂区
    grow = cv2.dilate(mask.astype(np.uint8), np.ones((3, 3), np.uint8)).astype(bool)
    grow &= (ar >= 40)
    grow[391:, :ARM_GUARD_X] = False
    mask = (mask | grow) & (np.mgrid[0:720, 0:1280][1] >= x0) & (np.mgrid[0:720, 0:1280][1] < x1) \
        & (np.mgrid[0:720, 0:1280][0] >= y0) & (np.mgrid[0:720, 0:1280][0] < y1)
    mask &= ~((np.mgrid[0:720, 0:1280][0] >= 391) & (np.mgrid[0:720, 0:1280][1] < ARM_GUARD_X))

    out = f46.copy()
    out[mask] = ref[mask]
    base = os.path.basename(frames[45])
    write_png(os.path.join(FIX_DIR, base), out)
    print(f'repaired px: {int(mask.sum())} -> {os.path.join(FIX_DIR, base)}')

    # 验收对比图：左=原第46帧，中=第44帧参考，右=修复后（同样 50 灰底，4.2x）
    sl = (slice(340, 410), slice(135, 260))
    cells = []
    for im, tag in ((f46, 'f46 orig'), (ref, 'f44 ref'), (out, 'f46 fixed')):
        c = on_bg(im)[sl].copy()
        c = cv2.resize(c, None, fx=4.2, fy=4.2, interpolation=cv2.INTER_NEAREST)
        cv2.putText(c, tag, (8, 24), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (0, 255, 255), 2)
        cells.append(c)
    # 掩码叠加示意（洋红）
    ov = on_bg(f46).copy()
    ov[mask] = (ov[mask] * 0.35 + np.array((255, 0, 255)) * 0.65).astype(np.uint8)
    c = cv2.resize(ov[sl], None, fx=4.2, fy=4.2, interpolation=cv2.INTER_NEAREST)
    cv2.putText(c, 'mask', (8, 24), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (0, 255, 255), 2)
    cells.append(c)
    cv2.imencode('.jpg', np.hstack(cells), [cv2.IMWRITE_JPEG_QUALITY, 93])[1].tofile(
        os.path.join(PREVIEW_DIR, 'fix_last_face_cmp.jpg'))


if __name__ == '__main__':
    main()
