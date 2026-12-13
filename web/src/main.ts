import './styles/base.css';
import './styles/board.css';
import './styles/art.css';
import './styles/scene.css';
import './styles/fry.css';
import './styles/counter.css';
import { App } from './ui/app';

const root = document.getElementById('app')!;
// 세로 화면 안내(CSS가 세로일 때만 보여 줍니다)
const hint = document.createElement('div');
hint.className = 'rotate-hint';
hint.innerHTML = '<i></i><b>휴대폰을 가로로 돌려 주세요</b><small>주방은 가로 화면이에요</small>';
document.body.appendChild(hint);
try {
  new App(root);
} catch (err) {
  root.innerHTML = `<pre style="color:#c00;padding:16px">${String(err)}</pre>`;
  throw err;
}
