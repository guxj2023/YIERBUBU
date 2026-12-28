import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const built = await esbuild.build({
  stdin: {
    contents: `
      export * from './src/headphoneState.ts';
      export { SceneAccessories } from './src/sceneAccessories.ts';
      export { MusicMotion, musicPose } from './src/musicMotion.ts';
      export * from './src/accessories.ts';
      export { validateVectorPack } from './src/characters/vector/schema.ts';
    `,
    resolveDir: rootDir,
    loader: 'ts',
  },
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
  target: 'node20',
});
const modUrl = `data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`;
const {
  HEADPHONE_PUT_ON_MS,
  HEADPHONE_TAKE_OFF_MS,
  EARPODS_PUT_ON_MS,
  EARPODS_TAKE_OFF_MS,
  EARPODS_MODEL_ID,
  BEIHAI_BEAR_MODEL_ID,
  BEIHAI_BEAR_COLORS,
  resolveBeihaiBearColor,
  headphonePreference,
  HeadphoneController,
  SceneAccessories,
  MusicMotion,
  musicPose,
  actionRequiresHeadphonesOff,
  AIRPODS_MAX_COLORS,
  BUILTIN_AIRPODS_MAX_ID,
  defaultAirPodsMaxColorFor,
  resolveAirPodsMaxColor,
  builtinAccessoriesFor,
  validateVectorPack,
} = await import(modUrl);

// Reuse per-member lookups during handoff, invalidate on the next preference event.
{
  const scene = new SceneAccessories();
  const accessories = { 'pack:a:hat': { enabled: true }, 'pack:b:hat': { enabled: false } };
  scene.initialize({ accessories }, 0, false);
  const first = scene.forMember('pack', 'a');
  assert.equal(first.hat.enabled, true);
  assert.equal(scene.forMember('pack', 'a'), first);
  assert.equal(scene.forMember('pack', 'b').hat.enabled, false);
  assert.equal(scene.forMember('other', 'a'), null);
  assert.equal(scene.update({ accessories: {} }, true, false, false), 'redraw');
  assert.equal(scene.forMember('pack', 'a'), null);
  assert.equal(scene.update({ headphones: true }, false, true, false), 'none');
  assert.equal(scene.headphones.phase, 'off');
  assert.equal(scene.headphones.onBlockerFinished(100, false), true);
}

// 1. Action classification: wear-compatible vs must-take-off
for (const keep of ['phone', 'tea', 'boba', 'cola', 'noodle', 'drumstick', 'cookie', 'whistle', 'nosePick', 'nuzzle', 'cheekKiss', 'aiThink', 'aiType', 'aiRaise', 'aiCelebrate', 'aiCrazy']) {
  assert.equal(actionRequiresHeadphonesOff(keep), false, `${keep} should keep wearing headphones`);
}
for (const off of ['cheekRub', 'stretch', 'headStack', 'makeup', 'fishing', 'sleep']) {
  assert.equal(actionRequiresHeadphonesOff(off), true, `${off} needs headphones off during the main pose`);
}

// A worn pair stays on for the peek. The visitor knocks it off before landing.
{
  const hp = new HeadphoneController();
  hp.initFromPreference(true, 0, false, 'purple');
  const action = { kind: 'idle', idleKind: 'headStack', manual: true };
  assert.equal(hp.requestTakeOffFor(action, HEADPHONE_PUT_ON_MS), false);
  assert.deepEqual(hp.frameState(), { kind: 'wearing', color: 'purple' });
  assert.equal(hp.pending, null);
  hp.resetToOff();
  assert.equal(hp.onBlockerFinished(3000, true), false);
  assert.equal(hp.onBlockerFinished(8000, false), true);
  hp.advance(8000 + HEADPHONE_PUT_ON_MS);
  assert.deepEqual(hp.frameState(), { kind: 'wearing', color: 'purple' });
}

