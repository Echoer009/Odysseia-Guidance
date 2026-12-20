const base = location.pathname.startsWith("/admin") ? "/admin" : "";
const API_BASE = `${base}/api`;

const appEl = document.getElementById("app");
const toastRoot = document.getElementById("toast-root");

const state = {
  userId: null,
  route: "overview",
  dataResource: "member_profiles",
  resources: [],
};

function toast(msg, type = "ok") {
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.textContent = msg;
  toastRoot.appendChild(el);
  setTimeout(() => el.remove(), 3200);
}

async function api(path, opts = {}) {
  const init = {
    method: opts.method || "GET",
    headers: {},
  };
  if (opts.body !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(opts.body);
  }
  const resp = await fetch(`${API_BASE}/${path.replace(/^\/+/, "")}`, init);
  if (resp.status === 401) {
    state.userId = null;
    renderLogin();
    throw new Error("未登录或会话已过期");
  }
  const text = await resp.text();
  let data = null;
  if (text) {
    try { data = JSON.parse(text); } catch { data = text; }
  }
  if (!resp.ok) {
    const msg = (data && typeof data === "object" && (data.detail || data.message)) || text || `HTTP ${resp.status}`;
    toast(String(msg), "err");
    throw new Error(String(msg));
  }
  return data;
}

function h(tag, attrs = {}, children = []) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "text") el.textContent = String(v);
    else if (k === "html") el.innerHTML = String(v);
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === "checked" || k === "disabled" || k === "selected") el[k] = Boolean(v);
    else if (k === "value") el.value = String(v);
    else el.setAttribute(k, String(v));
  }
  const list = Array.isArray(children) ? children : [children];
  for (const child of list) {
    if (child === null || child === undefined || child === false) continue;
    el.appendChild(typeof child === "string" || typeof child === "number" ? document.createTextNode(String(child)) : child);
  }
  return el;
}

const ICONS = {
  overview: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>',
  settings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/></svg>',
  channels: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="4" y1="9" x2="20" y2="9"/><line x1="4" y1="15" x2="20" y2="15"/><line x1="10" y1="3" x2="8" y2="21"/><line x1="16" y1="3" x2="14" y2="21"/></svg>',
  tools: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76Z"/></svg>',
  instructions: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="13" y2="17"/></svg>',
  persona: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>',
  tuning: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/></svg>',
  festivals: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>',
  moderation: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/></svg>',
  economy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M12 7v10M9 10h6M9 14h6"/></svg>',
  data: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"/><path d="M3 12c0 1.66 4 3 9 3s9-1.34 9-3"/></svg>',
  audit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2"/><rect x="9" y="3" width="6" height="4" rx="1"/></svg>',
  logout: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>',
  empty: '<svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 14h5l2 2h4l2-2h5"/></svg>',
};

const NAV = [
  [
    { id: "overview", label: "总览", icon: "overview" },
    { id: "settings", label: "开关与工具", icon: "tools" },
    { id: "channels", label: "冷却与暖贴", icon: "channels" },
  ],
  [
    { id: "instructions", label: "作用域指令", icon: "instructions" },
    { id: "persona", label: "人设文案", icon: "persona" },
    { id: "tuning", label: "数值调参", icon: "tuning" },
    { id: "festivals", label: "节日活动", icon: "festivals" },
  ],
  [
    { id: "moderation", label: "封禁与词库", icon: "moderation" },
    { id: "economy", label: "经济与公告", icon: "economy" },
    { id: "data", label: "数据管理", icon: "data" },
    { id: "audit", label: "操作日志", icon: "audit" },
  ],
];

function fmtTime(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString("zh-CN", { hour12: false });
}

function emptyBox(label) {
  return h("div", { class: "empty", "aria-label": label }, [h("span", { html: ICONS.empty })]);
}

function openDrawer({ title, body, onSave, saveLabel = "保存", extraButtons = [] }) {
  const close = () => backdrop.remove();
  const saveBtn = onSave
    ? h("button", {
        class: "btn btn-primary",
        text: saveLabel,
        onClick: async () => {
          saveBtn.disabled = true;
          try {
            const ok = await onSave();
            if (ok !== false) close();
          } finally {
            saveBtn.disabled = false;
          }
        },
      })
    : null;

  const backdrop = h(
    "div",
    {
      class: "backdrop",
      onClick: (e) => { if (e.target === backdrop) close(); },
    },
    [
      h("div", { class: "drawer" }, [
        h("div", { class: "drawer-head" }, [
          h("strong", { text: title }),
          h("button", { class: "btn btn-sm", text: "关闭", onClick: close }),
        ]),
        h("div", { class: "drawer-body" }, Array.isArray(body) ? body : [body]),
        h("div", { class: "drawer-foot" }, [
          ...extraButtons.map((b) =>
            h("button", {
              class: `btn ${b.cls || ""}`,
              text: b.label,
              onClick: async () => {
                const ok = await b.onClick();
                if (ok !== false) close();
              },
            }),
          ),
          h("button", { class: "btn", text: "取消", onClick: close }),
          saveBtn,
        ]),
      ]),
    ],
  );
  document.body.appendChild(backdrop);
  return { close };
}

function renderLogin() {
  appEl.innerHTML = "";
  appEl.appendChild(
    h("div", { class: "login-shell" }, [
      h("div", { class: "login-card" }, [
        h("div", { class: "login-brand" }, [h("span", { text: "类脑娘管理后台" })]),
        h("button", {
          class: "btn btn-primary",
          text: "使用 Discord 登录",
          onClick: () => { location.href = `${API_BASE}/auth/login`; },
        }),
      ]),
    ]),
  );
}

function navigate(routeId) {
  state.route = routeId;
  location.hash = `#/${routeId}`;
  renderShell();
}

function renderShell() {
  appEl.innerHTML = "";
  const sidebar = h("aside", { class: "sidebar" }, [
    h("div", { class: "brand" }, [h("span", { text: "类脑娘后台" })]),
    ...NAV.flatMap((group, gi) => [
      gi > 0 ? h("div", { class: "nav-sep" }) : null,
      h(
        "div",
        { class: "nav-group" },
        group.map((item) =>
          h(
            "button",
            {
              class: `nav-item${state.route === item.id ? " active" : ""}`,
              onClick: () => navigate(item.id),
            },
            [h("span", { html: ICONS[item.icon] }), h("span", { text: item.label })],
          ),
        ),
      ),
    ]),
    h("div", { class: "sidebar-footer" }, [
      h("span", { class: "mono truncate", text: state.userId || "" }),
      h("button", {
        class: "btn btn-icon",
        "aria-label": "退出登录",
        title: "退出登录",
        html: ICONS.logout,
        onClick: async () => {
          try { await api("auth/logout", { method: "POST" }); } catch {}
          state.userId = null;
          renderLogin();
        },
      }),
    ]),
  ]);

  const main = h("main", { class: "main" });
  appEl.appendChild(h("div", { class: "shell" }, [sidebar, main]));
  void renderPage(main);
}

