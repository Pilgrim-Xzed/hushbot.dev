const specimen = (en, ar, desc, descAr, html, source = "") =>
  '<section class="specimen"><div class="specimen-title"><h2>' +
  t(en, ar) +
  "</h2><p>" +
  t(desc, descAr) +
  '</p></div><div class="specimen-preview">' +
  html +
  "</div>" +
  (source
    ? "<details><summary>" +
      t("View code", "عرض الكود") +
      "</summary>" +
      code(source) +
      "</details>"
    : "") +
  "</section>";
const note = (en, ar) => '<div class="note">' + icon("info") + "<p>" + t(en, ar) + "</p></div>";
const ruleList = (rows) =>
  '<ul class="rule-list">' +
  rows
    .map(
      (r) =>
        "<li>" +
        icon(r[4] || "check") +
        "<div><strong>" +
        t(r[0], r[1]) +
        "</strong><p>" +
        t(r[2], r[3]) +
        "</p></div></li>",
    )
    .join("") +
  "</ul>";
const colorTokens = [
  ["paper", "Paper", "ورق", "The application background.", "خلفية التطبيق."],
  [
    "surface",
    "Parchment",
    "رقّ",
    "Secondary surfaces and quiet grouping.",
    "أسطح ثانوية وتجميع هادئ.",
  ],
  [
    "canvas",
    "Canvas",
    "لوحة",
    "Focused work and component previews.",
    "العمل المركز ومعاينات المكوّنات.",
  ],
  [
    "ink",
    "Graphite",
    "غرافيت",
    "Primary text and decisive actions.",
    "النص الأساسي والإجراءات الحاسمة.",
  ],
  [
    "muted",
    "Pencil",
    "قلم رصاص",
    "Supporting text, never essential instructions.",
    "نص مساعد، لا تعليمات أساسية.",
  ],
  ["line", "Fold", "طيّة", "Subtle dividers and boundaries.", "فواصل وحدود خفيفة."],
  [
    "accent",
    "Tear blue",
    "زرقة الدموع",
    "Focus, links, and selected context.",
    "التركيز والروابط والسياق المحدد.",
  ],
  ["success", "Resolved", "مكتمل", "A completed, verified action.", "إجراء مكتمل ومتحقق منه."],
  [
    "warning",
    "Attention",
    "انتباه",
    "A decision or clarification is needed.",
    "يلزم قرار أو توضيح.",
  ],
  [
    "danger",
    "Interrupted",
    "متعثر",
    "An error that needs a recovery path.",
    "خطأ يحتاج إلى مسار للتعافي.",
  ],
];
const tokenValue = (name) =>
  getComputedStyle(document.documentElement)
    .getPropertyValue("--" + name)
    .trim();
renderers.colors = () =>
  heading(
    "Color, with a reason.",
    "لون، وله سبب.",
    "A paper-first palette, anchored in graphite. Blue is a small signal, not a personality substitute.",
    "لوحة أساسها الورق ومرساها الغرافيت. الأزرق إشارة صغيرة، لا بديلًا للشخصية.",
  ) +
  '<div class="section-head"><h2>' +
  t("Semantic palette", "لوحة دلالية") +
  '</h2><span class="small muted">' +
  t("Click a swatch to copy its value", "انقر لونًا لنسخ قيمته") +
  '</span></div><div class="token-grid">' +
  colorTokens
    .map(
      (c) =>
        '<button class="color-token" data-token="' +
        c[0] +
        '" aria-label="' +
        t("Copy ", "نسخ ") +
        t(c[1], c[2]) +
        '"><div class="color-block" style="background:var(--' +
        c[0] +
        ')"></div><div class="token-meta"><strong>' +
        t(c[1], c[2]) +
        "</strong><span>--" +
        c[0] +
        " · " +
        tokenValue(c[0]) +
        "</span><small>" +
        t(c[3], c[4]) +
        "</small></div></button>",
    )
    .join("") +
  "</div>" +
  section(
    "A pair, not a paint bucket.",
    "زوج ألوان، لا دلو طلاء.",
    '<div class="grid-2"><div class="contrast-sample"><strong>Aa 123</strong><p>' +
      t("Graphite on paper", "غرافيت على ورق") +
      '</p><small class="muted">' +
      t(
        "Primary reading pair. Use for every essential label.",
        "زوج القراءة الأساسي. لكل تسمية ضرورية.",
      ) +
      '</small></div><div class="contrast-sample"><strong style="color:var(--accent)">Aa 123</strong><p>' +
      t("Tear blue on paper", "زرقة الدموع على ورق") +
      '</p><small class="muted">' +
      t(
        "Interactive emphasis, supported by shape and text.",
        "تمييز تفاعلي تدعمه الأشكال والنصوص.",
      ) +
      "</small></div></div>",
  ) +
  section(
    "Use semantic names",
    "استخدم أسماء دلالية",
    code(
      ".response {\n  background: var(--canvas);\n  color: var(--ink);\n  border: 1px solid var(--line);\n}\n\n.response:focus-visible {\n  outline: 2px solid var(--accent);\n  outline-offset: 4px;\n}",
    ),
  ) +
  note(
    "Light and dark themes share the same token names. Toggle the moon or sun in the header to inspect both.",
    "السمتان الفاتحة والداكنة تشتركان في أسماء الرموز. بدّل رمز القمر أو الشمس لمعاينتهما.",
  );
renderers.typography = () =>
  heading(
    "One voice. Plenty to say.",
    "صوت واحد. والكثير ليقوله.",
    "The original HUSH system-monospace stack. Familiar, precise, and deliberately unpolished at the edges.",
    "مجموعة خطوط هاش الأصلية أحادية المسافة. مألوفة ودقيقة، بقليل مقصود من الخشونة.",
  ) +
  '<div class="panel"><div class="panel-body"><div class="type-sample" style="font-size:72px">Aa Bb Cc</div><p>ABCDEFGHIJKLMNOPQRSTUVWXYZ<br>abcdefghijklmnopqrstuvwxyz<br>0123456789 !? @ # & ( ) [ ]</p></div><div class="panel-footer">ui-monospace / SFMono-Regular / Menlo / Monaco / Consolas</div></div>' +
  section(
    "The type scale",
    "مقياس الخط",
    [
      ["Display", "عنوان كبير", "--text-display", "48 / 1.2", "A little less.", "أقل قليلًا."],
      ["Title", "عنوان", "--text-2xl", "40 / 1.2", "Make room for thought.", "أفسح مجالًا للفكر."],
      ["Section", "قسم", "--text-xl", "28 / 1.4", "The important part.", "الجزء المهم."],
      [
        "Heading",
        "ترويسة",
        "--text-lg",
        "20 / 1.5",
        "Review before applying.",
        "راجع قبل التطبيق.",
      ],
      [
        "Body",
        "نص",
        "--text-md",
        "16 / 1.8",
        "A clear idea deserves a clear sentence.",
        "الفكرة الواضحة تستحق جملة واضحة.",
      ],
      ["Label", "تسمية", "--text-sm", "14 / 1.5", "Add context", "أضف سياقًا"],
      [
        "Metadata",
        "بيانات وصفية",
        "--text-xs",
        "12 / 1.5",
        "Sample document · Ready",
        "مستند تجريبي · جاهز",
      ],
    ]
      .map(
        (x) =>
          '<div class="type-row"><div><strong class="small">' +
          t(x[0], x[1]) +
          "</strong><small>" +
          x[2] +
          "<br>" +
          x[3] +
          '</small></div><div class="type-render" style="font-size:var(' +
          x[2] +
          ')">' +
          t(x[4], x[5]) +
          "</div></div>",
      )
      .join(""),
  ) +
  section(
    "Readability over novelty",
    "القراءة قبل الاستعراض",
    ruleList([
      [
        "Keep the reading measure short.",
        "أبقِ سطور القراءة قصيرة.",
        "Use 55–70 characters per line for AI responses.",
        "استخدم نحو ٥٥–٧٠ حرفًا في السطر للإجابات.",
      ],
      [
        "Use weight to establish hierarchy.",
        "استخدم الوزن لترتيب الأهمية.",
        "Regular for body, medium for labels, semibold for headings.",
        "عادي للنص، ومتوسط للتسميات، وثقيل قليلًا للعناوين.",
      ],
      [
        "Respect the writing system.",
        "احترم نظام الكتابة.",
        "Arabic uses Geeza Pro, Tahoma, or Arial for legibility. Code retains monospace and left-to-right direction.",
        "تستخدم العربية خط جيزة أو تاهوما أو أريال للوضوح. يبقى الكود أحادي المسافة ومن اليسار إلى اليمين.",
      ],
    ]),
  ) +
  code(
    'font-family: ui-monospace, SFMono-Regular, Menlo,\n  Monaco, Consolas, "Liberation Mono", monospace;\n\n/* Arabic reading fallback */\n[lang="ar"] { font-family: "Geeza Pro", Tahoma, Arial, sans-serif; }',
  );
