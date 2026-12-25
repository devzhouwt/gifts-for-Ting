/**
 * 圣诞树 13 的入场预下载资源清单：
 * 出场点云（santa-points.bin）标记为 arrival，是「首次入场只强制等它」的核心资源；
 * 其余资源按剧情时间线排序（施法 → 抛礼物 → 返场 → 退场 → 驯鹿转身 → 起飞 → 音乐/图片），
 * 入场后由 SceneAssetPreloader 在后台静默下载完，并在下次入场前要求全部就绪。
 */
import { SceneAssetPreloader, type SceneAssetDef } from '../core/sceneAssets';
import MANIFEST from './assetManifest.generated';
import santaPointsUrl from '../assets/santa-points.bin?url';
import santaThrowPointsUrl from '../assets/santa-throw-points.bin?url';
import santaCastPointsUrl from '../assets/santa-cast-points.bin?url';
import santaRetreatPointsUrl from '../assets/santa-retreat-points-tree8.bin?url';
import santaTurnPointsUrl from '../assets/santa-reindeer-turn-points.bin?url';
import santaTakeoffPointsUrl from '../assets/santa-takeoff-points.bin?url';
import santaGamePointsUrl from '../assets/santa-game-points.bin?url';
import bgmUrl from '../assets/audio/we-wish-you-a-merry-christmas.mp3?url';
import artZhouUrl from '../assets/art-words/zhou.webp?url';
import artTingUrl from '../assets/art-words/ting.webp?url';
import artYiUrl from '../assets/art-words/yi.webp?url';
import artWenUrl from '../assets/art-words/wen.webp?url';
import artTaoUrl from '../assets/art-words/tao.webp?url';
import artYanUrl from '../assets/art-words/yan.webp?url';
import badgeShengUrl from '../assets/badges/sheng.webp?url';
import badgeDanUrl from '../assets/badges/dan.webp?url';
import badgeKuaiUrl from '../assets/badges/kuai.webp?url';
import badgeLeUrl from '../assets/badges/le.webp?url';
import pendantYanYiTingUrl from '../assets/rewards/pendant-yan-yi-ting.webp?url';
import pendantZhouWenTaoUrl from '../assets/rewards/pendant-zhou-wen-tao.webp?url';
import recordChristmasUrl from '../assets/rewards/christmas-record.webp?url';

function asset(key: string, url: string, arrival = false): SceneAssetDef {
  const meta = MANIFEST[key];
  if (!meta) throw new Error(`资源清单缺少 ${key}，请先执行 npm run predev 生成清单`);
  return { url, bytes: meta.bytes, sha256: meta.sha256, arrival };
}

export const TREE13_ASSETS: SceneAssetDef[] = [
  asset('santa-points.bin', santaPointsUrl, true),
  asset('santa-cast-points.bin', santaCastPointsUrl),
  asset('santa-throw-points.bin', santaThrowPointsUrl),
  asset('santa-game-points.bin', santaGamePointsUrl),
  asset('santa-retreat-points-tree8.bin', santaRetreatPointsUrl),
  asset('santa-reindeer-turn-points.bin', santaTurnPointsUrl),
  asset('santa-takeoff-points.bin', santaTakeoffPointsUrl),
  asset('audio/we-wish-you-a-merry-christmas.mp3', bgmUrl),
  asset('art-words/zhou.webp', artZhouUrl),
  asset('art-words/ting.webp', artTingUrl),
  asset('art-words/yi.webp', artYiUrl),
  asset('art-words/wen.webp', artWenUrl),
  asset('art-words/tao.webp', artTaoUrl),
  asset('art-words/yan.webp', artYanUrl),
  asset('badges/sheng.webp', badgeShengUrl),
  asset('badges/dan.webp', badgeDanUrl),
  asset('badges/kuai.webp', badgeKuaiUrl),
  asset('badges/le.webp', badgeLeUrl),
  asset('rewards/pendant-yan-yi-ting.webp', pendantYanYiTingUrl),
  asset('rewards/pendant-zhou-wen-tao.webp', pendantZhouWenTaoUrl),
  asset('rewards/christmas-record.webp', recordChristmasUrl),
];

export const tree13Preloader = new SceneAssetPreloader('gifts-scene-assets-tree13', TREE13_ASSETS);
