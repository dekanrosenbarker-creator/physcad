const list = document.getElementById("list");
const refreshBtn = document.getElementById("refresh");
const printBtn = document.getElementById("print");
const saveBtn = document.getElementById("save");

function esc(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function render(sheet) {
  if (!sheet || !sheet.setups || !sheet.setups.length) {
    list.innerHTML = "<p class=\"note\">No CAM setups in this document.</p>";
    return;
  }
  const parts = [`<p class="note">${esc(sheet.document)} · ${esc(sheet.toolCount)} tool${sheet.toolCount === 1 ? "" : "s"} · ${esc(sheet.units || "")}</p>`];
  for (const setup of sheet.setups) {
    parts.push(`<p><b>${esc(setup.heading)}</b></p>`);
    if (!setup.tools.length) {
      parts.push("<p class=\"note\">No tools on this setup.</p>");
      continue;
    }
    for (const tool of setup.tools) {
      const rows = tool.rows.map((r) => `${esc(r.label)}: ${esc(r.value)}`).join("<br>");
      const uses = tool.uses.map((u) => esc(u.line)).join("<br>");
      const fig = tool.svg ? `<div style="flex:0 0 auto">${tool.svg}</div>` : "";
      parts.push(`<div style="display:flex;gap:8px;align-items:flex-start;margin:0 0 12px"><div style="flex:1"><b>${esc(tool.title)}</b><br>${rows}${uses ? `<br><br>${uses}` : ""}</div>${fig}</div>`);
    }
  }
  list.innerHTML = parts.join("");
}

async function load() {
  list.innerHTML = "<p class=\"note\">Reading the setups…</p>";
  try {
    render(await physcad.commands.run("listTools"));
  } catch (e) {
    list.innerHTML = `<p class="note">${esc(e.message || String(e))}</p>`;
  }
}

async function act(id) {
  try {
    await physcad.commands.run(id);
    if (id === "savePdf") await load();
  } catch (e) {
    await physcad.ui.toast(e.message || String(e), "error");
  }
}

refreshBtn.addEventListener("click", () => { load(); });
physcad.events.on("unitsChanged", () => { load(); });
printBtn.addEventListener("click", () => { act("printSheet"); });
saveBtn.addEventListener("click", () => { act("savePdf"); });
load();
