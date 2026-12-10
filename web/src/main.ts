import './styles/base.css';
import './styles/board.css';
import './styles/art.css';
import './styles/scene.css';
import './styles/fry.css';
import './styles/counter.css';
import { App } from './ui/app';

const root = document.getElementById('app')!;
try {
  new App(root);
} catch (err) {
  root.innerHTML = `<pre style="color:#c00;padding:16px">${String(err)}</pre>`;
  throw err;
}