renderers.layout = () =>
  heading(
    "Space does the organizing.",
    "المساحة تتولى التنظيم.",
    "A four-pixel rhythm, modest corners, and boundaries that help people understand what belongs together.",
    "إيقاع من أربعة بكسلات، وزوايا متواضعة، وحدود توضّح ما ينتمي لبعضه.",
  ) +
  specimen(
    "Spacing scale",
    "مقياس المسافات",
    "Use the same rhythm for the smallest control and the largest page.",
    "استخدم الإيقاع نفسه لأصغر عنصر وأكبر صفحة.",
    '<div class="space-table">' +
      [4, 8, 12, 16, 24, 32, 48, 64]
        .map(
          (n, i) =>
            '<div class="space-example"><code>space-' +
            (i + 1) +
            '</code><div class="space-bar" style="inline-size:' +
            n * 4 +
            'px"></div><span class="muted">' +
            n +
            "px</span></div>",
        )
        .join("") +
      "</div>",
    "gap: var(--space-4);\npadding: var(--space-6);\nmargin-block-start: var(--space-7);",
  ) +
  specimen(
    "Corners & boundaries",
    "الزوايا والحدود",
    "A little softness. No floating-card pileup.",
    "قليل من النعومة. دون تكدّس بطاقات عائمة.",
    '<div class="grid-3">' +
      [
        ["4px", "Controls", "عناصر التحكم"],
        ["8px", "Work surfaces", "أسطح العمل"],
        ["12px", "Dialogs", "الحوارات"],
      ]
        .map(
          (x) =>
            '<div class="radius-example" style="border-radius:' +
            x[0] +
            '"><strong>' +
            x[0] +
            '</strong><p class="muted small">' +
            t(x[1], x[2]) +
            "</p></div>",
        )
        .join("") +
      "</div>",
  ) +
  specimen(
    "Application frame",
    "إطار التطبيق",
    "Navigation provides an anchor. The active task gets the room.",
    "التنقل مرساة، والمهمة الحالية تحصل على المساحة.",
    '<div class="layout-diagram"><div>' +
      t("Navigation<br>220–260 px", "التنقل<br>٢٢٠–٢٦٠ بكسل") +
      '</div><div class="diagram-content"><span>' +
      t("Context / tools", "السياق / الأدوات") +
      "</span><span>" +
      t(
        "One primary task<br>Content width: 68 ch<br>Comfortable outer space",
        "مهمة أساسية واحدة<br>عرض المحتوى: ٦٨ حرفًا<br>مساحة خارجية مريحة",
      ) +
      "</span></div></div>",
  ) +
  specimen(
    "Functional iconography",
    "أيقونات وظيفية",
    "A consistent line weight. Every icon button gets a text alternative.",
    "وزن خطوط متناسق. لكل زر أيقونة بديل نصي.",
    '<div class="icon-grid">' +
      [
        "search",
        "message",
        "file",
        "lock",
        "attach",
        "copy",
        "check",
        "close",
        "settings",
        "eye",
        "download",
        "refresh",
        "plus",
        "pause",
        "play",
        "alert",
      ]
        .map((x) => '<div class="icon-cell">' + icon(x) + "<span>" + x + "</span></div>")
        .join("") +
      "</div>",
    '<button class="icon-btn" aria-label="Copy response">\n  <!-- 24 × 24 icon, stroke-width 1.6 -->\n</button>',
  ) +
  note(
    "Use logical properties such as margin-inline and padding-block. The same layout should read naturally in both directions.",
    "استخدم الخصائص المنطقية مثل margin-inline وpadding-block ليبقى التخطيط طبيعيًا في الاتجاهين.",
  );
renderers.buttons = () =>
  heading(
    "An action, clearly stated.",
    "إجراء يُقال بوضوح.",
    "One primary action per area. Labels describe the result. The hierarchy should be obvious before anyone clicks.",
    "إجراء أساسي واحد في كل منطقة. التسميات تصف النتيجة، والأولوية واضحة قبل النقر.",
  ) +
  specimen(
    "Action hierarchy",
    "ترتيب الإجراءات",
    "Strong for the next step. Quiet for the alternatives.",
    "قوي للخطوة التالية، وهادئ للبدائل.",
    '<div class="demo-group">' +
      btn("Create draft", "إنشاء مسودة", "demo-action", "", "plus") +
      btn("Review sources", "مراجعة المصادر", "source", "secondary", "file") +
      btn("Cancel", "إلغاء", "cancel-demo", "ghost") +
      "</div>",
    '<button class="btn">Create draft</button>\n<button class="btn secondary">Review sources</button>\n<button class="btn ghost">Cancel</button>',
  ) +
  specimen(
    "Sizes & states",
    "الأحجام والحالات",
    "Choose the size for the context; preserve a usable touch target.",
    "اختر الحجم بحسب السياق، واحفظ مساحة لمس مناسبة.",
    '<div class="demo-group">' +
      btn("Small", "صغير", "demo-action", "sm") +
      btn("Default", "افتراضي", "demo-action") +
      btn("Large", "كبير", "demo-action", "large") +
      '</div><div class="demo-group"><button class="btn" disabled>' +
      t("Unavailable", "غير متاح") +
      "</button>" +
      btn("Run example", "تشغيل المثال", "loading-demo", "secondary", "play") +
      btn("Delete draft", "حذف المسودة", "delete-dialog", "danger") +
      "</div>",
  ) +
  specimen(
    "Segmented choice",
    "اختيار مقسّم",
    "A single, local view preference. The selected choice remains visible.",
    "تفضيل عرض محلي واحد. الاختيار الحالي يظل ظاهرًا.",
    '<div class="segmented" aria-label="' +
      t("Response length", "طول الإجابة") +
      '">' +
      ["Concise", "Balanced", "Detailed"]
        .map(
          (x, i) =>
            '<button data-segment="' +
            i +
            '" aria-pressed="' +
            (i === 1) +
            '">' +
            t(x, ["موجز", "متوازن", "مفصل"][i]) +
            "</button>",
        )
        .join("") +
      '</div><p class="small muted gap" id="segment-result">' +
      t("Balanced: context without the detour.", "متوازن: سياق دون استطراد.") +
      "</p>",
  ) +
  specimen(
    "Tabs",
    "التبويبات",
    "Related content, one panel at a time. Arrow keys move between tabs.",
    "محتوى مترابط، لوحة واحدة في كل مرة. تنقّل بمفاتيح الأسهم.",
    '<div class="tabs" role="tablist" aria-label="' +
      t("Document details", "تفاصيل المستند") +
      '">' +
      ["Summary", "Sources", "Activity"]
        .map(
          (x, i) =>
            '<button role="tab" id="tab-' +
            i +
            '" aria-controls="tab-panel" aria-selected="' +
            (i === 0) +
            '" tabindex="' +
            (i === 0 ? 0 : -1) +
            '" data-tab="' +
            i +
            '">' +
            t(x, ["الملخص", "المصادر", "النشاط"][i]) +
            "</button>",
        )
        .join("") +
      '</div><div class="tab-panel" role="tabpanel" id="tab-panel" aria-labelledby="tab-0">' +
      t(
        "A concise overview of the sample project brief. The first release focuses on document review and source-backed answers.",
        "ملخص موجز لوثيقة المشروع التجريبية. يركز الإصدار الأول على مراجعة المستندات والإجابات المدعومة بالمصادر.",
      ) +
      "</div>",
    '<div role="tablist" aria-label="Document details">\n  <button role="tab" aria-selected="true"\n    aria-controls="summary" id="summary-tab">Summary</button>\n</div>\n<div id="summary" role="tabpanel" aria-labelledby="summary-tab">…</div>',
  );
renderers.inputs = () =>
  heading(
    "Make a good question easy.",
    "اجعل السؤال الجيد سهلًا.",
    "Labels stay visible. Instructions arrive before the mistake. Errors say what happened and how to recover.",
    "التسميات تبقى ظاهرة. التعليمات تسبق الخطأ. والأخطاء توضّح ما حدث وطريقة إصلاحه.",
  ) +
  specimen(
    "Text fields & validation",
    "حقول النص والتحقق",
    "Submit the example to see a real inline error or success state.",
    "أرسل المثال لمعاينة حالة خطأ أو نجاح فعلية.",
    '<form id="example-form" novalidate><div class="form-grid"><div class="field"><label for="display-name">' +
      t("Display name", "الاسم الظاهر") +
      '</label><input id="display-name" name="name" placeholder="' +
      t("Your name", "اسمك") +
      '" autocomplete="off" required aria-describedby="name-help"><small id="name-help">' +
      t("Shown next to your comments.", "يظهر بجانب تعليقاتك.") +
      '</small></div><div class="field"><label for="demo-email">' +
      t("Email address", "عنوان البريد الإلكتروني") +
      '</label><input id="demo-email" type="email" name="email" placeholder="you@example.com" autocomplete="off" required aria-describedby="email-help"><small id="email-help">' +
      t("Example only. No email is sent.", "مثال فقط. لن يُرسل بريد.") +
      "</small></div></div>" +
      btn("Validate example", "التحقق من المثال", "", "") +
      '<p class="small muted gap" id="form-status" role="status"></p></form>',
    '<label for="email">Email address</label>\n<input id="email" type="email" required\n  aria-describedby="email-help" aria-invalid="false">\n<small id="email-help">Example only. No email is sent.</small>',
  ) +
  specimen(
    "Selections",
    "الاختيارات",
    "Constrain choices when there is a known set of answers.",
    "قيّد الخيارات عندما توجد إجابات محددة.",
    '<div class="form-grid"><div class="field"><label for="tone">' +
      t("Writing tone", "نبرة الكتابة") +
      '</label><select id="tone"><option>' +
      t("Clear and direct", "واضحة ومباشرة") +
      "</option><option>" +
      t("Warm and conversational", "ودودة وحوارية") +
      "</option><option>" +
      t("Formal and precise", "رسمية ودقيقة") +
      '</option></select></div><div class="field"><label for="model-choice">' +
      t("Search a model profile", "ابحث عن ملف نموذج") +
      '</label><input id="model-choice" list="profiles" placeholder="' +
      t("Type to find a profile", "اكتب للعثور على ملف") +
      '"><datalist id="profiles"><option value="HUSH / Balanced"><option value="HUSH / Fast"><option value="HUSH / Thorough"></datalist><small>' +
      t("Illustrative profiles, not connected models.", "ملفات توضيحية، وليست نماذج متصلة.") +
      "</small></div></div>",
  ) +
  specimen(
    "Checks, switches & range",
    "الخانات والمفاتيح والمدى",
    "Use checks for selection and switches for settings that apply immediately.",
    "الخانات للاختيار، والمفاتيح لإعدادات تُطبّق فورًا.",
    '<div class="form-grid"><div class="stack"><label class="check-row"><input type="checkbox" checked><span>' +
      t("Include source excerpts", "تضمين مقتطفات المصادر") +
      "<small>" +
      t("Make supporting evidence easy to inspect.", "اجعل مراجعة الأدلة سهلة.") +
      '</small></span></label><fieldset class="radio-set"><legend>' +
      t("Response format", "تنسيق الإجابة") +
      '</legend><label class="check-row"><input type="radio" name="format" checked> ' +
      t("Paragraphs", "فقرات") +
      '</label><label class="check-row"><input type="radio" name="format"> ' +
      t("Checklist", "قائمة تحقق") +
      '</label></fieldset></div><div><label class="switch-row"><span>' +
      t("Show keyboard hints", "عرض اختصارات لوحة المفاتيح") +
      '</span><span class="switch"><input type="checkbox" id="keyboard-hints" checked><span></span></span></label><div class="field gap"><label for="detail-range">' +
      t("Level of detail", "مستوى التفصيل") +
      ' · <output id="range-value">3</output>/5</label><input class="range" id="detail-range" type="range" min="1" max="5" value="3"><small id="range-copy">' +
      t("Enough context to act.", "سياق كافٍ للتصرف.") +
      "</small></div></div></div>",
  ) +
  note(
    "Never hide a required field name inside a placeholder. Associate help and error text with aria-describedby.",
    "لا تُخفِ اسم الحقل المطلوب في النص النائب. اربط نص المساعدة والخطأ باستخدام aria-describedby.",
  );
