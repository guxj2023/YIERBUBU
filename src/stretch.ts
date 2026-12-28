import { colors, drawBearScene, drawSceneChair, drawWorkstation, type Character, type HeadHitArea, type Workstation } from './bearScene';
import { clamp, oval, smoothStep } from './drawUtils';
import type { StretchArtwork } from './stretchMotion';
import type { ChairMotion } from './swivelChair';

const frameSize = 240;
const artworkX = 147;
const artworkY = 59;
const artworkScale = 1.67;

const ink = '#4a251f';
const bubuInnerEar = '#553029';
const mouthFill: Record<Character, string> = {
  一二: '#ff9d9d',
  布布: '#fd7374',
};
const bubbleBlue = '#bdf2fd';
const underEyeShade: Record<Character, string> = {
  一二: '#dcd4d1',
  布布: '#cd8f73',
};
const outlineWidth = 4.0;

const reachingHeadHit = new Path2D('M 35 92 C 16 93 12 65 29 57 L 45 51 C 65 20 104 9 143 18 C 166 15 177 26 184 47 C 190 65 200 84 197 105 C 197 127 170 143 128 146 C 89 151 55 145 45 123 C 40 113 37 101 35 92 Z');
const restingHeadHit = new Path2D('M 40 86 C 19 89 17 63 37 58 L 52 54 C 71 29 101 22 133 25 C 153 22 171 30 181 49 C 193 65 197 87 192 112 C 184 137 152 151 113 155 C 81 158 55 149 44 128 C 37 113 37 98 40 86 Z');
const identity = new DOMMatrix();
const stillRub = { x: 0, y: 0, amount: 0 };

// 五组头部轮廓（一二封闭下巴，布布开放下巴共享同一外圈曲线）。
interface HeadGeometry {
  fill: Path2D;
  bubuStroke: Path2D;
}

function makeHeadGeometry(openArcD: string, closeChinD: string): HeadGeometry {
  return {
    bubuStroke: new Path2D(openArcD),
    fill: new Path2D(`${openArcD} ${closeChinD} Z`),
  };
}

const headPose0 = makeHeadGeometry(
  'M 90.0 142.8 C 74.0 142.5 62.0 140.2 55.5 135.2 C 47.5 128.0 41.2 116.5 38.2 104.0 '
  + 'C 36.8 97.5 36.8 90.5 38.2 79.0 C 39.8 66.5 44.0 54.5 51.5 45.0 '
  + 'C 61.5 33.5 76.5 24.5 96.0 19.8 C 109.5 17.0 123.5 17.2 138.0 20.5 '
  + 'C 155.5 24.5 167.5 34.5 175.0 49.5 C 178.8 57.5 181.2 64.5 182.8 70.5 '
  + 'C 188.0 77.5 192.5 85.0 193.2 94.5 C 193.8 103.5 189.8 112.5 182.2 119.0 '
  + 'C 177.5 123.0 172.5 125.5 167.5 127.2',
  'C 156.0 132.5 139.0 139.0 122.0 142.0 C 111.0 143.8 100.5 143.2 90.0 142.8',
);

const headPose1 = makeHeadGeometry(
  'M 90.0 142.8 C 74.0 142.2 61.8 139.5 55.0 134.5 C 46.8 127.5 40.2 116.0 37.2 104.0 '
  + 'C 35.4 97.5 35.4 90.5 37.2 79.0 C 39.0 66.5 43.2 54.0 51.0 44.5 '
  + 'C 61.2 33.0 76.5 24.5 96.0 19.8 C 109.5 17.8 123.5 18.0 138.0 20.5 '
  + 'C 156.2 24.0 169.0 34.0 176.2 49.5 C 179.8 57.5 181.5 64.5 183.0 70.5 '
  + 'C 189.2 77.5 193.8 85.0 194.2 94.5 C 194.6 103.5 190.8 112.5 183.2 119.0 '
  + 'C 178.2 123.0 173.0 125.5 167.5 127.2',
  'C 156.0 132.8 139.0 139.5 122.0 142.2 C 111.0 143.8 100.5 143.2 90.0 142.8',
);

const headPose12 = makeHeadGeometry(
  'M 91.0 145.8 C 75.0 145.0 63.0 142.8 55.2 138.2 C 47.0 131.2 41.2 120.2 38.2 108.5 '
  + 'C 36.4 101.0 36.2 93.0 37.8 82.0 C 39.8 69.5 44.2 57.5 51.5 48.5 '
  + 'C 61.5 37.2 76.5 28.0 96.0 23.2 C 109.5 20.8 123.5 21.0 138.0 24.2 '
  + 'C 154.5 28.0 166.5 38.0 173.5 52.0 C 177.2 59.8 180.0 68.0 181.8 76.5 '
  + 'C 186.5 83.2 191.0 90.5 191.5 99.5 C 192.0 107.8 189.2 115.0 182.5 121.0 '
  + 'C 177.8 125.0 172.8 127.8 167.5 129.8',
  'C 156.0 135.2 139.0 142.2 122.0 145.5 C 111.0 147.2 101.0 147.0 91.0 145.8',
);

const headPose13 = makeHeadGeometry(
  'M 91.0 149.4 C 75.5 149.0 63.2 146.0 55.0 141.0 C 46.8 133.5 41.2 122.0 38.5 109.5 '
  + 'C 37.2 102.0 37.2 94.0 38.8 83.0 C 40.8 71.0 45.2 59.5 52.0 50.8 '
  + 'C 61.8 39.8 76.5 31.2 96.0 26.8 C 109.5 24.2 123.5 24.5 138.0 27.5 '
  + 'C 153.5 31.0 165.0 41.0 171.8 55.5 C 175.5 63.5 178.5 72.5 181.0 82.0 '
  + 'C 185.8 88.2 189.5 94.5 189.6 102.5 C 189.8 110.5 187.0 118.2 181.0 124.0 '
  + 'C 176.8 127.5 172.2 129.5 167.2 131.2',
  'C 155.5 137.0 139.0 144.2 122.0 147.5 C 111.0 149.5 101.0 149.6 91.0 149.4',
);

const headPose28 = makeHeadGeometry(
  'M 92.0 152.6 C 75.5 151.8 63.5 148.5 55.5 143.2 C 47.0 135.5 41.2 123.5 38.5 110.5 '
  + 'C 37.2 102.5 36.8 94.0 38.0 84.5 C 40.2 72.0 45.2 61.2 52.0 54.0 '
  + 'C 61.8 43.8 76.5 35.0 96.0 30.0 C 109.5 27.8 123.5 28.0 137.5 31.8 '
  + 'C 151.5 35.5 163.2 45.5 170.5 58.0 C 174.5 65.5 177.2 74.5 179.2 86.0 '
  + 'C 180.2 91.5 182.8 96.2 185.5 100.8 C 187.8 104.8 188.0 110.8 186.8 116.8 '
  + 'C 185.2 123.0 180.5 127.8 175.0 130.8 C 171.8 132.8 169.0 134.2 166.5 135.2',
  'C 155.5 140.5 139.0 147.5 122.0 151.2 C 111.5 153.2 101.8 153.4 92.0 152.6',
);

