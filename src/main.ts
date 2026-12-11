import './ui/styles.css';
import { App } from './app/app.ts';

const app = new App();
// 開発サーバーでだけ、確認用に参照できるようにする（本番ビルドには残らない）
if (import.meta.env.DEV) (window as unknown as { __app: App }).__app = app;
