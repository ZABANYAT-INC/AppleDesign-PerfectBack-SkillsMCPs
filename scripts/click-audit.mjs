#!/usr/bin/env node
// click-audit — «прокликать всё» в Playwright (ux/core): размер зоны нажатия, доступное имя, видимый фокус после Tab,
// курсор, реакция на клик, битые внутренние ссылки, горизонтальный скролл на всех ширинах, перекрытие при скролле,
// antialias у WebGL <canvas>, контент, скрытый без JS и при reduced motion, axe (WCAG 2.2 AA).
// Скриншоты: 375/768/1024/1280x680/1440 (вся страница и первый экран) + мид-скролл + живой 3D canvas.
//
//   node click-audit.mjs [url…] [--project <папка>] [--serve dev|preview] [--pages /,/pricing] [--shots] [--json]
// Playwright берётся из node_modules проекта (@playwright/test или playwright), axe — из @axe-core/playwright.

import fs from 'node:fs';
import path from 'node:path';
import { detectFramework, detectPM, findPackageRoot, importFrom, isMain, isUp, logDir, parseArgs, pmRun, readPackage, rel, resolveFrom, run, slug, startServer } from './lib/common.mjs';

const USAGE = `click-audit — интерактив, фокус, клики, скролл-перекрытия, 3D AA, axe и скриншоты 375/768/1024/1280x680/1440.

  node click-audit.mjs [url…] [параметры]

  --project <папка>     проект (по умолчанию текущая папка)
  --serve dev|preview   поднять сервер самому (preview = build + preview/start) и погасить в конце
  --pages /,/pricing    страницы относительно адреса (по умолчанию /)
  --shots               только скриншоты
  --max-clicks N        сколько элементов кликнуть на странице (по умолчанию 40)
  --click-all           кликать и «опасные» (удалить, выйти, оплатить…)
  --storage-state f     файл storageState Playwright — для страниц за логином
  --no-axe              без axe
  --json                полный отчёт в stdout (всегда пишется в .logs/click-audit/report.json)
Код выхода: 0 — без ошибок, 1 — есть ошибки, 2 — нет сервера, Playwright или неверные параметры.`;

const VIEWPORTS = [
  { label: '375', width: 375, height: 812, mobile: true, dpr: 2 },
  { label: '768', width: 768, height: 1024, mobile: false, dpr: 1 },
  { label: '1024', width: 1024, height: 768, mobile: false, dpr: 1 },
  { label: '1280x680', width: 1280, height: 680, mobile: false, dpr: 2, midScroll: [0.25, 0.5, 0.75] },
  { label: '1440', width: 1440, height: 900, mobile: false, dpr: 2, midScroll: [0.5], checkCanvas: true },
];
const DEFAULT_PORT = { astro: 4321, next: 3000 };
const RISKY = /delete|remove|destroy|log ?out|sign ?out|unsubscribe|pay|purchase|buy|checkout|order|удал|выйти|выход|отпис|оплат|купить|заказ/i;
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'];

// Запасной источник Playwright и axe, если в проекте их нет: AGENT_KIT_TOOLS — папка с node_modules (её готовит pilot.mjs).
const importTool = async (ids) => (process.env.AGENT_KIT_TOOLS ? importFrom(process.env.AGENT_KIT_TOOLS, ids) : null);

export const ISSUES = {
  'target-size': { severity: 'error', hint: 'target under 24×24 px and too close to its neighbours (WCAG 2.2 AA 2.5.8)' },
  'no-name': { severity: 'error', hint: 'interactive element without an accessible name (text, aria-label, label)' },
  'no-focus-ring': { severity: 'error', hint: 'no visible focus indicator after Tab (focus-visible ring)' },
  'dead-click': { severity: 'error', hint: 'click changes nothing: no navigation, DOM change, request, dialog or scroll' },
  'click-error': { severity: 'error', hint: 'click throws a console error or page error' },
  'covered': { severity: 'error', hint: 'element is covered by another element and cannot be clicked' },
  'sticky-overlap': { severity: 'error', hint: 'sticky element overlaps visible text or traps clipped content during scroll' },
  'webgl-no-aa': { severity: 'error', hint: 'WebGL context created with antialias: false — enable antialias: true (or mark data-aa="post")' },
  'broken-link': { severity: 'error', hint: 'internal link returns 4xx/5xx' },
  'h-scroll': { severity: 'error', hint: 'horizontal scroll — something is wider than the viewport' },
  'console-error': { severity: 'error', hint: 'console or page error on load' },
  'failed-request': { severity: 'error', hint: 'same-origin resource failed to load (4xx/5xx)' },
  axe: { severity: 'error', hint: 'axe: serious or critical WCAG violation' },
  'axe-minor': { severity: 'warn', hint: 'axe: moderate or minor issue' },
  'placeholder-link': { severity: 'warn', hint: 'href="#" or javascript: link — link to a real target or use a button' },
  cursor: { severity: 'warn', hint: 'link or button without cursor: pointer' },
  'input-zoom': { severity: 'warn', hint: 'input font-size under 16 px on mobile — iOS zooms on focus' },
  'touch-size': { severity: 'warn', hint: 'touch target under 44×44 px on mobile (primary actions want 44+)' },
  'hidden-no-js': { severity: 'warn', hint: 'text invisible without JavaScript (opacity 0 / hidden before scripts run)' },
  'hidden-reduced': { severity: 'warn', hint: 'text stays hidden with prefers-reduced-motion: reduce' },
  'hidden-after-scroll': { severity: 'warn', hint: 'text still hidden after scrolling the whole page (reveal never fired?)' },
  skipped: { severity: 'info', hint: 'not clicked (risky action; use --click-all)' },
};