async function renderPage(container) {
  container.innerHTML = "";
  const pages = {
    overview: renderOverview,
    settings: renderSettingsAndTools,
    channels: renderChannels,
    instructions: renderInstructions,
    persona: renderPersona,
    tuning: renderTuning,
    festivals: renderFestivals,
    moderation: renderModeration,
    economy: renderEconomy,
    data: renderData,
    audit: renderAudit,
  };
  const fn = pages[state.route] || renderOverview;
  try {
    await fn(container);
  } catch (err) {
    if (state.userId) container.appendChild(h("div", { class: "card", text: String(err.message || err) }));
  }
}

// --- 1. 总览 ---
async function renderOverview(el) {
  const [ov, audit] = await Promise.all([api("stats/overview"), api("audit?page_size=8")]);
  el.appendChild(h("div", { class: "page-header" }, [h("h1", { text: "总览" })]));

  const statCard = (label, value, sub) =>
    h("div", { class: "card" }, [
      h("div", { class: "stat-label", text: label }),
      h("div", { class: "stat-value", text: value }),
      sub ? h("div", { class: "stat-label", text: sub }) : null,
    ]);

  el.appendChild(
    h("div", { class: "grid grid-4" }, [
      statCard("社区名片", ov.member_count),
      statCard("商店商品", ov.shop_items_count),
      statCard("生效封禁 / 禁言", `${ov.blacklist_count} / ${ov.muted_count}`),
      statCard("作用域指令", ov.scope_instructions_count),
      statCard(
        "当前节日",
        ov.active_festival ? ov.active_festival.name : "无",
        ov.active_festival?.phase || "",
      ),
      statCard(
        "全局对话",
        ov.global.chat_enabled ? "开启" : "关闭",
        `延迟 ${ov.global.reply_delay_seconds}s`,
      ),
    ]),
  );

  // 14日回复柱状图
  const replies = ov.daily_replies || [];
  const maxVal = Math.max(1, ...replies.map((r) => r.count));
  const chartCard = h("div", { class: "card", style: "margin-top:14px" }, [
    h("div", { class: "card-head" }, [h("span", { class: "card-title", text: "近期每日回复" })]),
    replies.length === 0
      ? emptyBox("无回复统计")
      : h(
          "div",
          { class: "bars" },
          replies.map((r) =>
            h("div", { class: "bar-col", title: `${r.date}: ${r.count}` }, [
              h("div", { class: "bar-label", text: r.count }),
              h("div", {
                class: "bar-fill",
                style: `height:${Math.max(4, Math.round((r.count / maxVal) * 76))}px`,
              }),
              h("div", { class: "bar-label", text: String(r.date).slice(5) }),
            ]),
          ),
        ),
  ]);
  el.appendChild(chartCard);

  // 最近审计
  const rows = audit.items || [];
  el.appendChild(
    h("div", { class: "card" }, [
      h("div", { class: "card-head" }, [
        h("span", { class: "card-title", text: "最近操作" }),
        h("button", { class: "btn btn-sm", text: "全部", onClick: () => navigate("audit") }),
      ]),
      rows.length === 0
        ? emptyBox("无操作日志")
        : h("div", { class: "table-wrap" }, [
            h("table", {}, [
              h("thead", {}, [
                h("tr", {}, ["时间", "操作者", "动作", "对象"].map((t) => h("th", { text: t }))),
              ]),
              h(
                "tbody",
                {},
                rows.map((r) =>
                  h("tr", {}, [
                    h("td", { class: "mono", text: fmtTime(r.created_at) }),
                    h("td", { class: "mono", text: r.user_id }),
                    h("td", {}, [h("span", { class: "tag", text: r.action })]),
                    h("td", { class: "mono", text: `${r.target_type}${r.target_id ? `:${r.target_id}` : ""}` }),
                  ]),
                ),
              ),
            ]),
          ]),
    ]),
  );
}

// --- 2. 开关与工具 ---
async function renderSettingsAndTools(el) {
  const [globalCfg, tools] = await Promise.all([api("settings/global"), api("tools")]);
  el.appendChild(h("div", { class: "page-header" }, [h("h1", { text: "开关与工具" })]));

  const form = { ...globalCfg };
  const makeSwitch = (label, key) =>
    h("div", { class: "switch-row" }, [
      h("span", { text: label }),
      h("input", {
        type: "checkbox",
        class: "toggle",
        checked: form[key],
        onChange: (e) => { form[key] = e.target.checked; },
      }),
    ]);

  const delayInput = h("input", {
    type: "number",
    class: "input",
    style: "width:110px",
    min: 0,
    max: 120,
    value: form.reply_delay_seconds,
    onInput: (e) => { form.reply_delay_seconds = Number(e.target.value); },
  });

  const saveGlobalBtn = h("button", {
    class: "btn btn-primary btn-sm",
    text: "保存开关",
    onClick: async () => {
      saveGlobalBtn.disabled = true;
      try {
        await api("settings/global", { method: "PUT", body: form });
        toast("全局开关已保存");
      } finally {
        saveGlobalBtn.disabled = false;
      }
    },
  });

  el.appendChild(
    h("div", { class: "card" }, [
      h("div", { class: "card-head" }, [
        h("span", { class: "card-title", text: "全局开关" }),
        saveGlobalBtn,
      ]),
      makeSwitch("聊天功能", "chat_enabled"),
      makeSwitch("投喂指令", "feeding_command_enabled"),
      makeSwitch("新帖暖贴", "warm_up_enabled"),
      h("div", { class: "switch-row" }, [h("span", { text: "回复延迟（秒）" }), delayInput]),
    ]),
  );

  // 工具列表
  const toolState = tools.map((t) => ({ ...t }));
  const saveToolsBtn = h("button", {
    class: "btn btn-primary btn-sm",
    text: "保存工具状态",
    onClick: async () => {
      saveToolsBtn.disabled = true;
      try {
        const disabled = toolState.filter((t) => !t.enabled).map((t) => t.name);
        await api("tools", { method: "PUT", body: { disabled_tools: disabled } });
        toast("工具状态已保存");
      } finally {
        saveToolsBtn.disabled = false;
      }
    },
  });

  el.appendChild(
    h("div", { class: "card" }, [
      h("div", { class: "card-head" }, [
        h("span", { class: "card-title", text: "AI 工具" }),
        saveToolsBtn,
      ]),
      h("div", { class: "table-wrap" }, [
        h("table", {}, [
          h("thead", {}, [h("tr", {}, ["工具", "说明", "启用"].map((t) => h("th", { text: t })))]),
          h(
            "tbody",
            {},
            toolState.map((t) =>
              h("tr", {}, [
                h("td", {}, [
                  h("span", { class: "mono", text: t.name }),
                  t.protected ? h("span", { class: "tag tag-warn", style: "margin-left:6px", text: "保留" }) : null,
                ]),
                h("td", { text: t.description }),
                h("td", {}, [
                  h("input", {
                    type: "checkbox",
                    class: "toggle",
                    checked: t.enabled,
                    disabled: t.protected,
                    onChange: (e) => { t.enabled = e.target.checked; },
                  }),
                ]),
              ]),
            ),
          ),
        ]),
      ]),
    ]),
  );
}

