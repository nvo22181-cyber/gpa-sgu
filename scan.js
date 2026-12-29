// Recognize tabular SGU transcripts locally. Only the OCR engine and language data use the network.
(() => {
  const $ = id => document.getElementById(id);
  const scorePattern = /^(?:10(?:[.,]0+)?|[0-9](?:[.,]\d{1,2})?)$/;
  function parse(text, courses) {
    const entries = new Map(), unknown = new Set();
    for (const line of text.split(/\r?\n/)) {
      const tokens = line.toUpperCase().replace(/[|]/g, " ").trim().split(/\s+/);
      const i = tokens.findIndex(t => /^[A-Z0-9]{6,9}$/.test(t) && /\d/.test(t));
      if (i < 0) continue;
      const code = tokens[i];
      if (!Object.hasOwn(courses, code)) { unknown.add(code); continue; }
      const course = courses[code];
      let value = null;
      // Credit count, 10-point score, then 4-point score. Never infer from GPA alone.
      for (let j = i + 2; j + 2 < tokens.length; j++) {
        if (tokens[j] !== String(course.credits)) continue;
        const raw = tokens[j+1], rawGpa = tokens[j+2];
        const gpa = /^\d[05]$/.test(rawGpa) ? Number(rawGpa)/10 : Number(rawGpa.replace(",", "."));
        if (!Number.isFinite(gpa) || gpa < 0 || gpa > 4) continue;
        const letter = tokens[j+3];
        const score = scorePattern.test(raw) ? Number(raw.replace(",", ".")) :
          /^\d{2}$/.test(raw) ? Number(raw)/10 : NaN;
        const grade = window.GRADE_SCALE.find(g => score >= g.min);
        if (!grade || grade.gpa !== gpa) continue;
        if (!scorePattern.test(raw) && grade.letter !== letter) continue;
        value = score;
        break;
      }
      const previous = entries.get(code);
      entries.set(code, { code, name: course.name, line, value: value ?? previous?.value ?? null, duplicate: !!previous });
    }
    return { entries: [...entries.values()], unknown: [...unknown] };
  }

  let engine;
  async function recognize(canvas) {
    if (!window.Tesseract) {
      await (engine ??= new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = "https://cdn.jsdelivr.net/npm/tesseract.js@6.0.1/dist/tesseract.min.js";
        script.onload = resolve;
        script.onerror = () => { engine = null; reject(Error("Không tải được bộ đọc ảnh. Hãy kiểm tra kết nối mạng.")); };
        document.head.append(script);
      }));
    }
    const worker = await window.Tesseract.createWorker("eng");
    try {
      await worker.setParameters({ tessedit_pageseg_mode: "6", preserve_interword_spaces: "1" });
      return (await worker.recognize(canvas)).data.text;
    } finally { await worker.terminate(); }
  }

  function prepare(image) {
    const w = image.width, h = image.height;
    const scale = Math.min(3, 4900/w, 12000/h, Math.sqrt(18000000/(w*h)));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(w*scale);
    canvas.height = Math.round(h*scale);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const data = pixels.data;
    for (let y = 0; y < canvas.height; y++) {
      const start = y * canvas.width * 4, end = start + canvas.width * 4;
      let dark = 0;
      for (let i = start; i < end; i += 4) {
        const ink = data[i]*.3 + data[i+1]*.6 + data[i+2]*.1 < 155;
        if (ink) dark++;
        data[i] = data[i+1] = data[i+2] = ink ? 0 : 255;
      }
      if (dark > canvas.width*.55) data.fill(255, start, end);
    }
    ctx.putImageData(pixels, 0, 0);
    // Wide blank areas between cells can make OCR treat each column as a separate paragraph.
    const bands = [];
    for (let y = 0; y < canvas.height; y++) {
      const offset = y * canvas.width * 4;
      if (!data.subarray(offset, offset + canvas.width * 4).includes(0)) continue;
      const last = bands.at(-1);
      if (last && y - last.end <= 4) last.end = y;
      else bands.push({ start: y, end: y });
    }
    const lines = [];
    for (const {start, end} of bands) {
      const height = end - start + 1;
      if (height < 8 || height > 130) continue;
      const cells = [];
      for (let x = 0; x < canvas.width; x++) {
        let y = start;
        while (y <= end && data[(y*canvas.width+x)*4]) y++;
        if (y > end) continue;
        const last = cells.at(-1);
        if (last && x-last.right < height*1.1) last.right = x;
        else cells.push({ left:x, right:x });
      }
      if (cells.length < 5) continue;
      lines.push({ start, height, cells });
    }
    if (!lines.length) return canvas;
    const compact = document.createElement("canvas");
    compact.width = canvas.width + 40;
    compact.height = lines.reduce((h,l) => h+l.height+24, 20);
    const out = compact.getContext("2d");
    out.fillStyle = "white";
    out.fillRect(0,0,compact.width,compact.height);
    let top = 16;
    for (const {start, height, cells} of lines) {
      let left = 16;
      for (const cell of cells) {
        const width = cell.right-cell.left+1;
        out.drawImage(canvas, cell.left, start, width, height, left, top, width, height);
        left += width + Math.round(height*.75);
      }
      top += height + 24;
    }
    return compact;
  }

  async function capture() {
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
    try {
      const video = document.createElement("video");
      video.srcObject = stream;
      video.muted = true;
      await video.play();
      return await createImageBitmap(video);
    } finally { stream.getTracks().forEach(track => track.stop()); }
  }

  function bind(context) {
    const dialog = $("scan"), input = $("scanInput"), preview = $("scanPreview");
    const rows = $("scanRows"), status = $("scanStatus"), apply = $("scanApply");
    let destination, generation = 0, selections;
    function clear() {
      generation++;
      preview.hidden = apply.hidden = true;
      preview.removeAttribute("src");
      status.textContent = "";
      rows.replaceChildren();
      selections = [];
    }
    $("btnScan").onclick = () => {
      destination = context();
      $("scanDest").textContent = destination.major + " · " + destination.sheet.name;
      $("scanTab").hidden = !navigator.mediaDevices?.getDisplayMedia;
      dialog.showModal();
    };
    dialog.onclose = clear;
    $("scanFile").onclick = () => input.click();
    input.onchange = () => {
      const file = input.files[0];
      input.value = "";
      if (file) scan(() => createImageBitmap(file));
    };
    dialog.onpaste = e => {
      const file = e.clipboardData.files[0];
      if (file?.type.startsWith("image/")) { e.preventDefault(); scan(() => createImageBitmap(file)); }
    };
    $("scanTab").onclick = () => scan(capture);

    async function scan(source) {
      clear();
      const id = generation;
      status.textContent = "Đang mở ảnh…";
      try {
        const bitmap = await source();
        let canvas;
        try {
          if (generation !== id) return;
          preview.width = bitmap.width;
          const small = document.createElement("canvas");
          small.width = Math.min(bitmap.width, 1600);
          small.height = Math.round(bitmap.height*small.width/bitmap.width);
          small.getContext("2d").drawImage(bitmap, 0, 0, small.width, small.height);
          preview.src = small.toDataURL();
          preview.hidden = false;
          canvas = prepare(bitmap);
        } finally { bitmap.close(); }
        status.textContent = "Đang đọc mã môn và điểm hệ 10… Lần đầu cần tải bộ nhận dạng.";
        const text = await recognize(canvas);
        if (generation !== id) return;
        const { entries, unknown } = parse(text, destination.courses);
        status.textContent = (entries.length
          ? "Khớp " + entries.length + " môn. Kiểm tra điểm hệ 10 trước khi nhập. Môn trùng hoặc đã có điểm cần tích chọn."
          : "Không tìm thấy mã môn phù hợp. Kiểm tra ngành hoặc cắt ảnh sát bảng và thử lại.") +
          (unknown.length ? " Mã chưa khớp: " + unknown.join(", ") : "");
        for (const {code, name, value, duplicate, line} of entries) {
          const row = document.createElement("div"), label = document.createElement("label");
          const check = document.createElement("input"), score = document.createElement("input");
          const old = destination.sheet.data.scores[code];
          check.type = "checkbox";
          check.checked = old == null && !duplicate && value != null;
          check.id = label.htmlFor = "scan-" + code;
          label.textContent = code + " · " + name + (old != null ? " (đang có " + old + ")" : "") +
            (duplicate ? " · Trùng mã" : "") + (value == null ? " · Cần nhập điểm" : "");
          Object.assign(score, { type: "number", step: "0.01", min: "0", max: "10", required: true, value: value ?? "" });
          score.setAttribute("aria-label", "Điểm hệ 10 " + name);
          row.append(check, label, score);
          if (value == null) {
            const hint = document.createElement("small");
            hint.textContent = "OCR · " + line.trim().replace(/\s+/g, " ");
            hint.style.display = "block";
            label.append(hint);
          }
          rows.append(row);
          selections.push({code, check, score});
        }
        apply.hidden = !entries.length;
      } catch (error) {
        if (id === generation) status.textContent = error.name === "NotAllowedError" ? "Đã hủy chụp. Bạn có thể chọn ảnh có sẵn." : "Không đọc được ảnh. Hãy kiểm tra mạng và thử ảnh PNG hoặc JPG rõ nét.";
      }
    }
    apply.onclick = () => {
      const scores = {};
      for (const {code, check, score} of selections) {
        if (!check.checked) continue;
        if (!score.reportValidity()) return;
        scores[code] = score.valueAsNumber;
      }
      if (!Object.keys(scores).length) { status.textContent = "Hãy chọn ít nhất một môn."; return; }
      try {
        destination.apply(destination.sheet, scores);
        dialog.close();
      } catch (error) { status.textContent = "Không thể nhập điểm. " + error.message; }
    };
  }
  window.gradeScan = { bind, parse };
})();