// 2. Startup persistence: waits for entrance animation, then automatically puts on headphones
{
  const hp = new HeadphoneController();
  hp.initFromPreference(true, 0, true);
  assert.equal(hp.desired, true);
  assert.equal(hp.phase, 'off');
  assert.equal(hp.pausedForBlocker, true);
  assert.equal(hp.frameState(), null);

  assert.equal(hp.onBlockerFinished(3000, false), true);
  assert.equal(hp.phase, 'puttingOn');
  assert.deepEqual(hp.frameState(), { kind: 'transition', progress: 0, reverse: false, color: null });

  hp.advance(3000 + HEADPHONE_PUT_ON_MS / 2);
  assert.equal(hp.phase, 'puttingOn');
  assert.ok(hp.progress > 0.45 && hp.progress < 0.55);

  const done = hp.advance(3000 + HEADPHONE_PUT_ON_MS);
  assert.equal(done.changed, true);
  assert.equal(hp.phase, 'wearing');
  assert.equal(hp.isVisiblyWorn(), true);
  assert.deepEqual(hp.frameState(), { kind: 'wearing', color: null });
}

// 3. Mid-transition smooth reversal (puttingOn -> takingOff -> puttingOn)
{
  const hp = new HeadphoneController();
  hp.setDesired(true, 0, false);
  hp.advance(HEADPHONE_PUT_ON_MS * 0.5);
  const mid = hp.progress;
  assert.ok(mid > 0.45 && mid < 0.55);

  hp.setDesired(false, HEADPHONE_PUT_ON_MS * 0.5, false);
  assert.equal(hp.phase, 'takingOff');
  assert.equal(hp.progress, mid);

  // Remaining take-off duration scales by current progress
  const res = hp.advance(HEADPHONE_PUT_ON_MS * 0.5 + HEADPHONE_TAKE_OFF_MS * mid);
  assert.equal(res.changed, true);
  assert.equal(hp.phase, 'off');
  assert.equal(hp.progress, 0);
}

// 4. Blocking action (stretch / cheekRub / makeup / long idle / restReminder) -> take off -> run -> put back on
{
  const hp = new HeadphoneController();
  hp.setDesired(true, 0, false);
  hp.advance(HEADPHONE_PUT_ON_MS);
  assert.equal(hp.phase, 'wearing');

  const mustWait = hp.requestTakeOffFor({ kind: 'idle', idleKind: 'stretch', manual: false }, 2000);
  assert.equal(mustWait, true);
  assert.equal(hp.phase, 'takingOff');
  assert.equal(hp.pausedForBlocker, true);

  const done = hp.advance(2000 + HEADPHONE_TAKE_OFF_MS);
  assert.equal(hp.phase, 'off');
  assert.deepEqual(done.readyAction, { kind: 'idle', idleKind: 'stretch', manual: false });

  // While stretch is running, stillBlocked=true keeps headphones off
  assert.equal(hp.onBlockerFinished(5000, true), false);
  assert.equal(hp.phase, 'off');

  // Once stretch finishes, automatically puts headphones back on
  assert.equal(hp.onBlockerFinished(8000, false), true);
  assert.equal(hp.phase, 'puttingOn');
}

// 5. User keyboard/mouse input during auto-idle take-off cancels pending idle & smoothly puts headphones back on
{
  const hp = new HeadphoneController();
  hp.setDesired(true, 0, false);
  hp.advance(HEADPHONE_PUT_ON_MS);

  hp.requestTakeOffFor({ kind: 'idle', idleKind: 'sleep', manual: false }, 3000);
  hp.advance(3000 + HEADPHONE_TAKE_OFF_MS * 0.4);
  const progressAtCancel = hp.progress;

  assert.equal(hp.cancelAutoPending(3000 + HEADPHONE_TAKE_OFF_MS * 0.4), true);
  assert.equal(hp.pending, null);
  assert.equal(hp.phase, 'puttingOn');
  assert.equal(hp.progress, progressAtCancel);

  hp.advance(3000 + HEADPHONE_TAKE_OFF_MS * 0.4 + HEADPHONE_PUT_ON_MS);
  assert.equal(hp.phase, 'wearing');
}

