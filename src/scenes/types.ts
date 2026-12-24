import type * as THREE from 'three';
import type { Quality } from '../core/quality';

export interface InputState {
  /** 归一化指针位置 -1..1，用于视差 */
  px: number;
  py: number;
  /** 是否正在拖拽 */
  down: boolean;
  /** 本帧拖拽增量，CSS 像素 */
  dx: number;
  dy: number;
}

export interface FrameCtx {
  time: number;
  dt: number;
  /** slot 内部分辨率，场景据此设置相机 aspect 与点精灵缩放 */
  width: number;
  height: number;
  /** 是否为当前接收交互的 slot */
  active: boolean;
  input: InputState;
}

export interface SceneInstance {
  scene: THREE.Scene;
  camera: THREE.Camera;
  update(ctx: FrameCtx): void;
  dispose(): void;
}

export interface SceneMeta {
  id: string;
  title: string;
  subtitle: string;
  /** 卡片强调色 */
  accent: string;
  /** 详情页的操作提示 */
  hint: string;
  /** 触屏设备的操作提示（缺省回落到 hint） */
  hintTouch?: string;
  /** 全屏出场仪式时长（秒），期间先只放画面，不显示界面文字 */
  intro?: number;
  /** 进入详情页前先弹窗询问是否开启操作引导（选择之后才进入场景） */
  guidePrompt?: boolean;
}

/**
 * 一个图案 = 一个实现该接口的模块 + 注册表里一行。
 * 缩略图与全屏共用同一份场景代码，只靠 Quality 参数区分档位。
 */
export interface ParticleScene {
  meta: SceneMeta;
  create(q: Quality): SceneInstance;
}
