const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => Array.from(root.querySelectorAll(s));
const escapeHtml = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
const prefs = {
  get(k, f) {
    try {
      return localStorage.getItem("hush-" + k) || f;
    } catch {
      return f;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem("hush-" + k, v);
    } catch {}
  },
};
let lang = prefs.get("lang", "en"),
  theme = prefs.get("theme", "light"),
  route = location.hash.slice(1) || "overview";
let petOn =
  prefs.get("motion", "on") === "on" && !matchMedia("(prefers-reduced-motion: reduce)").matches;
const t = (en, ar) => (lang === "ar" ? ar : en);
const paths = {
  grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  palette: '<circle cx="12" cy="12" r="9"/><path d="M12 3v18M3 12h18"/>',
  type: '<path d="M4 5h16M12 5v15M8 20h8"/>',
  layout: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M8 4v16M8 9h13"/>',
  button: '<rect x="3" y="6" width="18" height="12" rx="3"/><path d="M8 12h8"/>',
  input: '<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M8 9v6M6 9h4M6 15h4"/>',
  bell: '<path d="M18 8a6 6 0 0 0-12 0c0 8-3 8-3 9h18c0-1-3-1-3-9M10 21h4"/>',
  layers: '<rect x="7" y="7" width="14" height="14" rx="2"/><path d="M17 7V3H3v14h4"/>',
  message: '<path d="M4 4h16v13H9l-5 4z"/><path d="M8 8h8M8 12h5"/>',
  file: '<path d="M14 3H5v18h14V8zM14 3v5h5M8 12h8M8 16h6"/>',
  lock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3M12 14v3"/>',
  spark: '<path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5z"/>',
  code: '<path d="m8 6-6 6 6 6M16 6l6 6-6 6M14 3l-4 18"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
  moon: '<path d="M20 15A9 9 0 0 1 9 4a9 9 0 1 0 11 11Z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5 19 19M5 19l1.5-1.5M17.5 6.5 19 5"/>',
  download: '<path d="M12 3v12m-4-4 4 4 4-4M4 15v5h16v-5"/>',
  copy: '<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M16 8V3H3v13h5"/>',
  arrow: '<path d="M5 12h14m-6-6 6 6-6 6"/>',
  chevron: '<path d="m9 5 7 7-7 7"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  pause: '<path d="M8 5v14M16 5v14"/>',
  play: '<path d="m7 4 14 8-14 8z"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  attach: '<path d="m9 16 7-7a3 3 0 0 0-4-4L4 13a5 5 0 0 0 7 7l9-9a7 7 0 0 0-10-10"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="1"/>',
  alert: '<path d="m12 3 10 18H2zM12 9v5M12 17v.1"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7v.1"/>',
  refresh: '<path d="M20 8a8 8 0 0 0-14-3L3 8m0-5v5h5M4 16a8 8 0 0 0 14 3l3-3m0 5v-5h-5"/>',
  settings:
    '<path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="3"/><circle cx="15" cy="17" r="3"/>',
  eye: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
};
const icon = (name) =>
  '<svg viewBox="0 0 24 24" aria-hidden="true">' + (paths[name] || paths.grid) + "</svg>";
const groups = [
  [
    ["Getting started", "البداية"],
    [
      ["overview", "Overview", "نظرة عامة", "grid"],
      ["brand", "Brand & identity", "العلامة والهوية", "spark"],
    ],
  ],
  [
    ["Foundations", "الأسس"],
    [
      ["colors", "Colors", "الألوان", "palette"],
      ["typography", "Typography", "الخطوط", "type"],
      ["layout", "Space & structure", "المسافات والبنية", "layout"],
    ],
  ],
  [
    ["Components", "المكوّنات"],
    [
      ["buttons", "Buttons & navigation", "الأزرار والتنقل", "button"],
      ["inputs", "Inputs & controls", "المدخلات والتحكم", "input"],
      ["feedback", "Feedback & data", "التنبيهات والبيانات", "bell"],
      ["overlays", "Dialogs & overlays", "الحوارات والنوافذ", "layers"],
    ],
  ],
  [
    ["AI patterns", "أنماط الذكاء الاصطناعي"],
    [
      ["composer", "Prompt composer", "كتابة الطلبات", "message"],
      ["responses", "Responses & sources", "الإجابات والمصادر", "file"],
      ["permissions", "Human control", "التحكم البشري", "lock"],
      ["workspace", "Workspace", "مساحة العمل", "layout"],
    ],
  ],
  [
    ["Resources", "الموارد"],
    [
      ["mascot", "HUSH & motion", "هاش والحركة", "spark"],
      ["accessibility", "Accessibility", "إمكانية الوصول", "check"],
      ["tokens", "Tokens & handoff", "الرموز والتسليم", "code"],
    ],
  ],
];
const pages = groups.flatMap((g) => g[1]);
const pageInfo = (id) => pages.find((p) => p[0] === id) || pages[0];
const heading = (title, ar, desc, descAr, action = "") =>
  '<div class="page-heading"><div><h1>' +
  t(title, ar) +
  "</h1><p>" +
  t(desc, descAr) +
  "</p></div>" +
  action +
  "</div>";
