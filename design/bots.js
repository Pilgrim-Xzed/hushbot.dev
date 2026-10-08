const botGroup = [
  ["Bot system", "نظام الروبوتات"],
  [
    ["identities", "Bot identities", "هويات الروبوتات", "spark"],
    ["bots", "Your bots", "روبوتاتك", "grid"],
  ],
];
groups.splice(4, 0, botGroup);
pages.push(...botGroup[1]);
const botCharacters = {
  hush: {
    name: "HUSH",
    role: ["The keeper", "أمين الأسرار"],
    desc: [
      "Discreet, concise, and professionally unimpressed. Keeps the answer as small as the task allows.",
      "كتوم وموجز وغير منبهر باحتراف. يُبقي الإجابة بقدر المهمة.",
    ],
    line: ["My NDA has adhesive.", "اتفاقية سريّتي لاصقة."],
    working: ["Nice try. That’s confidential.", "محاولة لطيفة. هذه معلومات سرية."],
    trait: ["The folded corner. The deadpan stare.", "الزاوية المطوية. النظرة الجامدة."],
  },
  lens: {
    name: "LENS",
    role: ["The analyst", "المحلّل"],
    desc: [
      "Methodical and politely skeptical. Separates what the source says from what everyone hopes it says.",
      "منهجي ومتشكك بأدب. يفصل كلام المصدر عما يتمنى الجميع أن يقوله.",
    ],
    line: ["Bold claim. Where’s the evidence?", "ادعاء جريء. أين الدليل؟"],
    working: ["Checking the footnotes. Obviously.", "أراجع الهوامش. طبعًا."],
    trait: ["Square spectacles. A book never far away.", "نظارة مربعة. وكتاب لا يبتعد."],
  },
  scout: {
    name: "SCOUT",
    role: ["The researcher", "الباحث"],
    desc: [
      "Curious, observant, and always asking one more question. Brings back useful leads, not certainty.",
      "فضولي ويقظ، ولديه سؤال إضافي دائمًا. يجلب خيوطًا مفيدة، لا يقينًا.",
    ],
    line: ["The internet remains dramatic.", "الإنترنت ما زال يحب الدراما."],
    working: ["Following a lead. Not your browser history.", "أتتبع خيطًا، لا سجل تصفحك."],
    trait: ["A little neckerchief. A very curious lens.", "منديل صغير. وعدسة شديدة الفضول."],
  },
  patch: {
    name: "PATCH",
    role: ["The practical one", "العملي"],
    desc: [
      "Patient and action-oriented. Turns a messy brief into a reviewable next step, then waits for your say.",
      "صبور وعملي. يحوّل الموجز المبعثر إلى خطوة قابلة للمراجعة، ثم ينتظر قرارك.",
    ],
    line: ["A quick fix. Famous last words.", "إصلاح سريع. آخر الكلمات الشهيرة."],
    working: ["Preparing a fix. Awaiting adult supervision.", "أجهّز إصلاحًا. بانتظار إشراف بشري."],
    trait: ["A patched temple. A tiny utility apron.", "رقعة عند الصدغ. ومئزر أدوات صغير."],
  },
};
const botAsset = (character, profile) => "assets/bots/" + character + "-" + profile + ".png";
let identityProfile = "confidential",
  botCounter = 5;
let demoBots = [
  { id: "bot-1", name: "HUSH", character: "hush", profile: "confidential" },
  { id: "bot-2", name: "LENS", character: "lens", profile: "confidential" },
  { id: "bot-3", name: "SCOUT", character: "scout", profile: "open" },
  { id: "bot-4", name: "PATCH", character: "patch", profile: "open" },
];
let activeBotId = "bot-1";
const currentBot = () =>
  demoBots.find((b) => b.id === activeBotId) || {
    id: "default",
    name: "HUSH",
    character: "hush",
    profile: "confidential",
  };