const sampleRows = [
  ["Project brief.md", "Ready", "جاهز", "Design team", "فريق التصميم"],
  ["Research notes.txt", "Needs review", "بحاجة لمراجعة", "Research", "البحث"],
  ["Voice guidelines.md", "Ready", "جاهز", "Content", "المحتوى"],
  ["Open questions.md", "Unknown", "غير معروف", "Product", "المنتج"],
  ["Release checklist.md", "Ready", "جاهز", "Product", "المنتج"],
  ["Workshop notes.txt", "Needs review", "بحاجة لمراجعة", "Design team", "فريق التصميم"],
];
let tablePage = 0,
  tableSort = false,
  tableQuery = "";
function tableBody() {
  let filtered = sampleRows.filter((r) => r[0].toLowerCase().includes(tableQuery.toLowerCase()));
  if (tableSort) filtered = [...filtered].sort((a, b) => a[0].localeCompare(b[0]));
  const max = Math.max(0, Math.ceil(filtered.length / 3) - 1);
  tablePage = Math.min(tablePage, max);
  return (
    '<div class="table-wrap"><table><caption class="sr-only">' +
    t("Sample documents", "مستندات تجريبية") +
    '</caption><thead><tr><th scope="col"><button data-action="sort-table">' +
    t("Document", "المستند") +
    " " +
    (tableSort ? "↑" : "↕") +
    '</button></th><th scope="col">' +
    t("Status", "الحالة") +
    '</th><th scope="col">' +
    t("Owner", "المالك") +
    '</th><th scope="col"><span class="sr-only">' +
    t("Actions", "إجراءات") +
    "</span></th></tr></thead><tbody>" +
    filtered
      .slice(tablePage * 3, tablePage * 3 + 3)
      .map(
        (r) =>
          '<tr><td><div class="row">' +
          icon("file") +
          r[0] +
          "</div></td><td>" +
          t(r[1], r[2]) +
          "</td><td>" +
          t(r[3], r[4]) +
          '</td><td><button class="icon-btn" data-action="source" aria-label="' +
          t("View example source", "عرض مصدر المثال") +
          '">' +
          icon("eye") +
          "</button></td></tr>",
      )
      .join("") +
    (filtered.length
      ? ""
      : '<tr><td colspan="4">' +
        t("No matching documents.", "لا توجد مستندات مطابقة.") +
        "</td></tr>") +
    '</tbody></table></div><div class="pagination"><span>' +
    filtered.length +
    " " +
    t("sample documents", "مستندات تجريبية") +
    '</span><div class="row"><button class="btn secondary sm" data-action="table-prev" ' +
    (tablePage === 0 ? "disabled" : "") +
    ">" +
    t("Previous", "السابق") +
    "</button><span>" +
    (tablePage + 1) +
    " / " +
    (max + 1) +
    '</span><button class="btn secondary sm" data-action="table-next" ' +
    (tablePage === max ? "disabled" : "") +
    ">" +
    t("Next", "التالي") +
    "</button></div></div>"
  );
}
renderers.feedback = () =>
  heading(
    "Tell the truth about the state.",
    "قل الحقيقة عن الحالة.",
    "Success, uncertainty, and failure each deserve a clear voice. Use color as reinforcement, never the whole message.",
    "النجاح والشك والفشل تستحق جميعها لغة واضحة. اللون يدعم الرسالة، ولا يحل محلها.",
  ) +
  specimen(
    "Inline feedback",
    "التنبيهات ضمن السياق",
    "Useful, close to the action, and specific about what happens next.",
    "مفيدة وقريبة من الإجراء، وتحدد ما سيحدث لاحقًا.",
    '<div class="stack"><div class="notice success">' +
      icon("check") +
      "<div><strong>" +
      t("Draft saved in this demo", "حُفظت المسودة في هذا المثال") +
      "</strong><p>" +
      t("You can continue editing.", "يمكنك متابعة التحرير.") +
      '</p></div></div><div class="notice warning">' +
      icon("alert") +
      "<div><strong>" +
      t("One detail is still unknown", "تفصيل واحد ما زال مجهولًا") +
      "</strong><p>" +
      t("Confirm the review owner before continuing.", "أكّد مسؤول المراجعة قبل المتابعة.") +
      '</p></div></div><div class="notice danger">' +
      icon("alert") +
      "<div><strong>" +
      t("The example request was interrupted", "انقطع طلب المثال") +
      "</strong><p>" +
      t(
        "Your prompt is still here. Try again when ready.",
        "طلبك ما زال هنا. أعد المحاولة عندما تكون جاهزًا.",
      ) +
      "</p></div>" +
      btn("Retry", "إعادة المحاولة", "retry-notice", "secondary sm") +
      "</div></div>",
  ) +
  specimen(
    "Empty & loading",
    "الفراغ والتحميل",
    "An empty screen should explain the next useful action.",
    "الشاشة الفارغة توضح الخطوة المفيدة التالية.",
    '<div class="grid-2"><div class="empty-state">' +
      icon("file") +
      "<h3>" +
      t("Nothing to review. Yet.", "لا شيء لمراجعته. بعد.") +
      "</h3><p>" +
      t("Start with a sample document and a question.", "ابدأ بمستند تجريبي وسؤال.") +
      '</p><a class="btn secondary" href="#workspace">' +
      t("Open sample workspace", "افتح مساحة العمل التجريبية") +
      '</a></div><div class="stack" style="align-content:center"><div class="row small muted">' +
      icon("file") +
      t("Preparing the example", "جارٍ تجهيز المثال") +
      '</div><div role="img" aria-label="' +
      t("Loading placeholder example", "مثال عنصر نائب للتحميل") +
      '"><div class="skeleton"></div><div class="skeleton medium"></div><div class="skeleton short"></div></div><small class="muted">' +
      t("Static loading specimen. Motion is optional.", "نموذج تحميل ثابت. الحركة اختيارية.") +
      "</small></div></div>",
  ) +
  specimen(
    "Data, without the decoration",
    "بيانات دون زخرفة",
    "Search, sort by document name, and move through the sample rows.",
    "ابحث ورتّب حسب اسم المستند وتنقل بين الصفوف التجريبية.",
    '<div class="table-toolbar"><input class="input" id="table-filter" type="search" placeholder="' +
      t("Find a document…", "ابحث عن مستند…") +
      '" aria-label="' +
      t("Filter sample documents", "تصفية المستندات التجريبية") +
      '" value="' +
      escapeHtml(tableQuery) +
      '">' +
      btn("Show toast", "عرض إشعار", "toast-demo", "secondary sm") +
      '</div><div id="table-content">' +
      tableBody() +
      "</div>",
  ) +
  note(
    "Unknown is a valid state. Show “Unknown” when the information is missing; do not invent a zero or a success.",
    "غير معروف حالة صحيحة. اعرض «غير معروف» عند غياب المعلومة، ولا تختلق صفرًا أو نجاحًا.",
  );
