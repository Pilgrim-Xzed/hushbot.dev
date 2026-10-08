let motionState = "working";
const originalMascot = renderers.mascot;
const motionStates = {
  idle: [
    "On standby",
    "في الانتظار",
    "hush.png",
    "All opinions currently redacted.",
    "جميع الآراء محجوبة حاليًا.",
  ],
  working: [
    "Trying to peek",
    "محاولة التلصص",
    "hush-working.gif",
    "Nice try. That’s confidential.",
    "محاولة لطيفة. هذه معلومات سرية.",
  ],
  stopped: ["Interrupted", "توقف", "hush.png", "Curiosity has been cancelled.", "أُلغي الفضول."],
  complete: [
    "All done",
    "اكتمل",
    "hush.gif",
    "I saw nothing. Professionally.",
    "لم أرَ شيئًا. باحتراف.",
  ],
};
function motionDemo() {
  const s = motionStates[motionState];
  return section(
    "A little drama. Only while working.",
    "قليل من الدراما. أثناء العمل فقط.",
    '<p class="doc-intro" style="margin-block-end:22px">' +
      t(
        "Run a prompt in the workspace and HUSH tries to peek. A cartoon pepper-spray puff interrupts the attempt, then the pixel tears arrive. The real progress text stays plain.",
        "شغّل طلبًا في مساحة العمل وسيحاول هاش التلصص. توقفه نفثة رذاذ فلفل كرتونية، ثم تنهمر دموع البكسل. يبقى نص التقدم الحقيقي واضحًا.",
      ) +
      '</p><div class="segmented motion-tabs" aria-label="' +
      t("Companion state", "حالة الرفيق") +
      '">' +
      Object.entries(motionStates)
        .map(
          ([key, val]) =>
            '<button data-motion-state="' +
            key +
            '" aria-pressed="' +
            (motionState === key) +
            '">' +
            t(val[0], val[1]) +
            "</button>",
        )
        .join("") +
      '</div><div class="motion-stage"><img src="assets/' +
      (petOn ? s[2] : "hush.png") +
      '" alt="' +
      t("HUSH cartoon activity example", "مثال حركة هاش الكرتونية") +
      '"><p class="motion-caption">' +
      t(s[3], s[4]) +
      '</p></div><div class="row gap"><a class="btn secondary" href="#workspace">' +
      t("Try it in the workspace", "جرّبها في مساحة العمل") +
      '</a><a class="btn ghost" href="assets/hush-working.gif" download="hush-peek-denied.gif">' +
      t("Download the working loop", "تنزيل حلقة العمل") +
      "</a></div>",
  );
}
renderers.mascot = () => originalMascot() + motionDemo();
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-motion-state]");
  if (!b) return;
  motionState = b.dataset.motionState;
  const top = window.scrollY;
  render();
  window.scrollTo(0, top);
});
render();