const profileName = (p) => (p === "confidential" ? t("Confidential", "سري") : t("Open", "مفتوح"));
function profileText(p) {
  return p === "confidential"
    ? t(
        "For sensitive-context workflows. A covered gaze, sealed mouth, and restrained hands.",
        "لمهام السياق الحساس. عينان محجوبتان وفم مغلق ويدان مقيّدتان.",
      )
    : t(
        "For non-sensitive work. An open face, expressive eyes, and hands ready to help.",
        "للعمل غير الحساس. وجه مكشوف وعينان معبّرتان ويدان مستعدتان للمساعدة.",
      );
}
function identityCard(key) {
  const c = botCharacters[key];
  return (
    '<article class="identity-card"><div class="identity-art"><img src="' +
    botAsset(key, identityProfile) +
    '" alt="' +
    c.name +
    " · " +
    profileName(identityProfile) +
    '"></div><div class="identity-copy"><div class="row spread"><h2>' +
    c.name +
    '</h2><span class="small muted">' +
    t(...c.role) +
    "</span></div><p>" +
    t(...c.desc) +
    '</p><div class="bot-quote">“' +
    t(...c.line) +
    '”</div><div class="row spread gap"><span class="profile-label">' +
    icon(identityProfile === "confidential" ? "lock" : "eye") +
    profileName(identityProfile) +
    '</span><button class="btn secondary sm" data-new-bot="' +
    key +
    '">' +
    t("Create with this character", "أنشئ بهذه الشخصية") +
    "</button></div></div></article>"
  );
}
renderers.identities = () =>
  heading(
    "Different minds. Same family.",
    "عقول مختلفة. عائلة واحدة.",
    "One visual language, four distinct personalities. Privacy is a profile; personality is who the bot is. Changing one should not erase the other.",
    "لغة بصرية واحدة وأربع شخصيات متميزة. الخصوصية ملف إعداد، والشخصية هوية الروبوت. تغيير أحدهما لا يمحو الآخر.",
    '<a class="btn secondary" href="hush-bot-family.zip" download>' +
      icon("download") +
      t("Download the family", "تنزيل العائلة") +
      "</a>",
  ) +
  '<div class="identity-toolbar"><div><h2>' +
  t("Pick a side of their personality.", "اختر جانبًا من شخصياتهم.") +
  '</h2><p class="small muted">' +
  t(
    "The same four characters, with different boundaries.",
    "الشخصيات الأربع نفسها، بحدود مختلفة.",
  ) +
  '</p></div><div class="segmented" aria-label="' +
  t("Appearance profile", "ملف المظهر") +
  '"><button data-identity-profile="confidential" aria-pressed="' +
  (identityProfile === "confidential") +
  '">' +
  icon("lock") +
  t("Confidential", "سري") +
  '</button><button data-identity-profile="open" aria-pressed="' +
  (identityProfile === "open") +
  '">' +
  icon("eye") +
  t("Open", "مفتوح") +
  '</button></div></div><div class="identity-grid">' +
  Object.keys(botCharacters).map(identityCard).join("") +
  "</div>" +
  section(
    "Character and access are separate.",
    "الشخصية والوصول أمران منفصلان.",
    '<div class="grid-2"><div class="panel"><div class="panel-body"><h3>' +
      t("Personality is the voice.", "الشخصية هي الصوت.") +
      "</h3><p>" +
      t(
        "A curious researcher can still be confidential. A cautious keeper can still work in an open project. Keep the voice, posture, and distinctive features.",
        "يمكن للباحث الفضولي أن يعمل بسرية. ويمكن للأمين الحذر أن يعمل في مشروع مفتوح. احتفظ بالصوت والوضعية والسمات المميزة.",
      ) +
      '</p></div></div><div class="panel"><div class="panel-body"><h3>' +
      t("Access is the boundary.", "الوصول هو الحد.") +
      "</h3><p>" +
      t(
        "Masks and free hands communicate the selected appearance. They never grant file, web, memory, or action permissions by themselves.",
        "توضح الأقنعة والأيدي الحرة المظهر المحدد. ولا تمنح بذاتها صلاحيات للملفات أو الويب أو الذاكرة أو الإجراءات.",
      ) +
      "</p></div></div></div>",
  ) +
  section(
    "A recognizable family",
    "عائلة يسهل التعرف عليها",
    ruleList([
      [
        "Shared construction",
        "بنية مشتركة",
        "Paper shells, graphite outlines, chunky boots, and the same sketched pixel grain.",
        "أجسام ورقية وخطوط غرافيت وأحذية كبيرة ونسيج بكسلي مرسوم واحد.",
      ],
      [
        "Distinct silhouettes",
        "هيئات متميزة",
        "A folded corner, square glasses, a neckerchief, and a repair patch give each bot a signature.",
        "الزاوية المطوية والنظارة المربعة والمنديل ورقعة الإصلاح تمنح كل روبوت توقيعًا.",
      ],
      [
        "Confidential does not mean identical",
        "السري لا يعني المتطابق",
        "Keep the signature feature visible when the eyes and mouth are covered.",
        "أبقِ السمة المميزة ظاهرة عند تغطية العينين والفم.",
      ],
      [
        "Open does not mean public",
        "المفتوح لا يعني عامًا",
        "The open appearance describes non-sensitive work. It does not publish the bot or change sharing.",
        "المظهر المفتوح يصف العمل غير الحساس. لا ينشر الروبوت ولا يغير المشاركة.",
      ],
    ]),
  );