// 一二领结（双圆瓣，右瓣上缘内收）。
const collarPath = new Path2D(
  'M 136.5 137.0 L 158.0 131.5 C 156.5 133.8 156.2 135.2 157.8 136.8 '
  + 'C 160.8 139.2 161.8 143.2 159.5 146.5 C 157.2 149.2 152.2 149.5 149.5 146.2 '
  + 'C 148.5 152.4 141.8 154.6 138.4 150.0 C 136.6 147.2 137.2 141.5 138.8 138.8 '
  + 'C 137.2 138.2 136.5 137.8 136.5 137.0 Z',
);

// 伸展阶段五官路径（f=0..11）。
const stretchBrowsPath = new Path2D(
  'M 113.2 68.0 L 118.2 69.4 '
  + 'M 136.2 62.2 L 133.6 66.2',
);
const stretchEyesPath = new Path2D(
  'M 96.8 84.0 L 106.2 86.2 L 99.6 90.8 '
  + 'M 159.2 73.2 L 152.2 77.4 L 159.8 79.6',
);
const stretchMouthPath = new Path2D(
  'M 124.2 84.8 C 124.8 87.2 129.2 87.0 130.8 83.8 '
  + 'C 132.2 86.4 136.8 85.4 137.2 81.5',
);

// 呼气/松弛阶段五官路径（上下两横微收口构成圆润倒梯形眯眼）。
const exhaleStartEyesUpper = new Path2D('M 98.8 106.5 L 110.2 104.8 M 150.8 95.2 L 161.2 94.8');
const exhaleStartEyesLower = new Path2D('M 100.0 108.5 L 108.8 107.1 M 151.8 97.4 L 160.2 97.0');
const restEyesUpper = new Path2D('M 99.0 107.6 L 110.2 104.2 M 150.2 94.8 L 160.8 94.6');
const restEyesLower = new Path2D('M 100.3 109.6 L 109.1 106.8 M 151.3 96.9 L 159.8 96.8');
const exhaleStartMouthFill = new Path2D(
  'M 125.8 101.8 C 125.0 108.2 129.8 110.6 134.8 108.2 '
  + 'C 137.4 106.5 137.4 101.6 135.2 99.6 C 132.4 102.0 128.2 102.2 125.8 101.8 Z',
);
const exhaleStartLip = new Path2D(
  'M 124.5 99.8 C 126.0 102.8 129.6 102.4 131.0 99.6 '
  + 'C 132.6 102.0 135.8 101.2 136.6 98.5',
);
const restMouthFill = new Path2D(
  'M 125.6 101.0 C 124.4 110.5 126.5 115.4 130.8 115.4 '
  + 'C 135.0 115.4 137.0 110.2 135.8 100.2 C 133.2 102.4 128.4 102.6 125.6 101.0 Z',
);
const restLip = new Path2D(
  'M 124.6 99.4 C 126.0 102.4 129.6 102.2 131.0 99.2 '
  + 'C 132.5 101.8 135.8 101.2 136.8 98.0',
);

// 五组躯干与双脚轮廓（f=0/1/12/13/28）。
interface BodyGeometry {
  bubuEdge: Path2D;
  bubuFill: Path2D;
  yierEdge: Path2D;
  yierFill: Path2D;
  leftSole: readonly [number, number, number, number, number];
  rightSole: readonly [number, number, number, number, number];
}

function makeBodyGeometry(
  edgeD: string,
  yierEdgeD: string,
  closeTop: string,
  leftSole: readonly [number, number, number, number, number],
  rightSole: readonly [number, number, number, number, number],
): BodyGeometry {
  return {
    bubuEdge: new Path2D(edgeD),
    bubuFill: new Path2D(`${edgeD} ${closeTop} Z`),
    yierEdge: new Path2D(yierEdgeD),
    yierFill: new Path2D(`${yierEdgeD} ${closeTop} Z`),
    leftSole,
    rightSole,
  };
}

// Pose 0 (f=0,2,4,6,8,10)
const bodyPose0 = makeBodyGeometry(
  'M 69.8 144.5 C 76.8 154.5 88.4 168.5 99.4 182.5 C 107.2 192.2 114.2 199.0 119.5 202.5 '
  + 'C 121.8 204.2 123.6 206.5 125.2 208.5 '
  + 'C 130.2 211.2 140.0 211.2 146.5 207.8 C 150.5 204.8 152.2 199.8 156.8 197.5 '
  + 'C 161.8 195.5 166.2 193.2 170.2 194.2 C 176.0 197.5 183.0 198.8 190.0 196.2 '
  + 'C 195.2 194.0 197.5 189.2 196.8 184.8 C 196.0 182.2 195.0 180.5 195.2 178.8 '
  + 'C 196.8 167.2 196.2 156.8 192.5 148.2 C 189.8 142.2 186.2 138.2 182.8 135.5',
  'M 69.8 144.5 C 76.8 154.5 88.4 168.5 99.4 182.5 C 107.2 192.2 114.2 199.0 119.5 202.5 '
  + 'C 121.8 204.5 123.6 207.2 125.2 209.5 '
  + 'C 130.8 214.8 140.8 214.8 147.5 210.5 C 151.2 206.8 152.8 199.8 156.8 197.5 '
  + 'C 161.8 195.5 166.2 193.2 170.2 194.2 C 176.8 199.2 185.2 202.2 192.5 199.8 '
  + 'C 196.5 197.8 197.8 190.5 196.8 184.8 C 196.0 182.2 195.0 180.5 195.2 178.8 '
  + 'C 196.8 167.2 196.2 156.8 192.5 148.2 C 189.8 142.2 186.2 138.2 182.8 135.5',
  'L 168 122 L 70 138',
  [137.2, 214.5, 17.5, 5.8, -0.06],
  [186.8, 201.4, 16.5, 6.2, -0.18],
);