// ---------- Функции для страницы (выполняются в браузере, без замыканий) ----------

function tagControls() {
  const selector = 'a[href], button, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="switch"], [role="checkbox"], input:not([type="hidden"]), select, textarea, summary, [tabindex]:not([tabindex="-1"])';
  const describe = (el) => {
    const parts = [];
    let node = el;
    for (let depth = 0; node && node.nodeType === 1 && depth < 3; depth += 1) {
      let part = node.tagName.toLowerCase();
      if (node.id) {
        parts.unshift(`${part}#${node.id}`);
        break;
      }
      const classes = [...node.classList].filter((c) => /^[a-z][\w-]*$/i.test(c) && c.length < 24).slice(0, 2);
      if (classes.length) part += `.${classes.join('.')}`;
      parts.unshift(part);
      node = node.parentElement;
    }
    return parts.join(' > ');
  };
  const name = (el) => {
    const by = el.getAttribute('aria-labelledby');
    if (by) return by.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? '').join(' ').trim();
    const aria = el.getAttribute('aria-label');
    if (aria && aria.trim()) return aria.trim();
    if (el.labels && el.labels.length) return [...el.labels].map((label) => label.textContent).join(' ').replace(/\s+/g, ' ').trim();
    if (el.tagName === 'INPUT' && ['submit', 'button', 'reset'].includes(el.type)) return el.value || el.type;
    if (el.tagName === 'INPUT' && el.type === 'image') return el.alt || '';
    const text = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
    if (text) return text.slice(0, 60);
    const img = el.querySelector('img[alt]');
    if (img && img.alt.trim()) return img.alt.trim();
    const title = el.querySelector('svg title');
    if (title && title.textContent.trim()) return title.textContent.trim();
    return (el.getAttribute('title') || '').trim();
  };
  const out = [];
  const seen = new Set();
  let i = 0;
  for (const el of document.querySelectorAll(selector)) {
    if (seen.has(el)) continue;
    seen.add(el);
    el.setAttribute('data-ka', String(i));
    const style = getComputedStyle(el);
    let rect = el.getBoundingClientRect();
    // Флажок или радиокнопка с подписью: нажимать можно и на подпись — считаем общую зону.
    if (el.tagName === 'INPUT' && ['checkbox', 'radio'].includes(el.type) && el.labels?.length) {
      const boxes = [rect, ...[...el.labels].map((label) => label.getBoundingClientRect())].filter((box) => box.width > 0 && box.height > 0);
      const left = Math.min(...boxes.map((box) => box.left));
      const top = Math.min(...boxes.map((box) => box.top));
      rect = new DOMRect(left, top, Math.max(...boxes.map((box) => box.right)) - left, Math.max(...boxes.map((box) => box.bottom)) - top);
    }
    const srHidden =
      rect.width <= 2 &&
      rect.height <= 2 &&
      (style.overflow === 'hidden' || style.clip === 'rect(0px, 0px, 0px, 0px)' || style.clipPath.includes('inset(50%)'));
    const visible =
      !srHidden &&
      rect.width > 0 &&
      rect.height > 0 &&
      (el.checkVisibility ? el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) : style.visibility !== 'hidden');
    const parentText = (el.parentElement?.innerText || '').replace(/\s+/g, ' ').trim();
    const ownText = (el.innerText || '').replace(/\s+/g, ' ').trim();
    const tag = el.tagName.toLowerCase();
    out.push({
      i,
      tag,
      type: el.getAttribute('type') || '',
      role: el.getAttribute('role') || '',
      name: name(el),
      sel: describe(el),
      href: tag === 'a' ? el.getAttribute('href') : null,
      target: el.getAttribute('target') || '',
      x: Math.round(rect.left + window.scrollX),
      y: Math.round(rect.top + window.scrollY),
      w: Math.round(rect.width),
      h: Math.round(rect.height),
      visible,
      inline: style.display === 'inline' && parentText.length > ownText.length + 12,
      cursor: style.cursor,
      disabled: el.disabled === true || el.getAttribute('aria-disabled') === 'true',
      fontSize: parseFloat(style.fontSize),
      inForm: Boolean(el.closest('form')),
      expandable: el.hasAttribute('aria-expanded') || el.hasAttribute('aria-controls') || el.hasAttribute('popovertarget') || tag === 'summary',
    });
    i += 1;
  }
  return out;
}