function savedBotCard(b) {
  const c = botCharacters[b.character];
  return (
    '<article class="saved-bot"><div class="row spread"><span class="profile-label">' +
    icon(b.profile === "confidential" ? "lock" : "eye") +
    profileName(b.profile) +
    '</span><button class="icon-btn" data-edit-bot="' +
    b.id +
    '" aria-label="' +
    t("Edit ", "تحرير ") +
    escapeHtml(b.name) +
    '">' +
    icon("settings") +
    '</button></div><div class="saved-bot-art"><img src="' +
    botAsset(b.character, b.profile) +
    '" alt="' +
    escapeHtml(b.name) +
    '"></div><h2>' +
    escapeHtml(b.name) +
    '</h2><p class="small muted">' +
    t(...c.role) +
    '</p><p class="bot-quote">“' +
    t(...c.line) +
    '”</p><button class="btn ' +
    (activeBotId === b.id ? "secondary" : "") +
    '" data-use-bot="' +
    b.id +
    '">' +
    icon(activeBotId === b.id ? "check" : "message") +
    t(
      activeBotId === b.id ? "Open workspace" : "Use in workspace",
      activeBotId === b.id ? "فتح مساحة العمل" : "استخدام في مساحة العمل",
    ) +
    "</button></article>"
  );
}
renderers.bots = () =>
  heading(
    "A small team of very different bots.",
    "فريق صغير من روبوتات مختلفة.",
    "Create a character, give it a name, and choose its appearance profile. Your demo bots live in this page session; reloading restores the starting set.",
    "أنشئ شخصية، وامنحها اسمًا، واختر ملف مظهرها. تبقى الروبوتات التجريبية في جلسة الصفحة، وتعيد إعادة التحميل المجموعة الأصلية.",
    btn("Create a bot", "إنشاء روبوت", "create-bot", "", "plus"),
  ) +
  '<div class="demo-caption"><span>' +
  demoBots.length +
  " " +
  t("demo bots", "روبوتات تجريبية") +
  "</span><span>" +
  t("Personality + appearance · No live access changes", "شخصية + مظهر · لا تغيير لصلاحيات فعلية") +
  '</span></div><div class="saved-bot-grid">' +
  (demoBots.length
    ? demoBots.map(savedBotCard).join("")
    : '<div class="empty-state">' +
      icon("spark") +
      "<h3>" +
      t("A team starts with one bot.", "يبدأ الفريق بروبوت واحد.") +
      "</h3>" +
      btn("Create your first bot", "أنشئ روبوتك الأول", "create-bot") +
      "</div>") +
  "</div>" +
  section(
    "Who does what?",
    "من يفعل ماذا؟",
    '<div class="table-wrap"><table><thead><tr><th>' +
      t("Character", "الشخصية") +
      "</th><th>" +
      t("Best suited to", "الأنسب له") +
      "</th><th>" +
      t("Default attitude", "الطبع الافتراضي") +
      "</th></tr></thead><tbody><tr><td>HUSH</td><td>" +
      t("Careful drafting and sensitive context", "الصياغة الحذرة والسياق الحساس") +
      "</td><td>" +
      t("Discreet / concise", "كتوم / موجز") +
      "</td></tr><tr><td>LENS</td><td>" +
      t("Evidence review and analysis", "مراجعة الأدلة والتحليل") +
      "</td><td>" +
      t("Methodical / skeptical", "منهجي / متشكك") +
      "</td></tr><tr><td>SCOUT</td><td>" +
      t("Exploration and research questions", "الاستكشاف وأسئلة البحث") +
      "</td><td>" +
      t("Curious / observant", "فضولي / يقظ") +
      "</td></tr><tr><td>PATCH</td><td>" +
      t("Checklists and reviewable next steps", "قوائم التحقق والخطوات القابلة للمراجعة") +
      "</td><td>" +
      t("Practical / patient", "عملي / صبور") +
      "</td></tr></tbody></table></div>",
  ) +
  note(
    "All access controls in this studio are illustrative. Production permissions must be enforced independently of the character, its costume, and its name.",
    "جميع عناصر الوصول في الاستوديو توضيحية. يجب فرض صلاحيات الإنتاج بصورة مستقلة عن الشخصية ومظهرها واسمها.",
  );