renderers.overlays = () =>
  heading(
    "Interrupt with intention.",
    "قاطع لسبب وجيه.",
    "A dialog earns its place when a decision needs focus. Everything else stays in context.",
    "الحوار يستحق مكانه حين يحتاج القرار إلى تركيز. وما عداه يبقى ضمن السياق.",
  ) +
  specimen(
    "Dialogs",
    "الحوارات",
    "Focus stays inside, Escape closes, and focus returns to the trigger.",
    "يبقى التركيز داخل الحوار، ويغلقه Escape، ثم يعود التركيز إلى الزر.",
    '<div class="demo-group">' +
      btn("Review a change", "مراجعة تغيير", "review-dialog", "", "eye") +
      btn("Open source", "فتح المصدر", "source", "secondary", "file") +
      btn("Delete sample draft", "حذف المسودة التجريبية", "delete-dialog", "secondary") +
      "</div>",
    '<dialog aria-labelledby="dialog-title">\n  <h2 id="dialog-title">Review the change</h2>\n  <p>Show the exact change and its scope.</p>\n  <button>Apply to sample</button>\n</dialog>',
  ) +
  specimen(
    "Command menu",
    "قائمة الأوامر",
    "Fast access to any part of the system. Also available with ⌘K or Ctrl+K.",
    "وصول سريع إلى أي جزء من النظام. متاح أيضًا عبر ⌘K أو Ctrl+K.",
    btn("Find a component", "ابحث عن مكوّن", "search", "secondary", "search"),
  ) +
  specimen(
    "Tooltip",
    "تلميح",
    "Short help for a familiar icon. Never put essential information here.",
    "مساعدة قصيرة لأيقونة مألوفة. لا تضع هنا معلومات ضرورية.",
    '<span class="tooltip-wrap"><button class="icon-btn" aria-describedby="copy-tip" aria-label="' +
      t("Copy example", "نسخ المثال") +
      '" data-action="copy-example">' +
      icon("copy") +
      '</button><span class="tooltip" role="tooltip" id="copy-tip">' +
      t("Copy response", "نسخ الإجابة") +
      "</span></span>",
  ) +
  specimen(
    "Progressive disclosure",
    "الإفصاح التدريجي",
    "Let people choose the detail they need.",
    "دع الأشخاص يختارون التفاصيل التي يحتاجونها.",
    '<div class="details-list"><details><summary>' +
      t("Why is this an example?", "لماذا هذا مثال؟") +
      "</summary><p>" +
      t(
        "This design system uses scripted responses to demonstrate interaction. No live model is connected.",
        "يستخدم نظام التصميم إجابات معدّة مسبقًا لعرض التفاعل. لا يوجد نموذج مباشر متصل.",
      ) +
      "</p></details><details><summary>" +
      t("What happens to the input?", "ماذا يحدث للمدخلات؟") +
      "</summary><p>" +
      t(
        "Demo prompts and drafts stay in page memory and reset when you reload. Only language, theme, and motion preferences are stored in this browser.",
        "تبقى الطلبات والمسودات التجريبية في ذاكرة الصفحة وتُمحى عند إعادة التحميل. تُحفظ فقط تفضيلات اللغة والسمة والحركة في المتصفح.",
      ) +
      "</p></details></div>",
  );
const sourceDocs = {
  brief: {
    title: "Project brief.md",
    en: "The pilot helps a small team review documents and produce source-backed drafts.\n\nThe first release includes document selection, a question composer, citations, and a human review step. Sending messages and making external changes are outside its scope.\n\nEvery proposed change must be reviewed by a person before it is applied. When the source does not answer a question, the assistant should say so.",
    ar: "يساعد المشروع التجريبي فريقًا صغيرًا في مراجعة المستندات وإعداد مسودات مدعومة بالمصادر.\n\nيتضمن الإصدار الأول اختيار مستند، وكتابة سؤال، واستشهادات، وخطوة مراجعة بشرية. إرسال الرسائل وإجراء تغييرات خارجية ليسا ضمن النطاق.\n\nيجب أن يراجع شخص كل تغيير مقترح قبل تطبيقه. وعندما لا يجيب المصدر عن سؤال، ينبغي للمساعد التصريح بذلك.",
  },
  notes: {
    title: "Review notes.md",
    en: "The team agreed to keep the first release focused on reviewing one document at a time.\n\nOpen questions: who owns final review, and which source versions are approved? The meeting did not assign a release date.\n\nNext step: confirm the review owner and agree on the source list before preparing a release checklist.",
    ar: "اتفق الفريق على أن يركز الإصدار الأول على مراجعة مستند واحد في كل مرة.\n\nأسئلة مفتوحة: من المسؤول عن المراجعة النهائية، وما إصدارات المصادر المعتمدة؟ لم يحدد الاجتماع موعدًا للإصدار.\n\nالخطوة التالية: تأكيد مسؤول المراجعة والاتفاق على قائمة المصادر قبل إعداد قائمة الإصدار.",
  },
};
let currentDoc = "brief";
const exampleReply = () =>
  currentDoc === "brief"
    ? t(
        "The pilot focuses on reviewing documents and creating drafts grounded in their sources. The first release includes a composer, citations, and a review step.\n\nA person must approve any proposed change. External actions are outside the pilot’s scope.",
        "يركز المشروع التجريبي على مراجعة المستندات وإعداد مسودات مستندة إلى مصادرها. يتضمن الإصدار الأول كتابة الطلبات والاستشهادات وخطوة للمراجعة.\n\nيجب أن يوافق شخص على أي تغيير مقترح. الإجراءات الخارجية ليست ضمن نطاق المشروع.",
      )
    : t(
        "The team chose to focus on one document at a time. The review owner and approved source versions still need confirmation.\n\nA release date is unknown: the notes do not specify one. Confirm the owner and source list before preparing the checklist.",
        "اختار الفريق التركيز على مستند واحد في كل مرة. وما زال يلزم تأكيد مسؤول المراجعة وإصدارات المصادر المعتمدة.\n\nموعد الإصدار غير معروف؛ لم تحدده الملاحظات. أكّد المسؤول وقائمة المصادر قبل إعداد قائمة التحقق.",
      );
let chat = { question: "", answer: "", attachment: null, status: "idle", editing: false },
  generationTimer = null;
function composerHtml() {
  return (
    '<form id="prompt-form"><div class="composer">' +
    (chat.attachment
      ? '<div class="attachment">' +
        icon("file") +
        "<span>" +
        escapeHtml(chat.attachment) +
        '</span><button type="button" class="icon-btn" data-action="remove-attachment" aria-label="' +
        t("Remove attachment", "إزالة المرفق") +
        '">' +
        icon("close") +
        "</button></div>"
      : "") +
    '<label class="sr-only" for="prompt">' +
    t("Your prompt", "طلبك") +
    '</label><textarea id="prompt" name="prompt" placeholder="' +
    t("Ask about the sample document…", "اسأل عن المستند التجريبي…") +
    '" ' +
    (chat.status === "working" ? "disabled" : "") +
    " required>" +
    escapeHtml(chat.status === "stopped" ? chat.question : "") +
    '</textarea><div class="composer-bottom"><div class="composer-options"><input type="file" id="attachment-input" accept=".txt,.md,.pdf" hidden><button type="button" class="icon-btn" data-action="attach" aria-label="' +
    t("Select an example attachment", "اختيار مرفق للمثال") +
    '">' +
    icon("attach") +
    '</button><label class="sr-only" for="demo-profile">' +
    t("Example model profile", "ملف نموذج تجريبي") +
    '</label><select id="demo-profile"><option>HUSH / ' +
    t("Balanced", "متوازن") +
    "</option><option>HUSH / " +
    t("Concise", "موجز") +
    "</option></select></div>" +
    (chat.status === "working"
      ? '<button type="button" class="btn secondary sm" data-action="stop-generation">' +
        icon("stop") +
        t("Stop", "إيقاف") +
        "</button>"
      : '<button class="btn sm" type="submit">' + t("Run example", "تشغيل المثال") + "</button>") +
    '</div></div><p class="composer-hint">' +
    t(
      "Scripted demo · No live model · Selected files are not uploaded",
      "مثال معدّ مسبقًا · لا نموذج مباشر · لا تُرفع الملفات المحددة",
    ) +
    "</p></form>"
  );
}
function responseHtml(text, standalone = false) {
  return (
    '<article class="message"><div class="message-header"><span class="avatar">H</span><strong>' +
    t("Suggested explanation", "تفسير مقترح") +
    "</strong><span>" +
    t("· Example", "· مثال") +
    "</span></div>" +
    (chat.editing && !standalone
      ? '<label class="sr-only" for="draft-editor">' +
        t("Edit draft", "تحرير المسودة") +
        '</label><textarea class="draft-editor" id="draft-editor">' +
        escapeHtml(text) +
        '</textarea><div class="row gap">' +
        btn("Save draft", "حفظ المسودة", "save-draft", "", "check") +
        btn("Discard edit", "تجاهل التعديل", "discard-edit", "ghost") +
        "</div>"
      : '<div class="response-content">' +
        escapeHtml(text) +
        '</div><div class="row gap"><button class="citation" data-action="source">' +
        icon("file") +
        sourceDocs[currentDoc].title +
        '</button></div><div class="message-actions"><button class="icon-btn" data-action="copy-response" aria-label="' +
        t("Copy response", "نسخ الإجابة") +
        '">' +
        icon("copy") +
        '</button><button class="icon-btn" data-action="' +
        (standalone ? "edit-example" : "edit-draft") +
        '" aria-label="' +
        t("Edit draft", "تحرير المسودة") +
        '">' +
        icon("input") +
        '</button><button class="icon-btn" data-action="review-dialog" aria-label="' +
        t("Review proposed change", "مراجعة التغيير المقترح") +
        '">' +
        icon("eye") +
        "</button></div>") +
    "</article>"
  );
}
function conversationHtml() {
  return (
    '<div class="conversation">' +
    (chat.question ? '<div class="user-message">' + escapeHtml(chat.question) + "</div>" : "") +
    (chat.status === "working"
      ? '<div class="message"><div class="message-header"><span class="avatar">H</span><strong>' +
        t("Preparing the example…", "جارٍ تجهيز المثال…") +
        '</strong></div><div class="stack" aria-busy="true"><div class="skeleton"></div><div class="skeleton medium"></div><div class="skeleton short"></div></div><p class="small muted gap" role="status">' +
        t(
          "Reading the sample context. You can stop at any time.",
          "تتم قراءة السياق التجريبي. يمكنك التوقف في أي وقت.",
        ) +
        "</p></div>"
      : chat.status === "stopped"
        ? '<div class="notice">' +
          icon("stop") +
          "<div><strong>" +
          t("Stopped. Your prompt is intact.", "توقفنا. طلبك محفوظ.") +
          "</strong><p>" +
          t("Run the example again when you are ready.", "شغّل المثال مجددًا عندما تكون جاهزًا.") +
          "</p></div></div>"
        : chat.answer
          ? responseHtml(chat.answer)
          : "") +
    "</div>"
  );
}
function suggestions() {
  return (
    '<div class="suggestions">' +
    [
      ["Summarize the brief", "لخّص الموجز"],
      ["What needs a decision?", "ما الذي يحتاج إلى قرار؟"],
      ["Draft the next steps", "اكتب الخطوات التالية"],
    ]
      .map(
        (p) =>
          '<button type="button" data-prompt="' +
          escapeHtml(t(...p)) +
          '">' +
          t(...p) +
          "</button>",
      )
      .join("") +
    "</div>"
  );
}
renderers.composer = () =>
  heading(
    "A thoughtful place to start.",
    "بداية متأنية.",
    "Make context visible, keep the prompt editable, and give the user a way to stop. This example uses a prepared response.",
    "أظهر السياق، وأبقِ الطلب قابلًا للتحرير، ووفّر طريقة للتوقف. يستخدم هذا المثال إجابة معدّة مسبقًا.",
  ) +
  '<div class="panel"><div class="panel-body"><div class="demo-caption"><span>' +
  icon("message") +
  t("Interactive example", "مثال تفاعلي") +
  '</span><button class="citation" data-action="source">' +
  icon("file") +
  sourceDocs[currentDoc].title +
  "</button></div>" +
  conversationHtml() +
  (chat.status === "idle"
    ? '<div class="empty-state"><h2>' +
      t("Bring a question.", "أحضر سؤالًا.") +
      "</h2><p>" +
      t(
        "Start from a suggestion, or write your own prompt to explore the interaction.",
        "ابدأ باقتراح، أو اكتب طلبك لاستكشاف التفاعل.",
      ) +
      "</p></div>" +
      suggestions()
    : "") +
  '<div class="gap">' +
  composerHtml() +
  "</div></div></div>" +
  section(
    "Anatomy of the composer",
    "تشريح محرر الطلبات",
    ruleList([
      [
        "A persistent input label",
        "تسمية ثابتة للمدخل",
        "Keep an accessible name even when the visual label is minimal.",
        "احتفظ باسم ميسّر حتى عندما تكون التسمية البصرية مختصرة.",
      ],
      [
        "Context before completion",
        "السياق قبل الإكمال",
        "Show selected files and offer removal before the request.",
        "اعرض الملفات المحددة وأتح إزالتها قبل الطلب.",
      ],
      [
        "User-controlled generation",
        "توليد يتحكم به المستخدم",
        "Display a stop control immediately while a request is in progress.",
        "اعرض زر التوقف فور بدء الطلب.",
      ],
      [
        "Honest model state",
        "حالة نموذج صادقة",
        "Demo profiles are illustrative. Production interfaces must name the actual connected service.",
        "الملفات التجريبية توضيحية. يجب أن تذكر واجهات الإنتاج الخدمة المتصلة فعليًا.",
      ],
    ]),
  ) +
  code(
    '<form>\n  <label class="sr-only" for="prompt">Your prompt</label>\n  <textarea id="prompt" required></textarea>\n  <button type="submit">Run example</button>\n  <!-- Replace with Stop while a request is active. -->\n</form>',
  );
