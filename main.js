// CAM Tool Sheet. Finds tools selected on CAM toolpaths and writes a PDF of their sizes and cutting data.

const SPEC = [
  ["type", "Type", null],
  ["diameter", "Diameter", "length"],
  ["flutes", "Flutes", null],
  ["material", "Material", null],
  ["fluteLength", "Flute length", "length"],
  ["bodyLength", "Stick-out", "length"],
  ["overallLength", "Overall length", "length"],
  ["shoulderLength", "Shoulder length", "length"],
  ["shankDiameter", "Shank diameter", "length"],
  ["cornerRadius", "Corner radius", "length"],
  ["tipDiameter", "Tip diameter", "length"],
  ["tipAngle", "Tip angle", "°"],
  ["taperAngle", "Taper", "°"],
  ["neckDiameter", "Neck diameter", "length"],
  ["pitch", "Pitch", "length"],
  ["threadAngle", "Thread angle", "°"],
  ["chamferAngle", "Chamfer angle", "°"],
  ["coating", "Coating", null],
  ["vendor", "Vendor", null],
  ["productId", "Product", null],
];

// Command results are millimetres. These are millimetres in one document unit.
const MM_PER = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };

function fmt(n) {
  if (typeof n !== "number" || !Number.isFinite(n)) return "";
  return String(Math.round(n * 1000) / 1000);
}

function currentUnits() {
  try {
    const u = physcad.units();
    if (typeof u === "string" && MM_PER[u]) return u;
  } catch (e) {
    /* A test harness has no document. The sheet then stays in millimetres. */
  }
  return "mm";
}

// document.get is the live unit. physcad.units() stays at the unit from when this
// worker started, unless the plugin has subscribed to unitsChanged.
function unitsFrom(doc) {
  const u = doc && doc.units;
  if (typeof u === "string" && MM_PER[u]) return u;
  return currentUnits();
}

function lengthDigits(unit) {
  if (unit === "in") return 4;
  if (unit === "ft") return 5;
  if (unit === "cm") return 4;
  if (unit === "m") return 6;
  return 3;
}

function trimFixed(n, digits) {
  let s = n.toFixed(digits);
  if (s.includes(".")) s = s.replace(/0+$/, "").replace(/\.$/, "");
  if (s === "-0") s = "0";
  return s;
}

function asUnit(unit) {
  return MM_PER[unit] ? unit : "mm";
}

function formatLength(mm, unit) {
  const u = asUnit(unit);
  return `${trimFixed(mm / MM_PER[u], lengthDigits(u))} ${u}`;
}

function formatRate(mmPerMin, unit) {
  const u = asUnit(unit);
  const n = mmPerMin / MM_PER[u];
  const a = Math.abs(n);
  let digits = 3;
  if (a >= 100) digits = 0;
  else if (a >= 10) digits = 1;
  else if (u === "in") digits = 2;
  else digits = Math.min(lengthDigits(u), 3);
  return `${trimFixed(n, digits)} ${u}/min`;
}