function openBotEditor(id = null, character = "hush") {
  const existing = demoBots.find((b) => b.id === id),
    initial = existing || { name: "", character, profile: identityProfile };
  openDialog(
    t(existing ? "Edit your bot" : "Create your bot", existing ? "عدّل روبوتك" : "أنشئ روبوتك"),
    '<form id="bot-form" novalidate><div class="bot-editor"><div class="bot-preview" id="bot-live-preview"></div><div><div class="field"><label for="bot-name">' +
      t("Bot name", "اسم الروبوت") +
      '</label><input id="bot-name" name="name" maxlength="24" required value="' +
      escapeHtml(initial.name) +
      '" placeholder="' +
      t("Give it a name", "امنحه اسمًا") +
      '" aria-describedby="bot-name-help"><small id="bot-name-help">' +
      t("A name your team will recognize.", "اسم يعرفه فريقك.") +
      '</small></div><div class="field"><label for="bot-character">' +
      t("Character & personality", "الشخصية والطبع") +
      '</label><select id="bot-character">' +
      Object.entries(botCharacters)
        .map(
          ([key, c]) =>
            '<option value="' +
            key +
            '" ' +
            (key === initial.character ? "selected" : "") +
            ">" +
            c.name +
            " / " +
            t(...c.role) +
            "</option>",
        )
        .join("") +
      '</select></div><fieldset class="radio-set"><legend>' +
      t("Appearance profile · demo", "ملف المظهر · تجريبي") +
      '</legend><label class="check-row"><input type="radio" name="bot-profile" value="confidential" ' +
      (initial.profile === "confidential" ? "checked" : "") +
      "><span>" +
      t("Confidential", "سري") +
      "<small>" +
      t("Covered eyes, sealed mouth, bound hands.", "عينان محجوبتان وفم مغلق ويدان مقيدتان.") +
      '</small></span></label><label class="check-row"><input type="radio" name="bot-profile" value="open" ' +
      (initial.profile === "open" ? "checked" : "") +
      "><span>" +
      t("Open", "مفتوح") +
      "<small>" +
      t("Visible eyes, open expression, free hands.", "عينان ظاهرتان وتعبير منفتح ويدان حرتان.") +
      '</small></span></label></fieldset><p class="small muted gap">' +
      t(
        "These choices change the preview. No security controls or model connections are changed.",
        "تغيّر هذه الخيارات المعاينة. لا تتغير ضوابط أمان أو اتصالات نماذج.",
      ) +
      '</p></div></div><div class="dialog-actions">' +
      (existing
        ? '<button type="button" class="btn ghost" data-remove-bot="' +
          existing.id +
          '">' +
          t("Remove demo bot", "إزالة الروبوت التجريبي") +
          "</button>"
        : "") +
      '<button type="button" class="btn secondary" data-action="close-dialog">' +
      t("Cancel", "إلغاء") +
      '</button><button type="submit" class="btn">' +
      t("Save demo bot", "حفظ الروبوت التجريبي") +
      "</button></div></form>",
  );
  $("#dialog").classList.add("bot-dialog");
  const update = () => {
    const key = $("#bot-character").value,
      profile = $('input[name="bot-profile"]:checked').value,
      c = botCharacters[key];
    $("#bot-live-preview").innerHTML =
      '<img src="' +
      botAsset(key, profile) +
      '" alt="' +
      c.name +
      " · " +
      profileName(profile) +
      '"><h3>' +
      escapeHtml($("#bot-name").value.trim() || c.name) +
      "</h3><p>" +
      t(...c.role) +
      '</p><div class="bot-quote">“' +
      t(...c.line) +
      "”</div>";
  };
  $("#bot-name").addEventListener("input", update);
  $("#bot-character").addEventListener("change", update);
  $$('input[name="bot-profile"]').forEach((r) => {
    r.addEventListener("change", update);
  });
  $("#bot-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const name = $("#bot-name").value.trim(),
      duplicate = demoBots.some(
        (b) => b.name.toLocaleLowerCase() === name.toLocaleLowerCase() && b.id !== id,
      );
    if (!name || duplicate) {
      $("#bot-name").setAttribute("aria-invalid", "true");
      $("#bot-name-help").className = "field-error";
      $("#bot-name-help").textContent = !name
        ? t("Give your bot a name.", "امنح روبوتك اسمًا.")
        : t("That name is already used in this demo.", "هذا الاسم مستخدم في المثال.");
      $("#bot-name").focus();
      return;
    }
    const updated = {
      id: existing?.id || "bot-" + botCounter++,
      name,
      character: $("#bot-character").value,
      profile: $('input[name="bot-profile"]:checked').value,
    };
    if (existing) demoBots = demoBots.map((b) => (b.id === id ? updated : b));
    else demoBots.push(updated);
    $("#dialog").close();
    if (route === "bots") render();
    else location.hash = "bots";
    notify(t("Demo bot saved.", "حُفظ الروبوت التجريبي."));
  });
  update();
  $("#bot-name").focus();
}
$("#dialog").addEventListener("close", () => $("#dialog").classList.remove("bot-dialog"));
function resetBotChat() {
  clearTimeout(generationTimer);
  window.hushWorking = false;
  chat = { question: "", answer: "", attachment: null, status: "idle", editing: false };
}
function useBot(id) {
  if (!demoBots.some((b) => b.id === id)) return;
  if (activeBotId !== id) resetBotChat();
  activeBotId = id;
  if (route === "workspace") render();
  else location.hash = "workspace";
}
const previousBotBind = bindPage;
bindPage = () => {
  previousBotBind();
  const b = currentBot(),
    c = botCharacters[b.character];
  $$("#demo-profile option").forEach((option) => {
    option.textContent = option.textContent.replace(/^HUSH/, b.name);
  });
  const companion = $(".pet-widget"),
    image = companion?.querySelector("img");
  if (image) {
    const motionControl = companion.querySelector("button");
    if (motionControl && !(b.character === "hush" && b.profile === "confidential"))
      motionControl.remove();
    if (b.character === "hush" && b.profile === "confidential") {
      image.src =
        "assets/" + (petOn ? (window.hushWorking ? "hush-working.gif" : "hush.gif") : "hush.png");
    } else image.src = botAsset(b.character, b.profile);
    image.alt = b.name + " · " + profileName(b.profile);
    const quip = companion.querySelector(".pet-quip");
    if (quip) quip.textContent = t(...c.working);
  }
  if (route === "workspace") {
    const toolbar = $(".workspace-toolbar");
    if (toolbar) {
      const picker = document.createElement("div");
      picker.className = "workspace-bot-picker";
      picker.innerHTML =
        '<label class="sr-only" for="workspace-bot">' +
        t("Choose a bot", "اختر روبوتًا") +
        '</label><img src="' +
        botAsset(b.character, b.profile) +
        '" alt=""><select id="workspace-bot">' +
        demoBots
          .map(
            (bot) =>
              '<option value="' +
              bot.id +
              '" ' +
              (bot.id === activeBotId ? "selected" : "") +
              ">" +
              escapeHtml(bot.name) +
              " · " +
              profileName(bot.profile) +
              "</option>",
          )
          .join("") +
        "</select>";
      toolbar.insertBefore(picker, toolbar.firstChild);
      toolbar.querySelector("strong")?.remove();
      $("#workspace-bot").addEventListener("change", (e) => useBot(e.target.value));
    }
    const empty = $(".workspace-empty");
    if (empty) {
      empty.querySelector("img").src = botAsset(b.character, b.profile);
      empty.querySelector("h2").textContent = t(...c.line);
      empty.querySelector("p").textContent = b.name + " / " + t(...c.role);
    }
  }
  $$(".message-header .avatar").forEach((a) => {
    a.classList.add("bot-avatar");
    a.innerHTML =
      '<img src="' + botAsset(b.character, b.profile) + '" alt="' + escapeHtml(b.name) + '">';
  });
};
window.personalizeBotReply = (base) => {
  const key = currentBot().character;
  if (key === "lens") return t("Evidence first. ", "الأدلة أولًا. ") + base;
  if (key === "scout")
    return t("Here is what the source gives us. ", "إليك ما يقدمه المصدر. ") + base;
  if (key === "patch")
    return (
      t("Let’s make the next step reviewable. ", "لنجعل الخطوة التالية قابلة للمراجعة. ") + base
    );
  return base;
};
const originalPageAction = pageAction;
pageAction = (action, el) => {
  originalPageAction(action, el);
  if (action === "create-bot") openBotEditor();
};
document.addEventListener("click", (e) => {
  const mode = e.target.closest("[data-identity-profile]");
  if (mode) {
    identityProfile = mode.dataset.identityProfile;
    const y = scrollY;
    render();
    scrollTo(0, y);
  }
  const create = e.target.closest("[data-new-bot]");
  if (create) openBotEditor(null, create.dataset.newBot);
  const edit = e.target.closest("[data-edit-bot]");
  if (edit) openBotEditor(edit.dataset.editBot);
  const use = e.target.closest("[data-use-bot]");
  if (use) useBot(use.dataset.useBot);
  const remove = e.target.closest("[data-remove-bot]");
  if (remove) {
    const id = remove.dataset.removeBot;
    demoBots = demoBots.filter((b) => b.id !== id);
    if (activeBotId === id) {
      resetBotChat();
      activeBotId = demoBots[0]?.id || "default";
    }
    $("#dialog").close();
    render();
    notify(t("Removed from this demo.", "أُزيل من هذا المثال."));
  }
});
route = location.hash.slice(1) || "overview";
render();
