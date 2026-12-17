import './styles.css';
import { App } from './app';

const app = new App();

// удобно для отладки в консоли браузера
(window as unknown as { cadViewer: App }).cadViewer = app;