renderers.responses = () =>
  heading(
    "An answer you can inspect.",
    "إجابة يمكنك مراجعتها.",
    "Separate the draft from the evidence. Make uncertainty explicit. Give every suggested explanation a path back to its source.",
    "افصل المسودة عن الأدلة. صرّح بعدم اليقين، واربط كل تفسير مقترح بمصدره.",
  ) +
  specimen(
    "A grounded response",
    "إجابة مستندة إلى مصدر",
    "Read the example, inspect the source, or copy the response.",
    "اقرأ المثال، أو راجع المصدر، أو انسخ الإجابة.",
    responseHtml(exampleReply(), true),
  ) +
  specimen(
    "When the source is silent",
    "عندما يصمت المصدر",
    "An honest unknown is more useful than a confident guess.",
    "المجهول الصادق أنفع من تخمين واثق.",
    '<div class="message"><div class="message-header">' +
      icon("info") +
      "<strong>" +
      t("Not established by the source", "غير محدد في المصدر") +
      '</strong></div><p class="response-content">' +
      t(
        "The notes do not specify a release date. Confirm the date with the project owner before adding it to the draft.",
        "لا تحدد الملاحظات موعدًا للإصدار. أكّد الموعد مع مسؤول المشروع قبل إضافته إلى المسودة.",
      ) +
      '</p><div class="row gap">' +
      btn("Inspect the notes", "مراجعة الملاحظات", "notes-source", "secondary sm") +
      "</div></div>",
  ) +
  specimen(
    "Editable drafts",
    "مسودات قابلة للتحرير",
    "Let the person revise the wording before any downstream action.",
    "دع الشخص يراجع الصياغة قبل أي إجراء لاحق.",
    '<div class="field"><label for="standalone-draft">' +
      t("Draft for review", "مسودة للمراجعة") +
      '</label><textarea id="standalone-draft">' +
      t(
        "Please confirm the review owner and the approved source list before we prepare the next release checklist.",
        "يرجى تأكيد مسؤول المراجعة وقائمة المصادر المعتمدة قبل إعداد قائمة التحقق للإصدار القادم.",
      ) +
      "</textarea><small>" +
      t(
        "Sample text. Saving changes only this page’s demo.",
        "نص تجريبي. الحفظ يغيّر مثال هذه الصفحة فقط.",
      ) +
      '</small></div><div class="row">' +
      btn("Save sample draft", "حفظ المسودة التجريبية", "save-standalone") +
      btn("Review proposed edit", "مراجعة التعديل المقترح", "review-dialog", "secondary") +
      "</div>",
  ) +
  note(
    "Use sources to show evidence, not to decorate an answer. A citation should open the exact excerpt that supports the claim.",
    "استخدم المصادر لعرض الأدلة، لا لتزيين الإجابة. يجب أن يفتح الاستشهاد المقتطف الذي يدعم المعلومة.",
  );
let readPermission = false,
  appliedChange = false;
renderers.permissions = () =>
  heading(
    "The person keeps the last word.",
    "الكلمة الأخيرة للشخص.",
    "Access has a scope. Actions have consequences. Show both before asking for approval. These controls change the local example only.",
    "للوصول نطاق، وللإجراءات عواقب. أظهرهما قبل طلب الموافقة. تغيّر هذه العناصر المثال المحلي فقط.",
  ) +
  specimen(
    "A scoped capability",
    "صلاحية محددة النطاق",
    "Make the smallest request that lets the task proceed.",
    "اطلب أقل صلاحية تسمح بمتابعة المهمة.",
    '<div class="row spread"><div class="row">' +
      icon("file") +
      "<div><h3>" +
      t("Read the current document", "قراءة المستند الحالي") +
      '</h3><p class="small muted">' +
      t("Project brief.md only", "الموجز التجريبي فقط") +
      "</p></div></div>" +
      btn(
        readPermission ? "Revoke example access" : "Review access request",
        readPermission ? "سحب الوصول التجريبي" : "مراجعة طلب الوصول",
        readPermission ? "revoke-permission" : "permission-dialog",
        "secondary",
      ) +
      '</div><ul class="permission-list gap"><li>' +
      icon("file") +
      t("Selected document", "المستند المحدد") +
      "<span>" +
      t(
        readPermission ? "Allowed in demo" : "Not allowed",
        readPermission ? "مسموح في المثال" : "غير مسموح",
      ) +
      "</span></li><li>" +
      icon("lock") +
      t("Other documents", "المستندات الأخرى") +
      "<span>" +
      t("Not requested", "غير مطلوب") +
      "</span></li><li>" +
      icon("lock") +
      t("External actions", "الإجراءات الخارجية") +
      "<span>" +
      t("Unavailable", "غير متاحة") +
      "</span></li></ul>",
  ) +
  specimen(
    "Review the exact change",
    "راجع التغيير المحدد",
    "The confirmation must show what will change and where.",
    "يجب أن توضّح الموافقة ما الذي سيتغير وأين.",
    '<div class="draft-diff"><del>' +
      t(
        "The assistant applies document changes automatically.",
        "يطبّق المساعد تغييرات المستند تلقائيًا.",
      ) +
      "</del><ins>" +
      t(
        "A person reviews every proposed document change before it is applied.",
        "يراجع شخص كل تغيير مقترح على المستند قبل تطبيقه.",
      ) +
      '</ins></div><div class="row gap">' +
      btn(
        appliedChange ? "Review applied example" : "Review proposed change",
        appliedChange ? "مراجعة المثال المطبق" : "مراجعة التغيير المقترح",
        "review-dialog",
      ) +
      '<span class="small muted" id="change-state">' +
      t(
        appliedChange ? "Applied to sample only." : "No change has been applied.",
        appliedChange ? "طُبّق على المثال فقط." : "لم يُطبّق أي تغيير.",
      ) +
      "</span></div>",
  ) +
  section(
    "A deliberate action flow",
    "مسار إجراء متأنٍ",
    '<div class="workflow"><span>' +
      t("Understand", "افهم") +
      "</span>" +
      icon("chevron") +
      "<span>" +
      t("Draft", "اكتب مسودة") +
      "</span>" +
      icon("chevron") +
      "<span>" +
      t("Review", "راجع") +
      "</span>" +
      icon("chevron") +
      "<span>" +
      t("Apply", "طبّق") +
      "</span></div>",
  ) +
  section(
    "Rules for real products",
    "قواعد للمنتجات الفعلية",
    ruleList([
      [
        "No implied permission.",
        "لا موافقة ضمنية.",
        "A previous read does not authorize a new write or external action.",
        "القراءة السابقة لا تجيز كتابة جديدة أو إجراءً خارجيًا.",
      ],
      [
        "Explain scope plainly.",
        "اشرح النطاق بوضوح.",
        "Name the document, action, destination, and what remains unknown.",
        "اذكر المستند والإجراء والوجهة وما لا يزال مجهولًا.",
      ],
      [
        "Keep consequence copy serious.",
        "اكتب العواقب بلغة جادة.",
        "HUSH can be sarcastic. Permission and error messages must be direct.",
        "يمكن لهاش أن يسخر. رسائل الصلاحيات والأخطاء يجب أن تكون مباشرة.",
      ],
    ]),
  );