const section = (title, ar, body, extra = "") =>
  '<section class="space"><div class="section-head"><h2>' +
  t(title, ar) +
  "</h2>" +
  extra +
  "</div>" +
  body +
  "</section>";
const btn = (text, ar, action = "", variant = "", ic = "") =>
  '<button class="btn ' +
  variant +
  '"' +
  (action ? ' data-action="' + action + '"' : "") +
  ">" +
  (ic ? icon(ic) : "") +
  t(text, ar) +
  "</button>";
const code = (source) =>
  '<div class="code-block"><button class="icon-btn copy-code" aria-label="' +
  t("Copy code", "نسخ الكود") +
  '">' +
  icon("copy") +
  "</button><pre><code>" +
  escapeHtml(source) +
  "</code></pre></div>";
function overview() {
  return (
    heading(
      "A little less. A lot clearer.",
      "أقل قليلًا. أوضح كثيرًا.",
      "The HUSH design system. A considered toolkit for AI products, built from paper, graphite, and a healthy respect for boundaries.",
      "نظام تصميم هاش. أدوات متأنية لمنتجات الذكاء الاصطناعي، من الورق والغرافيت واحترام الحدود.",
      '<a class="btn secondary" href="#tokens">' +
        icon("download") +
        t("Get the tokens", "تنزيل الرموز") +
        "</a>",
    ) +
    '<section class="intro"><div><h2>' +
    t("Intelligence, with restraint.", "ذكاء، بقدر من التروي.") +
    "</h2><p>" +
    t(
      "Interfaces that give the work room to breathe. Clear intentions, visible sources, and the final say where it belongs: with you.",
      "واجهات تتيح للعمل أن يتنفس. مقاصد واضحة، ومصادر ظاهرة، والقرار الأخير بيدك.",
    ) +
    '</p><div class="row"><a class="btn" href="#buttons">' +
    t("Explore components", "استكشف المكوّنات") +
    '</a><a class="btn ghost" href="#workspace">' +
    t("Open the workspace", "افتح مساحة العمل") +
    '</a></div></div><div class="intro-art"><img src="assets/hush.png" alt="' +
    t("HUSH, our pixel robot companion", "هاش، رفيقنا الآلي بالبكسل") +
    '"><small>' +
    t("ALL OPINIONS REDACTED.", "جميع الآراء محجوبة.") +
    "</small></div></section>" +
    '<div class="section-head"><h2>' +
    t("Start with the essentials", "ابدأ بالأساسيات") +
    '</h2><span class="small muted">01 — 03</span></div><div class="grid-3">' +
    '<a class="panel" href="#colors"><div class="panel-body"><div class="swatch-row"><span class="c-paper"></span><span class="c-surface"></span><span class="c-muted"></span><span class="c-ink"></span><span class="c-accent"></span></div></div><div class="panel-footer"><span>' +
    t("Color, with purpose", "لون له غاية") +
    "</span>" +
    icon("chevron") +
    "</div></a>" +
    '<a class="panel" href="#typography"><div class="panel-body"><div class="type-sample">Aa Bb Cc</div><div class="type-meta">SF Mono / Menlo<br>Regular · Medium · Semibold</div></div><div class="panel-footer"><span>' +
    t("One typeface. Many voices.", "خط واحد. أصوات متعددة.") +
    "</span>" +
    icon("chevron") +
    "</div></a>" +
    '<a class="panel" href="#buttons"><div class="sample-area"><div class="stack"><span class="btn">' +
    icon("plus") +
    t("New conversation", "محادثة جديدة") +
    '</span><span class="btn secondary">' +
    t("Review the draft", "راجع المسودة") +
    '</span></div></div><div class="panel-footer"><span>' +
    t("Components that do their job", "مكوّنات تؤدي عملها") +
    "</span>" +
    icon("chevron") +
    "</div></a></div>" +
    '<div class="overview-bottom"><section><div class="section-head"><h2>' +
    t("Designed for the AI in the room", "صُمّم للذكاء الاصطناعي الحاضر") +
    "</h2></div>" +
    [
      [
        "01",
        "composer",
        "A place to think",
        "مساحة للتفكير",
        "Prompts, attachments, and clear context.",
        "طلبات ومرفقات وسياق واضح.",
      ],
      [
        "02",
        "responses",
        "Show your working",
        "أظهر مستنداتك",
        "Grounded responses and inspectable sources.",
        "إجابات موثقة ومصادر قابلة للمراجعة.",
      ],
      [
        "03",
        "permissions",
        "Ask before acting",
        "اسأل قبل التنفيذ",
        "Human review at every consequential step.",
        "مراجعة بشرية عند كل خطوة مؤثرة.",
      ],
    ]
      .map(
        (x) =>
          '<a class="component-line" href="#' +
          x[1] +
          '"><span class="number">' +
          x[0] +
          "</span><div><h3>" +
          t(x[2], x[3]) +
          "</h3><p>" +
          t(x[4], x[5]) +
          "</p></div>" +
          icon("chevron") +
          "</a>",
      )
      .join("") +
    '</section><section class="panel"><div class="panel-body"><div class="row spread"><h3>' +
    t("A conversation, considered.", "محادثة متأنية.") +
    "</h3>" +
    icon("message") +
    "</div><p>" +
    t("Keep the interface quiet. Make the next step obvious.", "واجهة هادئة. وخطوة تالية واضحة.") +
    '</p><div class="mini-composer"><p>' +
    t("What would you like to work on?", "ما الذي ترغب في العمل عليه؟") +
    '</p><div class="row spread"><small>' +
    icon("attach") +
    " " +
    t("Add context", "إضافة سياق") +
    '</small><a class="btn sm" href="#composer">' +
    t("Try it", "جرّبها") +
    "</a></div></div></div></section></div>"
  );
}
const renderers = { overview };
function footer() {
  return (
    '<footer class="footer"><span>' +
    t("HUSH / Design system · v1.0", "هاش / نظام التصميم · ١.٠") +
    "</span><span>" +
    t("Less noise. More intention.", "ضجيج أقل. قصد أكثر.") +
    "</span></footer>"
  );
}
function render() {
  if (!pages.some((p) => p[0] === route)) route = "overview";
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
  document.documentElement.dataset.theme = theme;
  document.title = "hush.ai — " + t(pageInfo(route)[1], pageInfo(route)[2]);
  $("#app").innerHTML =
    '<div class="mobile-backdrop" data-action="close-nav"></div><aside class="sidebar"><a class="brand" href="#overview"><img class="brand-icon" src="assets/brand/app-icon.svg" alt=""><span class="wordmark">hush<span>.ai</span></span></a><nav class="nav" aria-label="' +
    t("Design system", "نظام التصميم") +
    '">' +
    groups
      .map(
        (g) =>
          '<div class="nav-group"><div class="nav-heading">' +
          t(...g[0]) +
          "</div>" +
          g[1]
            .map(
              (p) =>
                '<a href="#' +
                p[0] +
                '"' +
                (p[0] === route ? ' aria-current="page"' : "") +
                ">" +
                icon(p[3]) +
                t(p[1], p[2]) +
                "</a>",
            )
            .join("") +
          "</div>",
      )
      .join("") +
    '</nav><div class="side-bottom">' +
    t("Made of paper. Built for people.", "من الورق. ولأجل الناس.") +
    '</div></aside><div class="shell"><header class="topbar"><button class="icon-btn menu-toggle" data-action="menu" aria-label="' +
    t("Open navigation", "فتح التنقل") +
    '">' +
    icon("menu") +
    '</button><div class="breadcrumb"><span>' +
    t("Design system", "نظام التصميم") +
    "</span><span>/</span><span>" +
    t(pageInfo(route)[1], pageInfo(route)[2]) +
    '</span></div><div class="top-actions"><button class="search-trigger" data-action="search" aria-label="' +
    t("Search the design system", "البحث في نظام التصميم") +
    '">' +
    icon("search") +
    "<span>" +
    t("Find something…", "ابحث عن شيء…") +
    '</span><kbd>⌘ K</kbd></button><button class="text-btn" data-action="language" aria-label="' +
    t("Switch to Arabic", "التبديل إلى الإنجليزية") +
    '">' +
    t("العربية", "English") +
    '</button><button class="icon-btn" data-action="theme" aria-label="' +
    t("Switch color theme", "تبديل السمة اللونية") +
    '">' +
    icon(theme === "light" ? "moon" : "sun") +
    '</button></div></header><main id="main" class="main" tabindex="-1">' +
    (renderers[route] ? renderers[route]() : overview()) +
    footer() +
    '</main></div><div class="pet-widget ' +
    (window.hushWorking ? "working" : "") +
    '">' +
    (window.hushWorking
      ? '<span class="pet-quip">' +
        t("Nice try. That’s confidential.", "محاولة لطيفة. هذه معلومات سرية.") +
        "</span>"
      : "") +
    '<img src="assets/' +
    (petOn ? (window.hushWorking ? "hush-working.gif" : "hush.gif") : "hush.png") +
    '" alt="' +
    t("HUSH companion", "رفيق هاش") +
    '"><button data-action="pet" aria-label="' +
    (petOn
      ? t("Pause HUSH animation", "إيقاف حركة هاش")
      : t("Play HUSH animation", "تشغيل حركة هاش")) +
    '">' +
    icon(petOn ? "pause" : "play") +
    "</button></div>";
  bindPage();
}
function bindPage() {}
let toastTimer;
function notify(message) {
  clearTimeout(toastTimer);
  $("#toast").textContent = message;
  $("#toast").classList.add("visible");
  toastTimer = setTimeout(() => $("#toast").classList.remove("visible"), 2800);
}
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    notify(t("Copied to clipboard.", "نُسخ إلى الحافظة."));
  } catch {
    notify(
      t("Clipboard unavailable. Select and copy the text.", "الحافظة غير متاحة. حدد النص وانسخه."),
    );
  }
}
function openDialog(title, body, actions = "") {
  const d = $("#dialog");
  d.innerHTML =
    '<div class="dialog-head"><h2 id="dialog-title">' +
    title +
    '</h2><button class="icon-btn" data-action="close-dialog" aria-label="' +
    t("Close dialog", "إغلاق الحوار") +
    '">' +
    icon("close") +
    "</button></div>" +
    body +
    (actions ? '<div class="dialog-actions">' + actions + "</div>" : "");
  d.setAttribute("aria-labelledby", "dialog-title");
  d.showModal();
}
function openSearch() {
  openDialog(
    t("Find your way", "ابحث عن وجهتك"),
    '<input class="search-input" id="search-input" type="search" placeholder="' +
      t("Components, patterns, tokens…", "مكوّنات، أنماط، رموز…") +
      '" aria-label="' +
      t("Search", "بحث") +
      '"><div class="search-results" id="search-results"></div>',
  );
  const update = () => {
    const query = $("#search-input").value.toLocaleLowerCase();
    const found = pages.filter((p) => (p[1] + " " + p[2]).toLocaleLowerCase().includes(query));
    $("#search-results").innerHTML = found.length
      ? found
          .map(
            (p) =>
              '<button class="search-result" data-go="' +
              p[0] +
              '">' +
              icon(p[3]) +
              t(p[1], p[2]) +
              icon("chevron") +
              "</button>",
          )
          .join("")
      : '<p class="muted small">' +
        t("No results. Try “buttons” or “sources”.", "لا نتائج. جرّب «الأزرار» أو «المصادر».") +
        "</p>";
  };
  $("#search-input").addEventListener("input", update);
  update();
  $("#search-input").focus();
}
document.addEventListener("click", (e) => {
  if (e.target.closest(".skip-link")) {
    e.preventDefault();
    $("#main").focus();
    return;
  }
  const go = e.target.closest("[data-go]");
  if (go) {
    $("#dialog").close();
    location.hash = go.dataset.go;
    return;
  }
  const routeLink = e.target.closest("[data-route]");
  if (routeLink) {
    e.preventDefault();
    location.hash = routeLink.dataset.route;
    return;
  }
  const copy = e.target.closest(".copy-code");
  if (copy) {
    copyText(copy.parentElement.querySelector("code").textContent);
    return;
  }
  const el = e.target.closest("[data-action]");
  if (!el) return;
  const a = el.dataset.action;
  const heldPrompt = $("#prompt")?.value;
  if (a === "search") openSearch();
  if (a === "theme") {
    theme = theme === "light" ? "dark" : "light";
    prefs.set("theme", theme);
    render();
  }
  if (a === "language") {
    lang = lang === "en" ? "ar" : "en";
    prefs.set("lang", lang);
    render();
  }
  if (a === "pet") {
    petOn = !petOn;
    prefs.set("motion", petOn ? "on" : "off");
    render();
  }
  if (a === "menu") {
    $(".sidebar").classList.add("open");
    $(".mobile-backdrop").classList.add("visible");
  }
  if (a === "close-nav") {
    $(".sidebar").classList.remove("open");
    $(".mobile-backdrop").classList.remove("visible");
  }
  if (a === "close-dialog") $("#dialog").close();
  if (["theme", "language", "pet"].includes(a) && heldPrompt !== undefined && $("#prompt"))
    $("#prompt").value = heldPrompt;
  if (typeof pageAction === "function") pageAction(a, el);
});
document.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    if ($("#dialog").open) $("#dialog").close();
    openSearch();
  }
  if (e.key === "Escape") {
    $(".sidebar")?.classList.remove("open");
    $(".mobile-backdrop")?.classList.remove("visible");
  }
});
window.addEventListener("hashchange", () => {
  route = location.hash.slice(1) || "overview";
  render();
  window.scrollTo(0, 0);
});
matchMedia("(prefers-reduced-motion: reduce)").addEventListener("change", (e) => {
  if (e.matches) {
    petOn = false;
    render();
  }
});
render();