// --- 3. 冷却与暖贴 ---
async function renderChannels(el) {
  const [cooldowns, warmup] = await Promise.all([
    api("cooldown/channels"),
    api("warmup/channels"),
  ]);

  const openCooldownDrawer = (row) => {
    const isEdit = Boolean(row);
    const guildInput = h("input", { class: "input", value: row?.guild_id ?? warmup.guild_id ?? "" });
    const entityInput = h("input", { class: "input", value: row?.entity_id ?? "", disabled: isEdit });
    const typeSelect = h("select", { class: "select" }, [
      h("option", { value: "channel", text: "频道", selected: (row?.entity_type ?? "channel") === "channel" }),
      h("option", { value: "category", text: "分类", selected: row?.entity_type === "category" }),
    ]);
    const chatSelect = h("select", { class: "select" }, [
      h("option", { value: "inherit", text: "继承上级", selected: row?.chat_enabled == null }),
      h("option", { value: "true", text: "启用", selected: row?.chat_enabled === true }),
      h("option", { value: "false", text: "禁用", selected: row?.chat_enabled === false }),
    ]);
    const secInput = h("input", { type: "number", class: "input", value: row?.cooldown_seconds ?? "" });
    const durInput = h("input", { type: "number", class: "input", value: row?.cooldown_duration ?? "" });
    const limInput = h("input", { type: "number", class: "input", value: row?.cooldown_limit ?? "" });

    openDrawer({
      title: isEdit ? "编辑频道冷却" : "新增频道冷却",
      body: [
        h("label", { class: "field" }, [h("span", { class: "field-label", text: "服务器 ID" }), guildInput]),
        h("label", { class: "field" }, [h("span", { class: "field-label", text: "频道 / 分类 ID" }), entityInput]),
        h("label", { class: "field" }, [h("span", { class: "field-label", text: "类型" }), typeSelect]),
        h("label", { class: "field" }, [h("span", { class: "field-label", text: "对话开关" }), chatSelect]),
        h("label", { class: "field" }, [h("span", { class: "field-label", text: "固定冷却（秒，留空继承）" }), secInput]),
        h("div", { class: "form-grid" }, [
          h("label", { class: "field" }, [h("span", { class: "field-label", text: "频率窗口（秒）" }), durInput]),
          h("label", { class: "field" }, [h("span", { class: "field-label", text: "窗口上限（次）" }), limInput]),
        ]),
      ],
      onSave: async () => {
        const toOptNum = (v) => (String(v).trim() === "" ? null : Number(v));
        await api("cooldown/channels", {
          method: "PUT",
          body: {
            guild_id: guildInput.value.trim(),
            entity_id: entityInput.value.trim(),
            entity_type: typeSelect.value,
            chat_enabled: chatSelect.value === "inherit" ? null : chatSelect.value === "true",
            cooldown_seconds: toOptNum(secInput.value),
            cooldown_duration: toOptNum(durInput.value),
            cooldown_limit: toOptNum(limInput.value),
          },
        });
        toast("已保存频道冷却");
        await renderPage(el);
      },
    });
  };

  el.appendChild(
    h("div", { class: "page-header" }, [
      h("h1", { text: "冷却与暖贴" }),
      h("button", { class: "btn btn-primary btn-sm", text: "新增冷却", onClick: () => openCooldownDrawer(null) }),
    ]),
  );

  el.appendChild(
    h("div", { class: "card" }, [
      h("div", { class: "card-head" }, [h("span", { class: "card-title", text: "频道冷却" })]),
      cooldowns.length === 0
        ? emptyBox("无频道冷却配置")
        : h("div", { class: "table-wrap" }, [
            h("table", {}, [
              h("thead", {}, [
                h("tr", {}, ["对象", "类型", "对话", "固定 CD", "频率 CD", "操作"].map((t) => h("th", { text: t }))),
              ]),
              h(
                "tbody",
                {},
                cooldowns.map((row) =>
                  h("tr", {}, [
                    h("td", { class: "mono", text: row.entity_id }),
                    h("td", { text: row.entity_type === "category" ? "分类" : "频道" }),
                    h("td", {}, [
                      h("span", {
                        class: `tag ${row.chat_enabled === true ? "tag-ok" : row.chat_enabled === false ? "tag-err" : ""}`,
                        text: row.chat_enabled === true ? "开" : row.chat_enabled === false ? "关" : "继承",
                      }),
                    ]),
                    h("td", { class: "mono", text: row.cooldown_seconds != null ? `${row.cooldown_seconds}s` : "—" }),
                    h("td", {
                      class: "mono",
                      text: row.cooldown_duration != null ? `${row.cooldown_limit}次 / ${row.cooldown_duration}s` : "—",
                    }),
                    h("td", { class: "toolbar" }, [
                      h("button", { class: "btn btn-sm", text: "编辑", onClick: () => openCooldownDrawer(row) }),
                      h("button", {
                        class: "btn btn-danger btn-sm",
                        text: "删除",
                        onClick: async () => {
                          await api(`cooldown/channels/${encodeURIComponent(row.guild_id)}/${encodeURIComponent(row.entity_id)}`, {
                            method: "DELETE",
                          });
                          toast("已删除");
                          await renderPage(el);
                        },
                      }),
                    ]),
                  ]),
                ),
              ),
            ]),
          ]),
    ]),
  );

  // 暖贴频道
  const channelIds = (warmup.channels || []).map((c) => c.channel_id);
  const warmupInput = h("textarea", {
    class: "textarea",
    placeholder: "每行一个论坛频道 ID",
    value: channelIds.join("\n"),
  });
  const saveWarmupBtn = h("button", {
    class: "btn btn-primary btn-sm",
    text: "保存暖贴频道",
    onClick: async () => {
      const ids = warmupInput.value.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
      await api("warmup/channels", {
        method: "PUT",
        body: { guild_id: warmup.guild_id, channel_ids: ids },
      });
      toast("暖贴频道已保存");
    },
  });

  el.appendChild(
    h("div", { class: "card" }, [
      h("div", { class: "card-head" }, [
        h("span", { class: "card-title", text: "暖贴论坛频道 ID" }),
        saveWarmupBtn,
      ]),
      warmupInput,
    ]),
  );
}

