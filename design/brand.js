renderers.brand = () =>
  heading(
    "hush.ai",
    "hush.ai",
    "A quiet mark with a little pixel in its bones. The product signature and app icon, built to live alongside HUSH.",
    "علامة هادئة، وفي بنيتها قليل من البكسل. توقيع المنتج وأيقونة التطبيق، إلى جانب هاش.",
    '<a class="btn secondary" href="hush-brand-kit.zip" download>' +
      icon("download") +
      t("Download brand kit", "تنزيل حزمة العلامة") +
      "</a>",
  ) +
  '<div class="specimen-preview" style="padding-block:50px"><div class="brand-lockup"><img src="assets/brand/app-icon.svg" alt="' +
  t("hush.ai app icon", "أيقونة تطبيق hush.ai") +
  '"><span class="wordmark">hush<span>.ai</span></span></div></div>' +
  section(
    "The signature",
    "التوقيع",
    '<div class="grid-2"><div><div class="brand-preview light"><img src="assets/brand/logo-light.svg" alt="' +
      t("hush.ai wordmark for light backgrounds", "شعار hush.ai للخلفيات الفاتحة") +
      '"></div><div class="row spread gap"><small class="muted">' +
      t("On paper", "على الورق") +
      '</small><a class="btn ghost sm" href="assets/brand/logo-light.svg" download>' +
      t("Download SVG", "تنزيل SVG") +
      '</a></div></div><div><div class="brand-preview dark"><img src="assets/brand/logo-dark.svg" alt="' +
      t("hush.ai wordmark for dark backgrounds", "شعار hush.ai للخلفيات الداكنة") +
      '"></div><div class="row spread gap"><small class="muted">' +
      t("On graphite", "على الغرافيت") +
      '</small><a class="btn ghost sm" href="assets/brand/logo-dark.svg" download>' +
      t("Download SVG", "تنزيل SVG") +
      "</a></div></div></div>",
  ) +
  specimen(
    "The app icon",
    "أيقونة التطبيق",
    "A strong H, with pixel-stepped terminals. Recognizable from a dock to a browser tab.",
    "حرف H واضح بأطراف بكسلية متدرجة. يُعرف في شريط التطبيقات وتبويب المتصفح.",
    '<div class="app-icon-preview">' +
      [192, 64, 32, 16]
        .map(
          (n) =>
            '<div class="stack" style="justify-items:center"><img src="assets/brand/app-icon-' +
            n +
            '.png" width="' +
            n +
            '" height="' +
            n +
            '" alt="' +
            t("App icon at ", "أيقونة بحجم ") +
            n +
            ' px"><small class="muted">' +
            n +
            "px</small></div>",
        )
        .join("") +
      "</div>",
  ) +
  '<div class="row"><a class="btn secondary" href="assets/brand/app-icon.svg" download>' +
  t("Vector icon", "أيقونة متجهية") +
  '</a><a class="btn secondary" href="assets/brand/app-icon-1024.png" download>' +
  t("1024 px PNG", "PNG بحجم ١٠٢٤ بكسل") +
  '</a><a class="btn ghost" href="assets/brand/monochrome-mark.svg" download>' +
  t("Monochrome mark", "علامة أحادية اللون") +
  "</a></div>" +
  section(
    "Keep the mark quiet",
    "أبقِ العلامة هادئة",
    ruleList([
      [
        "Give it breathing room.",
        "امنحها مساحة للتنفس.",
        "Leave at least half the icon’s height clear around the full signature.",
        "اترك حول التوقيع الكامل مساحة لا تقل عن نصف ارتفاع الأيقونة.",
      ],
      [
        "Use the right contrast.",
        "استخدم التباين الصحيح.",
        "Dark lettering on paper; light lettering on graphite. Keep the icon’s original colors.",
        "حروف داكنة على الورق، وفاتحة على الغرافيت. احتفظ بألوان الأيقونة الأصلية.",
      ],
      [
        "Keep the geometry intact.",
        "احفظ البنية الهندسية.",
        "Do not stretch, rotate, outline, or add a glow. Use the standalone icon where the wordmark is too small.",
        "لا تمدد العلامة أو تدرها أو تضف حدودًا أو وهجًا. استخدم الأيقونة وحدها عندما يصغر الشعار النصي.",
      ],
      [
        "Let the companion be a companion.",
        "دع الرفيق يبقى رفيقًا.",
        "The H mark identifies the product. HUSH adds personality. Neither implies a security certification.",
        "حرف H يعرّف المنتج. هاش يضيف الشخصية. لا يدل أي منهما على شهادة أمان.",
      ],
    ]),
  ) +
  note(
    "The SVG wordmarks use the same system-monospace font stack as this site. Their lettering follows the installed platform font. The icon is entirely vector geometry.",
    "تستخدم شعارات SVG مجموعة الخطوط أحادية المسافة نفسها في الموقع. تتبع الحروف خط المنصة المثبت. الأيقونة هندسة متجهية بالكامل.",
  );
render();
