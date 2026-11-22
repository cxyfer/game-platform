import '@platform/ui-kit/tokens.css';
import '@platform/ui-kit/kit.css';
import './styles/app.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app/App';
import { loadGames } from './games';

void import('./fonts');

// 遊戲在開機時載入（ADR-0005）；入口檔已由伺服器 modulepreload，和平台的 JS 並行下載
await loadGames();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