// --- 4. 作用域指令（scope_instructions）---
async function renderInstructions(el) {
  const list = await api("instructions");

  const openEditor = (row) => {
    const isEdit = Boolean(row);
    const scopeType = h("select", { class: "select" }, [
      ["thread", "帖子 (thread)"],
      ["channel", "频道 (channel)"],
      ["guild", "服务器 (guild)"],
      ["global", "全局 (global)"],
    ].map(([val, label]) => h("option", { value: val, text: label, selected: (row?.scope_type ?? "thread") === val })));
    const scopeId = h("input", { class: "input", value: row?.scope_id ?? "", placeholder: "帖子 / 频道 / 服务器 ID，global 填 global" });
    const enabled = h("input", { type: "checkbox", class: "toggle", checked: row ? row.enabled : true });
    const content = h("textarea", { class: "textarea lg", value: row?.content ?? "" });

    openDrawer({
      title: isEdit ? `编辑指令 #${row.id}` : "新增作用域指令",
      body: [
        h("div", { class: "form-grid" }, [
          h("label", { class: "field" }, [h("span", { class: "field-label", text: "作用域" }), scopeType]),
          h("label", { class: "field" }, [h("span", { class: "field-label", text: "目标 ID" }), scopeId]),
        ]),
        h("div", { class: "switch-row" }, [h("span", { text: "启用" }), enabled]),
        h("label", { class: "field" }, [h("span", { class: "field-label", text: "附加指令内容" }), content]),
      ],
      onSave: async () => {
        const payload = {
          scope_type: scopeType.value,
          scope_id: scopeId.value.trim(),
          content: content.value,
          enabled: enabled.checked,
        };
        if (isEdit) await api(`instructions/${row.id}`, { method: "PUT", body: payload });
        else await api("instructions", { method: "POST", body: payload });
        toast("已保存");
        await renderPage(el);
      },
    });
  };

  el.appendChild(
    h("div", { class: "page-header" }, [
      h("h1", { text: "作用域指令" }),
      h("button", { class: "btn btn-primary btn-sm", text: "新增指令", onClick: () => openEditor(null) }),
    ]),
  );

  el.appendChild(
    h("div", { class: "card" }, [
      list.length === 0
        ? emptyBox("无作用域指令")
        : h("div", { class: "table-wrap" }, [
            h("table", {}, [
              h("thead", {}, [
                h("tr", {}, ["作用域", "目标 ID", "状态", "内容", "更新时间", "操作"].map((t) => h("th", { text: t }))),
              ]),
              h(
                "tbody",
                {},
                list.map((row) =>
                  h("tr", {}, [
                    h("td", {}, [h("span", { class: "tag tag-accent", text: row.scope_type })]),
                    h("td", { class: "mono", text: row.scope_id }),
                    h("td", {}, [
                      h("span", {
                        class: `tag ${row.enabled ? "tag-ok" : ""}`,
                        text: row.enabled ? "启用" : "停用",
                      }),
                    ]),
                    h("td", { class: "truncate", title: row.content, text: row.content }),
                    h("td", { class: "mono", text: fmtTime(row.updated_at) }),
                    h("td", { class: "toolbar" }, [
                      h("button", { class: "btn btn-sm", text: "编辑", onClick: () => openEditor(row) }),
                      h("button", {
                        class: "btn btn-danger btn-sm",
                        text: "删除",
                        onClick: async () => {
                          await api(`instructions/${row.id}`, { method: "DELETE" });
                          toast("已删除");
                          await renderPage(el);
                        },
                      }),
                    ]),
                  ]),
                ),
              ),
            ]),
          ]),
    ]),
  );
}

// --- 5. 人设文案 ---
async function renderPersona(el) {
  const { items } = await api("persona");
  el.appendChild(h("div", { class: "page-header" }, [h("h1", { text: "人设文案" })]));

  const openEditor = (item) => {
    const initial = item.kind === "json" ? JSON.stringify(item.value, null, 2) : String(item.value ?? "");
    const input = h("textarea", { class: "textarea lg", value: initial });
    const extraButtons = item.overridden
      ? [
          {
            label: "恢复默认",
            cls: "btn-danger",
            onClick: async () => {
              await api(`persona/${encodeURIComponent(item.key)}`, { method: "DELETE" });
              toast("已恢复默认");
              await renderPage(el);
            },
          },
        ]
      : [];

    openDrawer({
      title: item.label,
      body: [
        h("div", { class: "mono stat-label", text: item.key }),
        input,
      ],
      extraButtons,
      onSave: async () => {
        let value = input.value;
        if (item.kind === "json") {
          try { value = JSON.parse(input.value); } catch {
            toast("JSON 格式错误", "err");
            return false;
          }
        }
        await api(`persona/${encodeURIComponent(item.key)}`, { method: "PUT", body: { value } });
        toast("已保存");
        await renderPage(el);
      },
    });
  };

  el.appendChild(
    h("div", { class: "card" }, [
      h("div", { class: "table-wrap" }, [
        h("table", {}, [
          h("thead", {}, [h("tr", {}, ["分组", "名称", "状态", "预览", "操作"].map((t) => h("th", { text: t })))]),
          h(
            "tbody",
            {},
            items.map((item) => {
              const preview = item.kind === "json" ? JSON.stringify(item.value) : String(item.value ?? "");
              return h("tr", {}, [
                h("td", { text: item.group }),
                h("td", { text: item.label }),
                h("td", {}, [
                  item.overridden
                    ? h("span", { class: "tag tag-warn", text: "已覆盖" })
                    : h("span", { class: "tag", text: "默认" }),
                ]),
                h("td", { class: "truncate", text: preview }),
                h("td", {}, [h("button", { class: "btn btn-sm", text: "编辑", onClick: () => openEditor(item) })]),
              ]);
            }),
          ),
        ]),
      ]),
    ]),
  );
}

