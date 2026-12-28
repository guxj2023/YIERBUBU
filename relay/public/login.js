import { sharecode, trackComposition } from './shared.js';

const form = document.getElementById('login');
const password = document.getElementById('password');
const isComposing = trackComposition(password);
const toggle = document.getElementById('toggle');
const button = document.getElementById('submit');
const feedback = document.getElementById('feedback');
const query = sharecode() ? '?sharecode=' + encodeURIComponent(sharecode()) : '';

// 旧书签可能带 admin 或 token，后续页面只保留网关分享码。
history.replaceState(null, '', '/' + query);
if (window.isSecureContext) button.disabled = false;
else feedback.textContent = '请通过 HTTPS 打开工作台。';

toggle.addEventListener('click', () => {
  const show = password.type === 'password';
  password.type = show ? 'text' : 'password';
  toggle.textContent = show ? '隐藏' : '显示';
  toggle.setAttribute('aria-pressed', String(show));
  password.focus();
});

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (button.disabled || isComposing()) return;
  button.disabled = true;
  button.textContent = '正在登录…';
  feedback.textContent = '';
  try {
    const res = await fetch('/admin/session' + query, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: password.value }),
      cache: 'no-store', redirect: 'error',
    });
    if (res.status === 401) {
      const result = await res.json().catch(() => null);
      feedback.textContent = result?.code === 'password_mismatch'
        ? '密码与当前中继不匹配，请重新输入。' : '登录请求被拒绝，请检查工作台入口。';
    } else if ([400, 403, 405, 413, 415].includes(res.status)) {
      feedback.textContent = '登录请求异常，请检查网关和中继版本。';
    } else if (res.status === 429) feedback.textContent = '尝试次数过多，请稍后再试。';
    else if (res.status !== 204) feedback.textContent = '工作台暂时无法登录，请稍后再试。';
    else {
      // 检查网关是否放行了会话 Cookie，避免成功后循环回到登录页。
      const notes = await fetch('/notes' + query, { cache: 'no-store', redirect: 'error' });
      if (notes.ok && (await notes.json()).ok) {
        password.value = '';
        location.replace('/' + query);
        return;
      }
      feedback.textContent = '登录未能保持，请检查浏览器和网关的 Cookie 设置。';
    }
  } catch {
    feedback.textContent = '连接失败，请检查网络后重试。';
  }
  password.value = '';
  password.focus();
  button.textContent = '登录';
  button.disabled = false;
});