function titleCase(s) {
  const t = String(s);
  if (t.toLowerCase() === "hss") return "HSS";
  return t.replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

function toolTitle(tool) {
  const num = typeof tool.number === "number" ? `T${tool.number}` : "Tool";
  const desc = tool.description || titleCase(tool.type || "") || tool.id || "Unnamed tool";
  return `${num}  ${desc}`;
}

function specRows(tool, unit) {
  const rows = [];
  for (const [key, label, kind] of SPEC) {
    const v = tool[key];
    if (v == null || v === "") continue;
    if (typeof v === "number") {
      if (!Number.isFinite(v)) continue;
      const shown = kind === "°" ? `${fmt(v)}°` : kind === "length" ? formatLength(v, unit) : fmt(v);
      rows.push({ label, value: shown });
    } else if (typeof v === "string") {
      rows.push({ label, value: key === "type" || key === "material" ? titleCase(v) : v });
    }
  }
  if (tool.holder && tool.holder.description) {
    rows.push({ label: "Holder", value: String(tool.holder.description) });
  }
  return rows;
}

function presetLine(p, unit) {
  const bits = [p.name || titleCase(p.material || "Preset")];
  if (typeof p.rpm === "number") bits.push(`${Math.round(p.rpm)} rpm`);
  if (typeof p.feed === "number") bits.push(`feed ${formatRate(p.feed, unit)}`);
  if (typeof p.plunge === "number") bits.push(`plunge ${formatRate(p.plunge, unit)}`);
  if (typeof p.ramp === "number") bits.push(`ramp ${formatRate(p.ramp, unit)}`);
  return bits.join(" · ");
}

function useLine(use, unit) {
  const bits = [use.name || titleCase(use.type || "Operation")];
  const f = use.feeds || {};
  if (typeof f.rpm === "number") bits.push(`${Math.round(f.rpm)} rpm`);
  if (typeof f.feed === "number") bits.push(`feed ${formatRate(f.feed, unit)}`);
  if (typeof f.plunge === "number") bits.push(`plunge ${formatRate(f.plunge, unit)}`);
  if (use.coolant) bits.push(titleCase(String(use.coolant)));
  return bits.join(" · ");
}

function workOffset(n) {
  if (typeof n !== "number") return "";
  if (n >= 1 && n <= 6) return `G${53 + n}`;
  return `offset ${n}`;
}

function flattenOps(ops) {
  const out = [];
  for (const op of ops || []) {
    if (Array.isArray(op.operations)) out.push(...flattenOps(op.operations));
    else if (Array.isArray(op.ops)) out.push(...flattenOps(op.ops));
    else out.push(op);
  }
  return out;
}

function numOrNull(v) {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function pictureOf(tool) {
  const holder = tool.holder && Array.isArray(tool.holder.segments)
    ? tool.holder.segments
      .filter((seg) => numOrNull(seg.height) > 0)
      .map((seg) => ({
        height: seg.height,
        lower: numOrNull(seg.lower) || numOrNull(seg.upper) || numOrNull(tool.diameter) || 1,
        upper: numOrNull(seg.upper) || numOrNull(seg.lower) || numOrNull(tool.diameter) || 1,
      }))
    : [];
  const picture = {
    type: tool.type || "",
    diameter: numOrNull(tool.diameter),
    fluteLength: numOrNull(tool.fluteLength),
    stickOut: numOrNull(tool.bodyLength),
    overall: numOrNull(tool.overallLength),
    shank: numOrNull(tool.shankDiameter),
    tipAngle: numOrNull(tool.tipAngle),
    cornerRadius: numOrNull(tool.cornerRadius),
    holder,
  };
  if (picture.diameter == null && picture.fluteLength == null && picture.overall == null && picture.stickOut == null) return null;
  return picture;
}

function toolModel(picture) {
  const dia = picture.diameter || picture.shank || 6;
  const flutes = picture.fluteLength != null ? picture.fluteLength : Math.min(dia, picture.overall || dia);
  const stick = picture.stickOut != null ? picture.stickOut : flutes;
  const overall = picture.overall != null ? picture.overall : Math.max(stick, flutes);
  const shank = picture.shank || dia;
  const holder = picture.holder || [];
  const holderH = holder.reduce((sum, seg) => sum + seg.height, 0);
  const pointed = /drill|chamfer|engrave|center drill|spot drill/i.test(picture.type) && picture.tipAngle > 0 && picture.tipAngle < 180;
  let tip = 0;
  if (pointed) tip = (dia / 2) / Math.tan((picture.tipAngle / 2) * Math.PI / 180);
  const ball = /ball/i.test(picture.type) && !/tapered/i.test(picture.type);
  const toolTop = Math.max(overall, stick, flutes, tip, ball ? dia / 2 : 0, 1);
  const zMax = holder.length ? toolTop + Math.min(holderH, Math.max(4, toolTop * 0.12)) : toolTop;
  const radii = [dia / 2, shank / 2];
  let hz = stick;
  for (const seg of holder) {
    if (hz >= zMax) break;
    const z1 = Math.min(hz + seg.height, zMax);
    const t = seg.height > 0 ? (z1 - hz) / seg.height : 1;
    radii.push(seg.lower / 2, (seg.lower + (seg.upper - seg.lower) * t) / 2);
    hz = z1;
  }
  return { dia, flutes, stick, overall, shank, holder, tip, ball, zMax, rMax: Math.max(...radii, 0.5), hasStick: picture.stickOut != null };
}

let toolSvgSeq = 0;

function toolSvg(picture) {
  const m = toolModel(picture);
  const clipId = `fl${++toolSvgSeq}`;
  const W = 150;
  const H = 188;
  const pad = 10;
  const scale = Math.min((H - pad * 2) / m.zMax, (W - pad * 2) / (m.rMax * 2));
  const cx = W / 2;
  const yTip = H - pad;
  const X = (r) => (cx + r * scale).toFixed(2);
  const Y = (z) => (yTip - z * scale).toFixed(2);
  const parts = [];
  parts.push(`<rect x="0" y="0" width="${W}" height="${H}" rx="6" fill="#f3f5f7"/>`);
  let z = m.stick;
  for (const seg of m.holder) {
    if (z >= m.zMax) break;
    const z1 = Math.min(z + seg.height, m.zMax);
    const t = seg.height > 0 ? (z1 - z) / seg.height : 1;
    const upper = seg.lower + (seg.upper - seg.lower) * t;
    parts.push(`<polygon fill="#9aa0a8" points="${X(-seg.lower / 2)},${Y(z)} ${X(seg.lower / 2)},${Y(z)} ${X(upper / 2)},${Y(z1)} ${X(-upper / 2)},${Y(z1)}"/>`);
    z = z1;
  }
  const rS = m.shank / 2;
  const flute0 = m.ball ? Math.min(m.dia / 2, m.flutes) : Math.min(m.tip, m.flutes);
  if (m.overall > flute0 + 0.05) {
    parts.push(`<rect fill="#6d8498" x="${X(-rS)}" y="${Y(m.overall)}" width="${(rS * 2 * scale).toFixed(2)}" height="${((m.overall - flute0) * scale).toFixed(2)}"/>`);
  }
  if (m.ball) {
    const R = m.dia / 2;
    const fluteTop = Math.max(m.flutes, R);
    parts.push(`<path fill="#3d6280" d="M ${X(-R)} ${Y(R)} A ${(R * scale).toFixed(2)} ${(R * scale).toFixed(2)} 0 0 1 ${X(R)} ${Y(R)} L ${X(R)} ${Y(fluteTop)} L ${X(-R)} ${Y(fluteTop)} Z"/>`);
  } else if (m.flutes > flute0 + 0.05) {
    parts.push(`<rect fill="#3d6280" x="${X(-m.dia / 2)}" y="${Y(m.flutes)}" width="${(m.dia * scale).toFixed(2)}" height="${((m.flutes - flute0) * scale).toFixed(2)}"/>`);
  }
  if (!m.ball && m.tip > 0.05) {
    parts.push(`<polygon fill="#3d6280" points="${X(0)},${Y(0)} ${X(m.dia / 2)},${Y(m.tip)} ${X(-m.dia / 2)},${Y(m.tip)}"/>`);
  }
  if (m.flutes > flute0 + 0.2) {
    const x0 = cx - (m.dia / 2) * scale;
    const x1 = cx + (m.dia / 2) * scale;
    const y0 = yTip - m.flutes * scale;
    const y1 = yTip - flute0 * scale;
    const lines = [];
    const span = (x1 - x0) + (y1 - y0);
    for (let d = -span; d < span; d += 7) {
      lines.push(`<line x1="${(x0 + d).toFixed(2)}" y1="${y1.toFixed(2)}" x2="${(x0 + d + (y1 - y0)).toFixed(2)}" y2="${y0.toFixed(2)}" stroke="#d5e3ee" stroke-width="1.3"/>`);
    }
    parts.push(`<clipPath id="${clipId}"><rect x="${x0.toFixed(2)}" y="${y0.toFixed(2)}" width="${(x1 - x0).toFixed(2)}" height="${(y1 - y0).toFixed(2)}"/></clipPath>`);
    parts.push(`<g clip-path="url(#${clipId})">${lines.join("")}</g>`);
  }
  if (m.hasStick) {
    parts.push(`<line x1="${pad}" y1="${Y(m.stick)}" x2="${W - pad}" y2="${Y(m.stick)}" stroke="#d89a22" stroke-width="1.2" stroke-dasharray="3 2"/>`);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="112" height="140">${parts.join("")}</svg>`;
}

function toolPdfFigure(picture, x, yTop, w, h) {
  const m = toolModel(picture);
  const pad = 6;
  const scale = Math.min((h - pad * 2) / m.zMax, (w - pad * 2) / (m.rMax * 2));
  const cx = x + w / 2;
  const yTip = yTop - h + pad;
  const X = (r) => cx + r * scale;
  const Y = (z) => yTip + z * scale;
  const n = (v) => v.toFixed(2);
  const lines = ["q", `0.95 0.96 0.97 rg`, `${n(x)} ${n(yTop - h)} ${n(w)} ${n(h)} re f`];
  const fillRect = (x0, y0, x1, y1) => {
    const rx = Math.min(x0, x1);
    const ry = Math.min(y0, y1);
    lines.push(`${n(rx)} ${n(ry)} ${n(Math.abs(x1 - x0))} ${n(Math.abs(y1 - y0))} re f`);
  };
  lines.push("0.60 0.63 0.66 rg");
  let z = m.stick;
  for (const seg of m.holder) {
    if (z >= m.zMax) break;
    const z1 = Math.min(z + seg.height, m.zMax);
    const t = seg.height > 0 ? (z1 - z) / seg.height : 1;
    const upper = seg.lower + (seg.upper - seg.lower) * t;
    lines.push(`${n(X(-seg.lower / 2))} ${n(Y(z))} m ${n(X(seg.lower / 2))} ${n(Y(z))} l ${n(X(upper / 2))} ${n(Y(z1))} l ${n(X(-upper / 2))} ${n(Y(z1))} l h f`);
    z = z1;
  }
  const flute0 = m.ball ? Math.min(m.dia / 2, m.flutes) : Math.min(m.tip, m.flutes);
  if (m.overall > flute0 + 0.05) {
    lines.push("0.43 0.52 0.60 rg");
    fillRect(X(-m.shank / 2), Y(flute0), X(m.shank / 2), Y(m.overall));
  }
  lines.push("0.24 0.39 0.50 rg");
  if (m.ball) {
    const R = m.dia / 2;
    lines.push(`${n(X(-R))} ${n(Y(R))} m`);
    lines.push(`${n(cx)} ${n(Y(R))} ${n(R * scale)} 180 360 arc`);
    lines.push(`${n(X(R))} ${n(Y(m.flutes))} l ${n(X(-R))} ${n(Y(m.flutes))} l h f`);
  } else if (m.flutes > flute0 + 0.05) {
    fillRect(X(-m.dia / 2), Y(flute0), X(m.dia / 2), Y(m.flutes));
  }
  if (!m.ball && m.tip > 0.05) {
    lines.push(`${n(X(0))} ${n(Y(0))} m ${n(X(m.dia / 2))} ${n(Y(m.tip))} l ${n(X(-m.dia / 2))} ${n(Y(m.tip))} l h f`);
  }
  if (m.flutes > flute0 + 0.2) {
    const x0 = X(-m.dia / 2);
    const x1 = X(m.dia / 2);
    const y0 = Y(flute0);
    const y1 = Y(m.flutes);
    lines.push("q");
    lines.push(`${n(Math.min(x0, x1))} ${n(Math.min(y0, y1))} ${n(Math.abs(x1 - x0))} ${n(Math.abs(y1 - y0))} re W n`);
    lines.push("0.72 0.82 0.90 RG 0.7 w");
    const span = Math.abs(x1 - x0) + Math.abs(y1 - y0);
    const yLo = Math.min(y0, y1);
    const yHi = Math.max(y0, y1);
    for (let d = -span; d < span; d += 5) {
      lines.push(`${n(x0 + d)} ${n(yLo)} m ${n(x0 + d + (yHi - yLo))} ${n(yHi)} l S`);
    }
    lines.push("Q");
  }
  if (m.hasStick) {
    lines.push("0.85 0.60 0.13 RG 0.9 w [2 1.4] 0 d");
    lines.push(`${n(x + 4)} ${n(Y(m.stick))} m ${n(x + w - 4)} ${n(Y(m.stick))} l S`);
    lines.push("[] 0 d");
  }
  lines.push("Q");
  return lines;
}

function shapeSetup(setup, detail, opList, machineLabel, unit) {
  const meta = new Map();
  for (const op of (opList && opList.ops) || []) meta.set(op.id, op);
  const toolsById = (detail && detail.tools) || {};
  const operations = flattenOps(detail && detail.setup && detail.setup.operations);
  const order = [];
  const byTool = new Map();
  for (const op of operations) {
    const info = meta.get(op.id);
    if (info && info.suppressed) continue;
    const toolId = typeof op.tool === "string" ? op.tool : op.tool && op.tool.id;
    if (!toolId) continue;
    let entry = byTool.get(toolId);
    if (!entry) {
      const tool = toolsById[toolId] || (op.tool && typeof op.tool === "object" ? op.tool : { id: toolId });
      entry = { tool, uses: [] };
      byTool.set(toolId, entry);
      order.push(toolId);
    }
    entry.uses.push({
      name: (info && info.name) || op.name || titleCase(op.type || "Operation"),
      type: (info && info.type) || op.type,
      feeds: info && info.feeds,
      coolant: info && info.coolant,
    });
  }
  const byNumber = new Map();
  for (const id of order) {
    const n = byTool.get(id).tool.number;
    if (typeof n !== "number") continue;
    if (!byNumber.has(n)) byNumber.set(n, []);
    byNumber.get(n).push(id);
  }
  const tools = order.map((id) => {
    const entry = byTool.get(id);
    const n = entry.tool.number;
    const twins = typeof n === "number" ? byNumber.get(n).filter((other) => other !== id) : [];
    const note = twins.length
      ? `Same tool number as ${twins.map((other) => byTool.get(other).tool.description || byTool.get(other).tool.type || other).join(", ")}`
      : "";
    const picture = pictureOf(entry.tool);
    return {
      title: toolTitle(entry.tool),
      note,
      rows: specRows(entry.tool, unit),
      uses: entry.uses.map((u) => ({ line: useLine(u, unit) })),
      presets: (entry.tool.presets || []).map((p) => ({ line: presetLine(p, unit) })),
      picture,
      svg: picture ? toolSvg(picture) : "",
    };
  });
  const name = (detail && detail.setup && detail.setup.name) || setup.name || "Setup";
  const offset = workOffset(detail && detail.setup && detail.setup.workOffset);
  const heading = [name, offset, machineLabel].filter(Boolean).join(" · ");
  return { heading, tools };
}

function shapeSheet(documentName, generated, setups, units) {
  const toolCount = setups.reduce((n, s) => n + s.tools.length, 0);
  return { document: documentName || "Untitled", generated, units: asUnit(units), toolCount, setups };
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function fileNameFor(documentName) {
  const base = String(documentName || "tools").replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim() || "tools";
  return `${base} tool sheet.pdf`;
}

const WIN = {
  "\u2013": 0x96, "\u2014": 0x97, "\u2018": 0x91, "\u2019": 0x92,
  "\u201c": 0x93, "\u201d": 0x94, "\u2022": 0x95, "\u2026": 0x85,
  "\u20ac": 0x80, "\u2020": 0x86, "\u2021": 0x87, "\u2030": 0x89,
  "\u2039": 0x8b, "\u203a": 0x9b, "\u2122": 0x99,
};

function winByte(ch) {
  const code = ch.codePointAt(0);
  if (code >= 32 && code <= 126) return code;
  if (code >= 160 && code <= 255) return code;
  if (WIN[ch] != null) return WIN[ch];
  return 0x3f;
}

function pdfText(s) {
  let out = "";
  for (const ch of String(s)) {
    const code = winByte(ch);
    if (code === 0x5c || code === 0x28 || code === 0x29) out += `\\${String.fromCharCode(code)}`;
    else if (code < 32 || code > 126) out += `\\${code.toString(8).padStart(3, "0")}`;
    else out += String.fromCharCode(code);
  }
  return out;
}

function textWidth(s, size) {
  let u = 0;
  for (const ch of String(s)) {
    if ("ijl.,'`|!:;".includes(ch)) u += 280;
    else if (ch === " ") u += 278;
    else if ("mwMW@".includes(ch)) u += 800;
    else if ("frtI".includes(ch)) u += 360;
    else u += 520;
  }
  return (u * size) / 1000;
}

function wrapText(s, size, maxW) {
  const words = String(s).split(/\s+/).filter(Boolean);
  if (!words.length) return [""];
  const lines = [];
  let cur = "";
  for (const word of words) {
    const next = cur ? `${cur} ${word}` : word;
    if (textWidth(next, size) <= maxW) cur = next;
    else {
      if (cur) lines.push(cur);
      cur = word;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

function buildPdf(sheet) {
  const pageW = 612;
  const pageH = 792;
  const left = 40;
  const right = 572;
  const width = right - left;
  const bottom = 40;
  const pages = [];
  let ops = [];
  let y = 0;

  function newPage() {
    if (ops.length) pages.push(ops);
    ops = [];
    y = 752;
  }
  function need(h) {
    if (y - h < bottom) newPage();
  }
  function text(s, size, x, font, color) {
    ops.push({ op: "text", s, size, x, y, font: font || "F1", color: color || [0, 0, 0] });
  }
  function rule() {
    ops.push({ op: "rule", x1: left, x2: right, y: y + 4 });
  }
  function block(lines, size, x, font, color, gap) {
    for (const line of lines) {
      text(line, size, x, font, color);
      y -= gap;
    }
  }

  newPage();
  text("CAM TOOL SHEET", 16, left, "F2");
  y -= 20;
  text(sheet.document, 12, left, "F2");
  y -= 15;
  text(`${sheet.generated}  ·  ${sheet.toolCount} tool${sheet.toolCount === 1 ? "" : "s"} used  ·  sizes in ${sheet.units}`, 9, left, "F1", [0.35, 0.35, 0.35]);
  y -= 6;
  rule();
  y -= 14;

  for (const setup of sheet.setups) {
    need(36);
    text(setup.heading, 12, left, "F2");
    y -= 5;
    rule();
    y -= 14;
    if (!setup.tools.length) {
      need(16);
      text("No tools on this setup.", 10, left, "F1", [0.35, 0.35, 0.35]);
      y -= 20;
      continue;
    }
    for (const tool of setup.tools) {
      const textW = tool.picture ? width - 168 : width;
      const titleLines = wrapText(tool.title, 11, textW);
      const noteLines = tool.note ? wrapText(tool.note, 9, textW) : [];
      const rowLines = tool.rows.map((row) => wrapText(row.value, 9, textW - 120));
      const presetLines = tool.presets.map((preset) => wrapText(preset.line, 9, textW - 12));
      const useLines = tool.uses.map((use) => wrapText(use.line, 9, textW - 12));
      let textH = titleLines.length * 13 + noteLines.length * 11;
      for (const lines of rowLines) textH += lines.length * 11;
      if (presetLines.length) textH += 11 + presetLines.reduce((n, lines) => n + lines.length * 11, 0);
      if (useLines.length) textH += 11 + useLines.reduce((n, lines) => n + lines.length * 11, 0);
      const figH = tool.picture ? 156 : 0;
      const blockH = Math.max(textH, figH) + 8;
      need(blockH);
      const top = y;
      block(titleLines, 11, left, "F2", [0, 0, 0], 13);
      if (noteLines.length) block(noteLines, 9, left, "F1", [0.45, 0.25, 0.05], 11);
      tool.rows.forEach((row, index) => {
        const values = rowLines[index];
        text(row.label, 9, left, "F1", [0.35, 0.35, 0.35]);
        for (const line of values) {
          text(line, 9, left + 120, "F1");
          y -= 11;
        }
      });
      if (presetLines.length) {
        text("Library preset", 9, left, "F1", [0.35, 0.35, 0.35]);
        y -= 11;
        for (const lines of presetLines) block(lines, 9, left + 12, "F1", [0, 0, 0], 11);
      }
      if (useLines.length) {
        text("On this job", 9, left, "F1", [0.35, 0.35, 0.35]);
        y -= 11;
        for (const lines of useLines) block(lines, 9, left + 12, "F1", [0, 0, 0], 11);
      }
      if (tool.picture) ops.push({ op: "raw", lines: toolPdfFigure(tool.picture, right - 156, top + 8, 156, 148) });
      y = top - blockH;
    }
  }

  need(28);
  text("Only tools selected on a toolpath are listed.", 8, left, "F1", [0.45, 0.45, 0.45]);
  if (ops.length) pages.push(ops);

  const objects = [];
  function add(body) {
    objects.push(body);
    return objects.length;
  }

  const font1 = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  const font2 = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
  const pageIds = [];
  const contentIds = [];

  pages.forEach((pageOps, index) => {
    const lines = [];
    const num = `${index + 1} / ${pages.length}`;
    const nx = right - textWidth(num, 9);
    lines.push("BT");
    lines.push(`/F1 9 Tf`);
    lines.push("0.45 0.45 0.45 rg");
    lines.push(`1 0 0 1 ${nx.toFixed(2)} 764 Tm`);
    lines.push(`(${pdfText(num)}) Tj`);
    lines.push("ET");
    for (const item of pageOps) {
      if (item.op === "raw") {
        lines.push(...item.lines);
      } else if (item.op === "rule") {
        lines.push("0.75 w");
        lines.push("0.8 0.8 0.8 RG");
        lines.push(`${item.x1.toFixed(2)} ${item.y.toFixed(2)} m ${item.x2.toFixed(2)} ${item.y.toFixed(2)} l S`);
      } else {
        const [r, g, b] = item.color;
        lines.push("BT");
        lines.push(`/${item.font} ${item.size} Tf`);
        lines.push(`${r} ${g} ${b} rg`);
        lines.push(`1 0 0 1 ${item.x.toFixed(2)} ${item.y.toFixed(2)} Tm`);
        lines.push(`(${pdfText(item.s)}) Tj`);
        lines.push("ET");
      }
    }
    const stream = lines.join("\n");
    const contentId = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    contentIds.push(contentId);
    pageIds.push(null);
  });

  const pagesId = add("<< /Type /Pages /Kids [] /Count 0 >>");
  pages.forEach((_, index) => {
    const pageId = add(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${pageW} ${pageH}] /Contents ${contentIds[index]} 0 R /Resources << /Font << /F1 ${font1} 0 R /F2 ${font2} 0 R >> >> >>`
    );
    pageIds[index] = pageId;
  });
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`;
  const catalogId = add(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`);

  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((body, i) => {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += "0000000000 65535 f \n";
  for (let i = 1; i < offsets.length; i++) pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return pdf;
}

function htmlEscape(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function buildHtml(sheet) {
  const setups = sheet.setups.map((setup) => {
    const tools = setup.tools.length
      ? setup.tools.map((tool) => {
        const rows = tool.rows.map((r) => `<tr><th>${htmlEscape(r.label)}</th><td>${htmlEscape(r.value)}</td></tr>`).join("");
        const note = tool.note ? `<p class="note">${htmlEscape(tool.note)}</p>` : "";
        const presets = tool.presets.length
          ? `<p class="k">Library preset</p><ul>${tool.presets.map((p) => `<li>${htmlEscape(p.line)}</li>`).join("")}</ul>`
          : "";
        const uses = tool.uses.length
          ? `<p class="k">On this job</p><ul>${tool.uses.map((u) => `<li>${htmlEscape(u.line)}</li>`).join("")}</ul>`
          : "";
        const fig = tool.svg ? `<div class="fig">${tool.svg}</div>` : "";
        return `<section class="tool">${fig}<div class="copy"><h3>${htmlEscape(tool.title)}</h3>${note}<table>${rows}</table>${presets}${uses}</div></section>`;
      }).join("")
      : "<p class=\"note\">No tools on this setup.</p>";
    return `<h2>${htmlEscape(setup.heading)}</h2>${tools}`;
  }).join("");
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>${htmlEscape(sheet.document)} tool sheet</title>
<style>
  body { font: 12px/1.35 Helvetica, Arial, sans-serif; color: #1a1a1a; margin: 0; }
  h1 { font-size: 18px; margin: 0 0 2px; letter-spacing: 0.04em; }
  h2 { font-size: 14px; margin: 18px 0 8px; border-bottom: 1px solid #ccc; padding-bottom: 3px; }
  h3 { font-size: 13px; margin: 0 0 4px; }
  .sub { color: #555; margin: 0 0 8px; }
  .tool { break-inside: avoid; display: flex; gap: 16px; align-items: flex-start; margin: 0 0 16px; }
  .copy { flex: 1; }
  .fig svg { width: 132px; height: auto; display: block; }
  table { border-collapse: collapse; }
  th { color: #555; font-weight: normal; text-align: left; padding: 1px 16px 1px 0; white-space: nowrap; vertical-align: top; }
  td { padding: 1px 0; }
  .k { color: #555; margin: 6px 0 0; }
  ul { margin: 2px 0 0; padding-left: 18px; }
  .note { color: #8a5a12; margin: 0 0 4px; }
  .foot { color: #777; font-size: 10px; margin-top: 16px; }
</style></head><body>
<h1>CAM TOOL SHEET</h1>
<p class="sub">${htmlEscape(sheet.document)} · ${htmlEscape(sheet.generated)} · ${sheet.toolCount} tool${sheet.toolCount === 1 ? "" : "s"} used · sizes in ${htmlEscape(sheet.units)}</p>
${setups}
<p class="foot">Only tools selected on a toolpath are listed.</p>
</body></html>`;
}

async function machineLabels() {
  const map = new Map();
  try {
    const listed = await physcad.commands.run("cam.setupMachine.list");
    for (const machine of (listed && listed.machines) || []) {
      const label = machine.label || (machine.limits && machine.limits.name) || "";
      for (const id of machine.setups || []) if (label) map.set(id, label);
    }
  } catch (e) {
    /* The sheet still lists tools when the machine name is unavailable. */
  }
  return map;
}

async function collectSheet() {
  const doc = await physcad.model.document();
  const units = unitsFrom(doc);
  const listed = await physcad.commands.run("cam.setups");
  const setupsIn = (listed && listed.setups) || [];
  if (!setupsIn.length) throw new Error("This document has no CAM setups");
  const machines = await machineLabels();
  const setups = [];
  for (const setup of setupsIn) {
    const detail = await physcad.commands.run("cam.setup.get", { setup: setup.id });
    const opList = await physcad.commands.run("cam.op.list", { setup: setup.id });
    setups.push(shapeSetup(setup, detail, opList, machines.get(setup.id) || "", units));
  }
  const sheet = shapeSheet(doc && doc.name, stamp(), setups, units);
  if (!sheet.toolCount) throw new Error("No tools are used by the CAM setups");
  return sheet;
}

// --- register ---

physcad.commands.register({
  id: "listTools",
  title: "List CAM tools",
  description: "Tools selected on this document's CAM toolpaths, with sizes and the feeds used on each operation.",
  params: { type: "object", properties: {}, additionalProperties: false },
  async run() {
    return collectSheet();
  },
});

physcad.commands.register({
  id: "savePdf",
  title: "Save CAM tool sheet PDF",
  description: "Save a PDF of the tools used by this document's CAM setups.",
  params: { type: "object", properties: {}, additionalProperties: false },
  async run() {
    const sheet = await collectSheet();
    const saved = await physcad.files.save(fileNameFor(sheet.document), buildPdf(sheet));
    if (!saved || !saved.saved) {
      await physcad.ui.toast("PDF save cancelled", "info");
      return { saved: false };
    }
    await physcad.ui.toast(`Saved ${saved.name || "the tool sheet"}`, "success");
    return { saved: true, name: saved.name, tools: sheet.toolCount };
  },
});

physcad.commands.register({
  id: "printSheet",
  title: "Print CAM tool sheet",
  description: "Open the print dialog for the tools used by this document's CAM setups. Choose Save as PDF there to make a PDF.",
  params: { type: "object", properties: {}, additionalProperties: false },
  async run() {
    const sheet = await collectSheet();
    await physcad.print(buildHtml(sheet), { title: `${sheet.document} tool sheet` });
    return { tools: sheet.toolCount };
  },
});

physcad.commands.register({
  id: "open",
  title: "CAM Tool Sheet",
  description: "Open the CAM tool sheet panel.",
  params: { type: "object", properties: {}, additionalProperties: false },
  run() {
    return physcad.ui.openPanel("panel");
  },
});

physcad.ui.addToolbarButton({ command: "open", tip: "CAM Tool Sheet" });