// 6. Manual menu action take-off (e.g. manual makeup) is NOT cancelled by cancelAutoPending,
//    while cancelPendingIdle cancels superseded manual idle or restReminder take-offs (not switch/exit).
{
  const hp = new HeadphoneController();
  hp.setDesired(true, 0, false);
  hp.advance(HEADPHONE_PUT_ON_MS);

  hp.requestTakeOffFor({ kind: 'idle', idleKind: 'makeup', manual: true }, 3000);
  assert.equal(hp.cancelAutoPending(3200), false);
  assert.equal(hp.phase, 'takingOff');
  // An input event may arrive after the deadline and before the next animation frame.
  assert.equal(hp.cancelAutoPending(3000 + HEADPHONE_TAKE_OFF_MS + 1), false);
  const done = hp.advance(3000 + HEADPHONE_TAKE_OFF_MS + 2);
  assert.deepEqual(done.readyAction, { kind: 'idle', idleKind: 'makeup', manual: true });
  assert.equal(hp.advance(5000).readyAction, null);

  hp.onBlockerFinished(5100, false);
  hp.advance(5100 + HEADPHONE_PUT_ON_MS);
  assert.equal(hp.phase, 'wearing');

  // Rest reminder take-off resists auto-cancel on input, but reverses cleanly when superseded by a compatible menu action.
  assert.equal(hp.requestTakeOffFor({ kind: 'restReminder' }, 8000), true);
  hp.advance(8000 + HEADPHONE_TAKE_OFF_MS * 0.5);
  assert.equal(hp.cancelAutoPending(8000 + HEADPHONE_TAKE_OFF_MS * 0.5), false);
  assert.equal(hp.phase, 'takingOff');
  hp.cancelPendingIdle(8000 + HEADPHONE_TAKE_OFF_MS * 0.5);
  assert.equal(hp.pending, null);
  assert.equal(hp.phase, 'puttingOn');
  hp.advance(8000 + HEADPHONE_TAKE_OFF_MS * 0.5 + HEADPHONE_PUT_ON_MS);
  assert.equal(hp.phase, 'wearing');

  // Character switch and exit take-offs cannot be cancelled by cancelPendingIdle.
  assert.equal(hp.requestTakeOffFor({ kind: 'characterSwitch' }, 11000), true);
  hp.cancelPendingIdle(11200);
  assert.deepEqual(hp.pending, { kind: 'characterSwitch' });
  assert.equal(hp.phase, 'takingOff');
}

// 7. Character switch and Exit take-off handoff
{
  const hp = new HeadphoneController();
  hp.setDesired(true, 0, false);
  hp.advance(HEADPHONE_PUT_ON_MS);

  assert.equal(hp.requestTakeOffFor({ kind: 'characterSwitch' }, 4000), true);
  const swDone = hp.advance(4000 + HEADPHONE_TAKE_OFF_MS);
  assert.deepEqual(swDone.readyAction, { kind: 'characterSwitch' });
  // Partner arrives and puts headphones on automatically
  assert.equal(hp.onBlockerFinished(9000, false), true);
  hp.advance(9000 + HEADPHONE_PUT_ON_MS);
  assert.equal(hp.phase, 'wearing');

  // Exit takes off headphones and does NOT mark pausedForBlocker
  assert.equal(hp.requestTakeOffFor({ kind: 'exit' }, 12000), true);
  assert.equal(hp.pausedForBlocker, false);
  const exDone = hp.advance(12000 + HEADPHONE_TAKE_OFF_MS);
  assert.deepEqual(exDone.readyAction, { kind: 'exit' });
}

// 8. Apple 6-color AirPods Max registry + default fallback when color has never been saved
{
  assert.deepEqual(
    AIRPODS_MAX_COLORS.map((c) => c.id),
    ['silver', 'midnight', 'starlight', 'blue', 'purple', 'orange'],
  );
  assert.equal(defaultAirPodsMaxColorFor('一二'), 'silver');
  assert.equal(defaultAirPodsMaxColorFor('布布'), 'midnight');
  assert.equal(resolveAirPodsMaxColor('一二', null), 'silver');
  assert.equal(resolveAirPodsMaxColor('布布', undefined), 'midnight');
  assert.equal(resolveAirPodsMaxColor('一二', 'orange'), 'orange');
  assert.equal(resolveAirPodsMaxColor('布布', 'starlight'), 'starlight');
  assert.equal(builtinAccessoriesFor('一二')[0].id, BUILTIN_AIRPODS_MAX_ID);
  assert.equal(builtinAccessoriesFor('一二')[0].defaultVariant, 'silver');
  assert.equal(builtinAccessoriesFor('布布')[0].defaultVariant, 'midnight');

  // Builtin hat is exposed as a regular accessory with style variants.
  const builtinAccs = builtinAccessoriesFor('一二');
  assert.equal(builtinAccs.length, 2);
  const hatAcc = builtinAccs.find((a) => a.id === 'hat');
  assert.ok(hatAcc, 'builtin hat accessory missing');
  assert.equal(hatAcc.label, '帽子');
  assert.equal(hatAcc.defaultEnabled, false);
  assert.equal(hatAcc.defaultVariant, 'huangdi');
  assert.equal(hatAcc.variantLabel, '款式');
  assert.deepEqual(
    hatAcc.variants.map((v) => v.id),
    ['huangdi', 'mian', 'beanie', 'crown', 'graduation', 'santa', 'wizard', 'magician'],
  );

  const hp = new HeadphoneController();
  hp.initFromPreference(true, 0, false, null);
  assert.equal(hp.configuredColor, null);
  hp.configuredColor = 'purple';
  hp.advance(HEADPHONE_PUT_ON_MS);
  assert.deepEqual(hp.frameState(), { kind: 'wearing', color: 'purple' });
}

