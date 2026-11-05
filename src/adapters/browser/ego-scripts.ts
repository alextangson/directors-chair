/**
 * ego lite 子进程脚本生成（数据回流规格 2026-10-03）。
 *
 * 每个脚本交给 `ego-browser nodejs`（stdin）执行，在 ego lite 内嵌 Node 里跑，**不是页面里**。
 * 约定：
 * - 结果只认一行 `__AUTOCREW_EGO__{json}`；其余输出（升级提示等）一律忽略；
 * - 拿到 TaskSpace 立刻先打一行 `__AUTOCREW_EGO_SPACE__<id>`，供父进程在子进程被杀后兜底关；
 * - 参数整体 JSON 序列化进 `const P = …`，绝不把 URL/表达式拼进代码文本；
 * - 旁听脚本（browseScript）自己管 TaskSpace 生命周期：任何路径都 `finish({ keep: [] })`；
 * - **只看不发**：脚本只开官方页面、旁听页面自己收到的响应、像人一样滚动/点翻页；
 *   不调用平台接口、不加请求头、不调页面签名函数（规格 2026-10-03-metrics-pull-human-like）。
 */

export const EGO_RESULT_MARKER = "__AUTOCREW_EGO__";
/** 一拿到 TaskSpace 就先报 spaceId：子进程之后卡死被杀，父进程也知道该关哪个 */
export const EGO_SPACE_MARKER = "__AUTOCREW_EGO_SPACE__";
/** 每拿到一页完整数据就先打一行：子进程之后出错 / 被杀，已拿到的页父进程照样能用 */
export const EGO_PAGE_MARKER = "__AUTOCREW_EGO_PAGE__";

/** 每个脚本共用的开头：参数、输出、错误文本 */
function prelude(params: unknown): string {
  return [
    `const P = ${JSON.stringify(params)};`,
    `const emit = (o) => console.log(${JSON.stringify(EGO_RESULT_MARKER)} + JSON.stringify(o));`,
    `const errText = (e) => String((e && e.message) || e).slice(0, 300);`,
  ].join("\n");
}

/**
 * 统一骨架：先连 TaskSpace（连不上 = stage "connect"，调用方判浏览器未连接），
 * 再跑 body。`finishOnError` / `finishAlways` 决定异常路径是否关掉这个 TaskSpace。
 */
function wrap(params: unknown, body: string, policy: { finishOnError: boolean; finishAlways: boolean }): string {
  const finishCall = "await task.finish({ keep: [] }).catch(() => {});";
  return `${prelude(params)}
let task = null;
try {
  task = await taskSpace(P.space);
  console.log(${JSON.stringify(EGO_SPACE_MARKER)} + task.spaceId);
} catch (e) {
  emit({ ok: false, stage: "connect", error: errText(e) });
}
if (task) {
  let failed = false;
  try {
    const out = await (async () => {
${body}
    })();
    emit({ ok: true, spaceId: task.spaceId, ...out });
  } catch (e) {
    failed = true;
    ${policy.finishOnError && !policy.finishAlways ? finishCall : ""}
    emit({ ok: false, stage: "op", spaceId: task.spaceId, error: errText(e) });
  } finally {
    ${policy.finishAlways ? finishCall : "void failed;"}
  }
}
`;
}

/**
 * 只看真正的验证/登录界面，不看整页文字（作品标题里有「安全验证」「扫码登录」不算）：
 * 弹层（dialog / aria-modal）、验证码容器（class/id 含 captcha/verify/slider/geetest/secsdk/nc_）、验证 iframe 的地址，
 * 以及登录表单 / 二维码登录容器（class/id 含 login/qrcode、密码框所在表单）。含 shadow DOM，只取可见元素。
 */
const GATE_SCOPE_EXPR = `(() => { /*__GATE_SCOPE__*/
  const roots = [document];
  for (const el of document.querySelectorAll('*')) if (el.shadowRoot) roots.push(el.shadowRoot);
  const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const CH = '[role=dialog],[aria-modal=true],[class*=captcha i],[id*=captcha i],[class*=verify i],[id*=verify i],[class*=slider i],[class*=geetest i],[class*=secsdk i],[class*=nc_ i]';
  const LG = '[class*=login i],[id*=login i],[class*=qrcode i]';
  let challenge = '', login = '';
  for (const root of roots) {
    for (const el of root.querySelectorAll(CH)) if (visible(el)) challenge += ' ' + (el.innerText || el.textContent || '').slice(0, 500);
    for (const el of root.querySelectorAll('iframe')) if (visible(el)) challenge += ' ' + String(el.src || '');
    for (const el of root.querySelectorAll(LG)) if (visible(el)) login += ' ' + (el.innerText || el.textContent || '').slice(0, 500);
    for (const el of root.querySelectorAll('input[type=password]')) if (visible(el)) login += ' ' + ((el.form && el.form.innerText) || '');
  }
  return { challenge: challenge.slice(0, 6000), login: login.slice(0, 6000) };
})()`;