// Pose 1 (f=1,3,5,7,9,11)
const bodyPose1 = makeBodyGeometry(
  'M 69.8 144.5 C 76.4 154.5 87.8 168.5 98.4 182.5 C 106.4 192.0 114.8 198.5 120.2 201.5 '
  + 'C 122.4 203.2 124.2 205.0 125.8 206.8 '
  + 'C 131.2 209.8 140.5 209.8 147.0 207.0 C 150.8 204.2 152.2 199.8 156.8 197.5 '
  + 'C 161.8 195.5 166.2 193.2 170.2 193.8 C 176.5 196.5 183.5 197.0 190.0 194.2 '
  + 'C 194.8 192.0 196.5 187.5 195.8 183.2 C 195.0 180.8 194.0 179.0 194.2 177.2 '
  + 'C 195.8 166.0 195.0 155.8 191.5 147.8 C 188.8 141.8 185.8 138.0 182.5 135.2',
  'M 69.8 144.5 C 76.4 154.5 87.8 168.5 98.4 182.5 C 106.4 192.0 114.8 198.5 120.2 201.5 '
  + 'C 122.4 203.6 124.2 205.8 125.8 207.8 '
  + 'C 131.2 213.2 141.0 213.2 147.8 209.5 C 151.2 206.2 152.5 199.8 156.8 197.5 '
  + 'C 161.8 195.5 166.2 193.2 170.2 193.8 C 177.0 198.2 185.2 200.8 191.8 198.2 '
  + 'C 195.8 196.2 196.8 188.8 195.8 183.2 C 195.0 180.8 194.0 179.0 194.2 177.2 '
  + 'C 195.8 166.0 195.0 155.8 191.5 147.8 C 188.8 141.8 185.8 138.0 182.5 135.2',
  'L 168 122 L 70 138',
  [137.2, 213.0, 17.5, 5.8, -0.06],
  [186.2, 200.0, 16.5, 6.2, -0.18],
);

// Pose 12 (f=12)
const bodyPose12 = makeBodyGeometry(
  'M 89.2 167.8 C 91.5 176.2 98.0 184.8 106.8 192.0 C 111.5 195.8 115.5 198.2 118.2 199.2 '
  + 'C 120.8 201.2 123.4 203.8 125.8 206.0 '
  + 'C 131.2 208.5 139.8 208.5 146.2 205.2 C 149.8 202.5 151.5 197.8 156.5 195.8 '
  + 'C 161.5 194.2 166.0 192.8 170.0 194.0 C 175.8 196.5 182.8 197.0 189.2 193.2 '
  + 'C 193.8 190.2 195.5 186.2 194.6 182.0 C 193.8 179.8 192.6 178.5 192.8 176.8 '
  + 'C 194.2 167.2 192.4 155.8 189.0 148.2 L 186.5 143.2',
  'M 89.2 167.8 C 91.5 176.2 98.0 184.8 106.8 192.0 C 111.5 195.8 115.5 198.2 118.2 199.2 '
  + 'C 120.8 201.6 123.4 204.5 125.8 207.0 '
  + 'C 131.2 212.0 140.2 212.0 147.0 207.8 C 150.2 204.5 151.8 197.8 156.5 195.8 '
  + 'C 161.5 194.2 166.0 192.8 170.0 194.0 C 176.2 198.2 184.5 200.5 191.0 198.2 '
  + 'C 194.8 196.2 195.8 188.0 194.6 182.0 C 193.8 179.8 192.6 178.5 192.8 176.8 '
  + 'C 194.2 167.2 192.4 155.8 189.0 148.2 L 186.5 143.2',
  'L 172 122 L 84 136',
  [136.5, 212.0, 16.5, 5.6, -0.06],
  [185.5, 199.5, 16.0, 6.0, -0.18],
);

// Pose 13 (f=13)
const bodyPose13 = makeBodyGeometry(
  'M 92.8 179.0 C 95.2 184.5 101.2 190.0 108.8 194.8 C 113.2 197.5 116.8 198.6 119.2 199.4 '
  + 'C 121.4 201.4 123.6 203.8 125.8 205.8 '
  + 'C 131.2 208.0 139.2 208.0 145.5 205.0 C 148.8 202.0 149.8 196.5 154.2 194.5 '
  + 'C 158.8 193.0 163.2 190.8 167.2 192.2 C 172.8 195.8 180.2 196.8 187.2 193.5 '
  + 'C 192.0 191.0 194.0 187.0 193.2 183.0 C 192.4 180.8 191.4 179.4 191.6 177.8 '
  + 'C 193.2 168.0 191.4 157.0 188.0 150.2 L 186.2 146.5',
  'M 92.8 179.0 C 95.2 184.5 101.2 190.0 108.8 194.8 C 113.2 197.5 116.8 198.6 119.2 199.4 '
  + 'C 121.4 201.8 123.6 204.5 125.8 206.8 '
  + 'C 131.2 211.5 139.8 211.5 146.2 207.5 C 149.2 203.8 150.0 196.5 154.2 194.5 '
  + 'C 158.8 193.0 163.2 190.8 167.2 192.2 C 173.2 197.5 181.8 200.0 189.0 198.0 '
  + 'C 192.8 196.0 194.2 188.5 193.2 183.0 C 192.4 180.8 191.4 179.4 191.6 177.8 '
  + 'C 193.2 168.0 191.4 157.0 188.0 150.2 L 186.2 146.5',
  'L 172 126 L 84 140',
  [136.0, 211.0, 16.2, 5.6, -0.06],
  [184.0, 199.2, 16.0, 6.2, -0.18],
);

// Pose 28 (f=16..28; f=14 +2.7y, f=15 +1.0y)
const bodyPose28 = makeBodyGeometry(
  'M 93.8 182.2 C 96.8 187.4 102.8 192.4 110.2 196.2 C 114.8 198.4 117.8 198.6 119.8 199.4 '
  + 'C 121.6 201.4 123.6 203.8 125.8 205.8 '
  + 'C 130.8 207.8 138.8 207.8 145.0 204.6 C 148.0 201.6 148.8 196.2 153.2 194.2 '
  + 'C 157.5 192.6 161.0 190.9 165.2 192.6 C 170.8 196.2 178.8 196.9 185.8 193.4 '
  + 'C 190.5 190.4 192.0 187.0 191.2 183.4 C 190.5 181.2 189.4 180.0 189.8 178.2 '
  + 'C 191.4 170.5 190.0 158.2 183.5 149.8 L 181.5 147.2',
  'M 93.8 182.2 C 96.8 187.4 102.8 192.4 110.2 196.2 C 114.8 198.4 117.8 198.6 119.8 199.4 '
  + 'C 121.6 201.8 123.6 204.5 125.8 206.8 '
  + 'C 130.8 211.5 139.5 211.5 145.8 207.5 C 148.5 203.7 149.0 196.2 153.2 194.2 '
  + 'C 157.5 192.6 161.0 190.9 165.2 192.6 C 171.2 197.8 180.2 199.8 187.5 198.0 '
  + 'C 191.2 196.0 192.4 188.2 191.2 183.4 C 190.5 181.2 189.4 180.0 189.8 178.2 '
  + 'C 191.4 170.5 190.0 158.2 183.5 149.8 L 181.5 147.2',
  'L 168 132 L 84 146',
  [136.0, 211.3, 16.0, 5.7, -0.06],
  [182.5, 198.7, 15.5, 5.9, -0.18],
);