function focusStyle(index) {
  const el = index === null ? document.activeElement : document.querySelector(`[data-ka="${index}"]`);
  if (!el || el === document.body) return null;
  const s = getComputedStyle(el);
  return {
    i: el.getAttribute('data-ka'),
    key: [s.outlineStyle, s.outlineWidth, s.outlineColor, s.boxShadow, s.borderColor, s.backgroundColor, s.color, s.textDecorationLine].join('|'),
    outline: s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0,
  };
}

function watchMutations() {
  window.__kaMutations = 0;
  window.__kaObserver?.disconnect();
  window.__kaObserver = new MutationObserver((list) => {
    window.__kaMutations += list.length;
  });
  window.__kaObserver.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
  return { scroll: Math.round(window.scrollY), url: location.href };
}

function hiddenText() {
  const out = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
  for (let el = walker.currentNode; el; el = walker.nextNode()) {
    if (out.length >= 8) break;
    if (!(el instanceof HTMLElement) || el.closest('[aria-hidden="true"], dialog:not([open]), details:not([open]), [hidden], template, noscript, nav, [role="menu"], [popover]')) continue;
    const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join(' ');
    if (own.length < 3) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    let node = el;
    let hidden = false;
    while (node && node !== document.body) {
      const s = getComputedStyle(node);
      if (s.display === 'none') break;
      if (parseFloat(s.opacity) < 0.1 || s.visibility === 'hidden') {
        hidden = true;
        break;
      }
      node = node.parentElement;
    }
    if (hidden) out.push(`${el.tagName.toLowerCase()} "${own.slice(0, 40)}"`);
  }
  return out;
}

function overflow() {
  const vw = document.documentElement.clientWidth;
  if (document.documentElement.scrollWidth <= vw + 1) return null;
  const offenders = [];
  for (const el of document.body.querySelectorAll('*')) {
    const rect = el.getBoundingClientRect();
    if (rect.right > vw + 1 && rect.width > 0 && rect.width <= document.documentElement.scrollWidth) {
      let clipped = false;
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        const ox = getComputedStyle(p).overflowX;
        if (ox === 'hidden' || ox === 'clip' || ox === 'auto' || ox === 'scroll') {
          clipped = true;
          break;
        }
      }
      if (!clipped) offenders.push({ el, right: Math.round(rect.right) });
    }
  }
  const leaves = offenders.filter((o) => !offenders.some((other) => other !== o && o.el.contains(other.el)));
  return {
    width: document.documentElement.scrollWidth,
    viewport: vw,
    offenders: leaves.slice(0, 3).map((o) => `${o.el.tagName.toLowerCase()}${o.el.className && typeof o.el.className === 'string' ? `.${o.el.className.trim().split(/\s+/).slice(0, 2).join('.')}` : ''} → ${o.right}px`),
  };
}

// WCAG 2.5.8, исключение по отступам: круг ⌀24 px вокруг центра маленькой цели не задевает другие цели
// и круги других маленьких целей.
function crowded(control, controls) {
  const cx = control.x + control.w / 2;
  const cy = control.y + control.h / 2;
  return controls.some((other) => {
    if (other === control || other.inline) return false;
    const dx = Math.max(other.x - cx, 0, cx - (other.x + other.w));
    const dy = Math.max(other.y - cy, 0, cy - (other.y + other.h));
    if (Math.hypot(dx, dy) < 12) return true;
    const small = other.w < 24 || other.h < 24;
    return small && Math.hypot(other.x + other.w / 2 - cx, other.y + other.h / 2 - cy) < 24;
  });
}

