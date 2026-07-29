/**
 * main.js — entry point. Mounts the app and nothing else.
 */

import { html, render } from './ui/html.js';
import { App } from './App.js';

const root = document.getElementById('root');
render(html`<${App} />`, root);