type ArmPose = 'stretch0' | 'stretch1' | 'drop12' | 'drop13' | 'rest';

interface LimbPaths {
  fill: Path2D;
  edge: Path2D;
}

// 右侧手臂与胸腋折痕路径（按姿态查表，热路径零分配）。
const rightArms: Record<ArmPose, LimbPaths> = {
  stretch0: {
    fill: new Path2D('M 170 120 C 180.5 118 187.0 121 186.5 129 C 186.0 133 185.0 135 182.8 136 L 170 140 Z'),
    edge: new Path2D('M 184.2 120.5 C 186.5 124.5 186.5 130.5 184.5 135.0 L 182.8 135.5'),
  },
  stretch1: {
    fill: new Path2D('M 170 120 C 179.5 118 185.8 121 185.0 129 C 184.5 133 184.0 135 182.5 136 L 170 140 Z'),
    edge: new Path2D('M 183.2 120.5 C 185.5 124.5 185.5 130.5 184.0 135.0 L 182.5 135.2'),
  },
  drop12: {
    fill: new Path2D('M 170 124 C 182.5 120 195.2 123 195.8 132 C 196.0 138.5 191.0 143 186.5 144 L 172 142 Z'),
    edge: new Path2D('M 184.8 121.2 C 192.2 122.2 195.8 126.5 195.6 132.5 C 195.2 138.2 191.0 142.5 186.5 143.8'),
  },
  drop13: {
    fill: new Path2D('M 170 131 C 181.2 130 189.2 134 189.5 141.0 C 189.5 144.8 188.0 146.8 186.2 147.2 L 172 146 Z'),
    edge: new Path2D('M 180.5 131.5 C 186.8 133.5 189.6 137.2 189.4 142.5 C 189.2 145.0 187.8 146.5 186.2 147.0'),
  },
  rest: {
    fill: new Path2D('M 170 135 C 175.0 135.8 179.2 138.5 180.6 143.0 C 181.4 145.8 182.0 147.8 183.0 149.8 L 170 148 Z'),
    edge: new Path2D('M 174.5 136.0 C 177.8 138.0 180.0 140.8 180.9 144.8 L 181.6 148.2'),
  },
};

const rightChestCreases: Partial<Record<ArmPose, Path2D>> = {
  drop12: new Path2D('M 176.2 132.2 C 179.2 135.8 182.8 139.5 186.5 143.5'),
  drop13: new Path2D('M 175.2 137.8 C 178.8 140.8 182.2 144.0 186.2 146.8'),
  rest: new Path2D('M 173.0 142.0 C 176.0 144.2 179.0 146.5 181.5 149.0'),
};

// 放下后的前景左臂路径（f=12..28）。
const leftArms: Partial<Record<ArmPose, LimbPaths>> = {
  drop12: {
    fill: new Path2D(
      'M 86.5 143.8 C 76.0 143.5 69.2 147.8 68.5 155.8 C 68.2 163.5 76.0 169.0 87.5 169.0 '
      + 'C 92.2 169.0 95.2 167.6 97.5 165.8 L 96.0 144.8 Z',
    ),
    edge: new Path2D(
      'M 76.2 144.0 C 71.0 146.2 68.5 151.2 68.5 156.8 C 69.0 164.2 77.2 169.0 88.5 168.8 '
      + 'C 92.5 168.6 95.2 167.2 97.2 165.8',
    ),
  },
  drop13: {
    fill: new Path2D(
      'M 81.5 149.2 C 77.5 156.2 76.2 164.2 76.8 171.2 C 78.2 177.0 88.0 178.5 95.8 175.5 '
      + 'C 99.0 173.8 100.0 170.5 99.8 167.0 L 96.5 149.8 Z',
    ),
    edge: new Path2D(
      'M 80.8 150.2 C 77.5 156.8 76.2 164.2 76.8 171.2 C 78.2 177.0 88.0 178.5 95.8 175.5 '
      + 'C 98.8 173.8 99.8 170.5 99.8 167.2',
    ),
  },
  rest: {
    fill: new Path2D(
      'M 83.2 152.0 C 80.5 158.8 78.8 166.5 79.2 173.0 C 80.8 179.8 91.5 182.0 100.2 178.5 '
      + 'C 104.5 176.2 105.5 170.8 105.0 163.8 L 100.2 152.2 Z',
    ),
    edge: new Path2D(
      'M 82.8 153.0 C 80.2 159.5 78.8 166.5 79.2 173.0 C 80.8 179.8 91.5 182.0 100.2 178.5 '
      + 'C 104.5 176.2 105.5 170.8 105.0 163.8',
    ),
  },
};

// 伸展阶段高举在左下颊前的小拳头（外边线从手腕无缝延续至指尖）。
const leftFists: Record<'stretch0' | 'stretch1', LimbPaths & { crease: Path2D }> = {
  stretch0: {
    fill: new Path2D(
      'M 69.8 144.5 C 67.8 135.8 72.0 126.5 82.2 126.5 C 92.2 126.5 98.0 133.5 98.5 141.5 '
      + 'C 96.5 148.5 89.5 153.5 76.8 154.5 L 69.8 144.5 Z',
    ),
    edge: new Path2D(
      'M 76.8 154.5 C 73.8 150.2 71.2 146.8 69.8 144.5 '
      + 'C 67.8 136.8 70.8 128.0 79.5 126.5 C 88.2 125.2 95.8 130.8 98.5 141.2',
    ),
    crease: new Path2D(
      'M 80.5 133.2 C 80.8 136.0 80.8 138.2 79.8 140.0 '
      + 'C 78.2 141.8 76.5 142.8 74.8 143.2 '
      + 'M 80.8 138.2 C 83.2 137.5 85.2 136.8 87.2 135.8',
    ),
  },
  stretch1: {
    fill: new Path2D(
      'M 69.8 144.5 C 67.5 136.8 72.0 128.2 82.5 128.2 C 92.5 128.2 98.5 134.2 99.0 141.8 '
      + 'C 96.8 148.8 89.8 153.8 76.4 154.5 L 69.8 144.5 Z',
    ),
    edge: new Path2D(
      'M 76.4 154.5 C 73.6 150.2 71.0 146.8 69.8 144.5 '
      + 'C 67.5 137.5 71.2 129.5 80.2 128.2 C 89.5 127.0 96.8 132.2 99.0 141.2',
    ),
    crease: new Path2D(
      'M 81.5 135.0 C 81.8 137.8 81.5 140.0 80.5 141.8 '
      + 'C 79.0 143.5 77.2 144.8 75.8 145.2 '
      + 'M 81.8 140.0 C 84.2 139.2 86.2 138.5 88.0 137.5',
    ),
  },
};