function checkScrollOverlap() {
  const vh = window.innerHeight;
  const stickyEls = [];
  const headerBottoms = [];
  for (const el of document.body.querySelectorAll('*')) {
    const s = getComputedStyle(el);
    if (!['sticky', 'fixed'].includes(s.position)) continue;
    if (s.display === 'none' || s.visibility === 'hidden' || parseFloat(s.opacity) < 0.2) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width < 20 || rect.height < 16 || rect.bottom <= 0 || rect.top >= vh) continue;
    const isHeader = Boolean(el.closest('header, nav') || ['HEADER', 'NAV'].includes(el.tagName));
    if (isHeader && rect.top <= 24 && rect.height <= 160) headerBottoms.push(rect.bottom);
    else if (!isHeader && s.position === 'sticky' && rect.width >= 40) stickyEls.push({ el, rect });
  }
  const headerBottom = headerBottoms.length ? Math.max(...headerBottoms) : 0;
  if (!stickyEls.length) return [];

  const textBlocks = [];
  for (const el of document.body.querySelectorAll('h1, h2, h3, h4, p, li, blockquote, figcaption, dt, dd')) {
    if (el.closest('[aria-hidden="true"], [inert], [hidden], template, noscript, nav, header, [role="menu"], [popover]')) continue;
    const ownText = (el.innerText || '').replace(/\s+/g, ' ').trim();
    if (ownText.length < 4) continue;
    let node = el;
    let visible = true;
    while (node && node !== document.body) {
      const s = getComputedStyle(node);
      if (s.display === 'none' || s.visibility === 'hidden' || parseFloat(s.opacity) < 0.2) {
        visible = false;
        break;
      }
      node = node.parentElement;
    }
    if (!visible) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width < 20 || rect.height < 10 || rect.bottom <= 0 || rect.top >= vh) continue;
    textBlocks.push({ el, rect, text: ownText.slice(0, 48) });
  }

  const hits = [];
  for (const sticky of stickyEls) {
    const sr = sticky.rect;
    if (headerBottom > 0 && sr.top < headerBottom - 8 && sr.bottom > headerBottom) {
      hits.push(`sticky element overlaps top header (${Math.round(sr.top)}px < ${Math.round(headerBottom)}px)`);
    }
    for (const block of textBlocks) {
      if (sticky.el.contains(block.el) || block.el.contains(sticky.el)) continue;
      const tr = block.rect;
      const ox = Math.min(sr.right, tr.right) - Math.max(sr.left, tr.left);
      if (ox < 24) continue;
      const oy = Math.min(sr.bottom, tr.bottom) - Math.max(sr.top, tr.top);
      if (oy >= 12) {
        hits.push(`sticky covers "${block.text}" by ${Math.round(oy)}px`);
        continue;
      }
      if (headerBottom > 0 && sr.top > headerBottom + 4 && tr.top < sr.top && tr.bottom > headerBottom + 4 && tr.bottom <= sr.top + 8) {
        const visibleBand = tr.bottom - Math.max(tr.top, headerBottom);
        if (visibleBand < Math.min(44, tr.height * 0.75)) hits.push(`text "${block.text}" peeks above sticky under header (${Math.round(visibleBand)}px)`);
      }
    }
  }
  return [...new Set(hits)].slice(0, 3);
}

function inspectWebglCanvases() {
  const out = [];
  const canvases = [...document.querySelectorAll('canvas')];
  for (let i = 0; i < canvases.length; i += 1) {
    const c = canvases[i];
    const meta = c.__kaWebgl;
    if (!meta) continue;
    const r = c.getBoundingClientRect();
    const s = getComputedStyle(c);
    const visible = r.width >= 120 && r.height >= 120 && s.display !== 'none' && s.visibility !== 'hidden' && parseFloat(s.opacity) > 0.35;
    out.push({
      i,
      type: meta.type,
      requestedAntialias: meta.requestedAntialias,
      actualAntialias: meta.actualAntialias,
      postAA: c.hasAttribute('data-aa'),
      visible,
    });
  }
  return out;
}

async function scrollThrough(page) {
  await page.evaluate(async () => {
    const step = Math.max(300, Math.round(window.innerHeight * 0.7));
    for (let y = 0; y < document.documentElement.scrollHeight; y += step) {
      window.scrollTo(0, y);
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
    window.scrollTo(0, document.documentElement.scrollHeight);
    await new Promise((resolve) => setTimeout(resolve, 400));
  });
}

// ---------- Аудит ----------

async function loadPage(context, url, issues, label) {
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    // «Failed to load resource» для своего адреса уже попадёт в failed-request с путём.
    const source = message.location()?.url ?? '';
    if (/^Failed to load resource/.test(message.text()) && source.startsWith(new URL(url).origin)) return;
    errors.push(message.text());
  });
  page.on('response', (response) => {
    try {
      if (response.status() >= 400 && new URL(response.url()).origin === new URL(url).origin) errors.push(`HTTP ${response.status()} ${new URL(response.url()).pathname}`);
    } catch {
      // нечитаемый адрес — пропускаем
    }
  });
  await page.goto(url, { waitUntil: 'load', timeout: 45000 });
  await page.waitForTimeout(600);
  if (label && issues) {
    for (const error of errors.splice(0)) issues.push({ id: error.startsWith('HTTP ') ? 'failed-request' : 'console-error', where: label, text: error.slice(0, 160) });
  }
  return { page, errors };
}