renderers.workspace = () =>
  heading(
    "The pieces, working together.",
    "الأجزاء تعمل معًا.",
    "A document assistant, assembled from the system. Try a prompt, inspect its source, edit the draft, and review a change.",
    "مساعد مستندات مركّب من النظام. جرّب طلبًا، وراجع مصدره، وحرّر المسودة، ثم راجع تغييرًا.",
  ) +
  '<div class="demo-caption"><span>' +
  icon("info") +
  t("Sample workspace · Scripted interactions", "مساحة عمل تجريبية · تفاعلات معدّة مسبقًا") +
  "</span>" +
  btn("Reset example", "إعادة المثال", "reset-chat", "ghost sm") +
  "</div>" +
  '<div class="workspace-frame"><aside class="workspace-side"><div class="brand"><img class="brand-icon" src="assets/brand/app-icon.svg" alt=""><span class="wordmark">hush<span>.ai</span></span></div>' +
  btn("New conversation", "محادثة جديدة", "reset-chat", "secondary sm", "plus") +
  "<small>" +
  t("WORKSPACE", "مساحة العمل") +
  '</small><div class="workspace-nav"><button aria-pressed="true">' +
  icon("message") +
  t("Document review", "مراجعة المستند") +
  '</button><button data-action="workspace-sources">' +
  icon("file") +
  t("Source library", "مكتبة المصادر") +
  '</button><button data-action="permission-dialog">' +
  icon("settings") +
  t("Permissions", "الصلاحيات") +
  '</button></div><small style="margin-block-start:32px">' +
  t("SAMPLE DOCUMENTS", "مستندات تجريبية") +
  '</small><div class="workspace-nav"><button data-doc="brief" aria-pressed="' +
  (currentDoc === "brief") +
  '">' +
  icon("file") +
  t("Project brief", "موجز المشروع") +
  '</button><button data-doc="notes" aria-pressed="' +
  (currentDoc === "notes") +
  '">' +
  icon("file") +
  t("Review notes", "ملاحظات المراجعة") +
  '</button></div></aside><section class="workspace-content"><div class="workspace-toolbar"><strong>' +
  t("Document review", "مراجعة المستند") +
  '</strong><button class="citation" data-action="source">' +
  icon("file") +
  sourceDocs[currentDoc].title +
  '</button></div><div class="workspace-chat">' +
  (chat.status === "idle"
    ? '<div class="workspace-empty"><img src="assets/hush.png" alt=""><h2>' +
      t("What needs a little clarity?", "ما الذي يحتاج إلى قليل من الوضوح؟") +
      "</h2><p>" +
      t("A source, a question, and room to think.", "مصدر، وسؤال، ومساحة للتفكير.") +
      "</p></div>" +
      suggestions()
    : conversationHtml()) +
  "</div>" +
  composerHtml() +
  "</section></div>";
renderers.mascot = () =>
  heading(
    "Meet your confidentiality officer.",
    "تعرّف على مسؤول السرية.",
    "HUSH is a small reminder of restraint. A pixel sketch with a redacted gaze, tied hands, and exactly zero unsolicited opinions.",
    "هاش تذكير صغير بالتروي. رسم بالبكسل، بعينين محجوبتين ويدين مربوطتين، ودون آراء غير مطلوبة.",
  ) +
  '<div class="masthead-mascot"><div class="mascot-stage"><img src="assets/' +
  (petOn ? "hush.gif" : "hush.png") +
  '" alt="' +
  t(
    "HUSH cartoon struggle loop with falling pixel tears",
    "حلقة حركة هاش الكرتونية مع دموع بكسلية",
  ) +
  '"></div><div class="stack"><h2>' +
  t("“My NDA has adhesive.”", "«اتفاقية سريّتي لاصقة.»") +
  '</h2><p class="doc-intro">' +
  t(
    "The loop: a tentative tug, one more try, a defeated slump, and two pixel tears. The character stays intact. The joke stays small.",
    "الحلقة: شدّة مترددة، ومحاولة أخرى، ثم انحناءة خائبة ودمعتان من البكسل. تبقى الشخصية ثابتة، والمزحة صغيرة.",
  ) +
  '</p><div class="row">' +
  btn(
    petOn ? "Pause animation" : "Play animation",
    petOn ? "إيقاف الحركة" : "تشغيل الحركة",
    "pet",
    "secondary",
    petOn ? "pause" : "play",
  ) +
  '<a class="btn ghost" href="assets/hush.gif" download="hush.gif">' +
  icon("download") +
  t("Download GIF", "تنزيل GIF") +
  '</a></div><small class="muted">' +
  t("1.96-second loop · Transparent background", "حلقة مدتها ١٫٩٦ ثانية · خلفية شفافة") +
  "</small></div></div>" +
  section(
    "Motion with a job",
    "حركة لها وظيفة",
    '<div class="state-cards"><div class="state-card"><strong>0 ms</strong><p>' +
      t(
        "Reduced motion. Replace the GIF with the still image. The information stays the same.",
        "تقليل الحركة. استبدل GIF بالصورة الثابتة. تبقى المعلومات نفسها.",
      ) +
      '</p></div><div class="state-card"><strong>140 ms</strong><p>' +
      t(
        "Control feedback. Short transitions for hover, selection, and state changes.",
        "استجابة التحكم. انتقالات قصيرة للتحويم والاختيار وتغير الحالة.",
      ) +
      '</p></div><div class="state-card"><strong>1.96 s</strong><p>' +
      t(
        "Character loop. Optional, pausable, and independent of task status.",
        "حلقة الشخصية. اختيارية، قابلة للإيقاف، ومستقلة عن حالة المهمة.",
      ) +
      "</p></div></div>",
  ) +
  section(
    "Boundaries for the little bot",
    "حدود الروبوت الصغير",
    ruleList([
      [
        "The pet does not certify security.",
        "الحيوان الأليف لا يشهد على الأمان.",
        "The blindfold is a metaphor. Security claims need actual implementation and verification.",
        "عصابة العين استعارة. ادعاءات الأمان تحتاج تنفيذًا فعليًا وتحققًا.",
      ],
      [
        "Never tie distress to user mistakes.",
        "لا تربط الضيق بأخطاء المستخدم.",
        "The animated gag is decorative. Errors get calm, useful instructions.",
        "الحركة مزحة بصرية. الأخطاء تستحق تعليمات هادئة ومفيدة.",
      ],
      [
        "Keep it small and controllable.",
        "أبقِه صغيرًا وقابلًا للتحكم.",
        "Default display size: 64–80 px. Pause is always available. Respect reduced-motion preferences.",
        "حجم العرض الافتراضي: ٦٤–٨٠ بكسل. الإيقاف متاح دائمًا، وتُحترم تفضيلات تقليل الحركة.",
      ],
    ]),
  );
renderers.accessibility = () =>
  heading(
    "Clarity is for everyone.",
    "الوضوح للجميع.",
    "Accessibility belongs in the first component, not in the last checklist. These conventions are part of HUSH’s design language.",
    "تبدأ إمكانية الوصول مع أول مكوّن، لا عند آخر قائمة تحقق. هذه القواعد جزء من لغة هاش.",
  ) +
  specimen(
    "Focus you can find",
    "تركيز يمكنك إيجاده",
    "A visible two-pixel focus ring, with breathing room around the control.",
    "حد تركيز ظاهر بسماكة بكسلين، ومساحة حول عنصر التحكم.",
    '<div class="demo-group"><button class="btn secondary focus-demo">' +
      t("Keyboard focus", "تركيز لوحة المفاتيح") +
      '</button><p class="small muted">' +
      t("Press Tab to explore this page.", "اضغط Tab لاستكشاف الصفحة.") +
      "</p></div>",
    "*:focus-visible {\n  outline: 2px solid var(--accent);\n  outline-offset: 4px;\n}",
  ) +
  section(
    "Interaction contract",
    "قواعد التفاعل",
    ruleList([
      [
        "Keyboard first",
        "لوحة المفاتيح أولًا",
        "Every control is reachable. Tabs use arrow keys; dialogs close with Escape. The command menu opens with ⌘K or Ctrl+K.",
        "يمكن الوصول إلى كل عنصر. التبويبات تستخدم الأسهم، والحوارات تغلق عبر Escape. تُفتح قائمة الأوامر عبر ⌘K أو Ctrl+K.",
      ],
      [
        "Meaning beyond color",
        "المعنى يتجاوز اللون",
        "Pair status color with a label and, where useful, an icon. Missing information stays explicitly unknown.",
        "اربط لون الحالة بتسمية وأيقونة عند الحاجة. المعلومات الناقصة تبقى مجهولة بوضوح.",
      ],
      [
        "Name every control",
        "سمِّ كل عنصر تحكم",
        "Use visible labels, useful image alternatives, and accessible names for icon-only buttons.",
        "استخدم تسميات ظاهرة وبدائل مفيدة للصور وأسماء ميسّرة لأزرار الأيقونات.",
      ],
      [
        "Announce changes calmly",
        "أعلن التغييرات بهدوء",
        "Use a polite live region for results. Avoid repeated announcements during generation.",
        "استخدم منطقة إعلان مهذبة للنتائج، وتجنب الإعلانات المتكررة أثناء التوليد.",
      ],
      [
        "Support a flexible layout",
        "ادعم تخطيطًا مرنًا",
        "Reflow at narrow widths, preserve text zoom, and let tables scroll without moving the whole page.",
        "أعد التدفق في الشاشات الضيقة، واحفظ تكبير النص، ودع الجداول تمرر دون تحريك الصفحة.",
      ],
      [
        "Respect language and motion",
        "احترم اللغة والحركة",
        "Arabic uses RTL layout. Reduced-motion settings replace the animated pet with a still.",
        "تستخدم العربية اتجاهًا من اليمين إلى اليسار. تقليل الحركة يستبدل الحيوان المتحرك بصورة ثابتة.",
      ],
    ]),
  ) +
  specimen(
    "Language & direction",
    "اللغة والاتجاه",
    "Switch the entire system between English and Arabic from the header.",
    "بدّل النظام كاملًا بين الإنجليزية والعربية من الترويسة.",
    '<div class="grid-2"><div><h3 lang="en" dir="ltr">Review before applying.</h3><p class="small muted" lang="en" dir="ltr">The decision stays with you.</p></div><div lang="ar" dir="rtl"><h3>راجع قبل التطبيق.</h3><p class="small muted">القرار يبقى لك.</p></div></div>',
  ) +
  note(
    "These are design and implementation guidelines, not a claim of a formal accessibility audit. Validate the actual product with assistive technology and real users.",
    "هذه إرشادات للتصميم والتنفيذ، وليست ادعاءً بتدقيق رسمي لإمكانية الوصول. تحقّق من المنتج الفعلي باستخدام التقنيات المساعدة ومع مستخدمين حقيقيين.",
  );