// 颤抖波浪线（f=0..11 奇偶交替）。
const trembleEven = new Path2D(
  'M 194.8 120.2 L 196.2 122.2 '
  + 'M 197.8 130.5 C 197.0 133.5 197.5 135.5 200.5 138.0 '
  + 'C 201.5 140.5 199.0 142.5 200.0 144.8 C 201.2 147.2 203.2 149.0 202.2 151.5 '
  + 'M 205.8 170.2 C 204.2 173.0 204.5 175.0 206.5 177.8 C 207.2 179.8 205.5 181.5 205.2 183.0',
);
const trembleOdd = new Path2D(
  'M 195.2 120.2 L 195.8 121.0 '
  + 'M 197.5 132.0 C 199.5 134.0 201.0 136.0 200.8 139.0 '
  + 'C 200.2 142.2 200.5 145.5 202.8 148.5 C 204.2 151.0 203.5 154.0 203.2 156.5 '
  + 'M 205.5 172.2 C 207.2 175.0 206.2 177.8 204.6 180.5 C 204.0 182.5 205.5 184.5 206.0 185.8',
);

interface CloudLayer {
  fill: Path2D;
  stroke: Path2D;
  fillStyle: string;
  strokeStyle: string;
  lineWidth: number;
}

function makeOpenCloud(d: string, lineWidth: number): CloudLayer {
  return { fill: new Path2D(`${d} Z`), stroke: new Path2D(d), fillStyle: '#ffffff', strokeStyle: ink, lineWidth };
}

function makeClosedCloud(d: string, fillStyle: string, strokeStyle: string, lineWidth: number): CloudLayer {
  const path = new Path2D(d);
  return { fill: path, stroke: path, fillStyle, strokeStyle, lineWidth };
}

// 呼气小白云（f=12..17）。
const breathClouds: Record<number, CloudLayer> = {
  12: makeClosedCloud(
    'M 140.2 102.5 C 146.8 105.0 155.0 106.4 160.5 106.8 '
    + 'C 162.0 110.2 160.2 114.6 154.5 115.6 C 149.2 115.8 143.8 110.2 140.2 102.5 Z',
    '#ffffff', ink, 3.6,
  ),
  13: makeOpenCloud(
    'M 154.5 111.5 C 161.2 112.5 166.5 112.5 169.5 110.8 '
    + 'C 172.5 106.5 180.5 106.0 183.8 112.2 '
    + 'C 189.2 113.5 189.5 121.0 184.8 124.8 '
    + 'C 181.2 127.8 175.8 129.0 169.5 128.5 '
    + 'C 164.8 128.2 161.8 126.5 160.8 123.5 '
    + 'C 159.0 121.5 156.2 120.0 153.5 119.0',
    3.8,
  ),
  14: makeOpenCloud(
    'M 161.5 114.8 C 167.2 116.2 172.2 116.0 175.2 114.2 '
    + 'C 176.8 107.8 184.5 105.5 190.2 107.8 '
    + 'C 193.2 109.2 194.2 111.5 194.2 113.2 '
    + 'C 201.5 113.2 206.5 118.0 206.0 124.8 '
    + 'C 205.5 130.5 201.0 134.2 195.8 135.2 '
    + 'C 194.2 140.8 188.2 142.8 181.8 142.0 '
    + 'C 175.8 141.0 170.5 138.8 167.8 136.2 '
    + 'C 166.8 133.5 166.0 130.5 163.8 128.8 L 159.5 126.5',
    3.9,
  ),
  15: makeOpenCloud(
    'M 168.5 116.8 C 173.8 118.8 178.2 118.8 180.8 116.5 '
    + 'C 182.0 109.8 189.2 107.2 196.2 109.2 '
    + 'C 200.2 110.5 202.2 112.5 202.5 114.2 '
    + 'C 211.0 115.2 216.5 120.5 216.2 128.2 '
    + 'C 216.0 135.5 211.5 141.2 204.5 142.8 '
    + 'C 201.2 147.8 193.5 148.8 186.5 147.8 '
    + 'C 180.5 146.8 176.8 144.8 175.8 141.5 '
    + 'C 175.0 138.0 172.5 134.2 167.2 131.0',
    3.9,
  ),
  16: makeClosedCloud(
    'M 176.5 120.5 C 180.8 121.2 184.2 120.5 186.2 118.2 '
    + 'C 188.2 112.0 195.8 109.5 203.2 112.0 '
    + 'C 207.2 113.5 209.2 116.2 209.5 118.2 '
    + 'C 218.2 119.5 224.0 125.5 223.8 133.8 '
    + 'C 223.5 141.8 218.2 147.8 211.0 149.2 '
    + 'C 205.8 153.2 196.5 153.8 188.5 152.2 '
    + 'C 182.8 151.0 179.2 147.5 178.0 142.5 '
    + 'C 176.8 137.2 174.5 133.5 174.2 128.0 '
    + 'C 174.0 123.5 174.8 120.2 176.5 120.5 Z',
    'rgba(255, 255, 255, 0.92)', 'rgba(74, 37, 31, 0.36)', 3.8,
  ),
  17: makeClosedCloud(
    'M 183.5 122.5 C 186.8 122.0 188.5 120.5 189.8 117.5 '
    + 'C 192.2 110.0 201.0 107.2 209.0 110.8 '
    + 'C 212.5 112.5 214.0 115.8 214.2 118.2 '
    + 'C 223.8 120.2 230.8 126.8 230.2 136.2 '
    + 'C 229.8 145.2 224.0 150.8 216.0 152.2 '
    + 'C 210.2 157.2 199.5 157.8 190.5 155.5 '
    + 'C 185.0 154.0 182.0 149.5 180.5 143.5 '
    + 'C 179.2 138.0 177.2 133.5 177.8 128.5 '
    + 'C 178.5 124.2 181.0 122.8 183.5 122.5 Z',
    'rgba(255, 255, 255, 0.88)', 'rgba(74, 37, 31, 0.20)', 3.6,
  ),
};