async function shoot(browser, url, base, outDir, issues, storageState, maxHeight) {
  const shots = [];
  const overlapSeen = new Set();
  for (const vp of VIEWPORTS) {
    const context = await browser.newContext({
      viewport: { width: vp.width, height: vp.height },
      isMobile: vp.mobile,
      hasTouch: vp.mobile,
      deviceScaleFactor: vp.dpr,
      storageState,
    });
    if (vp.checkCanvas) {
      await context.addInitScript(() => {
        const orig = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function wrappedGetContext(type, attrs) {
          const ctx = orig.call(this, type, attrs);
          if (typeof type === 'string' && /webgl/i.test(type)) {
            let actual = null;
            try {
              actual = ctx?.getContextAttributes?.()?.antialias ?? null;
            } catch {
              actual = null;
            }
            this.__kaWebgl = { type, requestedAntialias: attrs?.antialias !== false, actualAntialias: actual };
          }
          return ctx;
        };
      });
    }
    const { page } = await loadPage(context, url, vp.label === '1440' ? issues : null, vp.label);

    const capturedCanvases = new Set();
    if (vp.checkCanvas) {
      // Дать 3D-сцене в hero (или ленивой при наведении) инициализироваться и проверить antialias.
      await page.mouse.move(Math.round(vp.width * 0.5), Math.round(vp.height * 0.45)).catch(() => {});
      await page.waitForTimeout(900);
      const heroCanvases = await page.evaluate(inspectWebglCanvases);
      for (const info of heroCanvases) {
        if (!info.requestedAntialias && !info.postAA) {
          issues.push({ id: 'webgl-no-aa', where: vp.label, text: `canvas[${info.i}] (${info.type}) requested antialias: false` });
        }
        if (info.visible) {
          capturedCanvases.add(info.i);
          const crop = path.join(outDir, `${base}-canvas-${info.i}.png`);
          await page.locator('canvas').nth(info.i).screenshot({ path: crop }).catch(() => {});
          if (fs.existsSync(crop)) shots.push(crop);
        }
      }
    }

    const capturedMid = new Set();
    if (!vp.mobile) {
      const totalScroll = await page.evaluate(() => Math.max(0, document.documentElement.scrollHeight - window.innerHeight));
      for (const pct of [0.25, 0.5, 0.75]) {
        const y = Math.round(totalScroll * pct);
        await page.evaluate((pos) => window.scrollTo(0, pos), y);
        await page.waitForTimeout(350);
        for (const msg of await page.evaluate(checkScrollOverlap)) {
          const key = `${vp.label}:${msg}`;
          if (!overlapSeen.has(key)) {
            overlapSeen.add(key);
            issues.push({ id: 'sticky-overlap', where: `${vp.label} @${Math.round(pct * 100)}%`, text: msg });
          }
        }
        if (vp.midScroll?.includes(pct)) {
          const shotPath = path.join(outDir, `${base}-${vp.label}-scroll-${Math.round(pct * 100)}.png`);
          await page.screenshot({ path: shotPath });
          shots.push(shotPath);
          capturedMid.add(pct);
        }
        if (vp.checkCanvas) {
          const midCanvases = await page.evaluate(inspectWebglCanvases);
          for (const info of midCanvases) {
            if (capturedCanvases.has(info.i)) continue;
            if (!info.requestedAntialias && !info.postAA) {
              issues.push({ id: 'webgl-no-aa', where: `${vp.label} @${Math.round(pct * 100)}%`, text: `canvas[${info.i}] (${info.type}) requested antialias: false` });
            }
            if (info.visible) {
              capturedCanvases.add(info.i);
              const crop = path.join(outDir, `${base}-canvas-${info.i}.png`);
              await page.locator('canvas').nth(info.i).screenshot({ path: crop }).catch(() => {});
              if (fs.existsSync(crop)) shots.push(crop);
            }
          }
        }
      }
    }

    if (capturedMid.size === 0) await scrollThrough(page);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(350);
    const fold = path.join(outDir, `${base}-${vp.label}-fold.png`);
    await page.screenshot({ path: fold });
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    const full = path.join(outDir, `${base}-${vp.label}.png`);
    await page.screenshot({ path: full, fullPage: true, clip: { x: 0, y: 0, width: vp.width, height: Math.min(height, maxHeight) } });
    shots.push(full, fold);

    const over = await page.evaluate(overflow);
    if (over) issues.push({ id: 'h-scroll', where: vp.label, text: `page ${over.width}px wide in a ${over.viewport}px viewport: ${over.offenders.join('; ') || 'offender not found'}` });

    if (vp.mobile) {
      const controls = (await page.evaluate(tagControls)).filter((control) => control.visible && !control.disabled);
      for (const control of controls) {
        const small = !control.inline && (control.w < 24 || control.h < 24);
        if (small && crowded(control, controls)) issues.push({ id: 'target-size', where: vp.label, text: `${control.tag} "${control.name}" ${control.w}×${control.h} · ${control.sel}` });
        else if (!control.inline && (small || ((control.w < 44 || control.h < 44) && ['button', 'summary'].includes(control.tag)))) issues.push({ id: 'touch-size', where: vp.label, text: `${control.tag} "${control.name}" ${control.w}×${control.h} · ${control.sel}` });
        if (['input', 'select', 'textarea'].includes(control.tag) && control.fontSize < 16 && !['checkbox', 'radio', 'range', 'color', 'submit', 'button'].includes(control.type)) issues.push({ id: 'input-zoom', where: vp.label, text: `${control.tag} "${control.name}" ${control.fontSize}px` });
      }
    }
    await context.close();
  }
  return shots;
}