/**
 * 找翻页控件（含 shadow DOM）：css 圈候选，texts 非空按文字精确匹配，为空取「无文字」的那个（图标箭头）；
 * 多个命中取最后一个（最内层 / 最靠后）。返回是否禁用与屏幕坐标，点击走原生鼠标。
 */
const FIND_NEXT_FN = `(cfg) => {
  const roots = [document];
  for (const el of document.querySelectorAll('*')) if (el.shadowRoot) roots.push(el.shadowRoot);
  let hit = null;
  for (const root of roots) {
    for (const el of root.querySelectorAll(cfg.css)) {
      const t = (el.innerText || el.textContent || '').trim();
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      if (cfg.texts.length ? cfg.texts.includes(t) : t === '') hit = el;
    }
  }
  if (!hit) return { found: false };
  const off = (el) => !!el && (el.disabled === true || el.getAttribute('aria-disabled') === 'true' || /disabled/i.test(String(el.className || '')));
  if (off(hit) || off(hit.parentElement)) return { found: true, disabled: true };
  hit.scrollIntoView({ block: 'center' });
  const r = hit.getBoundingClientRect();
  return { found: true, disabled: false, active: hit.getAttribute('aria-selected') === 'true', x: r.x + r.width / 2, y: r.y + r.height / 2 };
}`;

const BROWSE_HELPERS = `      const page = task.page("p1");
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const rand = (a, b) => a + Math.random() * (b - a);
      const pause = () => sleep(rand(P.pauseMinMs, P.pauseMaxMs));
      const rx = (s) => (s ? new RegExp(s, "i") : null);
      const G = { loginUrl: rx(P.gates.loginUrl), riskUrl: rx(P.gates.riskUrl), loginText: rx(P.gates.loginText), riskText: rx(P.gates.riskText) };
      const seen = new Set();
      const pending = [];
      const collect = (events) => {
        for (const ev of events || []) {
          if (!ev || ev.method !== "Network.responseReceived") continue;
          const r = (ev.params && ev.params.response) || {};
          const url = String(r.url || "");
          const id = ev.params.requestId;
          if (id && !seen.has(id) && P.patterns.some((x) => url.includes(x))) {
            seen.add(id);
            pending.push({ requestId: id, url, status: Number(r.status) || 0 });
          }
        }
      };
      const gate = async (withText) => {
        const href = String(await page.evaluate("location.href").catch(() => ""));
        if (G.riskUrl && G.riskUrl.test(href)) return "risk";
        if (G.loginUrl && G.loginUrl.test(href)) return "login";
        if (!withText) return null;
        const ui = (await page.evaluate(${JSON.stringify(GATE_SCOPE_EXPR)}).catch(() => null)) || {};
        const challenge = String(ui.challenge || ""), login = String(ui.login || "");
        if (G.riskText && G.riskText.test(challenge)) return "risk";
        if (G.riskUrl && G.riskUrl.test(challenge)) return "risk";
        if (G.loginText && G.loginText.test(login)) return "login";
        return null;
      };
      const readBody = async (requestId) => {
        for (let attempt = 0; attempt < 3; attempt += 1) {
          try {
            const r = await page.cdp("Network.getResponseBody", { requestId });
            const raw = typeof r.body === "string" ? r.body : "";
            return r.base64Encoded === true ? Buffer.from(raw, "base64").toString("utf8") : raw;
          } catch {
            await sleep(400);
          }
        }
        return null;
      };`;