interface FrameSpec {
  head: HeadGeometry;
  headDy: number;
  collarDx: number;
  collarDy: number;
  collarSx: number;
  collarSy: number;
  leftEar: readonly [number, number];
  rightEar: readonly [number, number];
  blush: readonly [number, number, number, number];
  faceDx: number;
  faceDy: number;
  body: BodyGeometry;
  bodyDy: number;
  face: 'stretch' | 'exhaleStart' | 'rest';
  armPose: ArmPose;
  armDy: number;
  tremble: 0 | 1 | -1;
  cloudFrame: number;
}

const stretchEvenSpec: FrameSpec = {
  head: headPose0, headDy: 0, collarDx: 0, collarDy: 0, collarSx: 1, collarSy: 1,
  leftEar: [36.8, 73.2], rightEar: [153.8, 33.5],
  blush: [83.1, 108.7, 180.5, 89.6], faceDx: 0, faceDy: 0,
  body: bodyPose0, bodyDy: 0,
  face: 'stretch', armPose: 'stretch0', armDy: 0, tremble: 0, cloudFrame: 0,
};
const stretchOddSpec: FrameSpec = {
  head: headPose1, headDy: 0, collarDx: -0.3, collarDy: 0.3, collarSx: 1.018, collarSy: 0.996,
  leftEar: [35.6, 73.8], rightEar: [154.2, 33.0],
  blush: [83.1, 108.7, 181.5, 89.4], faceDx: 0.4, faceDy: -0.4,
  body: bodyPose1, bodyDy: 0,
  face: 'stretch', armPose: 'stretch1', armDy: 0, tremble: 1, cloudFrame: 0,
};
const frame12Spec: FrameSpec = {
  head: headPose12, headDy: 0, collarDx: -1.6, collarDy: 3.4, collarSx: 0.996, collarSy: 0.995,
  leftEar: [37.5, 72.8], rightEar: [154.8, 36.4],
  blush: [82.7, 115.0, 179.5, 96.9], faceDx: -0.4, faceDy: -10.5,
  body: bodyPose12, bodyDy: 0,
  face: 'exhaleStart', armPose: 'drop12', armDy: 0, tremble: -1, cloudFrame: 12,
};
const frame13Spec: FrameSpec = {
  head: headPose13, headDy: 0, collarDx: -2.0, collarDy: 6.8, collarSx: 0.985, collarSy: 0.988,
  leftEar: [39.2, 72.5], rightEar: [153.6, 39.8],
  blush: [83.7, 121.9, 178.5, 99.5], faceDx: -0.2, faceDy: -5.3,
  body: bodyPose13, bodyDy: 0,
  face: 'rest', armPose: 'drop13', armDy: 0, tremble: -1, cloudFrame: 13,
};
const frame14Spec: FrameSpec = {
  head: headPose28, headDy: 3.0, collarDx: -2.2, collarDy: 13.4, collarSx: 0.962, collarSy: 0.988,
  leftEar: [40.2, 75.0], rightEar: [151.8, 45.8],
  blush: [85.4, 130.7, 176.8, 107.0], faceDx: -0.2, faceDy: 2.8,
  body: bodyPose28, bodyDy: 2.7,
  face: 'rest', armPose: 'rest', armDy: 2.8, tremble: -1, cloudFrame: 14,
};
const frame15Spec: FrameSpec = {
  head: headPose28, headDy: 1.0, collarDx: -2.0, collarDy: 11.4, collarSx: 0.965, collarSy: 0.988,
  leftEar: [40.2, 73.0], rightEar: [152.0, 44.2],
  blush: [85.4, 128.8, 176.8, 107.6], faceDx: -0.2, faceDy: 0.8,
  body: bodyPose28, bodyDy: 1.0,
  face: 'rest', armPose: 'rest', armDy: 1.0, tremble: -1, cloudFrame: 15,
};
const restSpecBase: FrameSpec = {
  head: headPose28, headDy: 0, collarDx: -2.0, collarDy: 10.4, collarSx: 0.966, collarSy: 0.988,
  leftEar: [40.2, 72.0], rightEar: [152.0, 42.5],
  blush: [85.4, 127.9, 176.8, 108.6], faceDx: -0.2, faceDy: -0.2,
  body: bodyPose28, bodyDy: 0,
  face: 'rest', armPose: 'rest', armDy: 0, tremble: -1, cloudFrame: 0,
};
const frame16Spec: FrameSpec = { ...restSpecBase, cloudFrame: 16 };
const frame17Spec: FrameSpec = { ...restSpecBase, cloudFrame: 17 };

function specForFrame(frame: number): FrameSpec {
  if (frame <= 11) return frame % 2 === 1 ? stretchOddSpec : stretchEvenSpec;
  if (frame === 12) return frame12Spec;
  if (frame === 13) return frame13Spec;
  if (frame === 14) return frame14Spec;
  if (frame === 15) return frame15Spec;
  if (frame === 16) return frame16Spec;
  if (frame === 17) return frame17Spec;
  return restSpecBase;
}

// 5 组蓝色漂浮小泡泡（每组 5 帧生命周期：4 帧升起长大 + 1 帧五向短线炸裂）。
interface BubbleTrack {
  start: number;
  stages: readonly [number, number, number][];
  pop: readonly [number, number];
}

const bubbleTracks: readonly BubbleTrack[] = [
  {
    start: 13,
    stages: [[205.5, 53.5, 4.8], [206.0, 48.0, 9.0], [205.5, 43.5, 9.8], [206.0, 40.5, 11.2]],
    pop: [206.0, 38.5],
  },
  {
    start: 15,
    stages: [[25.5, 142.5, 4.8], [25.5, 136.5, 9.0], [25.0, 133.0, 10.2], [26.0, 131.5, 11.5]],
    pop: [25.5, 129.0],
  },
  {
    start: 18,
    stages: [[203.0, 86.0, 4.8], [203.5, 79.5, 9.2], [203.0, 76.5, 10.0], [203.0, 72.0, 11.2]],
    pop: [203.5, 70.5],
  },
  {
    start: 20,
    stages: [[64.5, 31.0, 4.8], [64.5, 27.0, 9.2], [64.5, 23.0, 10.2], [64.5, 18.5, 11.5]],
    pop: [64.5, 16.5],
  },
  {
    start: 23,
    stages: [[193.0, 53.0, 4.8], [193.5, 46.5, 9.2], [193.0, 43.0, 10.2], [193.5, 39.5, 11.2]],
    pop: [193.5, 37.5],
  },
];

const burstDashes: readonly [number, number, number, number][] = [
  [-6.8, -9.4, -8.5, -11.6],
  [7.0, -8.8, 8.8, -11.0],
  [-9.8, 2.8, -13.0, 3.2],
  [9.6, 2.9, 12.8, 3.2],
  [0.4, 9.2, 0.4, 12.2],
];