// EarPods share the saved switch but never inherit or overwrite the Max color.
{
  assert.deepEqual(headphonePreference({}, true), { enabled: true, model: BUILTIN_AIRPODS_MAX_ID, color: null });
  assert.deepEqual(headphonePreference({
    'builtin:airpodsMax': { enabled: false, model: 'unknown', variant: 'unknown' },
  }, true), { enabled: false, model: BUILTIN_AIRPODS_MAX_ID, color: null });
  assert.deepEqual(headphonePreference({
    'builtin:airpodsMax': { enabled: true, model: EARPODS_MODEL_ID, variant: 'orange' },
  }), { enabled: true, model: EARPODS_MODEL_ID, color: 'orange' });
  for (const character of ['一二', '布布']) {
    const [acc] = builtinAccessoriesFor(character);
    assert.equal(acc.defaultModel, BUILTIN_AIRPODS_MAX_ID);
    assert.deepEqual(acc.models.map(m => m.id), [BUILTIN_AIRPODS_MAX_ID, EARPODS_MODEL_ID, BEIHAI_BEAR_MODEL_ID]);
  }
  const hp = new HeadphoneController();
  hp.initFromPreference(true, 0, false, 'orange', EARPODS_MODEL_ID);
  let t = EARPODS_PUT_ON_MS / 2;
  hp.advance(t);
  assert.deepEqual(hp.frameState(), { kind: 'transition', model: 'earPods', progress: 0.5, reverse: false });
  hp.setDesired(false, t, false);
  hp.advance(t += EARPODS_TAKE_OFF_MS / 4);
  assert.equal(hp.progress, 0.25);
  hp.setDesired(true, t, false);
  hp.advance(t += EARPODS_PUT_ON_MS);
  assert.deepEqual(hp.frameState(), { kind: 'wearing', model: 'earPods' });
  const stack = { kind: 'idle', idleKind: 'headStack', manual: true };
  assert.equal(hp.requestTakeOffFor(stack, t), false);
  assert.equal(hp.isWearingEarPods(), true);
  assert.equal(hp.pending, null);
  hp.resetToOff();
  assert.equal(hp.onBlockerFinished(t, true), false);
  assert.equal(hp.onBlockerFinished(t, false), true);
  hp.advance(t += EARPODS_PUT_ON_MS);
  hp.configuredModel = BUILTIN_AIRPODS_MAX_ID;
  hp.setDesired(true, t, false);
  assert.deepEqual(hp.frameState(), { kind: 'transition', model: 'earPods', progress: 1, reverse: true });
  hp.advance(t += EARPODS_TAKE_OFF_MS);
  assert.equal(hp.onBlockerFinished(t, false), true);
  hp.advance(t += HEADPHONE_PUT_ON_MS);
  assert.deepEqual(hp.frameState(), { kind: 'wearing', color: 'orange' });
}

