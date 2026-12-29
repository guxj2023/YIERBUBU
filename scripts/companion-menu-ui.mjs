// These functions run inside the production menu page. Extend the existing
// desktop mock so layout, focus and action dispatch still use the same IPC.
export function installCompanionMenu() {
  const mock = window.__menuMock;
  Object.assign(mock.state, {
    aiActions: [
      { id: 'aiThink', label: '托腮思考' },
      { id: 'aiType', label: '专注敲键' },
      { id: 'aiRaise', label: '举爪提醒' },
      { id: 'aiCelebrate', label: '开心庆祝' },
      { id: 'aiCrazy', label: '懊恼抓狂' },
    ],
    hat: 'none',
    hatStyle: 'wizard',
    headphones: { enabled: true, model: 'airpodsMax', color: 'purple' },
    scale: 100,
    opacity: 100,
    room: {
      room: 'yierbubu', nickname: '一二', autoJoin: true, joined: true, connected: true,
      joinedRoom: 'yierbubu', joinedNickname: '一二',
    },
  });
  mock.appliedActions = [];
  mock.roomInvokes = [];
  const core = window.__TAURI__.core;
  const invoke = core.invoke;
  core.invoke = async (cmd, args) => {
    const room = mock.state.room;
    switch (cmd) {
      case 'fit_pet_menu':
        await invoke(cmd, args);
        return mock.state.expandLeft;
      case 'apply_pet_menu_action':
        mock.appliedActions.push(args.action);
        return null;
      case 'save_companion_draft':
        mock.state.room = { ...room, room: args.room, nickname: args.nickname };
        break;
      case 'set_companion_auto_join':
        mock.state.room = { ...room, autoJoin: args.autoJoin };
        break;
      case 'join_companion':
        mock.state.room = {
          room: args.room, nickname: args.nickname, autoJoin: args.autoJoin, joined: true,
          connected: false, joinedRoom: args.room, joinedNickname: args.nickname || mock.state.character,
        };
        break;
      case 'leave_companion':
        mock.state.room = { ...room, joined: false, connected: true, joinedRoom: '', joinedNickname: '' };
        break;
      default:
        return invoke(cmd, args);
    }
    mock.roomInvokes.push({ cmd, args });
    return cmd === 'save_companion_draft' ? null : {};
  };
}

