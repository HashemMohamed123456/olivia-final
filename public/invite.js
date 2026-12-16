(function () {
  const info = window.INVITATION || {};
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const modal = document.getElementById("rsvp-modal");
  const modalIcon = document.getElementById("modal-icon");
  const modalTitle = document.getElementById("modal-title");
  const modalText = document.getElementById("modal-text");
  const firstName = String(info.name || "").trim().split(/\s+/)[0] || "friend";

  // ---------- Falling petals ----------
  function spawnPetals() {
    if (reduceMotion) return;
    const box = document.getElementById("petals");
    const symbols = ["❀", "♥", "✿", "❁"];
    for (let i = 0; i < 18; i++) {
      const p = document.createElement("span");
      p.textContent = symbols[i % symbols.length];
      p.style.left = Math.random() * 100 + "%";
      p.style.fontSize = 12 + Math.random() * 16 + "px";
      p.style.animationDuration = 9 + Math.random() * 9 + "s";
      p.style.animationDelay = -Math.random() * 14 + "s";
      p.style.setProperty("--sway", (Math.random() * 80 - 40) + "px");
      box.appendChild(p);
    }
  }

  // ---------- Confetti (on accept) ----------
  function confetti() {
    if (reduceMotion) return;
    const colors = ["#d99eaa", "#a85e70", "#b99a68", "#f3c9d0", "#fff"];
    const layer = document.createElement("div");
    layer.className = "confetti";
    for (let i = 0; i < 70; i++) {
      const c = document.createElement("i");
      c.style.left = Math.random() * 100 + "%";
      c.style.background = colors[i % colors.length];
      c.style.animationDuration = 2.2 + Math.random() * 2.2 + "s";
      c.style.animationDelay = Math.random() * 0.6 + "s";
      c.style.setProperty("--drift", (Math.random() * 200 - 100) + "px");
      c.style.transform = "rotate(" + Math.random() * 360 + "deg)";
      layer.appendChild(c);
    }
    document.body.appendChild(layer);
    setTimeout(() => layer.remove(), 5500);
  }

  // ---------- Pop-up message ----------
  function showModal(choice) {
    if (choice === "attending") {
      modalIcon.textContent = "♥";
      modalTitle.textContent = "Thank you, " + firstName + "!";
      modalText.textContent = "We are so happy you will be joining us. We can't wait to celebrate with you.";
      confetti();
    } else {
      modalIcon.textContent = "❀";
      modalTitle.textContent = "We'll miss you, " + firstName;
      modalText.textContent = "Thank you for letting us know. You will be in our hearts on our special day.";
    }
    modal.hidden = false;
    requestAnimationFrame(() => modal.classList.add("open"));
    document.getElementById("modal-close").focus();
  }
  function closeModal() {
    modal.classList.remove("open");
    setTimeout(() => { modal.hidden = true; }, 250);
  }
  document.getElementById("modal-close").addEventListener("click", closeModal);
  modal.addEventListener("click", e => { if (e.target === modal) closeModal(); });
  document.addEventListener("keydown", e => { if (e.key === "Escape" && !modal.hidden) closeModal(); });

  // ---------- RSVP ----------
  document.querySelectorAll(".rsvp-btn[data-choice]").forEach(button => button.addEventListener("click", async () => {
    const buttons = document.querySelectorAll(".rsvp-btn[data-choice]");
    buttons.forEach(b => b.disabled = true);
    try {
      const response = await fetch("/api/rsvp/" + info.token, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ choice: button.dataset.choice })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not save your response.");
      info.rsvp = button.dataset.choice;
      showModal(info.rsvp);
    } catch (e) {
      modalIcon.textContent = "!";
      modalTitle.textContent = "Something went wrong";
      modalText.textContent = e.message + " Please try again.";
      modal.hidden = false;
      requestAnimationFrame(() => modal.classList.add("open"));
    } finally {
      buttons.forEach(b => b.disabled = false);
      button.classList.remove("pulse");
    }
  }));

  // ---------- Countdown with seconds ----------
  const countdown = document.getElementById("countdown");
  const units = [["days", "Days"], ["hours", "Hours"], ["minutes", "Minutes"], ["seconds", "Seconds"]];
  countdown.innerHTML = units.map(([k, label]) =>
    '<div class="cd-box"><strong data-unit="' + k + '">00</strong><span>' + label + "</span></div>").join("");
  const target = new Date(countdown.dataset.date).getTime();
  const pad = n => String(n).padStart(2, "0");
  function tick() {
    const diff = target - Date.now();
    if (diff <= 0) {
      countdown.innerHTML = '<p class="cd-done">THE CELEBRATION IS HERE ♥</p>';
      clearInterval(timer);
      return;
    }
    const v = {
      days: Math.floor(diff / 86400000),
      hours: Math.floor(diff % 86400000 / 3600000),
      minutes: Math.floor(diff % 3600000 / 60000),
      seconds: Math.floor(diff % 60000 / 1000)
    };
    for (const k in v) {
      const el = countdown.querySelector('[data-unit="' + k + '"]');
      const text = k === "days" ? String(v[k]) : pad(v[k]);
      if (el.textContent !== text) {
        el.textContent = text;
        if (k === "seconds" && !reduceMotion) { el.classList.remove("tick"); void el.offsetWidth; el.classList.add("tick"); }
      }
    }
  }
  const timer = setInterval(tick, 1000);
  tick();
  spawnPetals();
})();