renderers.tokens = () =>
  heading(
    "Take the system with you.",
    "خذ النظام معك.",
    "Real HTML, semantic CSS variables, and dependency-free examples. A useful starting point for a product, with the details left inspectable.",
    "HTML فعلي ومتغيرات CSS دلالية وأمثلة بلا اعتمادات. بداية مفيدة لمنتج، مع تفاصيل قابلة للفحص.",
  ) +
  '<div class="download-list">' +
  [
    [
      "code",
      "Design tokens",
      "رموز التصميم",
      "Light and dark colors, type, spacing, and motion.",
      "ألوان فاتحة وداكنة وخطوط ومسافات وحركة.",
      "tokens.css",
      "hush-tokens.css",
    ],
    [
      "layout",
      "Component stylesheet",
      "أنماط المكوّنات",
      "The complete stylesheet used by this reference.",
      "ملف الأنماط الكامل المستخدم في هذا المرجع.",
      "system.css",
      "hush-system.css",
    ],
    [
      "download",
      "Complete HTML kit",
      "حزمة HTML الكاملة",
      "The working site, assets, tokens, and interaction code.",
      "الموقع العامل والأصول والرموز وكود التفاعل.",
      "hush-design-system.zip",
      "hush-design-system.zip",
    ],
  ]
    .map(
      (x) =>
        '<div class="download-item">' +
        icon(x[0]) +
        "<div><h3>" +
        t(x[1], x[2]) +
        "</h3><p>" +
        t(x[3], x[4]) +
        '</p></div><a class="btn secondary sm" href="' +
        x[5] +
        '" download="' +
        x[6] +
        '">' +
        t("Download", "تنزيل") +
        "</a></div>",
    )
    .join("") +
  "</div>" +
  section(
    "A small foundation",
    "أساس صغير",
    code(
      '<link rel="stylesheet" href="tokens.css">\n<link rel="stylesheet" href="system.css">\n\n<article class="panel">\n  <div class="panel-body">\n    <h2>Review the draft</h2>\n    <p>Keep the source close to the suggestion.</p>\n    <button class="btn">Open review</button>\n  </div>\n</article>',
    ),
  ) +
  section(
    "Before this becomes a product",
    "قبل أن يصبح هذا منتجًا",
    ruleList([
      [
        "Connect a real model deliberately.",
        "صِل نموذجًا فعليًا بعناية.",
        "The examples are scripted. Add real transport, cancellation, failure handling, and response validation.",
        "الأمثلة معدّة مسبقًا. أضف نقلًا فعليًا وإلغاءً ومعالجة للأخطاء وتحققًا من الإجابات.",
      ],
      [
        "Enforce permissions outside the interface.",
        "افرض الصلاحيات خارج الواجهة.",
        "Confirmation UI demonstrates intent. Authentication, authorization, and audit records belong in the application layer.",
        "واجهة الموافقة تُظهر النية. المصادقة والتفويض وسجل التدقيق تنتمي لطبقة التطبيق.",
      ],
      [
        "Keep sources and tokens close.",
        "أبقِ المصادر والرموز قريبة.",
        "This kit includes its own HTML, CSS, JavaScript, and HUSH artwork. It has no third-party runtime dependencies.",
        "تتضمن الحزمة HTML وCSS وJavaScript ورسوم هاش الخاصة بها. لا توجد اعتمادات تشغيل خارجية.",
      ],
    ]),
  );