function drawBubble(ctx: CanvasRenderingContext2D, cx: number, cy: number, radius: number): void {
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.fillStyle = bubbleBlue;
  ctx.fill();
  ctx.strokeStyle = ink;
  ctx.lineWidth = radius < 6 ? 3.8 : 4.2;
  ctx.stroke();
}

function drawBubblePop(ctx: CanvasRenderingContext2D, cx: number, cy: number): void {
  ctx.save();
  ctx.strokeStyle = ink;
  ctx.lineWidth = 3.5;
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (const [x1, y1, x2, y2] of burstDashes) {
    ctx.moveTo(cx + x1, cy + y1);
    ctx.lineTo(cx + x2, cy + y2);
  }
  ctx.stroke();
  ctx.restore();
}

function drawBubbles(ctx: CanvasRenderingContext2D, frame: number): void {
  for (const track of bubbleTracks) {
    const age = frame - track.start;
    if (age < 0 || age > 4) continue;
    if (age < 4) {
      const [cx, cy, r] = track.stages[age];
      drawBubble(ctx, cx, cy, r);
    } else {
      drawBubblePop(ctx, track.pop[0], track.pop[1]);
    }
  }
}

function drawTrembleLines(ctx: CanvasRenderingContext2D, odd: 0 | 1): void {
  ctx.save();
  ctx.strokeStyle = ink;
  ctx.lineWidth = 3.5;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.stroke(odd ? trembleOdd : trembleEven);
  ctx.restore();
}

function drawBreathCloud(ctx: CanvasRenderingContext2D, cloudFrame: number): void {
  const cloud = breathClouds[cloudFrame];
  if (!cloud) return;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.fillStyle = cloud.fillStyle;
  ctx.strokeStyle = cloud.strokeStyle;
  ctx.lineWidth = cloud.lineWidth;
  ctx.fill(cloud.fill);
  ctx.stroke(cloud.stroke);
  ctx.restore();
}

function drawTorsoAndFeet(
  ctx: CanvasRenderingContext2D,
  character: Character,
  body: BodyGeometry,
  dy: number,
): void {
  const isYier = character === '一二';
  const fillPath = isYier ? body.yierFill : body.bubuFill;
  const edgePath = isYier ? body.yierEdge : body.bubuEdge;

  ctx.save();
  if (dy !== 0) ctx.translate(0, dy);

  ctx.fillStyle = colors[character].fur;
  ctx.fill(fillPath);

  if (isYier) {
    ctx.save();
    ctx.clip(fillPath);
    ctx.fillStyle = ink;
    const [lx, ly, lrx, lry, lt] = body.leftSole;
    oval(ctx, lx, ly, lrx, lry, lt);
    const [rx, ry, rrx, rry, rt] = body.rightSole;
    oval(ctx, rx, ry, rrx, rry, rt);
    ctx.restore();
  }

  ctx.strokeStyle = ink;
  ctx.lineWidth = outlineWidth;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.stroke(edgePath);

  ctx.restore();
}

function drawRightArmBehindTorso(ctx: CanvasRenderingContext2D, character: Character, pose: ArmPose, dy: number): void {
  const arm = rightArms[pose];
  ctx.save();
  if (dy !== 0) ctx.translate(0, dy);
  ctx.fillStyle = colors[character].fur;
  ctx.strokeStyle = ink;
  ctx.lineWidth = outlineWidth;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.fill(arm.fill);
  ctx.stroke(arm.edge);
  ctx.restore();
}

function drawRightChestCrease(ctx: CanvasRenderingContext2D, pose: ArmPose, dy: number): void {
  const crease = rightChestCreases[pose];
  if (!crease) return;
  ctx.save();
  if (dy !== 0) ctx.translate(0, dy);
  ctx.strokeStyle = ink;
  ctx.lineWidth = outlineWidth;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.stroke(crease);
  ctx.restore();
}

function drawLeftArmBehindHead(ctx: CanvasRenderingContext2D, character: Character, pose: ArmPose, dy: number): void {
  const arm = leftArms[pose];
  if (!arm) return;
  ctx.save();
  if (dy !== 0) ctx.translate(0, dy);
  ctx.fillStyle = colors[character].fur;
  ctx.strokeStyle = ink;
  ctx.lineWidth = outlineWidth;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.fill(arm.fill);
  ctx.stroke(arm.edge);
  ctx.restore();
}

function drawLeftFistInFront(ctx: CanvasRenderingContext2D, character: Character, pose: ArmPose): void {
  if (pose !== 'stretch0' && pose !== 'stretch1') return;
  const fist = leftFists[pose];
  ctx.save();
  ctx.fillStyle = colors[character].fur;
  ctx.strokeStyle = ink;
  ctx.lineWidth = outlineWidth;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.fill(fist.fill);
  ctx.stroke(fist.edge);
  ctx.lineWidth = 4.2;
  ctx.stroke(fist.crease);
  ctx.restore();
}

function drawBubuEar(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  tilt: number,
  rim: number,
  innerRx: number,
  innerRy: number,
  innerDx: number,
  innerDy: number,
): void {
  ctx.fillStyle = ink;
  oval(ctx, cx, cy, rx, ry, tilt);
  ctx.fillStyle = colors.布布.fur;
  oval(ctx, cx, cy, rx - rim, ry - rim, tilt);
  ctx.fillStyle = bubuInnerEar;
  oval(ctx, cx + innerDx, cy + innerDy, innerRx, innerRy, tilt);
}