const BROWSE_WAIT = `      const waitPage = async (ms) => {
        const deadline = Date.now() + ms;
        let lastGate = Date.now();
        collect(await page.events());
        while (pending.length === 0 && Date.now() < deadline) {
          await sleep(250);
          collect(await page.events());
          if (Date.now() - lastGate > 1000) {
            lastGate = Date.now();
            const g = await gate(false);
            if (g) return { gate: g, responses: [] };
          }
        }
        if (pending.length === 0) return { gate: await gate(true), responses: [] };
        await sleep(P.settleMs);
        collect(await page.events());
        const responses = [];
        for (const p of pending.splice(0)) {
          const body = await readBody(p.requestId);
          if (body !== null) responses.push({ url: p.url, status: p.status, body });
        }
        return { gate: null, responses };
      };
      const findControl = (cfg) => page.evaluate("(" + ${JSON.stringify(FIND_NEXT_FN)} + ")(" + JSON.stringify(cfg) + ")");
      const clickAt = async (hit) => {
        await sleep(rand(300, 800));
        await page.mouse.move(hit.x + rand(-3, 3), hit.y + rand(-2, 2), { steps: 8 + Math.floor(rand(0, 8)) });
        await page.mouse.click(hit.x, hit.y);
      };
      const advance = async () => {
        const info = await page.info().catch(() => ({ w: 1280, h: 800 }));
        if (P.next.kind === "scroll") {
          await page.mouse.move(rand(0.35, 0.65) * (info.w || 1280), rand(0.45, 0.7) * (info.h || 800), { steps: 6 + Math.floor(rand(0, 6)) });
          const n = 3 + Math.floor(rand(0, 4));
          for (let i = 0; i < n; i += 1) {
            await page.mouse.wheel(0, rand(400, 900));
            await sleep(rand(250, 700));
            // 新的一页一到就停手：一串滚轮不能一口气吞下好几页（30 天截止与 2–6 秒停顿要逐页生效）
            collect(await page.events());
            if (pending.length > 0) break;
          }
          return "moved";
        }
        const hit = await findControl(P.next);
        if (!hit || !hit.found) return "pagination_missing";
        if (hit.disabled) return "no_more";
        await clickAt(hit);
        return "moved";
      };`;

const BROWSE_MAIN = `      // 每次点菜单前都重新看一眼 URL 与验证/登录界面（停顿期间也可能弹出来）
      const clickText = async (texts) => {
        const g = await gate(true);
        if (g) return g;
        const hit = await findControl({ css: P.entry.css, texts });
        if (!hit || !hit.found || hit.disabled) return "missing";
        await clickAt(hit);
        return "clicked";
      };
      // 像人一样从官方页面的菜单点进数据页（公众号：内容管理 → 发表记录）；不手拼任何数据地址
      const enter = async () => {
        const deadline = Date.now() + P.waitMs;
        while (Date.now() < deadline) {
          const t = await clickText(P.entry.target);
          if (t !== "missing") return t === "clicked" ? "ok" : t;
          if (P.entry.openers.length > 0) {
            const o = await clickText(P.entry.openers);
            if (o === "login" || o === "risk") return o;
            if (o === "clicked") {
              await pause();
              const t2 = await clickText(P.entry.target);
              if (t2 !== "missing") return t2 === "clicked" ? "ok" : t2;
            }
          }
          await sleep(1000);
        }
        return (await gate(true)) || "entry_missing";
      };
      const inspect = (0, eval)("(" + P.inspectSrc + ")");
      await page.cdp("Network.enable", {});
      await page.events();
      await page.goto(P.url, { waitUntil: "domcontentloaded", timeout: P.navTimeoutMs }).catch(() => {});
      if (P.entry) {
        const entered = await enter();
        if (entered === "entry_missing") return { pages: 0, end: "entry_missing", gate: null };
        if (entered !== "ok") return { pages: 0, end: "gate", gate: entered };
      }
      let pages = 0;
      for (let i = 0; i < P.maxPages; i += 1) {
        const got = await waitPage(i === 0 ? P.waitMs : P.nextWaitMs);
        if (got.gate) return { pages, end: "gate", gate: got.gate };
        if (got.responses.length === 0) return { pages, end: i === 0 ? "no_response" : "no_new_response", gate: null };
        console.log(${JSON.stringify("__PAGE__")} + JSON.stringify({ index: i, responses: got.responses }));
        pages += 1;
        // 有数据也要先看页面是不是已经跳到登录/验证页，再决定下一步（拿到响应 ≠ 没被风控）
        const after = await gate(true);
        if (after) return { pages, end: "gate", gate: after };
        if (got.responses.some((r) => r.status < 200 || r.status >= 300)) return { pages, end: "http_status", gate: null };
        let seenInfo = { oldestMs: null, hasMore: null, terminal: null };
        try { seenInfo = inspect(got.responses) || seenInfo; } catch { /* 判不出就按「还有」处理，翻页上限兜底 */ }
        if (seenInfo.terminal === "login" || seenInfo.terminal === "risk") return { pages, end: "gate", gate: seenInfo.terminal };
        if (typeof seenInfo.oldestMs === "number" && seenInfo.oldestMs < P.cutoffMs) return { pages, end: "cutoff", gate: null };
        if (seenInfo.hasMore === false) return { pages, end: "no_more", gate: null };
        if (i === P.maxPages - 1) break;
        await pause();
        const before = await gate(true);
        if (before) return { pages, end: "gate", gate: before };
        const moved = await advance();
        if (moved !== "moved") return { pages, end: moved, gate: null };
      }
      return { pages, end: "max_pages", gate: null };`;

