import { scene } from './bearScene';

/**
 * 画布顶部给帽子留出的额外空间（场景单位）。
 *
 * 场景坐标还是 600×500 那一套没动：画布比场景高这一截、场景内容整体下移，
 * 原先超出场景上沿被裁掉的帽顶（冕冠约 6 个场景单位）就完整落在画布里了。
 * 窗口高度 = (scene.height + SCENE_TOP_PAD) × 336 / 600 = 305（tauri.conf 同步）。
 */
export const SCENE_TOP_PAD = 45;
/** 场景在画布里占的总高度（场景单位，含顶部留白）。 */
export const sceneViewHeight = scene.height + SCENE_TOP_PAD;