function showSource(which = currentDoc) {
  const d = sourceDocs[which];
  openDialog(
    d.title,
    '<p class="dialog-copy">' +
      t("Fictional source supplied with this design system.", "مصدر خيالي مرفق بنظام التصميم.") +
      '</p><div class="source-excerpt">' +
      escapeHtml(lang === "ar" ? d.ar : d.en)
        .split("\n\n")
        .map((p) => "<p>" + p + "</p>")
        .join("") +
      "</div>",
    btn("Close source", "إغلاق المصدر", "close-dialog", "secondary"),
  );
}
function startGeneration() {
  const input = $("#prompt");
  if (!input || !input.value.trim()) {
    input?.focus();
    return;
  }
  chat.profile = $("#demo-profile")?.value || "Balanced";
  chat.question = input.value.trim();
  chat.answer = "";
  chat.status = "working";
  window.hushWorking = true;
  chat.editing = false;
  input.value = "";
  render();
  generationTimer = setTimeout(() => {
    chat.answer = window.personalizeBotReply
      ? window.personalizeBotReply(exampleReply())
      : exampleReply();
    if (chat.profile?.includes(t("Concise", "موجز"))) chat.answer = chat.answer.split("\n\n")[0];
    chat.status = "complete";
    window.hushWorking = false;
    if (["composer", "workspace"].includes(route)) {
      render();
      notify(t("Example response ready.", "الإجابة التجريبية جاهزة."));
    }
  }, 5000);
}
function resetChat() {
  clearTimeout(generationTimer);
  window.hushWorking = false;
  chat = { question: "", answer: "", attachment: null, status: "idle", editing: false };
  render();
}
function changeTab(index) {
  const tabs = $$("[data-tab]");
  tabs.forEach((b, i) => {
    b.setAttribute("aria-selected", i === index);
    b.tabIndex = i === index ? 0 : -1;
  });
  $("#tab-panel").setAttribute("aria-labelledby", "tab-" + index);
  $("#tab-panel").textContent = [
    t(
      "A concise overview of the sample project brief. The first release focuses on document review and source-backed answers.",
      "ملخص موجز لوثيقة المشروع التجريبية. يركز الإصدار الأول على مراجعة المستندات والإجابات المدعومة بالمصادر.",
    ),
    t(
      "Project brief.md is the supporting source. Open the source pattern to inspect its full excerpt.",
      "موجز المشروع هو المصدر الداعم. افتح نمط المصادر لمراجعة المقتطف الكامل.",
    ),
    t(
      "Example activity: document selected, summary drafted, awaiting human review.",
      "نشاط تجريبي: تم اختيار المستند وكتابة الملخص، في انتظار المراجعة البشرية.",
    ),
  ][index];
}
bindPage = () => {
  $("#example-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const name = $("#display-name"),
      email = $("#demo-email");
    const validName = name.value.trim().length > 0,
      validEmail = email.validity.valid && email.value.trim().length > 0;
    name.setAttribute("aria-invalid", !validName);
    email.setAttribute("aria-invalid", !validEmail);
    $("#name-help").textContent = validName
      ? t("Shown next to your comments.", "يظهر بجانب تعليقاتك.")
      : t("Enter a display name.", "أدخل الاسم الظاهر.");
    $("#email-help").textContent = validEmail
      ? t("Example only. No email is sent.", "مثال فقط. لن يُرسل بريد.")
      : t("Enter an email address such as you@example.com.", "أدخل بريدًا مثل you@example.com.");
    $("#name-help").classList.toggle("field-error", !validName);
    $("#email-help").classList.toggle("field-error", !validEmail);
    $("#form-status").textContent =
      validName && validEmail
        ? t(
            "Looks good. This example has not sent or saved your details.",
            "يبدو جيدًا. لم يرسل المثال بياناتك أو يحفظها.",
          )
        : t("Check the highlighted fields.", "راجع الحقول المحددة.");
    if (!validName) name.focus();
    else if (!validEmail) email.focus();
  });
  $("#detail-range")?.addEventListener("input", (e) => {
    $("#range-value").textContent = e.target.value;
    $("#range-copy").textContent =
      Number(e.target.value) < 3
        ? t("Just the essentials.", "الأساسيات فقط.")
        : Number(e.target.value) > 3
          ? t("Include supporting detail.", "تضمين تفاصيل داعمة.")
          : t("Enough context to act.", "سياق كافٍ للتصرف.");
  });
  $("#keyboard-hints")?.addEventListener("change", (e) => {
    $$(".search-trigger kbd").forEach((k) => {
      k.hidden = !e.target.checked;
    });
    notify(
      e.target.checked
        ? t("Keyboard hints enabled in this example.", "فُعّلت تلميحات لوحة المفاتيح في المثال.")
        : t("Keyboard hints hidden in this example.", "أُخفيت تلميحات لوحة المفاتيح في المثال."),
    );
  });
  $("#table-filter")?.addEventListener("input", (e) => {
    tableQuery = e.target.value;
    tablePage = 0;
    $("#table-content").innerHTML = tableBody();
  });
  $("#prompt-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    startGeneration();
  });
  $("#prompt")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      startGeneration();
    }
  });
  $("#attachment-input")?.addEventListener("change", (e) => {
    const file = e.target.files[0];
    if (file) {
      chat.attachment = file.name;
      const draft = $("#prompt").value;
      render();
      $("#prompt").value = draft;
      notify(
        t(
          "File name added to the demo. No file was uploaded.",
          "أُضيف اسم الملف إلى المثال. لم يُرفع أي ملف.",
        ),
      );
    }
  });
  $$("[data-tab]").forEach((tab, i) => {
    tab.addEventListener("keydown", (e) => {
      let next = i;
      if (e.key === "ArrowRight") next = (i + (lang === "ar" ? 2 : 1)) % 3;
      else if (e.key === "ArrowLeft") next = (i + (lang === "ar" ? 1 : 2)) % 3;
      else if (e.key === "Home") next = 0;
      else if (e.key === "End") next = 2;
      else return;
      e.preventDefault();
      changeTab(next);
      $$("[data-tab]")[next].focus();
    });
  });
};
function pageAction(a, el) {
  if (a === "source") showSource();
  if (a === "notes-source") showSource("notes");
  if (a === "demo-action") notify(t("Example action completed.", "اكتمل الإجراء التجريبي."));
  if (a === "cancel-demo") notify(t("Cancelled. Nothing changed.", "أُلغي. لم يتغير شيء."));
  if (a === "toast-demo") notify(t("Draft saved in this example.", "حُفظت المسودة في هذا المثال."));
  if (a === "copy-example") copyText(t("A little less. A lot clearer.", "أقل قليلًا. أوضح كثيرًا."));
  if (a === "copy-response")
    copyText(el.closest(".message").querySelector(".response-content").textContent);
  if (a === "loading-demo") {
    const original = el.innerHTML;
    el.disabled = true;
    el.textContent = t("Working…", "جارٍ العمل…");
    setTimeout(() => {
      if (el.isConnected) {
        el.disabled = false;
        el.innerHTML = original;
        notify(t("Example complete.", "اكتمل المثال."));
      }
    }, 1400);
  }
  if (a === "retry-notice") {
    el.closest(".notice").className = "notice success";
    el.closest(".notice").innerHTML =
      icon("check") +
      "<div><strong>" +
      t("The retry example succeeded", "نجح مثال إعادة المحاولة") +
      "</strong><p>" +
      t("You can continue with the draft.", "يمكنك متابعة المسودة.") +
      "</p></div>";
  }
  if (a === "sort-table") {
    tableSort = !tableSort;
    $("#table-content").innerHTML = tableBody();
  }
  if (a === "table-prev") {
    tablePage--;
    $("#table-content").innerHTML = tableBody();
  }
  if (a === "table-next") {
    tablePage++;
    $("#table-content").innerHTML = tableBody();
  }
  if (a === "attach") $("#attachment-input").click();
  if (a === "remove-attachment") {
    const prompt = $("#prompt").value;
    chat.attachment = null;
    render();
    $("#prompt").value = prompt;
  }
  if (a === "stop-generation") {
    clearTimeout(generationTimer);
    chat.status = "stopped";
    window.hushWorking = false;
    render();
    notify(t("Stopped. Your prompt is preserved.", "توقفنا. طلبك محفوظ."));
  }
  if (a === "reset-chat") resetChat();
  if (a === "edit-draft") {
    chat.editing = true;
    render();
    $("#draft-editor").focus();
  }
  if (a === "discard-edit") {
    chat.editing = false;
    render();
  }
  if (a === "save-draft") {
    chat.answer = $("#draft-editor").value;
    chat.editing = false;
    render();
    notify(t("Updated the sample draft.", "حُدّثت المسودة التجريبية."));
  }
  if (a === "edit-example") {
    const editor = $("#standalone-draft");
    editor.value = exampleReply();
    editor.scrollIntoView({
      block: "center",
      behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
    });
    editor.focus();
  }
  if (a === "save-standalone") {
    const field = $("#standalone-draft");
    field.dataset.saved = field.value;
    notify(
      t(
        "Saved in page memory. Reloading resets this example.",
        "حُفظت في ذاكرة الصفحة. إعادة التحميل تصفّر المثال.",
      ),
    );
  }
  if (a === "workspace-sources") {
    openDialog(
      t("Sample source library", "مكتبة المصادر التجريبية"),
      '<div class="list-menu"><button data-select-doc="brief">' +
        icon("file") +
        'Project brief.md</button><button data-select-doc="notes">' +
        icon("file") +
        'Review notes.md</button></div><p class="dialog-copy gap">' +
        t(
          "Selecting a source starts a fresh sample conversation.",
          "اختيار مصدر يبدأ محادثة تجريبية جديدة.",
        ) +
        "</p>",
    );
  }
  if (a === "permission-dialog") {
    openDialog(
      t("Read one sample document?", "قراءة مستند تجريبي واحد؟"),
      '<p class="dialog-copy">' +
        t(
          "Allow this example to use <strong>" +
            sourceDocs[currentDoc].title +
            "</strong> as its displayed context. It does not grant access to any other files or services.",
          "اسمح للمثال باستخدام <strong>" +
            sourceDocs[currentDoc].title +
            "</strong> كسياق ظاهر. لا يمنح ذلك وصولًا لملفات أو خدمات أخرى.",
        ) +
        '</p><ul class="permission-list gap"><li>' +
        icon("file") +
        t("Scope: selected sample document", "النطاق: المستند التجريبي المحدد") +
        "</li><li>" +
        icon("eye") +
        t("Action: read only", "الإجراء: قراءة فقط") +
        "</li><li>" +
        icon("lock") +
        t("Duration: this page session", "المدة: جلسة هذه الصفحة") +
        "</li></ul>",
      btn("Not now", "ليس الآن", "close-dialog", "secondary") +
        btn("Allow in example", "السماح في المثال", "grant-permission"),
    );
  }
  if (a === "grant-permission") {
    readPermission = true;
    $("#dialog").close();
    render();
    notify(
      t(
        "Example access allowed for the selected document.",
        "سُمح بالوصول التجريبي للمستند المحدد.",
      ),
    );
  }
  if (a === "revoke-permission") {
    readPermission = false;
    render();
    notify(t("Example access revoked.", "سُحب الوصول التجريبي."));
  }
  if (a === "review-dialog") {
    openDialog(
      t("Review before applying", "راجع قبل التطبيق"),
      '<p class="dialog-copy">' +
        t(
          "Proposed change to the sample brief’s review policy. No external document will be modified.",
          "تغيير مقترح لسياسة المراجعة في الموجز التجريبي. لن يُعدّل أي مستند خارجي.",
        ) +
        '</p><div class="draft-diff gap"><del>' +
        t(
          "The assistant applies document changes automatically.",
          "يطبّق المساعد تغييرات المستند تلقائيًا.",
        ) +
        "</del><ins>" +
        t(
          "A person reviews every proposed document change before it is applied.",
          "يراجع شخص كل تغيير مقترح على المستند قبل تطبيقه.",
        ) +
        "</ins></div>",
      btn("Keep original", "إبقاء الأصل", "close-dialog", "secondary") +
        btn("Apply to sample", "التطبيق على المثال", "apply-change"),
    );
  }
  if (a === "apply-change") {
    appliedChange = true;
    $("#dialog").close();
    render();
    notify(
      t(
        "Applied to the sample. No external document changed.",
        "طُبّق على المثال. لم يتغير أي مستند خارجي.",
      ),
    );
  }
  if (a === "delete-dialog") {
    openDialog(
      t("Delete the sample draft?", "حذف المسودة التجريبية؟"),
      '<p class="dialog-copy">' +
        t(
          "This clears the current draft from this demo. The source document stays available. You can create a new example at any time.",
          "يحذف هذا المسودة الحالية من المثال. يبقى المستند المصدر متاحًا، ويمكنك إنشاء مثال جديد في أي وقت.",
        ) +
        "</p>",
      btn("Keep draft", "إبقاء المسودة", "close-dialog", "secondary") +
        btn("Delete sample draft", "حذف المسودة التجريبية", "confirm-delete", "danger"),
    );
  }
  if (a === "confirm-delete") {
    clearTimeout(generationTimer);
    window.hushWorking = false;
    $("#dialog").close();
    chat.answer = "";
    chat.question = "";
    chat.status = "idle";
    render();
    notify(t("Sample draft cleared.", "مُسحت المسودة التجريبية."));
  }
}
document.addEventListener("click", (e) => {
  const token = e.target.closest("[data-token]");
  if (token) copyText(tokenValue(token.dataset.token));
  const segment = e.target.closest("[data-segment]");
  if (segment) {
    $$("[data-segment]").forEach((b) => {
      b.setAttribute("aria-pressed", b === segment);
    });
    $("#segment-result").textContent = [
      t("Concise: just the useful part.", "موجز: الجزء المفيد فقط."),
      t("Balanced: context without the detour.", "متوازن: سياق دون استطراد."),
      t("Detailed: bring the supporting evidence.", "مفصل: أحضر الأدلة الداعمة."),
    ][segment.dataset.segment];
  }
  const tab = e.target.closest("[data-tab]");
  if (tab) changeTab(Number(tab.dataset.tab));
  const suggestion = e.target.closest("[data-prompt]");
  if (suggestion) {
    $("#prompt").value = suggestion.dataset.prompt;
    $("#prompt").focus();
  }
  const doc = e.target.closest("[data-doc],[data-select-doc]");
  if (doc) {
    currentDoc = doc.dataset.doc || doc.dataset.selectDoc;
    if ($("#dialog").open) $("#dialog").close();
    resetChat();
  }
});
render();