function drawHead(ctx: CanvasRenderingContext2D, character: Character, spec: FrameSpec): void {
  const isBubu = character === '布布';
  const [lex, ley] = spec.leftEar;
  const [rex, rey] = spec.rightEar;

  if (isBubu) {
    drawBubuEar(ctx, lex, ley, 16.2, 17.4, -0.18, 4.0, 10.2, 11.2, 2.2, 0.8);
    drawBubuEar(ctx, rex, rey, 15.0, 13.8, 0.42, 3.8, 7.6, 6.4, -1.0, 1.5);
  } else {
    ctx.fillStyle = ink;
    oval(ctx, lex, ley, 16.2, 17.4, -0.18);
    oval(ctx, rex, rey, 15.0, 13.8, 0.42);
  }

  if (!isBubu) {
    ctx.save();
    ctx.translate(114 + spec.collarDx, 80 + spec.collarDy);
    ctx.scale(spec.collarSx, spec.collarSy);
    ctx.translate(-114, -80);
    ctx.fillStyle = ink;
    ctx.fill(collarPath);
    ctx.restore();
  }

  ctx.save();
  if (spec.headDy !== 0) ctx.translate(0, spec.headDy);
  ctx.fillStyle = colors[character].fur;
  ctx.fill(spec.head.fill);

  ctx.save();
  ctx.clip(spec.head.fill);
  if (spec.headDy !== 0) ctx.translate(0, -spec.headDy);
  ctx.fillStyle = colors[character].blush;
  oval(ctx, spec.blush[0], spec.blush[1], 14.0, 14.0, -0.15);
  oval(ctx, spec.blush[2], spec.blush[3], 13.2, 13.4, 0.12);
  ctx.restore();

  ctx.strokeStyle = ink;
  ctx.lineWidth = outlineWidth;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.stroke(isBubu ? spec.head.bubuStroke : spec.head.fill);
  ctx.restore();

  ctx.save();
  ctx.translate(spec.faceDx, spec.faceDy);
  if (spec.face === 'stretch') {
    ctx.strokeStyle = ink;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 3.8;
    ctx.stroke(stretchBrowsPath);
    ctx.lineWidth = 5.2;
    ctx.stroke(stretchEyesPath);
    ctx.lineWidth = 3.5;
    ctx.stroke(stretchMouthPath);
  } else {
    ctx.fillStyle = underEyeShade[character];
    oval(ctx, 106.5, 115.0, 6.2, 2.3, -0.32);
    oval(ctx, 156.2, 102.6, 5.8, 2.1, -0.06);

    ctx.strokeStyle = ink;
    ctx.lineCap = 'round';
    const isStart = spec.face === 'exhaleStart';
    ctx.lineWidth = 3.8;
    ctx.stroke(isStart ? exhaleStartEyesUpper : restEyesUpper);
    ctx.lineWidth = 3.2;
    ctx.stroke(isStart ? exhaleStartEyesLower : restEyesLower);

    ctx.fillStyle = mouthFill[character];
    if (spec.face === 'exhaleStart') {
      ctx.fill(exhaleStartMouthFill);
      ctx.lineWidth = 3.5;
      ctx.stroke(exhaleStartMouthFill);
      ctx.lineWidth = 3.0;
      ctx.stroke(exhaleStartLip);
    } else {
      ctx.fill(restMouthFill);
      ctx.lineWidth = 3.6;
      ctx.stroke(restMouthFill);
      ctx.lineWidth = 3.0;
      ctx.stroke(restLip);
    }
  }
  ctx.restore();
}

function drawStretchArtwork(ctx: CanvasRenderingContext2D, character: Character, frame: number): HeadHitArea {
  const clampedFrame = clamp(Math.round(frame), 0, 28);
  const spec = specForFrame(clampedFrame);
  ctx.save();
  ctx.translate(artworkX + frameSize * artworkScale, artworkY);
  ctx.scale(-artworkScale, artworkScale);
  // 像素索引 (x, y) 的 Canvas 2D 几何中心位于 (x + 0.5, y + 0.5)。
  ctx.translate(0.5, 0.5);

  drawRightArmBehindTorso(ctx, character, spec.armPose, spec.armDy);
  drawTorsoAndFeet(ctx, character, spec.body, spec.bodyDy);
  drawRightChestCrease(ctx, spec.armPose, spec.armDy);
  drawLeftArmBehindHead(ctx, character, spec.armPose, spec.armDy);
  drawHead(ctx, character, spec);
  drawLeftFistInFront(ctx, character, spec.armPose);

  if (spec.tremble !== -1) drawTrembleLines(ctx, spec.tremble);
  if (spec.cloudFrame > 0) drawBreathCloud(ctx, spec.cloudFrame);
  if (clampedFrame >= 13 && clampedFrame <= 27) drawBubbles(ctx, clampedFrame);

  const transform = ctx.getTransform();
  ctx.restore();
  // 帽子锚点用这一帧真实画出来的头形（drawHead 的 head.fill + headDy），而不是给点击判定
  // 用的简化外轮廓：简化轮廓包围盒偏高、偏宽，帽子会悬在头顶上方并显得过大。
  return {
    path: clampedFrame < 12 ? reachingHeadHit : restingHeadHit,
    transform,
    hatSpace: { path: spec.head.fill, transform: transform.translate(0, spec.headDy) },
  };
}

function drawTransition(
  ctx: CanvasRenderingContext2D,
  workstation: Workstation,
  character: Character,
  artwork: StretchArtwork,
  chair: ChairMotion,
): HeadHitArea {
  const { frame, progress, returning } = artwork;
  const handoff = returning ? smoothStep((progress - 0.30) / 0.27) : smoothStep((progress - 0.42) / 0.21);
  const showingArtwork = handoff >= 0.5;
  const pivotX = 312;
  const pivotY = 210;

  ctx.save();
  let hit: HeadHitArea;
  if (showingArtwork) {
    const motion = returning ? clamp((1 - progress) / 0.55) : 1 - smoothStep((progress - 0.43) / 0.57);
    const align = 1 - handoff;
    ctx.translate(
      pivotX - (returning ? 22 : 15) * motion,
      pivotY + (returning ? -10 * align : -6 * align) + 4 * motion,
    );
    ctx.rotate((returning ? -0.05 : -0.055) * motion);
    ctx.scale(1 + 0.05 * align, 1 - 0.06 * align);
    ctx.translate(-pivotX, -pivotY);
    hit = drawStretchArtwork(ctx, character, frame);
  } else {
    const motion = smoothStep(progress / 0.58);
    const scale = 1 - (returning ? 0.11 : 0.075) * motion;
    ctx.translate(
      pivotX + (returning ? 31 : 22) * motion,
      pivotY + (returning ? 8 : 5) * handoff - 4 * motion,
    );
    ctx.rotate((returning ? 0.09 : 0.15) * motion);
    ctx.scale(scale * (1 - 0.04 * handoff), scale * (1 + 0.05 * handoff));
    ctx.translate(-pivotX, -pivotY);
    hit = drawBearScene(ctx, null, null, workstation, character, 'left', stillRub, null,
      { ...chair, camera: identity }, 1, null, true);
  }
  ctx.restore();
  return hit;
}

export function drawStretchFrame(
  ctx: CanvasRenderingContext2D,
  workstation: Workstation,
  character: Character,
  artwork: StretchArtwork,
  chair: ChairMotion,
): HeadHitArea {
  drawSceneChair(ctx, character, chair);
  ctx.save();
  const { a, b, c, d, e, f } = chair.camera;
  ctx.transform(a, b, c, d, e, f);
  const hit = artwork.progress < 1
    ? drawTransition(ctx, workstation, character, artwork, chair)
    : drawStretchArtwork(ctx, character, artwork.frame);
  ctx.restore();
  drawWorkstation(ctx, workstation, character);
  return hit;
}