// --- 6. 数值调参 ---
async function renderTuning(el) {
  const { items } = await api("config/overrides");
  el.appendChild(h("div", { class: "page-header" }, [h("h1", { text: "数值调参" })]));

  const groups = new Map();
  for (const item of items) {
    if (!groups.has(item.group)) groups.set(item.group, []);
    groups.get(item.group).push(item);
  }

  for (const [groupName, list] of groups.entries()) {
    const card = h("div", { class: "card" }, [
      h("div", { class: "card-head" }, [h("span", { class: "card-title", text: groupName })]),
    ]);

    for (const item of list) {
      const isScalarNum = typeof item.default === "number";
      const isScalarBool = typeof item.default === "boolean";
      let control;
      let readValue;

      if (isScalarNum) {
        control = h("input", { type: "number", class: "input", style: "max-width:160px", value: item.effective });
        readValue = () => Number(control.value);
      } else if (isScalarBool) {
        control = h("input", { type: "checkbox", class: "toggle", checked: Boolean(item.effective) });
        readValue = () => control.checked;
      } else {
        control = h("textarea", { class: "textarea", value: JSON.stringify(item.effective, null, 2) });
        readValue = () => JSON.parse(control.value);
      }

      card.appendChild(
        h("div", { style: "padding:12px 0; border-top:1px solid var(--border); display:flex; flex-direction:column; gap:8px;" }, [
          h("div", { class: "card-head", style: "margin-bottom:0" }, [
            h("div", { class: "toolbar" }, [
              h("strong", { text: item.label }),
              h("span", { class: "mono stat-label", text: item.key }),
              item.overridden ? h("span", { class: "tag tag-warn", text: "已覆盖" }) : null,
            ]),
            h("div", { class: "toolbar" }, [
              item.overridden
                ? h("button", {
                    class: "btn btn-danger btn-sm",
                    text: "恢复默认",
                    onClick: async () => {
                      await api(`config/overrides/${encodeURIComponent(item.key)}`, { method: "DELETE" });
                      toast("已恢复默认");
                      await renderPage(el);
                    },
                  })
                : null,
              h("button", {
                class: "btn btn-primary btn-sm",
                text: "保存",
                onClick: async () => {
                  let value;
                  try { value = readValue(); } catch {
                    toast("JSON 格式错误", "err");
                    return;
                  }
                  await api(`config/overrides/${encodeURIComponent(item.key)}`, { method: "PUT", body: { value } });
                  toast("已保存");
                  await renderPage(el);
                },
              }),
            ]),
          ]),
          control,
        ]),
      );
    }
    el.appendChild(card);
  }
}

// --- 7. 节日活动 ---
async function renderFestivals(el) {
  const { items } = await api("festivals");
  el.appendChild(h("div", { class: "page-header" }, [h("h1", { text: "节日活动" })]));

  for (const fest of items) {
    const enabledSel = h("select", { class: "select" }, [
      h("option", { value: "auto", text: "按时间窗自动", selected: fest.state.enabled === null }),
      h("option", { value: "true", text: "强制开启", selected: fest.state.enabled === true }),
      h("option", { value: "false", text: "强制关闭", selected: fest.state.enabled === false }),
    ]);

    const phaseSel = fest.phases.length
      ? h("select", { class: "select" }, [
          h("option", { value: "", text: "按时间自动", selected: !fest.state.forced_phase_id }),
          ...fest.phases.map((p) =>
            h("option", { value: p.id, text: p.name, selected: fest.state.forced_phase_id === p.id }),
          ),
        ])
      : null;

    const factionSel = fest.factions.length
      ? h("select", { class: "select" }, [
          h("option", { value: "", text: "按结算结果", selected: !fest.state.forced_faction_id }),
          ...fest.factions.map((f) =>
            h("option", { value: f.id, text: `${f.icon || ""} ${f.name}`.trim(), selected: fest.state.forced_faction_id === f.id }),
          ),
        ])
      : null;

    const saveStateBtn = h("button", {
      class: "btn btn-primary btn-sm",
      text: "应用控制",
      onClick: async () => {
        const body = {
          enabled: enabledSel.value === "auto" ? null : enabledSel.value === "true",
        };
        if (phaseSel) body.forced_phase_id = phaseSel.value || null;
        if (factionSel) body.forced_faction_id = factionSel.value || null;
        await api(`festivals/${encodeURIComponent(fest.id)}/state`, { method: "PATCH", body });
        toast("节日状态已更新");
        await renderPage(el);
      },
    });

    const settleBtn =
      fest.factions.length && !fest.state.settled_at
        ? h("button", {
            class: "btn btn-sm",
            text: "立即结算",
            onClick: async () => {
              await api(`festivals/${encodeURIComponent(fest.id)}/settle`, { method: "POST" });
              toast("已结算");
              await renderPage(el);
            },
          })
        : null;

    el.appendChild(
      h("div", { class: "card" }, [
        h("div", { class: "card-head" }, [
          h("div", { class: "toolbar" }, [
            h("strong", { text: fest.name }),
            h("span", { class: "mono stat-label", text: fest.id }),
            fest.is_current ? h("span", { class: "tag tag-ok", text: "进行中" }) : null,
            fest.state.settled_at ? h("span", { class: "tag tag-accent", text: `胜者: ${fest.state.winner_faction_id}` }) : null,
          ]),
          h("div", { class: "toolbar" }, [settleBtn, saveStateBtn]),
        ]),
        h("div", { class: "mono stat-label", style: "margin-bottom:10px", text: `${fmtTime(fest.start)} ~ ${fmtTime(fest.end)}` }),
        h("div", { class: "form-grid" }, [
          h("label", { class: "field" }, [h("span", { class: "field-label", text: "开关覆盖" }), enabledSel]),
          phaseSel ? h("label", { class: "field" }, [h("span", { class: "field-label", text: "阶段覆盖" }), phaseSel]) : null,
          factionSel ? h("label", { class: "field" }, [h("span", { class: "field-label", text: "胜者阵营覆盖" }), factionSel]) : null,
        ]),
        fest.leaderboard.length
          ? h("div", { class: "table-wrap", style: "margin-top:12px" }, [
              h("table", {}, [
                h("thead", {}, [h("tr", {}, ["阵营", "积分", "参与人数 / 笔数"].map((t) => h("th", { text: t })))]),
                h(
                  "tbody",
                  {},
                  fest.leaderboard.map((row, idx) =>
                    h("tr", {}, [
                      h("td", { text: row.name }),
                      h("td", { class: "mono", text: row.points }),
                      h("td", {
                        class: "mono",
                        text: idx === 0 ? `${fest.stats.participants} 人 / ${fest.stats.entries} 笔` : "",
                      }),
                    ]),
                  ),
                ),
              ]),
            ])
          : null,
      ]),
    );
  }
}

