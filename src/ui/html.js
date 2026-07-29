/**
 * html.js — the single place the view layer touches its rendering library.
 *
 * Components are written with `htm`, a tagged-template alternative to JSX that
 * needs no build step:
 *
 *     html`<button class="btn" onClick=${save}>Save</button>`
 *
 * Everything JSX gives you works: components as tags (`<${Row} ... />`),
 * spread props (`...${props}`), fragments (`<>…</>`). The only cost is the
 * backtick and `${}` syntax.
 *
 * Re-exporting through this one module means swapping Preact for something
 * else later — or adopting a real build with JSX in Phase 2 — touches one file
 * instead of every view.
 */

import { h, render, Fragment, createContext } from '../../vendor/preact.module.js';
import {
  useState, useEffect, useMemo, useCallback, useRef, useContext, useReducer, useLayoutEffect,
} from '../../vendor/hooks.module.js';
import htmModule from '../../vendor/htm.module.js';

/** Tagged template that builds Preact elements. */
export const html = htmModule.bind(h);

export {
  h, render, Fragment, createContext,
  useState, useEffect, useMemo, useCallback, useRef, useContext, useReducer, useLayoutEffect,
};
