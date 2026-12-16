const $ = s => document.querySelector(s);
const loginPanel = $("#login-panel"), dashboard = $("#dashboard");
async function api(url, options={}) {
  const response = await fetch(url, options);
  const data = response.headers.get("content-type")?.includes("application/json") ? await response.json() : null;
  if (!response.ok) throw new Error(data?.error || "Request failed.");
  return data;
}
async function refresh() {
  const data = await api("/api/admin/guests");
  $("#stats").innerHTML = [
    ["Total guests",data.stats.total],["Accepted",data.stats.attending],
    ["Declined",data.stats.declined],["Awaiting reply",data.stats.pending]
  ].map(([label,value])=>`<div class="stat"><strong>${value}</strong><span>${label}</span></div>`).join("");
  $("#guest-rows").innerHTML = data.guests.map(g => `<tr>
    <td><a class="guest-link" href="${escapeHtml(g.link)}" target="_blank" rel="noopener" title="Open ${escapeHtml(g.name)}'s invitation">${escapeHtml(g.name)}</a></td><td><span class="badge ${g.rsvp}">${g.rsvp}</span></td>
    <td class="link-cell" title="${escapeHtml(g.link)}"><a href="${escapeHtml(g.link)}" target="_blank" rel="noopener">${escapeHtml(g.link)}</a></td>
    <td><button class="copy-btn" data-link="${escapeHtml(g.link)}" data-name="${escapeHtml(g.name)}">Copy</button> <button class="wa-btn" data-wa-link="${escapeHtml(g.link)}" data-name="${escapeHtml(g.name)}">WhatsApp</button> <button class="delete-btn" data-id="${g.id}">Delete</button></td>
  </tr>`).join("");
  $("#guest-empty").hidden = data.guests.length > 0;
  const prev = $("#couple-preview");
  if (data.photos.couple) { prev.src = data.photos.couple + "?t=" + Date.now(); prev.hidden = false; } else { prev.hidden = true; }
}
function escapeHtml(s){return String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
async function showDashboard(){
  loginPanel.hidden=true; dashboard.hidden=false;
  await refresh();
}
$("#login-form").addEventListener("submit",async e=>{
  e.preventDefault(); $("#login-error").textContent="";
  try{await api("/api/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({password:$("#password").value})});await showDashboard();}
  catch(err){$("#login-error").textContent=err.message;}
});
$("#logout").addEventListener("click",async()=>{await api("/api/logout",{method:"POST"});dashboard.hidden=true;loginPanel.hidden=false;});
$("#import-form").addEventListener("submit",async e=>{
  e.preventDefault(); const status=$("#import-status");status.textContent="Importing...";
  try{const data=await api("/api/admin/import",{method:"POST",body:new FormData(e.target)});status.textContent=`Successfully imported ${data.imported} guests and generated their links.`+(data.skipped?` (${data.skipped} already existed and were skipped.)`:"");e.target.reset();await refresh();}
  catch(err){status.textContent=err.message;}
});
async function shrinkImage(file, maxSide = 1200) {
  // Resize in the browser: faster for guests on mobile data, and small enough for WhatsApp link previews.
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image(), url = URL.createObjectURL(file);
      el.onload = () => { URL.revokeObjectURL(url); resolve(el); };
      el.onerror = reject;
      el.src = url;
    });
    const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(img.width * scale);
    canvas.height = Math.round(img.height * scale);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise(r => canvas.toBlob(r, "image/jpeg", 0.82));
    return blob ? new File([blob], "couple.jpg", { type: "image/jpeg" }) : file;
  } catch (e) { return file; }
}
document.querySelectorAll(".photo-form").forEach(form=>form.addEventListener("submit",async e=>{
  e.preventDefault();const type=form.dataset.type;const status=$("#photo-status");
  try{
    const chosen=form.querySelector('input[type=file]').files[0];
    if(!chosen) throw new Error("Choose an image.");
    status.textContent="Uploading...";
    const fd=new FormData();fd.append("photo",await shrinkImage(chosen));
    await api(`/api/admin/photos/${type}`,{method:"POST",body:fd});
    status.textContent="Couple photo uploaded successfully.";form.reset();await refresh();
  }catch(err){status.textContent=err.message;}
}));
async function copyAsHyperlink(name, link){
  // Rich copy: pastes as a clickable hyperlink (guest's name) in Word, Gmail, Docs, etc.
  // Plain-text apps such as WhatsApp receive the full URL, which they make clickable themselves.
  try {
    if (window.ClipboardItem && navigator.clipboard && navigator.clipboard.write) {
      const html = `<a href="${escapeHtml(link)}">${escapeHtml(name)}</a>`;
      await navigator.clipboard.write([new ClipboardItem({
        "text/html": new Blob([html], {type:"text/html"}),
        "text/plain": new Blob([link], {type:"text/plain"})
      })]);
      return;
    }
  } catch (e) { /* fall back to plain text below */ }
  await navigator.clipboard.writeText(link);
}
$("#guest-rows").addEventListener("click",async e=>{
  const copy=e.target.closest("[data-link]");
  if(copy){await copyAsHyperlink(copy.dataset.name,copy.dataset.link);copy.textContent="Copied!";setTimeout(()=>copy.textContent="Copy",1200);return;}
  const wa=e.target.closest("[data-wa-link]");
  if(wa){
    const text=`Dear ${wa.dataset.name},\nYou are warmly invited to celebrate the engagement of Filobatir & Olivia.\n\nYour personal invitation:\n${wa.dataset.waLink}`;
    window.open("https://wa.me/?text="+encodeURIComponent(text),"_blank","noopener");
    return;
  }
  const del=e.target.closest("[data-id]");
  if(del&&confirm("Delete this guest and their invitation link?")){await api(`/api/admin/guests/${del.dataset.id}`,{method:"DELETE"});await refresh();}
});
$("#export").addEventListener("click",()=>window.location.href="/api/admin/export");
api("/api/me").then(data=>{if(data.authenticated)showDashboard();}).catch(()=>{});