async function audit(browser, url, opts, root) {
  const issues = [];
  const origin = new URL(url).origin;
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, storageState: opts.storageState });
  let { page } = await loadPage(context, url, null);
  let controls = await page.evaluate(tagControls);

  // Имена, курсор, ссылки-заглушки
  const cursorMiss = [];
  for (const c of controls) {
    if (!c.visible) continue;
    if (!c.name && c.type !== 'hidden') issues.push({ id: 'no-name', where: '1440px', text: `${c.tag}${c.type ? `[type=${c.type}]` : ''} · ${c.sel}` });
    if (c.href !== null && (c.href === '#' || /^javascript:/i.test(c.href))) issues.push({ id: 'placeholder-link', where: '1440px', text: `"${c.name}" · ${c.sel}` });
    const wantsPointer = (c.tag === 'a' && c.href !== null) || (['button', 'summary', 'select'].includes(c.tag) && !c.disabled) || ['button', 'link', 'tab', 'menuitem', 'switch'].includes(c.role);
    if (wantsPointer && c.cursor !== 'pointer') cursorMiss.push(`${c.tag} "${c.name}"`);
  }
  if (cursorMiss.length) issues.push({ id: 'cursor', where: '1440px', text: `${cursorMiss.length}: ${cursorMiss.slice(0, 4).join(', ')}${cursorMiss.length > 4 ? '…' : ''}` });

  // Фокус после Tab: стиль в фокусе должен отличаться от стиля без фокуса
  const baseline = new Map();
  for (const c of controls.filter((item) => item.visible).slice(0, 120)) baseline.set(String(c.i), (await page.evaluate(focusStyle, c.i))?.key);
  const visited = new Set();
  await page.mouse.click(1, 1).catch(() => {});
  for (let n = 0; n < Math.min(controls.length + 5, 80); n += 1) {
    await page.keyboard.press('Tab');
    const focused = await page.evaluate(focusStyle, null);
    if (!focused || focused.i === null || visited.has(focused.i)) continue;
    visited.add(focused.i);
    const control = controls[Number(focused.i)];
    if (!control?.visible) continue;
    if (baseline.get(focused.i) === focused.key && !focused.outline) issues.push({ id: 'no-focus-ring', where: '1440px', text: `${control.tag} "${control.name}" · ${control.sel}` });
  }

  // Внутренние ссылки
  const hrefs = [...new Set(controls.filter((c) => c.href && !/^(#|javascript:|mailto:|tel:)/i.test(c.href)).map((c) => new URL(c.href, url).href.replace(/#.*$/, '')))]
    .filter((href) => new URL(href).origin === origin)
    .slice(0, 50);
  for (const href of hrefs) {
    try {
      const response = await page.request.get(href, { maxRedirects: 5, timeout: 15000 });
      if (response.status() >= 400) issues.push({ id: 'broken-link', where: '1440px', text: `${response.status()} ${new URL(href).pathname}` });
    } catch (error) {
      issues.push({ id: 'broken-link', where: '1440px', text: `${new URL(href).pathname}: ${error.message.split('\n')[0]}` });
    }
  }

  // Клики: кнопки и раскрывашки; ссылки на другие страницы проверены запросом выше
  const candidates = controls
    .filter((c) => c.visible && !c.disabled && (c.tag !== 'a' || (c.href ?? '').startsWith('#')) && !['input', 'select', 'textarea'].includes(c.tag) && c.href !== '#')
    .sort((a, b) => Number(b.expandable) - Number(a.expandable))
    .slice(0, opts.maxClicks);
  let dirty = false;
  for (const candidate of candidates) {
    if (!opts.clickAll && RISKY.test(candidate.name)) {
      issues.push({ id: 'skipped', where: '1440px', text: `${candidate.tag} "${candidate.name}"` });
      continue;
    }
    if (dirty) {
      await page.close();
      ({ page } = await loadPage(context, url, null));
      controls = await page.evaluate(tagControls);
      dirty = false;
    }
    const target = controls.find((c) => c.sel === candidate.sel && c.name === candidate.name) ?? controls[candidate.i];
    if (!target) continue;
    const errors = [];
    const onError = (error) => errors.push(error.message);
    const onConsole = (message) => message.type() === 'error' && errors.push(message.text());
    let requests = 0;
    const onRequest = () => {
      requests += 1;
    };
    let dialogs = 0;
    const onDialog = (dialog) => {
      dialogs += 1;
      dialog.dismiss().catch(() => {});
    };
    let popups = 0;
    const onPage = () => {
      popups += 1;
    };
    page.on('pageerror', onError);
    page.on('console', onConsole);
    page.on('request', onRequest);
    page.on('dialog', onDialog);
    context.on('page', onPage);
    const before = await page.evaluate(watchMutations);
    let clicked = true;
    try {
      await page.locator(`[data-ka="${target.i}"]`).click({ timeout: 3000 });
    } catch (error) {
      clicked = false;
      const message = error.message.split('\n').find((line) => /intercepts pointer events|not visible|outside of the viewport|detached/.test(line)) ?? error.message.split('\n')[0];
      issues.push({ id: /intercepts pointer events/.test(message) ? 'covered' : 'dead-click', where: '1440px', text: `${target.tag} "${target.name}" · ${message.trim().slice(0, 120)}` });
    }
    await page.waitForTimeout(450);
    const after = await page
      .evaluate(() => ({ mutations: window.__kaMutations ?? 0, scroll: Math.round(window.scrollY), url: location.href, dialog: Boolean(document.querySelector('dialog[open], [role="dialog"], [role="alertdialog"], [popover]:popover-open')) }))
      .catch(() => ({ mutations: 1, scroll: 0, url: 'navigated', dialog: false }));
    page.off('pageerror', onError);
    page.off('console', onConsole);
    page.off('request', onRequest);
    page.off('dialog', onDialog);
    context.off('page', onPage);
    const changed = after.mutations > 0 || after.url !== before.url || after.scroll !== before.scroll || requests > 0 || dialogs > 0 || popups > 0 || after.dialog;
    if (clicked && !changed && !errors.length) issues.push({ id: 'dead-click', where: '1440px', text: `${target.tag} "${target.name}" · ${target.sel}` });
    if (errors.length) issues.push({ id: 'click-error', where: '1440px', text: `${target.tag} "${target.name}": ${errors[0].slice(0, 140)}` });
    if (changed || !clicked) dirty = true;
  }
  if (dirty) {
    await page.close();
    ({ page } = await loadPage(context, url, null));
  }

  // Контент, который так и не появился после прокрутки
  await scrollThrough(page);
  for (const text of await page.evaluate(hiddenText)) issues.push({ id: 'hidden-after-scroll', where: '1440px', text });

  // axe
  if (opts.axe) {
    const tags = AXE_TAGS;
    let violations = null;
    const builder = (root ? await importFrom(root, ['@axe-core/playwright']) : null) ?? (await importTool(['@axe-core/playwright']));
    const AxeBuilder = builder?.mod?.default?.default ?? builder?.mod?.default ?? builder?.mod?.AxeBuilder;
    if (typeof AxeBuilder === 'function') {
      ({ violations } = await new AxeBuilder({ page }).withTags(tags).analyze());
    } else {
      const axeFile = root ? resolveFrom(root, 'axe-core/axe.min.js') : null;
      if (axeFile) {
        await page.addScriptTag({ path: axeFile });
        ({ violations } = await page.evaluate((values) => window.axe.run(document, { runOnly: { type: 'tag', values } }), tags));
      }
    }
    if (violations === null) issues.push({ id: 'axe-minor', where: '1440px', text: 'axe not installed: pnpm add -D @axe-core/playwright' });
    for (const v of violations ?? []) {
      const serious = ['serious', 'critical'].includes(v.impact ?? '');
      const targets = v.nodes.slice(0, 2).map((node) => node.target.join(' ')).join('; ');
      issues.push({ id: serious ? 'axe' : 'axe-minor', where: '1440px', text: `${v.id} (${v.impact}, ${v.nodes.length}×): ${v.help} · ${targets}` });
    }
  }
  await context.close();

  // Без JS и с reduced motion
  const noJs = await browser.newContext({ viewport: { width: 1440, height: 900 }, javaScriptEnabled: false, storageState: opts.storageState });
  const noJsPage = await noJs.newPage();
  await noJsPage.goto(url, { waitUntil: 'load', timeout: 45000 }).catch(() => {});
  for (const text of await noJsPage.evaluate(hiddenText).catch(() => [])) issues.push({ id: 'hidden-no-js', where: '1440px', text });
  await noJs.close();
  const reduced = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce', storageState: opts.storageState });
  const { page: reducedPage } = await loadPage(reduced, url, null);
  await scrollThrough(reducedPage);
  for (const text of await reducedPage.evaluate(hiddenText)) issues.push({ id: 'hidden-reduced', where: '1440px', text });
  await reduced.close();
  return { controls: controls.length, issues };
}

async function launch(root) {
  const found =
    (root && (await importFrom(root, ['@playwright/test', 'playwright', 'playwright-core']))) ||
    (await importTool(['@playwright/test', 'playwright', 'playwright-core'])) ||
    (process.env.AGENT_KIT_PLAYWRIGHT ? { mod: await import(process.env.AGENT_KIT_PLAYWRIGHT) } : null);
  const chromium = found?.mod?.chromium ?? found?.mod?.default?.chromium;
  if (!chromium) throw Object.assign(new Error('Playwright не найден в проекте: pnpm add -D @playwright/test && pnpm exec playwright install chromium'), { code: 2 });
  try {
    return await chromium.launch({ headless: true });
  } catch (error) {
    try {
      return await chromium.launch({ headless: true, channel: 'chrome' });
    } catch {
      throw Object.assign(new Error(`Chromium не запускается (${error.message.split('\n')[0]}). Поставьте: pnpm exec playwright install chromium`), { code: 2 });
    }
  }
}

export function summarize(pages, { max = 4 } = {}) {
  const lines = [];
  let errors = 0;
  let warnings = 0;
  for (const page of pages) {
    const counts = { error: 0, warn: 0 };
    for (const issue of page.issues) if (ISSUES[issue.id].severity !== 'info') counts[ISSUES[issue.id].severity] += 1;
    errors += counts.error;
    warnings += counts.warn;
    lines.push(`click-audit · ${page.url} · ${page.controls ?? '?'} controls · ${counts.error ? `✗ ${counts.error} errors` : '✓ no errors'} · ${counts.warn ? `! ${counts.warn} warnings` : 'no warnings'}`);
    const groups = new Map();
    for (const issue of page.issues) groups.set(issue.id, [...(groups.get(issue.id) ?? []), issue]);
    const order = [...groups.keys()].sort((a, b) => ['error', 'warn', 'info'].indexOf(ISSUES[a].severity) - ['error', 'warn', 'info'].indexOf(ISSUES[b].severity));
    for (const id of order) {
      const items = groups.get(id);
      const mark = { error: '✗', warn: '!', info: '·' }[ISSUES[id].severity];
      lines.push(`${mark} ${id}${items.length > 1 ? ` ×${items.length}` : ''} — ${ISSUES[id].hint}`);
      for (const item of items.slice(0, max)) lines.push(`    [${item.where}] ${item.text}`);
      if (items.length > max) lines.push(`    … +${items.length - max}`);
    }
    if (page.shots?.length) lines.push(`Screenshots: ${page.shots.filter((s) => !s.endsWith('-fold.png') && !/-scroll-\d+\.png$/.test(s)).join(', ')} (+ -fold.png, -scroll-*.png, -canvas-*.png)`);
  }
  return { text: lines.join('\n'), errors, warnings };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2), { project: 'string', serve: 'string', pages: 'list', shots: 'bool', 'max-clicks': 'number', 'click-all': 'bool', 'storage-state': 'string', 'no-axe': 'bool', json: 'bool', 'max-height': 'number' }, USAGE);
  if (opts.help) return console.log(USAGE);
  const root = findPackageRoot(opts.project ?? process.cwd());
  if (opts.serve && !['dev', 'preview'].includes(opts.serve)) {
    console.error('✗ --serve: dev или preview');
    process.exit(2);
  }
  let server = null;
  let bases = opts._;
  try {
    if (!bases.length) {
      if (opts.serve) {
        if (!root) throw Object.assign(new Error('нет package.json для --serve'), { code: 2 });
        const scripts = readPackage(root).scripts ?? {};
        let script = 'dev';
        if (opts.serve === 'preview') {
          const [cmd, args] = pmRun(detectPM(root), 'build');
          const build = run(cmd, args, { cwd: root, timeout: 600000 });
          if (build.code !== 0) throw Object.assign(new Error(`build упал:\n${(build.stdout + build.stderr).split('\n').slice(-15).join('\n')}`), { code: 1 });
          script = scripts.preview ? 'preview' : 'start';
        }
        server = await startServer(root, script, { logFile: path.join(logDir(root, 'click-audit'), `server-${script}.log`) });
        bases = [server.url];
      } else {
        const port = DEFAULT_PORT[root ? detectFramework(root) : ''] ?? 4321;
        const guess = `http://localhost:${port}/`;
        if (!(await isUp(guess))) throw Object.assign(new Error(`сервер не отвечает на ${guess} — запустите pnpm dev, передайте адрес или --serve dev|preview`), { code: 2 });
        bases = [guess];
      }
    }
    const urls = bases.flatMap((base) => (opts.pages.length ? opts.pages.map((p) => new URL(p, base).href) : [new URL(base).href]));
    const outDir = logDir(root ?? process.cwd(), 'click-audit');
    const browser = await launch(root);
    const pages = [];
    try {
      for (const url of urls) {
        const base = slug(url);
        const issues = [];
        const shots = (await shoot(browser, url, base, outDir, issues, opts['storage-state'], opts['max-height'] ?? 10000)).map((file) => rel(root ?? process.cwd(), file));
        const result = opts.shots ? { controls: null, issues: [] } : await audit(browser, url, { maxClicks: opts['max-clicks'] ?? 40, clickAll: opts['click-all'], storageState: opts['storage-state'], axe: !opts['no-axe'] }, root);
        pages.push({ url, controls: result.controls, issues: [...issues, ...result.issues], shots });
      }
    } finally {
      await browser.close();
    }
    fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify({ date: new Date().toISOString(), pages }, null, 2));
    const summary = summarize(pages);
    console.log(opts.json ? JSON.stringify({ ok: summary.errors === 0, pages }, null, 2) : summary.text);
    process.exitCode = summary.errors ? 1 : 0;
  } catch (error) {
    console.error(`✗ ${error.message}`);
    process.exitCode = error.code ?? 1;
  } finally {
    await server?.stop();
  }
}

if (isMain(import.meta.url)) main();