/** 旁听一次抓取的参数（平台差异全在这里，脚本本身不认平台） */
export interface BrowseParams {
  space: string;
  url: string;
  /** 打开 url 后先从页面菜单点进数据页：找 target 文字的链接点它；找不到先点 openers 展开菜单 */
  entry?: { css: string; target: string[]; openers: string[] };
  patterns: string[];
  gates: { loginUrl?: string; riskUrl?: string; loginText?: string; riskText?: string };
  next: { kind: "scroll" } | { kind: "click"; css: string; texts: string[] };
  /** 自包含 JS 函数源码：(responses) => { oldestMs, hasMore, terminal? } —— 决定还翻不翻；terminal=login/risk 立刻收手 */
  inspectSrc: string;
  cutoffMs: number;
  maxPages: number;
  waitMs: number;
  nextWaitMs: number;
  settleMs: number;
  navTimeoutMs: number;
  pauseMinMs: number;
  pauseMaxMs: number;
}

/**
 * 旁听抓取：一个子进程走完「开 Network → 打开官方页 → 收页面自己的数据响应 → 像人一样翻页 → 关 TaskSpace」。
 * 每页先打一行 EGO_PAGE_MARKER；翻页前随机停 pauseMin–pauseMax；碰到登录页 / 风控页立刻收手（不绕过）。
 */
export function browseScript(p: BrowseParams): string {
  const body = [BROWSE_HELPERS, BROWSE_WAIT, BROWSE_MAIN].join("\n").replace(JSON.stringify("__PAGE__"), JSON.stringify(EGO_PAGE_MARKER));
  return wrap(p, body, { finishOnError: true, finishAlways: true });
}

/** 逐条访问时每访问完一条打一行：子进程之后出错 / 被杀，已拿到的条目父进程照样能用 */
export const EGO_VISIT_MARKER = "__AUTOCREW_EGO_VISIT__";

const VISIT_MAIN = `      const findTab = async () => {
        const hit = await findControl(P.tab).catch(() => null);
        return hit && hit.found && !hit.disabled ? hit : null;
      };
      // 进页 → 等标签出现 → 像人一样先看一会儿再点（2026-11-06 真机：标签一出现就点，页面还在加载总览，
      // 重渲染后又回到「总览」，画像请求根本不发）→ 等属于这一条的响应；点了没切过去（aria-selected 不是 true）就再点，最多 3 次
      const openTabAndWait = async (v) => {
        const deadline = Date.now() + P.waitMs;
        let seen = null;
        while (!seen && Date.now() < deadline) {
          const g = await gate(false);
          if (g) return { gate: g };
          seen = await findTab();
          if (!seen) await sleep(500);
        }
        if (!seen) return { gate: await gate(true), miss: "tab_missing", responses: [] };
        await pause();
        // 每次点之前都看一眼验证/登录弹层：弹层盖着时下面的标签可能仍「可见」，不能隔着弹层点
        const g1 = await gate(true);
        if (g1) return { gate: g1 };
        const first = await findTab();
        if (!first) return { gate: await gate(true), miss: "tab_missing", responses: [] };
        await clickAt(first);
        // 点完才开始等响应（单独计时）：找标签、停顿、挪鼠标花掉的时间不能算进等数据的预算里
        const mine = () => pending.filter((x) => x.url.includes(v.match));
        const respDeadline = Date.now() + P.waitMs;
        let clicks = 1;
        let lastClick = Date.now();
        collect(await page.events());
        while (mine().length === 0 && Date.now() < respDeadline) {
          await sleep(250);
          collect(await page.events());
          if (mine().length > 0 || clicks >= 3 || Date.now() - lastClick < 3000) continue;
          const again = await findTab();
          if (!again || again.active) continue;
          const g2 = await gate(true);
          if (g2) return { gate: g2 };
          await clickAt(again);
          clicks += 1;
          lastClick = Date.now();
        }
        if (mine().length === 0) return { gate: await gate(true), miss: "no_response", responses: [] };
        await sleep(P.settleMs);
        collect(await page.events());
        const responses = [];
        for (const x of mine()) {
          const body = await readBody(x.requestId);
          if (body !== null) responses.push({ url: x.url, status: x.status, body });
        }
        pending.splice(0);
        return { gate: null, miss: responses.length ? null : "no_body", responses };
      };
      const terminalOf = (0, eval)("(" + P.terminalSrc + ")");
      await page.cdp("Network.enable", {});
      await page.events();
      for (let i = 0; i < P.visits.length; i += 1) {
        const v = P.visits[i];
        if (i > 0) {
          await pause();
          const before = await gate(true);
          if (before) return { end: "gate", gate: before };
        }
        collect(await page.events());
        pending.splice(0);
        await page.goto(v.url, { waitUntil: "domcontentloaded", timeout: P.navTimeoutMs }).catch(() => {});
        const got = await openTabAndWait(v);
        if (got.gate) return { end: "gate", gate: got.gate };
        console.log(${JSON.stringify("__VISIT__")} + JSON.stringify({ key: v.key, miss: got.miss, responses: got.responses }));
        // 响应本身说没登录/被风控（页面上不一定有弹层）：这一条已交回，后面的不再开
        let terminal = null;
        try { terminal = terminalOf(got.responses); } catch { /* 判不出就按没终止，交给解析器 */ }
        if (terminal === "login" || terminal === "risk") return { end: "gate", gate: terminal };
      }
      return { end: "done", gate: null };`;