// --- 8. 封禁与词库 ---
async function renderModeration(el) {
  const [bl, muted, kw] = await Promise.all([
    api("moderation/blacklist"),
    api("moderation/muted"),
    api("filter/keywords"),
  ]);

  el.appendChild(h("div", { class: "page-header" }, [h("h1", { text: "封禁与词库" })]));

  // 黑名单添加
  const blUser = h("input", { class: "input", placeholder: "用户 ID" });
  const blScope = h("select", { class: "select" }, [
    h("option", { value: "global", text: "全局" }),
    h("option", { value: "guild", text: "服务器" }),
  ]);
  const blGuild = h("input", { class: "input", placeholder: "服务器 ID（guild 时填）" });
  const blMin = h("input", { type: "number", class: "input", placeholder: "时长(分)，留空1年" });

  el.appendChild(
    h("div", { class: "card" }, [
      h("div", { class: "card-head" }, [
        h("span", { class: "card-title", text: "黑名单" }),
        h("button", {
          class: "btn btn-primary btn-sm",
          text: "加入黑名单",
          onClick: async () => {
            await api("moderation/blacklist", {
              method: "POST",
              body: {
                user_id: blUser.value.trim(),
                scope: blScope.value,
                guild_id: blScope.value === "guild" ? blGuild.value.trim() : null,
                duration_minutes: blMin.value ? Number(blMin.value) : null,
              },
            });
            toast("已封禁");
            await renderPage(el);
          },
        }),
      ]),
      h("div", { class: "form-grid", style: "margin-bottom:12px" }, [blUser, blScope, blGuild, blMin]),
      bl.length === 0
        ? emptyBox("无黑名单记录")
        : h("div", { class: "table-wrap" }, [
            h("table", {}, [
              h("thead", {}, [h("tr", {}, ["用户 ID", "范围", "服务器", "到期时间", "操作"].map((t) => h("th", { text: t })))]),
              h(
                "tbody",
                {},
                bl.map((r) =>
                  h("tr", {}, [
                    h("td", { class: "mono", text: r.user_id }),
                    h("td", {}, [h("span", { class: `tag ${r.scope === "global" ? "tag-err" : "tag-warn"}`, text: r.scope === "global" ? "全局" : "服务器" })]),
                    h("td", { class: "mono", text: r.guild_id || "—" }),
                    h("td", { class: "mono", text: fmtTime(r.expires_at) }),
                    h("td", {}, [
                      h("button", {
                        class: "btn btn-danger btn-sm",
                        text: "解封",
                        onClick: async () => {
                          await api(`moderation/blacklist/${r.id}`, { method: "DELETE" });
                          toast("已解封");
                          await renderPage(el);
                        },
                      }),
                    ]),
                  ]),
                ),
              ),
            ]),
          ]),
    ]),
  );

  // 禁言频道
  const mChan = h("input", { class: "input", placeholder: "频道 ID" });
  const mMin = h("input", { type: "number", class: "input", value: "60", placeholder: "时长（分钟）" });
  el.appendChild(
    h("div", { class: "card" }, [
      h("div", { class: "card-head" }, [
        h("span", { class: "card-title", text: "频道禁言" }),
        h("button", {
          class: "btn btn-primary btn-sm",
          text: "禁言频道",
          onClick: async () => {
            await api("moderation/muted", {
              method: "POST",
              body: { channel_id: mChan.value.trim(), duration_minutes: Number(mMin.value) },
            });
            toast("已禁言");
            await renderPage(el);
          },
        }),
      ]),
      h("div", { class: "form-grid", style: "margin-bottom:12px" }, [mChan, mMin]),
      muted.length === 0
        ? emptyBox("无禁言频道")
        : h("div", { class: "table-wrap" }, [
            h("table", {}, [
              h("thead", {}, [h("tr", {}, ["频道 ID", "开始时间", "到期时间", "操作"].map((t) => h("th", { text: t })))]),
              h(
                "tbody",
                {},
                muted.map((r) =>
                  h("tr", {}, [
                    h("td", { class: "mono", text: r.channel_id }),
                    h("td", { class: "mono", text: fmtTime(r.muted_at) }),
                    h("td", { class: "mono", text: fmtTime(r.muted_until) }),
                    h("td", {}, [
                      h("button", {
                        class: "btn btn-danger btn-sm",
                        text: "解除",
                        onClick: async () => {
                          await api(`moderation/muted/${encodeURIComponent(r.channel_id)}`, { method: "DELETE" });
                          toast("已解除");
                          await renderPage(el);
                        },
                      }),
                    ]),
                  ]),
                ),
              ),
            ]),
          ]),
    ]),
  );

  // 敏感词库
  const kwInput = h("input", { class: "input", placeholder: "输入关键词" });
  const kwType = h("select", { class: "select" }, [
    h("option", { value: "block", text: "拦截词" }),
    h("option", { value: "ignore", text: "忽略词" }),
  ]);

  const renderChips = (arr) =>
    arr.length === 0
      ? emptyBox("无关键词")
      : h(
          "div",
          { class: "chips" },
          arr.map((word) =>
            h("span", { class: "chip" }, [
              h("span", { text: word }),
              h("button", {
                text: "×",
                "aria-label": `删除 ${word}`,
                onClick: async () => {
                  await api(`filter/keywords/${encodeURIComponent(word)}`, { method: "DELETE" });
                  toast("已删除");
                  await renderPage(el);
                },
              }),
            ]),
          ),
        );

  el.appendChild(
    h("div", { class: "card" }, [
      h("div", { class: "card-head" }, [
        h("span", { class: "card-title", text: "敏感词过滤" }),
        h("button", {
          class: "btn btn-primary btn-sm",
          text: "添加",
          onClick: async () => {
            await api("filter/keywords", {
              method: "POST",
              body: { keyword: kwInput.value.trim(), ignore: kwType.value === "ignore" },
            });
            toast("已添加");
            await renderPage(el);
          },
        }),
      ]),
      h("div", { class: "form-grid", style: "margin-bottom:12px" }, [kwInput, kwType]),
      h("div", { class: "grid grid-2" }, [
        h("div", {}, [h("div", { class: "field-label", style: "margin-bottom:6px", text: `拦截词 (${kw.keywords.length})` }), renderChips(kw.keywords)]),
        h("div", {}, [h("div", { class: "field-label", style: "margin-bottom:6px", text: `忽略词 (${kw.ignore.length})` }), renderChips(kw.ignore)]),
      ]),
    ]),
  );
}