export async function checkCompanionMenu() {
  const mock = window.__menuMock;
  const find = selector => document.querySelector(selector);
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const settle = () => new Promise(resolve => requestAnimationFrame(resolve));
  const reset = async patch => {
    Object.assign(mock.state, patch);
    window.dispatchEvent(new Event('focus'));
    await settle();
  };
  const checked = element => element.getAttribute('aria-checked');
  const visible = (root, selector) => [...root.querySelectorAll(selector)].filter(el => el.getClientRects().length);
  const apply = async (selector, key, value) => {
    const item = find(selector);
    const before = mock.appliedActions.length;
    item.click();
    await settle();
    check(mock.appliedActions.length === before + 1 && mock.appliedActions.at(-1)?.[key] === value,
      'Unexpected ' + key + ' action for ' + selector);
    check(!find('#menu-root').hidden && !item.closest('[role="menu"]').hidden, 'Menu closed on ' + selector);
  };
  const input = async (el, value, commit = false) => {
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    if (commit) el.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
  };

  async function checkInteractions() {
    const away = find('#menu-root > #away-trigger');
    const awayMenu = find('#submenu-away');
    check(away && !away.hidden && awayMenu.hidden &&
      !find('#submenu-do [data-interact="sleep"], #submenu-do [data-interact="cellExperiment"]'),
      'Away actions should have their own menu');
    for (const left of [true, false]) {
      await reset({ expandLeft: left });
      find('#interact-trigger').click();
      for (const category of ['eat', 'drink', 'do', 'work']) {
        find('[data-category=' + category + ']').click();
        const panels = [find('#submenu-interact'), find('#submenu-' + category)];
        await Promise.all(panels.flatMap(panel => panel.getAnimations().map(animation => animation.finished)));
        const [parent, child] = panels.map(panel => panel.getBoundingClientRect());
        const gap = left ? parent.left - child.right : child.left - parent.right;
        check(child.width && Math.abs(gap - 4) <= 1,
          'Unexpected submenu gap: ' + category + ' left=' + left + ' gap=' + gap);
      }
    }
    const aiItem = find('#submenu-work button');
    check(aiItem.textContent === '托腮思考' && !aiItem.closest('[hidden]'), 'Missing work submenu');
    aiItem.click();
    const manual = mock.closedActions.at(-1)?.action?.interactAction;
    check(manual?.actionId === 'aiThink' && manual.selectionVersion === 1, 'Manual AI dispatch failed');
    for (const kind of ['cellExperiment', 'sleep']) {
      await reset();
      away.click();
      check(!awayMenu.hidden, 'Away panel did not open');
      awayMenu.querySelector('[data-interact="' + kind + '"]').click();
      check(mock.closedActions.at(-1)?.action?.interact === kind, 'Away menu did not dispatch ' + kind);
    }
  }

  async function checkHats() {
    const row = find('#hat-trigger');
    const panel = find('#submenu-hat');
    const toggle = find('#hat-toggle');
    const options = find('#hat-options');
    const checkOff = () => check(!panel.hidden && checked(toggle) === 'false' && options.hidden
      && !visible(panel, '[data-hat]').length && !panel.querySelector('[data-hat][aria-checked="true"]'),
      'Hat off panel should show only the switch');
    await reset({ hat: 'none', hatStyle: 'wizard' });
    row.click();
    check(row.textContent.trim() === '帽子' && toggle.getAttribute('role') === 'menuitemcheckbox'
      && toggle.querySelector('.menu-toggle-switch'), 'Missing hat switch');
    checkOff();
    await apply('#hat-toggle', 'hat', 'wizard');

    await reset({ hat: 'santa' });
    row.click();
    check(checked(toggle) === 'true' && !options.hidden && getComputedStyle(options).borderTopStyle === 'solid'
      && options.querySelector('.menu-group-label')?.textContent === '款式' && visible(options, '[data-hat]').length === 8
      && checked(options.querySelector('[data-hat="santa"]')) === 'true'
      && options.querySelectorAll('[data-hat][aria-checked="true"]').length === 1, 'Hat on panel mismatch');
    await apply('[data-hat="crown"]', 'hat', 'crown');
    await apply('#hat-toggle', 'hat', 'none');
    mock.state.hat = 'none';
    mock.emit('pet-menu-opened', null);
    await settle();
    checkOff();
  }

  async function checkHeadphones() {
    const panel = find('#submenu-headphones');
    const toggle = find('#headphones-toggle');
    const options = find('#headphones-options');
    const models = () => visible(options, '[data-hp-model]').map(el => el.dataset.hpModel);
    const colors = () => visible(options, '[data-hp-color]').map(el => el.dataset.hpColor);
    const open = async (enabled, model, color) => {
      await reset({ headphones: { enabled, model, color } });
      find('#headphones-trigger').click();
      check(!panel.hidden && checked(toggle) === String(enabled) && options.hidden === !enabled,
        'Unexpected headphones visibility for ' + model);
      if (!enabled) return;
      check(options.querySelector('[data-hp-model][aria-checked="true"]')?.dataset.hpModel === model,
        'Missing selected model ' + model);
      if (color) check(options.querySelector('[data-hp-color][aria-checked="true"]')?.dataset.hpColor === color,
        'Missing selected color ' + color);
    };
    await open(false, 'beihaiBear', 'bear-pink');
    check(toggle.getAttribute('role') === 'menuitemcheckbox' && !models().length && !colors().length,
      'Headphones off panel should show only the switch');
    await apply('#headphones-toggle', 'headphones', true);

    await open(true, 'airpodsMax', 'purple');
    const height = panel.offsetHeight;
    check(panel.querySelectorAll('.menu-toggle').length === 1 && models().join() === 'airpodsMax,earPods,beihaiBear'
      && colors().join() === 'silver,midnight,starlight,blue,purple,orange', 'Headphone models or colors mismatch');
    await apply('[data-hp-model="beihaiBear"]', 'headphoneModel', 'beihaiBear');
    await open(true, 'airpodsMax', 'purple');
    await apply('[data-hp-color="blue"]', 'headphoneColor', 'blue');
    await open(true, 'airpodsMax', 'purple');
    await apply('#headphones-toggle', 'headphones', false);
    await open(true, 'beihaiBear', 'bear-pink');
    check(panel.offsetHeight === height && colors().length === 4, 'Bear panel mismatch');
    await open(true, 'earPods', '');
    check(panel.offsetHeight === height && models().length === 3 && !colors().length
      && options.querySelector('.menu-color-empty')?.textContent === '这个型号没有配色', 'EarPods panel mismatch');
  }

  async function checkSliders() {
    for (const [kind, min, max, value] of [['scale', '25', '150', '80'], ['opacity', '10', '100', '30']]) {
      await reset();
      find('#' + kind + '-trigger').click();
      const slider = find('#' + kind + '-slider');
      const number = find('#' + kind + '-number');
      check(slider.min === min && slider.max === max && number.value === '100', kind + ' slider bounds mismatch');
      await input(slider, value);
      check(mock.appliedActions.at(-1)?.[kind] === Number(value) && number.value === value
        && !find('#submenu-' + kind).hidden, kind + ' slider apply mismatch');
      if (kind !== 'scale') continue;
      await input(number, '120');
      check(mock.appliedActions.at(-1)?.scale === 120 && slider.value === '120', 'Scale number apply mismatch');
      await input(number, '999', true);
      check(mock.appliedActions.at(-1)?.scale === 150 && slider.value === '150' && number.value === '150',
        'Scale clamp mismatch');
    }
  }

  async function checkRoom() {
    await reset();
    const panel = find('#room-section');
    const code = find('#room-code');
    const nick = find('#room-nick');
    const auto = find('#room-auto');
    const action = find('#room-action');
    const click = async button => {
      button.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
      await settle();
    };
    const rect = () => {
      const { left, top, width, height } = action.getBoundingClientRect();
      return [left, top, width, height];
    };
    const position = rect();
    const backgrounds = new Map();
    const checkAction = (label, disabled = false) => {
      const color = getComputedStyle(action).backgroundColor;
      if (!backgrounds.has(label)) backgrounds.set(label, color);
      check(!panel.hidden && panel.querySelectorAll('button:not([role="switch"])').length === 1
        && !find('#room-note') && find('#room-error').hidden && action.textContent === label
        && action.disabled === disabled && color === backgrounds.get(label)
        && position[2] > 0 && rect().join() === position.join(), 'Unexpected room action or position: ' + label);
    };
    checkAction('退出房间');
    check(panel.closest('#menu-root') && !find('#menu-root').hidden && !find('#room-trigger, #submenu-room')
      && code.value === 'yierbubu' && nick.value === '一二' && checked(auto) === 'true'
      && panel.querySelectorAll('.menu-text-input').length === 2 && !panel.querySelector('[data-action="roomSettings"]'),
      'Room panel initial state mismatch');
    await input(code, 'newroom');
    await input(nick, '布布');
    checkAction('退出房间');
    const draft = mock.roomInvokes.at(-1);
    check(action.title === '退出「yierbubu」' && draft.cmd === 'save_companion_draft'
      && draft.args.room === 'newroom' && draft.args.nickname === '布布', 'Room draft auto-save mismatch');
    await input(code, '   ');
    checkAction('退出房间');
    await click(action);
    checkAction('加入房间', true);
    await input(code, 'newroom');
    for (const enabled of [false, true]) {
      await click(auto);
      const write = mock.roomInvokes.at(-1);
      check(checked(auto) === String(enabled) && write.cmd === 'set_companion_auto_join' && write.args.autoJoin === enabled,
        'Room auto-join toggle mismatch');
    }
    await click(action);
    checkAction('退出房间');
    const join = mock.roomInvokes.at(-1);
    check(join.cmd === 'join_companion' && join.args.room === 'newroom' && join.args.nickname === '布布'
      && join.args.autoJoin === true && code.value === 'newroom' && nick.value === '布布', 'Room join mismatch');
    mock.state.room.connected = true;
    mock.emit('pet-menu-opened', null);
    await settle();
    checkAction('退出房间');
    check(action.title === '退出「newroom」' && checked(auto) === 'true', 'Room connected state mismatch');
    await click(action);
    checkAction('加入房间');
    check(backgrounds.get('退出房间') !== backgrounds.get('加入房间'), 'Join and leave need distinct colors');
    check(mock.roomInvokes.at(-1)?.cmd === 'leave_companion' && code.value === 'newroom' && nick.value === '布布',
      'Room leave mismatch');
  }

  await checkInteractions();
  const before = mock.closedActions.length;
  await checkHats();
  await checkHeadphones();
  await checkSliders();
  await checkRoom();
  check(mock.closedActions.length === before, 'Live adjustments and room controls should not close the menu');
}