/** 逐条访问的参数：每条一个官方页面地址，进页后点同一个标签，旁听属于这一条的响应 */
export interface VisitParams {
  space: string;
  /** match：响应地址里必须含的片段（如 `item_id=<作品 id>`），防止把上一页迟到的响应安到这一条上 */
  visits: Array<{ key: string; url: string; match: string }>;
  tab: { css: string; texts: string[] };
  patterns: string[];
  gates: BrowseParams["gates"];
  /** 自包含 JS 函数源码：(responses) => "login" | "risk" | null —— 响应本身是终止态就当场停手，不再开下一条 */
  terminalSrc: string;
  /** 每条从进页到拿到响应的上限 */
  waitMs: number;
  settleMs: number;
  navTimeoutMs: number;
  pauseMinMs: number;
  pauseMaxMs: number;
}

/**
 * 逐条访问（抖音作品详情页「观众分析」）：一个子进程按顺序打开每条作品的官方页面、点标签、旁听页面自己收到的响应。
 * 每条之间随机停 pauseMin–pauseMax；碰到登录页 / 风控页立刻收手（不绕过），任何路径都 finish({ keep: [] })。
 */
export function visitScript(p: VisitParams): string {
  const body = [BROWSE_HELPERS, BROWSE_WAIT, VISIT_MAIN].join("\n").replace(JSON.stringify("__VISIT__"), JSON.stringify(EGO_VISIT_MARKER));
  return wrap(p, body, { finishOnError: true, finishAlways: true });
}

/** 关掉 TaskSpace（不保留任何 Agent 页；用户自己的标签受 ego lite 保护，不会被关）——父进程兜底收尾用 */
export function finishScript(p: { space: number }): string {
  const body = `      await task.finish({ keep: [] });
      return {};`;
  return wrap(p, body, { finishOnError: false, finishAlways: false });
}

/**
 * 给人登录用：在新 TaskSpace 里打开平台后台，交给用户（handOff）——登录要人扫码 / 输密码，Agent 不碰。
 * 登录态落在 ego lite 的 profile，和数据回流 / 发布用的是同一份（2026-10-25：别再开默认浏览器）。
 * 交出之后不 finish：finish 会把这页一起关掉。
 */
export function openForUserScript(p: { space: string; url: string }): string {
  const body = `      const page = task.page("p1");
      await page.goto(P.url);
      await task.handOff();
      return {};`;
  return wrap(p, body, { finishOnError: true, finishAlways: false });
}

/** doctor 用：只连一下 ego lite（列 TaskSpace），不开任何页 */
export function pingScript(): string {
  return `${prelude({})}
try {
  const spaces = await listTaskSpaces();
  emit({ ok: true, spaces: Array.isArray(spaces) ? spaces.length : 0 });
} catch (e) {
  emit({ ok: false, stage: "connect", error: errText(e) });
}
`;
}