// Switching back mid-removal reverses the same pair. Exit still waits for the visible model.
{
  const hp = new HeadphoneController();
  hp.initFromPreference(true, 0, false, 'purple', EARPODS_MODEL_ID);
  let t = EARPODS_PUT_ON_MS;
  hp.advance(t);
  hp.configuredModel = BUILTIN_AIRPODS_MAX_ID;
  hp.setDesired(true, t, false);
  hp.configuredModel = EARPODS_MODEL_ID;
  hp.setDesired(true, t += EARPODS_TAKE_OFF_MS / 2, false);
  assert.deepEqual(hp.frameState(), { kind: 'transition', model: EARPODS_MODEL_ID, progress: 0.5, reverse: false });
  hp.finishTransition();
  assert.equal(hp.isWearingEarPods(), true);
  hp.configuredModel = BUILTIN_AIRPODS_MAX_ID;
  hp.setDesired(true, t, false);
  assert.equal(hp.requestTakeOffFor({ kind: 'exit' }, t + 1), true);
  assert.equal(hp.advance(t + HEADPHONE_TAKE_OFF_MS).readyAction, null);
  assert.deepEqual(hp.advance(t + EARPODS_TAKE_OFF_MS).readyAction, { kind: 'exit' });
  assert.equal(hp.onBlockerFinished(t + EARPODS_TAKE_OFF_MS, false), false);
}

// All four Beihai styles share Max timing, with independent colors during model changes.
{
  assert.equal(resolveBeihaiBearColor('一二', 'purple'), 'bear-pink');
  assert.equal(resolveBeihaiBearColor('布布', null), 'bear-black');
  const prefs = { 'builtin:airpodsMax': { enabled: true, model: BEIHAI_BEAR_MODEL_ID, variant: 'purple' } };
  assert.equal(headphonePreference(prefs).color, null);
  for (const { id } of BEIHAI_BEAR_COLORS) {
    prefs['builtin:beihaiBear'] = { enabled: true, variant: id };
    const { enabled, model, color } = headphonePreference(prefs);
    assert.deepEqual({ enabled, model, color }, { enabled: true, model: BEIHAI_BEAR_MODEL_ID, color: id });
    const hp = new HeadphoneController();
    hp.initFromPreference(enabled, 0, false, color, model);
    hp.advance(HEADPHONE_PUT_ON_MS / 2);
    assert.deepEqual(hp.frameState(), { kind: 'transition', progress: 0.5, reverse: false, model, color });
    hp.advance(HEADPHONE_PUT_ON_MS);
    assert.deepEqual(hp.frameState(), { kind: 'wearing', model, color });
    hp.configuredModel = BUILTIN_AIRPODS_MAX_ID;
    hp.configuredColor = 'purple';
    hp.setDesired(true, HEADPHONE_PUT_ON_MS, false);
    hp.advance(HEADPHONE_PUT_ON_MS + HEADPHONE_TAKE_OFF_MS / 2);
    assert.deepEqual(hp.frameState(), { kind: 'transition', progress: 0.5, reverse: true, model, color });
    const t = HEADPHONE_PUT_ON_MS + HEADPHONE_TAKE_OFF_MS;
    hp.advance(t);
    assert.equal(hp.onBlockerFinished(t, false), true);
    hp.advance(t + HEADPHONE_PUT_ON_MS);
    assert.deepEqual(hp.frameState(), { kind: 'wearing', color: 'purple' });
  }
}