// --- 9. 经济与公告 ---
async function renderEconomy(el) {
  const ann = await api("shop/announcement");
  el.appendChild(h("div", { class: "page-header" }, [h("h1", { text: "经济与公告" })]));

  const uid = h("input", { class: "input", placeholder: "用户 ID" });
  const amt = h("input", { type: "number", class: "input", placeholder: "金额（正加负扣）" });
  const reason = h("input", { class: "input", placeholder: "调整原因" });

  const annInput = h("textarea", { class: "textarea lg", value: ann.content || "" });

  el.appendChild(
    h("div", { class: "grid grid-2" }, [
      h("div", { class: "card" }, [
        h("div", { class: "card-head" }, [
          h("span", { class: "card-title", text: "余额调整" }),
          h("button", {
            class: "btn btn-primary btn-sm",
            text: "执行调整",
            onClick: async () => {
              const res = await api("economy/adjust", {
                method: "POST",
                body: { user_id: uid.value.trim(), amount: Number(amt.value), reason: reason.value.trim() },
              });
              toast(`已调整，当前余额 ${res.new_balance}`);
              amt.value = "";
              reason.value = "";
            },
          }),
        ]),
        h("div", { style: "display:flex; flex-direction:column; gap:10px" }, [
          h("label", { class: "field" }, [h("span", { class: "field-label", text: "用户 ID" }), uid]),
          h("label", { class: "field" }, [h("span", { class: "field-label", text: "金额" }), amt]),
          h("label", { class: "field" }, [h("span", { class: "field-label", text: "原因" }), reason]),
        ]),
      ]),
      h("div", { class: "card" }, [
        h("div", { class: "card-head" }, [
          h("span", { class: "card-title", text: "商店公告" }),
          h("button", {
            class: "btn btn-primary btn-sm",
            text: "保存公告",
            onClick: async () => {
              await api("shop/announcement", { method: "PUT", body: { content: annInput.value } });
              toast("公告已保存");
            },
          }),
        ]),
        annInput,
      ]),
    ]),
  );
}

// --- 10. 通用数据管理 ---
async function renderData(el) {
  if (state.resources.length === 0) {
    const res = await api("data");
    state.resources = res.resources || [];
  }
  let page = 1;
  let q = "";
  const pageSize = 20;

  const root = h("div");
  el.appendChild(root);

  const load = async () => {
    const qs = new URLSearchParams({ q, page: String(page), page_size: String(pageSize) });
    const data = await api(`data/${encodeURIComponent(state.dataResource)}?${qs.toString()}`);
    root.innerHTML = "";

    const openRecordDrawer = (row) => {
      const isEdit = Boolean(row);
      const editableFields = data.fields.filter((f) => f.editable && (!isEdit || f.name !== data.pk));
      const controls = new Map();

      const body = editableFields.map((field) => {
        const val = row ? row[field.name] : null;
        let ctrl;
        if (field.type === "bool") {
          ctrl = h("input", { type: "checkbox", class: "toggle", checked: Boolean(val) });
        } else if (field.type === "text" || field.type === "json") {
          const textVal = field.type === "json" ? (val == null ? "" : JSON.stringify(val, null, 2)) : String(val ?? "");
          ctrl = h("textarea", { class: "textarea", value: textVal });
        } else if (field.type === "int" || field.type === "float") {
          ctrl = h("input", { type: "number", class: "input", value: val ?? "" });
        } else {
          ctrl = h("input", { class: "input", value: val ?? "" });
        }
        controls.set(field, ctrl);
        return h("label", { class: "field" }, [
          h("span", { class: "field-label", text: `${field.label} (${field.name})` }),
          ctrl,
        ]);
      });

      openDrawer({
        title: isEdit ? `编辑 #${row[data.pk]}` : "新建记录",
        body,
        onSave: async () => {
          const payload = {};
          for (const [field, ctrl] of controls.entries()) {
            if (field.type === "bool") payload[field.name] = ctrl.checked;
            else if (field.type === "int" || field.type === "float") {
              payload[field.name] = ctrl.value.trim() === "" ? null : Number(ctrl.value);
            } else if (field.type === "json") {
              const t = ctrl.value.trim();
              if (!t) payload[field.name] = null;
              else {
                try { payload[field.name] = JSON.parse(t); } catch {
                  toast(`${field.label} JSON 格式错误`, "err");
                  return false;
                }
              }
            } else {
              payload[field.name] = ctrl.value;
            }
          }
          if (isEdit) {
            await api(`data/${encodeURIComponent(state.dataResource)}/${encodeURIComponent(String(row[data.pk]))}`, {
              method: "PUT",
              body: payload,
            });
          } else {
            await api(`data/${encodeURIComponent(state.dataResource)}`, { method: "POST", body: payload });
          }
          toast("已保存");
          await load();
        },
      });
    };

    const searchInput = h("input", {
      class: "input",
      style: "width:220px",
      placeholder: "搜索...",
      value: q,
      onKeydown: (e) => {
        if (e.key === "Enter") {
          q = searchInput.value.trim();
          page = 1;
          void load();
        }
      },
    });

    root.appendChild(
      h("div", { class: "page-header" }, [
        h("h1", { text: "数据管理" }),
        h("div", { class: "toolbar" }, [
          searchInput,
          h("button", {
            class: "btn btn-sm",
            text: "搜索",
            onClick: () => {
              q = searchInput.value.trim();
              page = 1;
              void load();
            },
          }),
          !data.readOnly
            ? h("button", { class: "btn btn-primary btn-sm", text: "新建", onClick: () => openRecordDrawer(null) })
            : null,
        ]),
      ]),
    );

    root.appendChild(
      h(
        "div",
        { class: "tabs" },
        state.resources.map((r) =>
          h("button", {
            class: `tab${state.dataResource === r.name ? " active" : ""}`,
            text: r.label,
            onClick: () => {
              state.dataResource = r.name;
              q = "";
              page = 1;
              void load();
            },
          }),
        ),
      ),
    );

    const visibleFields = data.fields.slice(0, 7);
    const totalPages = Math.max(1, Math.ceil(data.total / pageSize));

    root.appendChild(
      h("div", { class: "card" }, [
        data.items.length === 0
          ? emptyBox("无数据记录")
          : h("div", { class: "table-wrap" }, [
              h("table", {}, [
                h("thead", {}, [
                  h("tr", {}, [
                    ...visibleFields.map((f) => h("th", { text: f.label })),
                    !data.readOnly ? h("th", { text: "操作" }) : null,
                  ]),
                ]),
                h(
                  "tbody",
                  {},
                  data.items.map((row) =>
                    h("tr", {}, [
                      ...visibleFields.map((f) => {
                        const raw = row[f.name];
                        const display =
                          f.type === "datetime"
                            ? fmtTime(raw)
                            : f.type === "bool"
                              ? raw ? "是" : "否"
                              : typeof raw === "object" && raw !== null
                                ? JSON.stringify(raw)
                                : raw ?? "—";
                        return h("td", {
                          class: f.type === "int" || f.type === "datetime" ? "mono" : "truncate",
                          title: String(display),
                          text: display,
                        });
                      }),
                      !data.readOnly
                        ? h("td", { class: "toolbar" }, [
                            h("button", { class: "btn btn-sm", text: "编辑", onClick: () => openRecordDrawer(row) }),
                            h("button", {
                              class: "btn btn-danger btn-sm",
                              text: "删除",
                              onClick: async () => {
                                await api(
                                  `data/${encodeURIComponent(state.dataResource)}/${encodeURIComponent(String(row[data.pk]))}`,
                                  { method: "DELETE" },
                                );
                                toast("已删除");
                                await load();
                              },
                            }),
                          ])
                        : null,
                    ]),
                  ),
                ),
              ]),
            ]),
        h("div", { class: "pager" }, [
          h("span", { text: `共 ${data.total} 条 · 第 ${page} / ${totalPages} 页` }),
          h("div", { class: "toolbar" }, [
            h("button", {
              class: "btn btn-sm",
              text: "上一页",
              disabled: page <= 1,
              onClick: () => { page -= 1; void load(); },
            }),
            h("button", {
              class: "btn btn-sm",
              text: "下一页",
              disabled: page >= totalPages,
              onClick: () => { page += 1; void load(); },
            }),
          ]),
        ]),
      ]),
    );
  };

  await load();
}

