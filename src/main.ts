import './style.css';
import './keyProjection.css';
import { createPetScene } from './petScene';
import { sendAnim } from './touchRelay';

const canvas = document.querySelector<HTMLCanvasElement>('#bear-scene');
const status = document.querySelector<HTMLParagraphElement>('#press-status');
const characters = document.querySelector<HTMLFieldSetElement>('#characters');
const context = canvas?.getContext('2d');

if (!canvas || !status || !context || !characters) {
  throw new Error('一二和布布的画面需要 Canvas 2D、角色选择和按键状态提示。');
}

void createPetScene(canvas, context, status, characters, {
  local: true,
  onAnim: (kind, on, ms) => {
    void sendAnim(kind, on, ms);
  },
});