// 9. External vector character pack can register non-headphone accessories with color variants
{
  const model = {
    viewBox: [0, 0, 240, 200],
    seat: { x: 120, y: 150 },
    scale: 2,
    palette: { fur: '#ffffff', ink: '#48241c' },
    layers: [
      { id: 'head', z: 'front', shapes: [{ commands: [['M', 60, 40], ['L', 180, 40], ['L', 180, 140], ['L', 60, 140], ['Z']], fill: 'fur', stroke: 'ink' }] },
    ],
    anchors: {
      leftShoulder: { x: 80, y: 150 },
      rightShoulder: { x: 160, y: 150 },
      leftEye: { x: 95, y: 100 },
      rightEye: { x: 145, y: 100 },
      leftPalmOrigin: { x: 75, y: 175 },
      rightPalmOrigin: { x: 165, y: 175 },
    },
    arms: { width: 20, maxReach: 120, fill: 'fur', stroke: 'ink' },
    accessories: [
      {
        id: 'strawHat',
        label: '小草帽',
        z: 'overlay',
        layerId: 'head',
        defaultVariant: 'sunny',
        variants: [
          { id: 'sunny', label: '阳光黄', swatch: '#f3d27a', palette: { hatFill: '#f3d27a' } },
          { id: 'mint', label: '薄荷绿', swatch: '#9cd8c2', palette: { hatFill: '#9cd8c2' } },
        ],
        shapes: [{ commands: [['M', 70, 38], ['L', 170, 38], ['L', 150, 14], ['L', 90, 14], ['Z']], fill: 'hatFill', stroke: 'ink' }],
      },
    ],
  };
  const manifest = {
    apiVersion: 1,
    id: 'test.accpack',
    name: '配饰包测试',
    version: '1.0.0',
    author: 'Tester',
    members: [
      { id: 'a', name: '甲', model: 'characters/a.json' },
      { id: 'b', name: '乙', model: 'characters/b.json' },
    ],
  };
  const res = validateVectorPack(manifest, { 'characters/a.json': model, 'characters/b.json': model });
  assert.equal(res.ok, true, `vector pack should validate: ${JSON.stringify(res.ok ? [] : res.issues)}`);
  assert.equal(res.value.models['characters/a.json'].accessories?.length, 1);
  assert.equal(res.value.models['characters/a.json'].accessories?.[0].variants?.length, 2);

  const incomplete = structuredClone(model);
  delete incomplete.accessories[0].variants[1].palette;
  const models = { 'characters/a.json': incomplete, 'characters/b.json': model };
  const missing = validateVectorPack(manifest, models);
  assert.equal(missing.ok, false, 'A color defined only in a sibling variant cannot be used');
  assert.ok(missing.issues.some(issue => issue.code === 'ERR_UNKNOWN_PALETTE_COLOR'
    && issue.field.endsWith('accessories[0].shapes[0].fill')));
  incomplete.palette.hatFill = '#aabbcc';
  assert.equal(validateVectorPack(manifest, models).ok, true, 'Model palette supplies missing colors');
}

// Music uses a continuous phase, including a pause that is reversed mid-fade.
{
  const motion = new MusicMotion();
  assert.equal(motion.amount(500), 0);
  assert.equal(motion.transitionDelay(true, 500), 800);
  motion.setActive(true, 500);
  assert.equal(motion.amount(800), 0.5);
  assert.equal(motion.amount(1100), 1);
  motion.setActive(false, 1500);
  assert.equal(motion.transitionDelay(false, 1500), 200);
  assert.equal(motion.transitionDelay(true, 1640), 0);
  assert.equal(motion.amount(1640), 0.5);
  motion.setActive(true, 1640);
  assert.equal(motion.amount(1640), 0.5);
  assert.equal(motion.seconds(1640), 1.14);
  motion.setActive(false, 3000);
  assert.equal(motion.amount(3280), 0);
  motion.setActive(true, 4000);
  assert.equal(motion.seconds(4000), 0);
  motion.reset();
  assert.equal(motion.active, false);
  assert.equal(motion.amount(4600), 0);
  assert.equal(motion.transitionDelay(true, 4600), 800);

  // Keep the same seat height through every beat, including fades and typing.
  for (let i = 0; i < 432; i++) {
    for (const inputs of [[1, 0, 0, 0], [1, 1, 0, 0], [.5, .3, .4, .2]]) {
      const yier = musicPose('一二', i / 30, ...inputs);
      const bubu = musicPose('布布', i / 30, ...inputs);
      assert.equal(yier.y, bubu.y);
      assert.ok(Math.abs(yier.y) < 7);
    }
  }

  for (const member of ['一二', '布布']) {
    const pose = (time, typing = 0, mouse = 0, rapid = 0) =>
      musicPose(member, time, 1, typing, mouse, rapid);
    const base = Math.abs(pose(.3).tilt);
    assert.ok(base > 1);
    assert.ok(Math.abs(pose(.3, 0, 1).tilt) < base);
    assert.ok(Math.abs(pose(.3, 1).tilt) < Math.abs(pose(.3, 0, 1).tilt));
    assert.ok(Math.abs(pose(.3, 1, 0, 1).tilt) < Math.abs(pose(.3, 1).tilt));
    assert.equal(pose(3.8).lid, 1);
    assert.equal(pose(3.8, 1).lid, 0);
    assert.equal(musicPose(member, 1, 1, 0, 0, 0).notesAt, 1);
    for (const key of ['tilt', 'bob', 'x', 'y', 'lean', 'lid']) {
      assert.ok(Math.abs(pose(14.39999)[key] - pose(14.40001)[key]) < .01, key);
    }
  }
}

console.log('PASS headphones, music motion & plugin accessories (6 Max colors, 4 Beihai styles, EarPods, transitions, external packs)');