// --- 11. 操作日志 ---
async function renderAudit(el) {
  let page = 1;
  let targetType = "";
  const pageSize = 30;
  const root = h("div");
  el.appendChild(root);

  const load = async () => {
    const qs = new URLSearchParams({ page: String(page), page_size: String(pageSize) });
    if (targetType) qs.set("target_type", targetType);
    const data = await api(`audit?${qs.toString()}`);
    root.innerHTML = "";

    const filterInput = h("input", {
      class: "input",
      style: "width:200px",
      placeholder: "按对象类型筛选",
      value: targetType,
      onKeydown: (e) => {
        if (e.key === "Enter") {
          targetType = filterInput.value.trim();
          page = 1;
          void load();
        }
      },
    });

    root.appendChild(
      h("div", { class: "page-header" }, [
        h("h1", { text: "操作日志" }),
        h("div", { class: "toolbar" }, [
          filterInput,
          h("button", {
            class: "btn btn-sm",
            text: "筛选",
            onClick: () => {
              targetType = filterInput.value.trim();
              page = 1;
              void load();
            },
          }),
        ]),
      ]),
    );

    const totalPages = Math.max(1, Math.ceil(data.total / pageSize));
    root.appendChild(
      h("div", { class: "card" }, [
        data.items.length === 0
          ? emptyBox("无操作日志")
          : h("div", { class: "table-wrap" }, [
              h("table", {}, [
                h("thead", {}, [
                  h("tr", {}, ["时间", "操作者", "动作", "对象", "详情"].map((t) => h("th", { text: t }))),
                ]),
                h(
                  "tbody",
                  {},
                  data.items.map((r) =>
                    h("tr", {}, [
                      h("td", { class: "mono", text: fmtTime(r.created_at) }),
                      h("td", { class: "mono", text: r.user_id }),
                      h("td", {}, [h("span", { class: "tag", text: r.action })]),
                      h("td", { class: "mono", text: `${r.target_type}${r.target_id ? `:${r.target_id}` : ""}` }),
                      h("td", {
                        class: "mono truncate",
                        title: r.detail ? JSON.stringify(r.detail) : "",
                        text: r.detail ? JSON.stringify(r.detail) : "—",
                      }),
                    ]),
                  ),
                ),
              ]),
            ]),
        h("div", { class: "pager" }, [
          h("span", { text: `共 ${data.total} 条 · 第 ${page} / ${totalPages} 页` }),
          h("div", { class: "toolbar" }, [
            h("button", {
              class: "btn btn-sm",
              text: "上一页",
              disabled: page <= 1,
              onClick: () => { page -= 1; void load(); },
            }),
            h("button", {
              class: "btn btn-sm",
              text: "下一页",
              disabled: page >= totalPages,
              onClick: () => { page += 1; void load(); },
            }),
          ]),
        ]),
      ]),
    );
  };

  await load();
}

// --- 启动 ---
function parseHashRoute() {
  const raw = location.hash.replace(/^#\/?/, "").split("/")[0];
  return raw || "overview";
}

window.addEventListener("hashchange", () => {
  if (!state.userId) return;
  const next = parseHashRoute();
  if (next !== state.route) {
    state.route = next;
    renderShell();
  }
});

async function bootstrap() {
  state.route = parseHashRoute();
  try {
    const resp = await fetch(`${API_BASE}/me`);
    if (!resp.ok) {
      renderLogin();
      return;
    }
    const me = await resp.json();
    if (!me || !me.user_id) {
      renderLogin();
      return;
    }
    state.userId = String(me.user_id);
    renderShell();
  } catch {
    renderLogin();
  }
}

void bootstrap();
